// 每日电影 / 每日读书分享页：把封面加载成 canvas image 节点（movie/share、read/share 共用）。
//
// 只信任云存储（cloud://）封面：批量换临时链接后加载；豆瓣等直链一律占位——canvas 不做 downloadFile 直链，
// 避免依赖域名白名单（syncDailyLog 写入时已把 meta.poster / meta.cover 镜像成 cloud://）。
// 无封面 / 换链失败 / 加载失败 → null，绘制器画占位。
//
// 原来逐张串行加载，一张要「下载 + 读图片信息 + 建 image」三步，年度海报 100 多部要等几十秒（用户反馈）。
// 现在同时加载 CONCURRENCY 张：wx.downloadFile 同时最多 10 个，留几个给页面上别的请求。
// 不碰 wx：换链和加载由调用方传进来，tools/test-poster-covers.cjs 用假函数测。

const CONCURRENCY = 6;
const TEMP_URL_BATCH = 50;     // getTempFileURL 单次上限
const TEMP_URL_TTL_MS = 90 * 60 * 1000; // 微信临时链接默认 2 小时有效，会话内缓存 90 分钟，既省换链调用又让 canvasHelper 命中本地文件缓存

const _tempUrlCache = new Map();

function getCachedTempUrl(fileID, now) {
  const entry = _tempUrlCache.get(fileID);
  if (!entry) return '';
  if (entry.expireAt <= now) {
    _tempUrlCache.delete(fileID);
    return '';
  }
  return entry.url;
}

function resolveExternalPosterUrl(fileID) {
  try {
    const imageCacheManager = require('./imageCacheManager');
    return imageCacheManager && typeof imageCacheManager.resolveExternalCoverUrl === 'function'
      ? imageCacheManager.resolveExternalCoverUrl(fileID, 'poster')
      : '';
  } catch (e) {
    return '';
  }
}

function markExternalFailed(fileID) {
  try {
    const imageCacheManager = require('./imageCacheManager');
    if (imageCacheManager && typeof imageCacheManager.markExternalCoverFailed === 'function') {
      imageCacheManager.markExternalCoverFailed(fileID);
    }
  } catch (e) {}
}

function clearTempUrlCache() {
  _tempUrlCache.clear();
}

/** 对 items 逐个跑 fn，同时最多 limit 个；isCancelled() 为真时不再开新的 */
async function mapLimit(items, limit, fn, isCancelled) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      if (isCancelled && isCancelled()) return;
      const i = next++;
      await fn(items[i], i);
    }
  };
  const n = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: n }, worker));
}

/**
 * 补齐 nodes 里还没有的封面（已有的 key 不重复加载，切范围 / 主题 / 版式重绘复用）。
 * opts:
 *   movies          [{ key, poster }]
 *   nodes           key → image 节点 | null，就地写入
 *   getTempFileURL  fileIDs → Promise<{ fileList: [{ fileID, tempFileURL }] }>
 *   load            url → Promise<image 节点>
 *   onCover         (movie, node) 即时绘制，传入时不缓存新节点（可选）
 *   onProgress      (done, total)，每加载完一张调一次（可选）
 *   isCancelled     () → bool，页面卸载后停止（可选）
 *   allowHttp       true 时 http(s) 封面不换链、直接交给 load（榜单页：封面可能是豆瓣直链，
 *                   load 用 CanvasHelper.loadImage，它自己会下载并走跨页面缓存）。默认 false，每日电影 / 读书行为不变
 */
async function ensureCoverNodes(opts) {
  const { movies, nodes, getTempFileURL, load, onProgress, isCancelled, allowHttp } = opts;
  const pending = (movies || []).filter(m => !(m.key in nodes));
  if (!pending.length) return;

  // 1. 收集 cloud:// 封面：若命中外部 COS 静态封面则直连（跳过 getTempFileURL），其余走会话缓存
  const now = Date.now();
  const tempMap = {};
  const externalMap = {};
  const fromCacheMap = {};
  const cloudIds = [];
  pending.forEach(m => {
    const raw = m.poster || '';
    if (raw.indexOf('cloud://') !== 0) return;
    if (tempMap[raw]) return;
    const externalUrl = resolveExternalPosterUrl(raw);
    if (externalUrl) {
      tempMap[raw] = externalUrl;
      externalMap[raw] = true;
      return;
    }
    const hit = getCachedTempUrl(raw, now);
    if (hit) {
      tempMap[raw] = hit;
      fromCacheMap[raw] = true;
    } else if (cloudIds.indexOf(raw) < 0) {
      cloudIds.push(raw);
    }
  });

  // 2. 换临时链接：只对未命中缓存的 fileID 发请求，每批 50 个，几批同时发
  const fetchTempUrls = async ids => {
    const batches = [];
    for (let i = 0; i < ids.length; i += TEMP_URL_BATCH) batches.push(ids.slice(i, i + TEMP_URL_BATCH));
    await Promise.all(batches.map(async list => {
      try {
        const r = await getTempFileURL(list);
        const expireAt = Date.now() + TEMP_URL_TTL_MS;
        ((r && r.fileList) || []).forEach(f => {
          if (f.fileID && f.tempFileURL) {
            tempMap[f.fileID] = f.tempFileURL;
            _tempUrlCache.set(f.fileID, { url: f.tempFileURL, expireAt });
          }
        });
      } catch (e) {
        console.warn('getTempFileURL fail', e);
      }
    }));
  };
  await fetchTempUrls(cloudIds);

  // 3. 并发加载（若外部 COS 加载失败，立即标记失败并回退走微信云存储 getTempFileURL 重试一次）
  let done = 0;
  await mapLimit(pending, CONCURRENCY, async m => {
    const raw = m.poster || '';
    const url = tempMap[raw] || (allowHttp && /^https?:\/\//.test(raw) ? raw : '');
    let node = null;
    if (url) {
      try {
        node = await load(url);
      } catch (e) {
        node = null;
        if (raw.indexOf('cloud://') === 0 && typeof getTempFileURL === 'function' && (externalMap[raw] || fromCacheMap[raw])) {
          if (externalMap[raw]) {
            markExternalFailed(raw);
          } else {
            // 仅命中旧缓存的临时链接失败时清缓存重换一次，避免刚换出的 404 图无意义重试
            _tempUrlCache.delete(raw);
          }
          let fallbackUrl = getCachedTempUrl(raw, Date.now());
          if (!fallbackUrl) {
            await fetchTempUrls([raw]);
            fallbackUrl = getCachedTempUrl(raw, Date.now());
          }
          if (fallbackUrl && fallbackUrl !== url) {
            try { node = await load(fallbackUrl); } catch (_) { node = null; }
          }
        }
      }
    }
    if (opts.onCover) {
      if (!isCancelled || !isCancelled()) opts.onCover(m, node);
    } else nodes[m.key] = node;
    done += 1;
    if (onProgress) onProgress(done, pending.length);
  }, isCancelled);
}

module.exports = { CONCURRENCY, mapLimit, ensureCoverNodes, clearTempUrlCache };
