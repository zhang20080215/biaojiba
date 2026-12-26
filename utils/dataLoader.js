// utils/dataLoader.js - 数据加载工具（含本地缓存优化）

const themeRegistry = require('./themeRegistry.js');
const { trackThemeOpen } = require('./track.js');
const { isLocalAnnualList, callLocalAnnualList } = require('./localAnnualList.js');

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 小时缓存有效期
const MARKS_SESSION_TTL_MS = 10 * 60 * 1000; // 跨榜单共享用户标记会话缓存（10 分钟；任意标记写入时立即失效）
const _marksSessionCache = new Map(); // `${openid}:${bucket}` -> { ts, marks }

function marksBucketForTheme(theme, queryOptions) {
  if (GENERIC_PROVINCE_THEMES.has(theme) || GENERIC_CITY_THEMES.has(theme) || GENERIC_SCENIC_THEMES.has(theme) || GENERIC_MUSEUM_THEMES.has(theme)) {
    return 'travel';
  }
  if (theme === 'tgaGoty' || theme === 'ignTop100') return 'game';
  if (GENERIC_BOOK_THEMES.has(theme) || theme === 'douban_books' || theme === 'weread' || theme === 'weread_books') {
    return 'book';
  }
  if (queryOptions && queryOptions.catalogType === 'book') return 'book';
  const reg = (themeRegistry && typeof themeRegistry.find === 'function') ? themeRegistry.find(theme) : null;
  if (reg && reg.type === 'book') return 'book';
  return 'movie';
}

function readMarksSession(openid, bucket) {
  if (!openid) return null;
  const entry = _marksSessionCache.get(`${openid}:${bucket}`);
  if (!entry) return null;
  if (Date.now() - entry.ts > MARKS_SESSION_TTL_MS) {
    _marksSessionCache.delete(`${openid}:${bucket}`);
    return null;
  }
  return entry.marks;
}

function writeMarksSession(openid, bucket, marks) {
  if (!openid || !Array.isArray(marks)) return;
  _marksSessionCache.set(`${openid}:${bucket}`, { ts: Date.now(), marks });
}

function invalidateMarksCache(openid) {
  if (!openid) {
    _marksSessionCache.clear();
    return;
  }
  for (const key of Array.from(_marksSessionCache.keys())) {
    if (key.startsWith(`${openid}:`)) _marksSessionCache.delete(key);
  }
}

// ─────────────────────────────────────────────
// 缓存工具
// ─────────────────────────────────────────────

function getCacheKey(theme) {
  return `cache_movies_${theme}`;
}

function readMovieCache(theme) {
  try {
    const raw = wx.getStorageSync(getCacheKey(theme));
    if (!raw || !raw.ts || !raw.data) return null;
    if (Date.now() - raw.ts > CACHE_TTL_MS) return null; // 过期
    return { data: raw.data, version: raw.version != null ? raw.version : null };
  } catch (e) {
    return null;
  }
}

function writeMovieCache(theme, movies, version) {
  try {
    wx.setStorageSync(getCacheKey(theme), {
      ts: Date.now(),
      version: version != null ? version : null,
      data: movies
    });
  } catch (e) {
    console.warn('写入电影缓存失败:', e);
  }
}

function invalidateMovieCache(theme) {
  try {
    wx.removeStorageSync(getCacheKey(theme));
  } catch (e) { }
}

// ─────────────────────────────────────────────
// 主题 → 云函数名解析
// ─────────────────────────────────────────────

// 走 enrichThemeMovies 灌入共享集合 generic_theme_movies 的新主题，注册到这里即可，
// 读取改走 getThemeMovies；未注册的主题维持走 getMoviesData（老主题代码路径不受影响）。
const GENERIC_THEMES = new Set(['oscarCinematography', 'rtHorror', 'rtWar', 'rtAnimation', 'palmeDor', 'oscarScreenplay', 'letterboxd500', 'oscarForeign', 'rtAction', 'oscarDirector', 'oscarVFX', 'oscarActor', 'oscarActress', 'doubanTvCn', 'doubanTvForeign', 'doubanTvAnime', 'bangumi250', 'arthouse', 'sightsound']);

// 走 enrichThemeBooks 灌入共享集合 generic_theme_books 的新读书主题，注册到这里即可，
// 读取改走 getThemeBooks；douban_books/weread 两个老主题不在此列，维持走 getMoviesData。
const GENERIC_BOOK_THEMES = new Set(['maodun', 'newbery']);

// 旅游主题（专属集合 scenic_5a），读取走 getScenicSpots；标记复用 Marks（去过=watched、想去=wish）。
const GENERIC_SCENIC_THEMES = new Set(['scenic5a']);

// 博物馆主题（专属集合 museum_grade1），读取走 getMuseums；标记复用 Marks（参观过=watched、想去=wish）。
const GENERIC_MUSEUM_THEMES = new Set(['museum']);

// 全国旅游省份（专属集合 travel_provinces），读取走 getProvinces；标记复用 Marks（去过=watched、想去=wish）。
const GENERIC_PROVINCE_THEMES = new Set(['province']);

// 全国旅游城市（专属集合 travel_cities），读取走 getCities；标记复用 Marks（去过=watched、想去=wish）。
const GENERIC_CITY_THEMES = new Set(['city']);

// 用户自建影单/书单（集合 custom_lists），读取走 customList（缺省 action=get），queryOptions 带 listId。
// listVersion = `listId:rev`，清单一改缓存就失效。
const CUSTOM_LIST_THEMES = new Set(['customMovie', 'customBook']);

function cloudFnForTheme(theme, queryOptions) {
  if (GENERIC_PROVINCE_THEMES.has(theme)) return 'getProvinces';
  if (GENERIC_CITY_THEMES.has(theme)) return 'getCities';
  if (CUSTOM_LIST_THEMES.has(theme)) return 'customList';
  if (GENERIC_MUSEUM_THEMES.has(theme)) return 'getMuseums';
  if (GENERIC_SCENIC_THEMES.has(theme)) return 'getScenicSpots';
  if (GENERIC_BOOK_THEMES.has(theme)) return 'getThemeBooks';
  if (GENERIC_THEMES.has(theme)) return 'getThemeMovies';
  // 未硬编码的主题：可能是走云端注册表新增的通用主题（不用发版）。
  // 读本地注册表缓存判定类型；命中不了（缓存未写/纯深链首开）才落到 getMoviesData。
  const reg = (themeRegistry && typeof themeRegistry.find === 'function') ? themeRegistry.find(theme) : null;
  if (reg) return reg.type === 'book' ? 'getThemeBooks' : 'getThemeMovies';
  // 通用页上的非硬编码主题，注册表拉不到时也不能落到 getMoviesData：
  // 它不认识的主题一律读 movies 集合，用户会看到豆瓣 TOP250，标记也写到豆瓣电影上。
  if (queryOptions && queryOptions.catalogType) return queryOptions.catalogType === 'book' ? 'getThemeBooks' : 'getThemeMovies';
  return 'getMoviesData';
}

// ─────────────────────────────────────────────
// 核心：调用聚合云函数，优先命中本地缓存
// ─────────────────────────────────────────────

/**
 * 加载电影数据（优先缓存，过期或强制刷新时才调云函数）
 * @param {string} theme - 'douban' | 'imdb'
 * @param {string|null} openid
 * @param {boolean} forceRefresh - 是否强制忽略缓存
 * @param {object} queryOptions - 走 getThemeMovies 的通用主题可传 { orderByField, orderDirection }
 * @param {object} opts - { silent: true } 不打「进入主题」埋点（每日选片从榜单里取片用，不是用户打开了这个榜单）
 */
async function loadMoviesData(theme, openid, forceRefresh = false, queryOptions = {}, opts = {}) {
  if (!opts.silent) trackThemeOpen(theme); // 埋点：进入主题（含刷新会略多计，作热度/漏斗基数够用）
  if (theme === 'customMovie' && isLocalAnnualList(queryOptions.listId)) {
    const result = await callLocalAnnualList('get', { listId: queryOptions.listId });
    return { movies: result.movies, marks: result.marks, meta: result.list };
  }
  // 自建清单同一个 theme 下有很多份，缓存按 listId 分开存
  const cacheTheme = cacheKeyTheme(theme, queryOptions);
  const cached = forceRefresh ? null : readMovieCache(cacheTheme);
  const isCustom = CUSTOM_LIST_THEMES.has(theme);
  const marksBucket = marksBucketForTheme(theme, queryOptions);

  let meta = null;
  let movies;
  let marks = [];
  let useFull = !cached;

  if (cached) {
    // 命中榜单条目 24h 缓存：先查本榜单专属标记缓存，再查跨榜单全量共享缓存（单榜投影结果不污染跨榜桶，修复 P1-01）
    movies = cached.data;
    const themeBucket = `theme:${cacheTheme}`;
    const sessionMarks = (!isCustom && openid)
      ? (readMarksSession(openid, themeBucket) || readMarksSession(openid, marksBucket))
      : null;
    if (sessionMarks) {
      marks = sessionMarks;
    } else {
      try {
        const markRes = await wx.cloud.callFunction({
          name: cloudFnForTheme(theme, queryOptions),
          data: { theme, openid, marksOnly: true, ...queryOptions }
        });
        const result = markRes && markRes.result;
        // 自建清单即使命中条目缓存，也需从云端确认可见性和格式。
        if (isCustom) {
          meta = result && result.success ? result.list || null : null;
          if (!meta) useFull = true;
        }
        if (result && result.success !== false) {
          if (result.marks) {
            marks = result.marks;
            if (!isCustom && openid) {
              const targetBucket = result.marksScope === 'theme' ? themeBucket : marksBucket;
              writeMarksSession(openid, targetBucket, marks);
            }
          }
          const serverVersion = result.listVersion != null ? result.listVersion : null;
          if (serverVersion != null && cached.version !== serverVersion) {
            // 后端榜单已更新，丢弃缓存走全量
            useFull = true;
            marks = [];
          }
        }
      } catch (e) {
        if (isCustom) useFull = true;
        console.warn('刷新标记失败，使用空标记:', e);
      }
    }
  }

  if (useFull) {
    const res = await wx.cloud.callFunction({
      name: cloudFnForTheme(theme, queryOptions),
      data: { theme, openid, ...queryOptions }
    });
    if (!res.result || !res.result.success) {
      throw new Error(res.result ? res.result.error : '云函数调用失败');
    }
    movies = res.result.movies;
    marks = res.result.marks || [];
    meta = res.result.list || null;
    writeMovieCache(cacheTheme, movies, res.result.listVersion);
    if (!isCustom && openid) {
      const targetBucket = res.result.marksScope === 'theme' ? `theme:${cacheTheme}` : marksBucket;
      writeMarksSession(openid, targetBucket, marks);
    }
  }

  return { movies, marks, meta };
}

/**
 * 通用榜单列表/海报页传给 loadMoviesData 的查询参数：按 rank 排序（方向见 cfg.orderDirection），
 * 自建清单（customMovie / customBook）另带 listId。
 */
function queryOptions(cfg, listId) {
  const opts = { orderByField: 'rank', orderDirection: (cfg && cfg.orderDirection) || 'asc' };
  if (listId) opts.listId = listId;
  if (cfg && cfg.catalogType) opts.catalogType = cfg.catalogType;
  return opts;
}

/**
 * 自建清单列表页 onShow 用：编辑页改过这份清单（pages/customList/common.markDirty）就返回 true 并清掉标记。
 */
function consumeCustomListDirty(listId) {
  const app = getApp();
  const dirty = app && app.globalData && app.globalData.customListDirty;
  if (!listId || !dirty || !dirty[listId]) return false;
  delete dirty[listId];
  return true;
}

function cacheKeyTheme(theme, queryOptions) {
  return queryOptions && queryOptions.listId ? `${theme}_${queryOptions.listId}` : theme;
}

/**
 * 只取某个榜单的条目（不取标记、不打进入主题埋点）—— 自建清单「从榜单添加」用。
 * 命中 24h 缓存直接返回，否则调该主题的读取云函数并回写缓存（与榜单页共用同一份缓存）。
 */
async function loadThemeItems(theme, queryOptions = {}) {
  const cached = readMovieCache(theme);
  if (cached && cached.data && cached.data.length) return cached.data;
  const res = await wx.cloud.callFunction({
    name: cloudFnForTheme(theme, queryOptions),
    data: { theme, ...queryOptions }
  });
  if (!res.result || !res.result.success) {
    throw new Error(res.result ? res.result.error : '云函数调用失败');
  }
  const movies = res.result.movies || [];
  writeMovieCache(theme, movies, res.result.listVersion);
  return movies;
}

// ─────────────────────────────────────────────
// 标记处理（纯本地计算，保留原有逻辑）
// ─────────────────────────────────────────────

function processMarks(marks, movies) {
  const _markObjectMap = {};
  const markDoubanMap = {};
  const markTitleMap = {};
  const normalizedMap = {};
  const stats = { watched: 0, wish: 0, unwatched: 0 };
  const watchedMovies = [];
  const markDateMap = {};
  const markStatusMap = {};
  const markRecordIdMap = {};
  const watchedIds = [];
  const wishIds = [];

  const getCleanId = (idStr) => {
    if (!idStr) return '';
    return String(idStr).replace(/_\d{4}$/, '').replace(/_+$/, '');
  };

  marks.forEach(item => {
    const mid = String(item.movieId);
    if (!_markObjectMap[mid] || new Date(item.marked_at) > new Date(_markObjectMap[mid].marked_at)) {
      _markObjectMap[mid] = item;
    }
    if (item.doubanId) {
      const gid = String(item.doubanId).trim();
      if (gid && (!markDoubanMap[gid] || new Date(item.marked_at) > new Date(markDoubanMap[gid].marked_at))) {
        markDoubanMap[gid] = item;
      }
    }
    const cleanId = getCleanId(mid);
    if (cleanId && (!normalizedMap[cleanId] || new Date(item.marked_at) > new Date(normalizedMap[cleanId].marked_at))) {
      normalizedMap[cleanId] = item;
    }
    if (item.movieTitle) {
      const title = String(item.movieTitle);
      if (!markTitleMap[title] || new Date(item.marked_at) > new Date(markTitleMap[title].marked_at)) {
        markTitleMap[title] = item;
      }
    }
  });

  movies.forEach(movie => {
    const cleanMovieId = getCleanId(movie._id);
    const gid = movie.doubanId ? String(movie.doubanId).trim() : '';
    let mark = (gid && markDoubanMap[gid]) || _markObjectMap[movie._id] || normalizedMap[cleanMovieId] || markTitleMap[movie.title];

    if (mark) {
      if (mark._id) {
        markRecordIdMap[movie._id] = mark._id;
      }
      if (mark.status === 'watched' || mark.status === 'wish') {
        markStatusMap[movie._id] = mark.status;
      }
      if (mark.marked_at && (mark.status === 'watched' || mark.status === 'wish')) {
        let dateValue = mark.marked_at;
        if (typeof dateValue === 'object') {
          dateValue = dateValue.toISOString ? dateValue.toISOString() : new Date(dateValue).toISOString();
        } else if (typeof dateValue !== 'string') {
          dateValue = new Date(dateValue).toISOString();
        }
        try {
          const dateObj = new Date(dateValue);
          markDateMap[movie._id] = `${dateObj.getMonth() + 1}/${dateObj.getDate()}`;
        } catch (e) {
          markDateMap[movie._id] = '';
        }
      }
      if (mark.status === 'watched') {
        stats.watched++;
        watchedIds.push(movie._id);
        watchedMovies.push(movie);
      } else if (mark.status === 'wish') {
        stats.wish++;
        wishIds.push(movie._id);
      } else {
        stats.unwatched++;
      }
    } else {
      stats.unwatched++;
    }
  });

  return { markStatusMap, markDateMap, markRecordIdMap, watchedIds, wishIds, stats, watchedMovies };
}

// ─────────────────────────────────────────────
// 豆瓣读书 TOP250 标记处理（独立于电影线，字段为 bookId / read / wish）
// ─────────────────────────────────────────────

function processBookMarks(marks, books) {
  const _markObjectMap = {};
  const stats = { read: 0, wish: 0, unread: 0 };
  const readBooks = [];
  const markDateMap = {};
  const markStatusMap = {};
  const markRecordIdMap = {};
  const readIds = [];
  const wishIds = [];

  marks.forEach(item => {
    const bid = String(item.bookId);
    if (!_markObjectMap[bid] || new Date(item.marked_at) > new Date(_markObjectMap[bid].marked_at)) {
      _markObjectMap[bid] = item;
    }
  });

  books.forEach(book => {
    const mark = _markObjectMap[book._id];

    if (mark) {
      if (mark._id) markRecordIdMap[book._id] = mark._id;
      if (mark.status === 'read' || mark.status === 'wish') {
        markStatusMap[book._id] = mark.status;
      }
      if (mark.marked_at && (mark.status === 'read' || mark.status === 'wish')) {
        let dateValue = mark.marked_at;
        if (typeof dateValue === 'object') {
          dateValue = dateValue.toISOString ? dateValue.toISOString() : new Date(dateValue).toISOString();
        } else if (typeof dateValue !== 'string') {
          dateValue = new Date(dateValue).toISOString();
        }
        try {
          const d = new Date(dateValue);
          markDateMap[book._id] = `${d.getMonth() + 1}/${d.getDate()}`;
        } catch (e) {
          markDateMap[book._id] = '';
        }
      }
      if (mark.status === 'read') {
        stats.read++;
        readIds.push(book._id);
        readBooks.push(book);
      } else if (mark.status === 'wish') {
        stats.wish++;
        wishIds.push(book._id);
      } else {
        stats.unread++;
      }
    } else {
      stats.unread++;
    }
  });

  return { markStatusMap, markDateMap, markRecordIdMap, readIds, wishIds, stats, readBooks };
}

// ─────────────────────────────────────────────
// 保留旧版接口（兼容 share 页等未改动的页面）
// ─────────────────────────────────────────────

const MAX_LIMIT = 20;

async function loadCollection(db, collectionName, options = {}) {
  try {
    const { where = {}, orderBy, limit } = options;
    const countRes = await db.collection(collectionName).where(where).count();
    const total = countRes.total;
    if (total === 0) return [];
    const batchLimit = limit || MAX_LIMIT;
    const batchTimes = Math.ceil(total / batchLimit);
    const tasks = [];
    for (let i = 0; i < batchTimes; i++) {
      let query = db.collection(collectionName).where(where);
      if (orderBy) query = query.orderBy(orderBy.field, orderBy.order || 'asc');
      tasks.push(query.skip(i * batchLimit).limit(batchLimit).get());
    }
    const results = await Promise.all(tasks);
    let allData = [];
    results.forEach(res => { allData = allData.concat(res.data); });
    return allData;
  } catch (err) {
    console.error(`加载集合 ${collectionName} 失败:`, err);
    throw err;
  }
}

async function loadMarks(db, openid) {
  return await loadCollection(db, 'Marks', { where: { openid } });
}

module.exports = {
  // 新接口（优化后）
  loadMoviesData,
  loadThemeItems,
  queryOptions,
  consumeCustomListDirty,
  invalidateMovieCache,
  invalidateMarksCache,
  processMarks,
  processBookMarks,
  // 旧接口（保留兼容）
  loadCollection,
  loadMarks,
};
