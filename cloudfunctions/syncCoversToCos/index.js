// 云函数：syncCoversToCos —— 将微信云存储静态封面（*_covers/ 与 category_covers/）
// 在云端直接镜像同步到腾讯云 COS（biaojiba-1360913831.cos.ap-guangzhou.myqcloud.com）。
//
// 环境变量（在云开发控制台 → 云函数 → syncCoversToCos → 函数配置 中填写，切勿写入代码）：
//   COS_SECRET_ID   腾讯云 SecretId（建议用仅限 biaojiba-1360913831 桶读写权限的 CAM 子账号）
//   COS_SECRET_KEY  腾讯云 SecretKey
//   COS_HOST        可选，默认 biaojiba-1360913831.cos.ap-guangzhou.myqcloud.com
//
// 调用方式（仅服务端/控制台可用）：
//   { "dryRun": true }                     只统计各集合封面数，不上传
//   { "autoContinue": true }               全自动分批断点续传同步到 COS（已存在的自动 HEAD 跳过）
//   { "startFrom": 0, "maxItems": 200 }    手动小批量试跑
//   { "verify": true, "sample": 20 }       随机抽检 COS 原图 + 数据万象 WebP 缩略图是否均返回 200

const cloud = require('wx-server-sdk');
const https = require('https');
const crypto = require('crypto');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;

const DEFAULT_COS_HOST = 'biaojiba-1360913831.cos.ap-guangzhou.myqcloud.com';
const TIME_BUDGET_MS = 45000;
const CONCURRENCY = 10;

const COVER_COLLECTIONS = [
  'movies',
  'imdb_movies',
  'oscar_movies',
  'oscar_anime_movies',
  'boxoffice_movies',
  'generic_theme_movies',
  'douban_books',
  'weread_books',
  'generic_theme_books',
  'scenic_5a',
  'museum_grade1',
  'travel_provinces',
  'travel_cities',
];

const STATIC_CATEGORY_COVERS = [
  'cloud://cloud1-3gn3wryx716919c6.636c-cloud1-3gn3wryx716919c6-1360913831/category_covers/cover-daily-movie.jpg',
  'cloud://cloud1-3gn3wryx716919c6.636c-cloud1-3gn3wryx716919c6-1360913831/category_covers/cover-daily-read.jpg',
  'cloud://cloud1-3gn3wryx716919c6.636c-cloud1-3gn3wryx716919c6-1360913831/category_covers/cover-daily-sport.jpg',
  'cloud://cloud1-3gn3wryx716919c6.636c-cloud1-3gn3wryx716919c6-1360913831/category_covers/cover-movie-search.jpg',
  'cloud://cloud1-3gn3wryx716919c6.636c-cloud1-3gn3wryx716919c6-1360913831/category_covers/cover-daily-water.jpg',
];

const DYNAMIC_COVER_PREFIXES = [
  'custom_list_covers/',
  'searched_movie_covers/',
  'searched_book_covers/',
  'douban_annual_covers/',
  'daily_boxoffice_covers/',
  'daily_covers/',
];

function parseCloudKey(fileID) {
  if (typeof fileID !== 'string' || !fileID.startsWith('cloud://')) return '';
  const m = /^cloud:\/\/[^./]+\.[^/]+\/(.+)$/.exec(fileID);
  if (!m) return '';
  const key = m[1].split('?')[0].replace(/^\/+/, '');
  if (DYNAMIC_COVER_PREFIXES.some(p => key.startsWith(p))) return '';
  return /(^|\/)[^/]*_covers\//.test(key) ? key : '';
}

function cosEncodePath(key) {
  return '/' + key.split('/').map(encodeURIComponent).join('/');
}

function guessContentType(key) {
  const lower = String(key || '').toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  return 'image/jpeg';
}

function hmacSha1(key, msg) {
  return crypto.createHmac('sha1', key).update(msg).digest('hex');
}

function sha1(msg) {
  return crypto.createHash('sha1').update(msg).digest('hex');
}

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

function headCos({ host, pathWithQuery }) {
  return new Promise((resolve, reject) => {
    const req = https.request({ host, path: pathWithQuery, method: 'HEAD', timeout: 12000 }, res => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('timeout', () => req.destroy(new Error(`HEAD timeout ${pathWithQuery}`)));
    req.on('error', reject);
    req.end();
  });
}

function putCos({ host, key, buffer, contentType, secretId, secretKey }) {
  return new Promise((resolve, reject) => {
    const pathname = cosEncodePath(key);
    const authorization = signCosRequest({ method: 'PUT', pathname, host, secretId, secretKey });
    const req = https.request({
      host,
      path: pathname,
      method: 'PUT',
      timeout: 25000,
      headers: {
        Host: host,
        Authorization: authorization,
        'Content-Type': contentType || guessContentType(key),
        'Content-Length': buffer.length,
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve();
        reject(new Error(`COS PUT ${res.statusCode}: ${Buffer.concat(chunks).toString('utf8').slice(0, 180)}`));
      });
    });
    req.on('timeout', () => req.destroy(new Error(`PUT timeout ${key}`)));
    req.on('error', reject);
    req.end(buffer);
  });
}

async function scanCollectionCovers(collection) {
  const covers = [];
  let after = '';
  while (true) {
    const where = after ? { _id: _.gt(after) } : { _id: _.exists(true) };
    const res = await db.collection(collection).where(where).orderBy('_id', 'asc').limit(1000).field({ _id: true, cover: true }).get();
    const rows = (res && res.data) || [];
    for (const row of rows) {
      if (row && typeof row.cover === 'string' && parseCloudKey(row.cover)) {
        covers.push(row.cover);
      }
    }
    if (rows.length < 1000) break;
    after = rows[rows.length - 1]._id;
  }
  return covers;
}

async function collectAllCovers() {
  const byKey = new Map();
  const perCollection = {};

  for (const fileID of STATIC_CATEGORY_COVERS) {
    const key = parseCloudKey(fileID);
    if (key && !byKey.has(key)) byKey.set(key, fileID);
  }
  perCollection.category_covers = STATIC_CATEGORY_COVERS.length;

  await Promise.all(COVER_COLLECTIONS.map(async col => {
    try {
      const list = await scanCollectionCovers(col);
      perCollection[col] = list.length;
      for (const fileID of list) {
        const key = parseCloudKey(fileID);
        if (key && !byKey.has(key)) byKey.set(key, fileID);
      }
    } catch (err) {
      perCollection[col] = { error: (err && err.message) || 'scan_failed' };
    }
  }));

  const items = Array.from(byKey.entries())
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([key, fileID]) => ({ key, fileID }));

  return { items, perCollection };
}

exports.main = async event => {
  const startedAt = Date.now();
  const logDone = r => { console.log('[syncCoversToCos] RESULT ' + JSON.stringify(r)); return r; };

  if (cloud.getWXContext().OPENID) {
    return { success: false, error: 'server_only' };
  }

  const host = (event && event.cosHost) || process.env.COS_HOST || DEFAULT_COS_HOST;
  const { items, perCollection } = await collectAllCovers();

  if (event && event.dryRun === true) {
    return logDone({ success: true, mode: 'dryRun', host, total: items.length, perCollection });
  }

  if (event && event.verify === true) {
    const sampleSize = Math.min(items.length, Math.max(1, Number(event.sample) || 20));
    const step = Math.max(1, Math.floor(items.length / sampleSize));
    const picked = [];
    for (let i = 0; i < items.length && picked.length < sampleSize; i += step) picked.push(items[i]);
    const checks = await Promise.all(picked.map(async item => {
      const p = cosEncodePath(item.key);
      const rawStatus = await headCos({ host, pathWithQuery: p }).catch(e => e.message);
      const thumbStatus = await headCos({ host, pathWithQuery: `${p}?imageMogr2/thumbnail/240x/format/webp/quality/75` }).catch(e => e.message);
      return { key: item.key, rawStatus, thumbStatus };
    }));
    const rawOk = checks.filter(c => c.rawStatus === 200).length;
    const thumbOk = checks.filter(c => c.thumbStatus === 200).length;
    return logDone({
      success: rawOk === checks.length && thumbOk === checks.length,
      mode: 'verify',
      host,
      total: items.length,
      checked: checks.length,
      rawOk,
      thumbOk,
      failedSamples: checks.filter(c => c.rawStatus !== 200 || c.thumbStatus !== 200).slice(0, 10),
    });
  }

  const secretId = process.env.COS_SECRET_ID || '';
  const secretKey = process.env.COS_SECRET_KEY || '';
  if (!secretId || !secretKey) {
    return logDone({ success: false, error: 'missing_cos_env', message: '请在云函数环境变量配置 COS_SECRET_ID 和 COS_SECRET_KEY' });
  }

  const startFrom = Math.max(0, Math.floor(Number(event && event.startFrom) || 0));
  const maxItems = event && Number(event.maxItems) > 0 ? Math.floor(Number(event.maxItems)) : items.length;
  const endIndex = Math.min(items.length, startFrom + maxItems);
  const autoContinue = !!(event && event.autoContinue === true);

  let cursor = startFrom;
  let skipped = 0;
  let uploaded = 0;
  let failed = 0;
  let bytes = 0;
  let stoppedEarly = false;
  const failures = [];

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(0, endIndex - startFrom)) }, async () => {
    while (cursor < endIndex) {
      if (Date.now() - startedAt > TIME_BUDGET_MS) {
        stoppedEarly = true;
        return;
      }
      const idx = cursor++;
      const item = items[idx];
      try {
        const existsCode = await headCos({ host, pathWithQuery: cosEncodePath(item.key) });
        if (existsCode === 200) {
          skipped++;
          continue;
        }
        const dl = await cloud.downloadFile({ fileID: item.fileID });
        const buffer = dl && dl.fileContent;
        if (!buffer || !buffer.length) throw new Error('empty_download');
        await putCos({
          host,
          key: item.key,
          buffer,
          contentType: guessContentType(item.key),
          secretId,
          secretKey,
        });
        uploaded++;
        bytes += buffer.length;
      } catch (err) {
        failed++;
        if (failures.length < 15) failures.push({ idx, key: item.key, error: (err && err.message) || String(err) });
      }
    }
  }));

  const nextStartFrom = cursor;
  const finished = !stoppedEarly && nextStartFrom >= items.length;

  if (!finished && autoContinue) {
    cloud.callFunction({
      name: 'syncCoversToCos',
      data: { startFrom: nextStartFrom, autoContinue: true, cosHost: host },
    }).catch(err => console.warn('[syncCoversToCos] autoContinue trigger failed:', err && err.message));
  }

  return logDone({
    success: failed === 0,
    mode: 'sync',
    host,
    total: items.length,
    startFrom,
    processed: nextStartFrom - startFrom,
    nextStartFrom: finished ? null : nextStartFrom,
    finished,
    autoContinueTriggered: !finished && autoContinue,
    uploaded,
    skipped,
    failed,
    uploadedMB: Number((bytes / 1024 / 1024).toFixed(2)),
    durationMs: Date.now() - startedAt,
    failures,
  });
};
