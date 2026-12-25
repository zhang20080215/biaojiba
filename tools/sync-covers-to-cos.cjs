#!/usr/bin/env node
/**
 * 将微信云存储中的静态封面（*_covers/ 与 category_covers/）镜像同步到腾讯云 COS。
 * 零外部依赖（仅用 Node.js 内置 https / crypto），支持增量跳过（HEAD 已存在跳过）与断点续传。
 *
 * 用法：
 *   1. 在云开发控制台测试运行 getThemeHub：{ "action": "exportCovers" }，
 *      将返回的 JSON 保存为本地文件（如 covers-manifest.json）；
 *      （也可以直接传入从云数据库导出的 JSON/JSONL 文件或目录）
 *   2. 设置环境变量（不要写入代码或提交仓库）：
 *      PowerShell:
 *        $env:COS_SECRET_ID="你的SecretId"
 *        $env:COS_SECRET_KEY="你的SecretKey"
 *   3. 先 dry-run 预览：
 *        node tools/sync-covers-to-cos.cjs --input covers-manifest.json --dry-run
 *   4. 正式同步：
 *        node tools/sync-covers-to-cos.cjs --input covers-manifest.json
 *
 * 可选参数：
 *   --cos-host <host>    目标 COS 域名（默认 biaojiba-1360913831.cos.ap-guangzhou.myqcloud.com）
 *   --concurrency <n>    并发数（默认 8）
 *   --dry-run            只统计不上传
 */

const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');

const DEFAULT_COS_HOST = 'biaojiba-1360913831.cos.ap-guangzhou.myqcloud.com';
const CLOUD_RE = /cloud:\/\/[^./"'\s]+\.([^/"'\s]+)\/([^"'\s?]+)/g;

function parseArgs(argv) {
  const opts = {
    input: '',
    cosHost: DEFAULT_COS_HOST,
    concurrency: 8,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--input' || a === '-i') opts.input = argv[++i] || '';
    else if (a === '--cos-host') opts.cosHost = (argv[++i] || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
    else if (a === '--concurrency' || a === '-c') opts.concurrency = Math.max(1, Math.min(32, Number(argv[++i]) || 8));
    else if (a === '--dry-run') opts.dryRun = true;
  }
  return opts;
}

function isStaticCoverPath(filePath) {
  return /(^|\/)[^/]*_covers\//.test(filePath);
}

function extractCloudUrlsFromText(text, outMap) {
  let m;
  CLOUD_RE.lastIndex = 0;
  while ((m = CLOUD_RE.exec(text)) !== null) {
    const bucket = m[1];
    const filePath = m[2];
    if (!isStaticCoverPath(filePath)) continue;
    const key = filePath.replace(/^\/+/, '');
    if (!outMap.has(key)) {
      const encoded = key.split('/').map(encodeURIComponent).join('/');
      outMap.set(key, `https://${bucket}.tcb.qcloud.la/${encoded}`);
    }
  }
}

function collectSources(inputPath) {
  const outMap = new Map();
  // 1. 自动收集 utils/themeCatalog.js 里的 category_covers/ 静态图标
  const catalogPath = path.resolve(__dirname, '..', 'utils', 'themeCatalog.js');
  if (fs.existsSync(catalogPath)) {
    extractCloudUrlsFromText(fs.readFileSync(catalogPath, 'utf8'), outMap);
  }
  // 2. 收集用户指定的清单文件或导出目录
  if (inputPath) {
    const full = path.resolve(inputPath);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(full)) {
        const p = path.join(full, name);
        if (fs.statSync(p).isFile()) {
          extractCloudUrlsFromText(fs.readFileSync(p, 'utf8'), outMap);
        }
      }
    } else {
      extractCloudUrlsFromText(fs.readFileSync(full, 'utf8'), outMap);
    }
  }
  return Array.from(outMap.entries()).map(([key, sourceUrl]) => ({ key, sourceUrl }));
}

function hmacSha1(key, msg) {
  return crypto.createHmac('sha1', key).update(msg).digest('hex');
}

function sha1(msg) {
  return crypto.createHash('sha1').update(msg).digest('hex');
}

function cosEncodePath(key) {
  return '/' + key.split('/').map(encodeURIComponent).join('/');
}

/** 腾讯云 COS XML API v5 签名（纯标准库实现） */
function signCosRequest({ method, pathname, host, secretId, secretKey, nowSec = Math.floor(Date.now() / 1000) }) {
  const keyTime = `${nowSec - 60};${nowSec + 600}`;
  const signKey = hmacSha1(secretKey, keyTime);
  const httpString = `${method.toLowerCase()}\n${pathname}\n\nhost=${encodeURIComponent(host.toLowerCase())}\n`;
  const stringToSign = `sha1\n${keyTime}\n${sha1(httpString)}\n`;
  const signature = hmacSha1(signKey, stringToSign);
  return [
    'q-sign-algorithm=sha1',
    `q-ak=${secretId}`,
    `q-sign-time=${keyTime}`,
    `q-key-time=${keyTime}`,
    'q-header-list=host',
    'q-url-param-list=',
    `q-signature=${signature}`,
  ].join('&');
}

function requestBuffer(url, maxRedirects = 3) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 25000 }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && maxRedirects > 0) {
        res.resume();
        return resolve(requestBuffer(res.headers.location, maxRedirects - 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({
        buffer: Buffer.concat(chunks),
        contentType: res.headers['content-type'] || 'image/jpeg',
      }));
    });
    req.on('timeout', () => req.destroy(new Error(`Timeout downloading ${url}`)));
    req.on('error', reject);
  });
}

function headCosObject({ host, key }) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host,
      path: cosEncodePath(key),
      method: 'HEAD',
      timeout: 15000,
    }, res => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('timeout', () => req.destroy(new Error(`HEAD timeout: ${key}`)));
    req.on('error', reject);
    req.end();
  });
}

function putCosObject({ host, key, buffer, contentType, secretId, secretKey }) {
  return new Promise((resolve, reject) => {
    const pathname = cosEncodePath(key);
    const authorization = signCosRequest({ method: 'PUT', pathname, host, secretId, secretKey });
    const req = https.request({
      host,
      path: pathname,
      method: 'PUT',
      timeout: 30000,
      headers: {
        Host: host,
        Authorization: authorization,
        'Content-Type': contentType || 'image/jpeg',
        'Content-Length': buffer.length,
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve();
        reject(new Error(`COS PUT ${res.statusCode}: ${Buffer.concat(chunks).toString('utf8').slice(0, 200)}`));
      });
    });
    req.on('timeout', () => req.destroy(new Error(`PUT timeout: ${key}`)));
    req.on('error', reject);
    req.end(buffer);
  });
}

async function runPool(items, concurrency, work) {
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      await work(items[idx], idx);
    }
  }));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const items = collectSources(opts.input);
  console.log(`[sync-cos] 目标桶: https://${opts.cosHost}`);
  console.log(`[sync-cos] 共发现 ${items.length} 个静态封面对象（含 category_covers/）`);
  if (!items.length) {
    console.log('[sync-cos] 未找到待同步的封面，请通过 --input 指定 getThemeHub exportCovers 导出的 JSON 文件。');
    return;
  }

  const secretId = process.env.COS_SECRET_ID || '';
  const secretKey = process.env.COS_SECRET_KEY || '';
  if (!opts.dryRun && (!secretId || !secretKey)) {
    console.error('[sync-cos] 缺少环境变量 COS_SECRET_ID / COS_SECRET_KEY（请先在终端设置后再运行，勿写入代码）。');
    process.exit(1);
  }

  let skipped = 0;
  let uploaded = 0;
  let failed = 0;
  let totalBytes = 0;
  const failures = [];

  await runPool(items, opts.concurrency, async (item, idx) => {
    try {
      const exists = await headCosObject({ host: opts.cosHost, key: item.key });
      if (exists) {
        skipped++;
      } else if (opts.dryRun) {
        uploaded++;
      } else {
        const { buffer, contentType } = await requestBuffer(item.sourceUrl);
        await putCosObject({
          host: opts.cosHost,
          key: item.key,
          buffer,
          contentType,
          secretId,
          secretKey,
        });
        uploaded++;
        totalBytes += buffer.length;
      }
    } catch (err) {
      failed++;
      failures.push({ key: item.key, error: err.message });
    }
    const done = skipped + uploaded + failed;
    if (done % 100 === 0 || done === items.length) {
      console.log(`[sync-cos] 进度 ${done}/${items.length} | ${opts.dryRun ? '待上传' : '已上传'}: ${uploaded} | 已存在跳过: ${skipped} | 失败: ${failed}`);
    }
  });

  console.log(`[sync-cos] 完成！${opts.dryRun ? '待上传' : '本次上传'}: ${uploaded}（${(totalBytes / 1024 / 1024).toFixed(2)} MB），跳过: ${skipped}，失败: ${failed}`);
  if (failures.length) {
    console.error('[sync-cos] 失败样本（前 10 条）:', failures.slice(0, 10));
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch(err => {
    console.error('[sync-cos] 执行异常:', err);
    process.exit(1);
  });
}

module.exports = {
  isStaticCoverPath,
  extractCloudUrlsFromText,
  signCosRequest,
  cosEncodePath,
};
