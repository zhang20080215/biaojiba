// 本机年度影单每部电影只保留一份原图。文件名与奖项、排序和图片临时链接无关。
const { CONCURRENCY, mapLimit } = require('./posterCovers.js');
const imageCache = require('./imageCacheManager.js');

const pending = new Map();
const temporary = new Map();

function fileFor(movie) {
  if (typeof wx === 'undefined' || !wx.env || !wx.env.USER_DATA_PATH || !wx.getFileSystemManager) return '';
  const id = movie.doubanId ? 'db-' + movie.doubanId : 'id-' + movie._id;
  return wx.env.USER_DATA_PATH + '/annual-film-' + encodeURIComponent(id) + '.jpg';
}

function available(path) {
  if (!path) return false;
  try {
    wx.getFileSystemManager().accessSync(path);
    return true;
  } catch (_) {
    return false;
  }
}

function cachedCover(movie) {
  const file = fileFor(movie);
  if (available(file)) return file;
  if (available(temporary.get(file))) return temporary.get(file);
  const source = movie.cover || '';
  if (/^\/(?!\/)/.test(source) || (file && source.startsWith(wx.env.USER_DATA_PATH + '/') && available(source))) return source;
  return '';
}

function removeFile(file) {
  if (!file) return;
  try { wx.getFileSystemManager().unlinkSync(file); } catch (_) {}
}

function discardUnusedCovers(previous, current) {
  const keep = new Set(current.map(fileFor));
  for (const movie of previous) {
    const file = fileFor(movie);
    if (!file || keep.has(file)) continue;
    pending.delete(file);
    temporary.delete(file);
    removeFile(file);
  }
}

function imageInfo(src) {
  return new Promise((resolve, reject) => wx.getImageInfo({ src, success: resolve, fail: reject }));
}

async function imagePath(source) {
  const cached = imageCache.getLocalPath(source);
  if (available(cached)) return cached;
  let src = source;
  if (source.startsWith('cloud://')) {
    try {
      src = (await wx.cloud.downloadFile({ fileID: source })).tempFilePath;
    } catch (_) {
      const { fileList } = await wx.cloud.getTempFileURL({ fileList: [source] });
      src = fileList[0].tempFileURL;
    }
  }
  const info = await imageInfo(src);
  if (!info.width || !info.height || !info.path) throw new Error('电影封面不可用');
  return info.path;
}

async function lookup(ids) {
  const covers = {};
  if (!ids.length) return { covers, complete: true };
  let complete = true;
  // 本机影单至多 20 项，仅读公开电影库的 ID 和云封面引用。
  async function read(name, key = 'doubanId', field = 'cover', prefix = '') {
    const missing = ids.filter(id => !covers[id] && (!prefix.startsWith('oscar') || id.length >= 5));
    if (!missing.length) return;
    try {
      const db = wx.cloud.database();
      const values = missing.map(id => prefix + id);
      for (let offset = 0; ; offset += 20) {
        const { data } = await db.collection(name).where({ [key]: db.command.in(values) })
          .field({ [key]: true, [field]: true }).skip(offset).limit(20).get();
        for (const row of data) {
          const id = String(row[key]).slice(prefix.length);
          const url = row[field];
          if (!covers[id] && missing.includes(id) && typeof url === 'string' && url.startsWith('cloud://')) {
            covers[id] = url.split('?')[0];
          }
        }
        if (data.length < 20 || missing.every(id => covers[id])) break;
      }
    } catch (_) {
      complete = false;
    }
  }
  await read('searched_movies', '_id', 'poster', 'movie_search_');
  await Promise.all([read('movies'), read('generic_theme_movies'), read('movie_facts', '_id')]);
  await Promise.all([
    read('boxoffice_movies'), read('oscar_movies', '_id', 'cover', 'oscar_'),
    read('oscar_anime_movies', '_id', 'cover', 'oscar_anime_')
  ]);
  return { covers, complete };
}

async function prepareOne(job, catalog) {
  const { movie, file, id } = job;
  const existing = job.cached || job.cloud || catalog.covers[id];
  let src = existing || movie.cover || movie.poster || movie.coverUrl || movie.originalCover || movie.bangumiCover;
  if (src && src.startsWith('//')) src = 'https:' + src;
  let path;
  // 已有云文件即使下载失败也不重新抓取。仅在片库明确未命中时才允许补详情。
  const doubanLink = id && /\.doubanio\.com\//i.test(src);
  if (src && (!doubanLink || job.cached)) {
    try { path = await imagePath(src); } catch (_) {}
  }
  if (!path && !existing && id && catalog.complete && pending.get(file) === job) {
    const { result } = await wx.cloud.callFunction({
      name: 'fetchMovieFullInfo', data: { doubanId: id, skipUserQuery: true }
    });
    src = result && result.success && result.movie && result.movie.poster;
    if (src) path = await imagePath(src);
  }
  if (!path || pending.get(file) !== job) return '';
  try {
    // 其它页面已经持久化的文件只借用，不复制或删除。
    if (path.startsWith(wx.env.USER_DATA_PATH + '/') && path !== file) {
      temporary.set(file, path);
      return path;
    }
    const fs = wx.getFileSystemManager();
    if (fs.saveFileSync && !job.cached && src.startsWith('cloud://')) {
      try { fs.saveFileSync(path, file); }
      catch (_) { fs.copyFileSync(path, file); }
    } else {
      fs.copyFileSync(path, file);
    }
    imageCache.cacheLocalPath(src, file);
    return file;
  } catch (_) {
    // 存储空间不足时本次会话仍可用已解码的临时文件。
    temporary.set(file, path);
    return path;
  }
}

async function prepareAnnualCovers(movies) {
  const jobs = [];
  const waits = [];
  for (const movie of movies) {
    const file = fileFor(movie);
    if (!file || cachedCover(movie)) continue;
    if (!pending.has(file)) {
      const id = /^\d{1,20}$/.test(movie.doubanId) ? String(movie.doubanId) : '';
      const cloud = [movie.cover, movie.annualCoverSource, movie.poster, movie.coverUrl, movie.originalCover, movie.bangumiCover]
        .find(url => typeof url === 'string' && url.startsWith('cloud://'));
      const ref = cloud && cloud.split('?')[0];
      const source = ref || movie.cover;
      const cached = source && available(imageCache.getLocalPath(source)) ? source : '';
      const job = { id, movie, file, cloud: ref, cached };
      job.ready = new Promise(resolve => { job.done = resolve; });
      pending.set(file, job);
      jobs.push(job);
    }
    waits.push(pending.get(file).ready);
  }
  const ids = jobs.filter(job => job.id && !job.cloud && !job.cached).map(job => job.id);
  const catalog = await lookup(ids);
  await mapLimit(jobs, CONCURRENCY, async job => {
    let path = '';
    try {
      if (pending.get(job.file) === job) path = await prepareOne(job, catalog);
    } catch (_) {
      // 单张失败不阻止其余电影入选，支持在预览页显式重试。
    } finally {
      if (pending.get(job.file) === job) pending.delete(job.file);
      job.done(path);
    }
  });
  return Promise.all(waits);
}

async function readyCover(movie) {
  const file = fileFor(movie);
  const job = pending.get(file);
  if (job) return job.ready;
  return cachedCover(movie);
}

module.exports = { cachedCover, readyCover, prepareAnnualCovers, discardUnusedCovers };
