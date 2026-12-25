const { CONCURRENCY, mapLimit } = require('./posterCovers.js');
const imageCache = require('./imageCacheManager.js');
const { readyCover } = require('./annualCoverFiles.js');

async function loadCover(source, canvasHelper) {
  if (source.startsWith('cloud://')) {
    const fileID = source;
    const cached = imageCache.getLocalPath(fileID);
    if (cached) {
      try { return await canvasHelper.loadImage(cached, 1); } catch (_) {}
    }
    // 优先走外部 COS 静态封面（0 微信云存储下载/换链），失败再无缝回退微信云存储
    const externalUrl = typeof imageCache.resolveExternalCoverUrl === 'function'
      ? imageCache.resolveExternalCoverUrl(fileID, 'poster')
      : '';
    if (externalUrl) {
      try {
        return await canvasHelper.loadImage(externalUrl, 1);
      } catch (_) {
        if (typeof imageCache.markExternalCoverFailed === 'function') {
          imageCache.markExternalCoverFailed(fileID);
        }
      }
    }
    try {
      const { tempFilePath } = await wx.cloud.downloadFile({ fileID });
      const image = await canvasHelper.loadImage(tempFilePath, 1);
      imageCache.cacheLocalPath(fileID, tempFilePath);
      return image;
    } catch (_) {
      const url = await canvasHelper.getCloudTempUrl(fileID);
      return canvasHelper.loadImage(url, 1);
    }
  }
  return canvasHelper.loadImage(source, 1);
}

async function resolveCover(movie, canvasHelper, isCancelled) {
  const candidates = [movie.cover, movie.coverUrl, movie.originalCover, movie.bangumiCover, movie.poster, movie.thumbCover];
  const tried = new Set();
  async function tryCover(source) {
    if (typeof source !== 'string' || isCancelled()) return null;
    if (source.startsWith('cloud://')) source = source.split('?')[0];
    if (source.startsWith('//')) source = 'https:' + source;
    if (!/^(?:cloud:\/\/|https?:\/\/|wxfile:\/\/|\/)/.test(source) || tried.has(source)) return null;
    tried.add(source);
    try {
      const image = await loadCover(source, canvasHelper);
      if (image && image.width && image.height) return image;
    } catch (_) {}
    return null;
  }
  for (const source of candidates) {
    const image = await tryCover(source) || await tryCover(imageCache.getThumbnailUrl(source, 'list'));
    if (image) return image;
  }

  // 兼容历史云端影单。
  const doubanId = String(movie.doubanId || '');
  if (!/^\d{1,20}$/.test(doubanId) || isCancelled()) return null;
  try {
    const { result } = await wx.cloud.callFunction({
      name: 'fetchMovieFullInfo',
      data: { doubanId, skipUserQuery: true }
    });
    return tryCover(result && result.success && result.movie && result.movie.poster);
  } catch (_) {
    return null;
  }
}

async function loadAnnualPosterCovers(movies, nodes, canvasHelper, isCancelled, localOnly = false) {
  const distinct = new Map(movies.map(movie => [movie._id, movie]));
  const pending = Array.from(distinct.values()).filter(movie => !(movie._id in nodes));
  await mapLimit(pending, CONCURRENCY, async movie => {
    if (!localOnly) {
      nodes[movie._id] = await resolveCover(movie, canvasHelper, isCancelled);
      return;
    }
    const path = await readyCover(movie);
    if (isCancelled()) return;
    try {
      nodes[movie._id] = path ? await canvasHelper.loadImage(path, 1) : null;
    } catch (_) {
      nodes[movie._id] = null;
    }
  }, isCancelled);
}

module.exports = { loadAnnualPosterCovers };
