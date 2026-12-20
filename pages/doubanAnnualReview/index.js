const {
  YEAR,
  SOURCES,
  vocabOfSource,
  buildDoubanAnnualReview,
  dailyDaysToAnnualRecords,
  buildWereadAnnualReview
} = require('../../utils/doubanAnnualReview');
const annualEntry = require('../../utils/annualEntry');
const { shareLine } = require('./issue');
const { resolveAnnualCovers } = require('./coverRequests');
const { mapLimit } = require('../../utils/posterCovers');
const { track, trackShare } = require('../../utils/track');

const THEME = 'douban_annual_2026';
const PATH = '/pages/doubanAnnualReview/index';
const PAGE_GAP_MS = 800;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function savedLabel(value) {
  return Number.isFinite(value) && value > 0 ? new Date(value + 28800000).toISOString().slice(0, 10) : '';
}

function normalizeSource(source) {
  return SOURCES.some(s => s.id === source) ? source : 'douban_movie';
}

async function call(action, data = {}) {
  let res;
  try {
    res = await wx.cloud.callFunction({ name: 'importDoubanMarks', data: { ...data, action } });
  } catch (error) {
    throw new Error('网络异常，请重试');
  }
  const result = res && res.result;
  if (result && result.success) return result;
  const error = new Error((result && result.error) || '暂时无法加载，请重试');
  error.code = result && result.code;
  throw error;
}

const REPORT_CACHE_SCHEMA = 1;
const WALL_PAGE_SIZE = 100;
const WALL_MAX_COLS = 10;
const WALL_MAX_ROWS = 50;
const WALL_MAX_ITEMS = WALL_MAX_COLS * WALL_MAX_ROWS; // 500

function computeWallCols(total) {
  if (total > 250) return 10;
  if (total > 120) return 8;
  if (total > 50) return 6;
  return 5;
}

function reportCacheKey(source) {
  return `annual_review_cache_${YEAR}_${source}`;
}

function getMemReportMap() {
  const app = typeof getApp === 'function' ? getApp() : null;
  if (!app) return null;
  app.globalData = app.globalData || {};
  app.globalData.annualReportCache = app.globalData.annualReportCache || Object.create(null);
  return app.globalData.annualReportCache;
}

function readReportCache(source) {
  const mem = getMemReportMap();
  if (mem && mem[source] && mem[source].review) return mem[source];
  if (typeof wx === 'undefined' || typeof wx.getStorageSync !== 'function') return null;
  try {
    const raw = wx.getStorageSync(reportCacheKey(source));
    if (!raw || raw.schema !== REPORT_CACHE_SCHEMA || raw.source !== source) return null;
    let review = null;
    if (source === 'weread' && raw.weread) {
      review = buildWereadAnnualReview(raw.weread, { includePersona: false });
    } else if (Array.isArray(raw.records) && raw.records.length) {
      review = buildDoubanAnnualReview(raw.records, { source, includePersona: false });
    }
    if (!review || !review.summary || !review.summary.hasData) return null;
    const entry = {
      version: raw.version || '',
      savedAt: raw.savedAt || 0,
      needsDoubanCovers: !!raw.needsDoubanCovers,
      signature: raw.signature || '',
      review
    };
    if (mem) mem[source] = entry;
    return entry;
  } catch (_) {
    return null;
  }
}

function writeReportCache(source, { version = '', savedAt = 0, needsDoubanCovers = false, signature = '', records = null, weread = null, review = null }) {
  const mem = getMemReportMap();
  if (mem && review) {
    mem[source] = { version, savedAt, needsDoubanCovers, signature, review };
  }
  if (typeof wx === 'undefined' || typeof wx.setStorageSync !== 'function') return;
  try {
    const payload = { schema: REPORT_CACHE_SCHEMA, source, version, savedAt, needsDoubanCovers, signature };
    if (source === 'weread' && weread) payload.weread = weread;
    else if (Array.isArray(records)) payload.records = records;
    else return;
    wx.setStorageSync(reportCacheKey(source), payload);
  } catch (_) {}
}

function clearReportCache(source) {
  const mem = getMemReportMap();
  if (mem) delete mem[source];
  if (typeof wx !== 'undefined' && typeof wx.removeStorageSync === 'function') {
    try { wx.removeStorageSync(reportCacheKey(source)); } catch (_) {}
  }
}

Page({
  data: {
    year: YEAR,
    sources: SOURCES,
    source: 'douban_movie',
    vocab: vocabOfSource('douban_movie'),
    screen: 'loading',
    idText: '',
    wereadKey: '',
    error: '',
    pending: false,
    hasReport: false,
    scanned: 0,
    total: 0,
    progress: 0,
    summary: null,
    dataOnly: false,
    studioKeys: [],
    details: null,
    hero: [],
    wall: [],
    wallCols: 5,
    wallTotal: 0,
    wallRemaining: 0,
    wallCapped: false,
    selectedMonth: 0,
    monthCount: 0,
    monthLeadTitle: '',
    savedAt: '',
  },

  onLoad(options) {
    this._fromShare = !!options && options.from === 'share';
    const source = normalizeSource(options && options.source);
    const dataOnly = !!options && options.view === 'data';
    this.setData({ source, vocab: vocabOfSource(source), dataOnly });
    if (dataOnly) {
      wx.setNavigationBarTitle({ title: '我的年度数据' });
      // 使用主页面的同一份数据，不重复校验版本或下载记录。
      const cached = readReportCache(source);
      if (cached) {
        this._reviewVersion = cached.version;
        this.applyReview(cached.review, cached);
        return;
      }
    }
    return this.loadReport();
  },

  onShow() {
    if (this._opened && !this._loading && !this.data.dataOnly && !this.studioSaving() &&
        (this.data.source === 'daily_movie' || this.data.source === 'daily_read')) {
      this.loadReport();
    }
  },

  onUnload() {
    this._destroyed = true;
  },

  studioSaving() {
    const studio = this._studio;
    return studio && studio.data.saving;
  },

  onSwitchSource(e) {
    const next = normalizeSource(e.currentTarget.dataset.source);
    if (next === this.data.source || this._importing || this.studioSaving()) return;
    this._studio = null;
    this._review = null;
    this.setData({
      screen: 'loading',
      source: next,
      vocab: vocabOfSource(next),
      error: '',
      pending: false,
      hasReport: false,
      studioKeys: []
    });
    if (this._loading) this._pendingSource = next;
    else this.loadReport();
  },

  async loadReport({ force = false } = {}) {
    if (this._loading) return;
    this._loading = true;
    const source = this.data.source;
    const srcMeta = SOURCES.find(s => s.id === source) || SOURCES[0];
    const cached = force ? null : readReportCache(source);

    if (cached) {
      this._reviewVersion = cached.version || '';
      this.setData({ hasReport: true, error: '', vocab: vocabOfSource(source) });
      if (this._review !== cached.review || this.data.screen !== 'report') this.applyReview(cached.review, cached);
    } else {
      this.setData({ screen: 'loading', error: '', vocab: vocabOfSource(source) });
    }

    try {
      if (!this._opened) {
        this._opened = true;
        track('theme_open', { theme: THEME });
        track('douban_import', { step: 'annual_open', result: this._fromShare ? 'share' : 'direct', count: 0 });
        wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
      }

      if (srcMeta.mode === 'daily') {
        await this.loadDailySource(source, srcMeta.mediaType, cached);
        return;
      }
      if (srcMeta.mode === 'weread') {
        await this.loadWereadSource(cached);
        return;
      }

      // Douban Movie or Douban Book
      const mediaType = srcMeta.mediaType;
      const statusPayload = mediaType === 'book' ? { mediaType: 'book' } : {};
      const info = await call('annualStatus', statusPayload);
      if (this._destroyed || this.data.source !== source) return;
      this.setData({ pending: info.pending, hasReport: !!(info.report && info.report.pages) });
      if (!info.report || !info.report.pages) {
        clearReportCache(source);
        const noun = mediaType === 'book' ? '读过' : '看过';
        this.setData({
          screen: 'input',
          error: info.report ? `没有读到 2026 年的公开「${noun}」记录，请核对豆瓣主页。` : ''
        });
        return;
      }
      if (cached && cached.version && cached.version === info.report.version) {
        return;
      }
      const batches = new Array(info.report.pages);
      await mapLimit(Array.from({ length: info.report.pages }, (_, i) => i), 3, async index => {
        const page = await call('annualRecords', { ...statusPayload, version: info.report.version, index });
        batches[index] = page.records.map(record => ({ ...record, sourcePage: index }));
      }, () => this._destroyed || this.data.source !== source);
      if (this._destroyed || this.data.source !== source) return;
      const allRecords = batches.flat();
      this._reviewVersion = info.report.version;
      const review = buildDoubanAnnualReview(allRecords, { source, includePersona: false });
      writeReportCache(source, {
        version: info.report.version,
        savedAt: info.report.savedAt,
        needsDoubanCovers: true,
        records: allRecords,
        review
      });
      this.applyReview(review, { savedAt: info.report.savedAt, needsDoubanCovers: true });
    } catch (error) {
      if (!this._destroyed && this.data.source === source) {
        if (error.code === 'NOT_OPEN') {
          clearReportCache(source);
          this.setData({ screen: 'closed', error: error.message });
        } else if (!cached) {
          this.setData({ screen: 'error', error: error.message });
        }
      }
    } finally {
      this._loading = false;
      if (this._pendingSource && !this._destroyed) {
        this._pendingSource = '';
        this.loadReport();
      }
    }
  },

  async loadDailySource(source, mediaType, cached = null) {
    const theme = mediaType === 'book' ? 'read' : 'movie';
    const res = await wx.cloud.callFunction({ name: 'syncDailyLog', data: { action: 'getAll', theme } });
    if (this._destroyed || this.data.source !== source) return;
    const days = (res && res.result && res.result.days) || [];
    const records = dailyDaysToAnnualRecords(days, mediaType);
    if (!records.length) {
      clearReportCache(source);
      this.setData({ screen: 'empty_daily', error: '' });
      return;
    }
    const sig = `${records.length}:${records.map(r => `${r.doubanId}|${r.date}|${r.title}|${r.userRating || 0}|${r.poster || ''}`).join(';')}`;
    if (cached && cached.signature === sig) return;
    const review = buildDoubanAnnualReview(records, { source, includePersona: false });
    const now = Date.now();
    this._reviewVersion = sig;
    writeReportCache(source, {
      version: sig,
      signature: sig,
      savedAt: now,
      needsDoubanCovers: false,
      records,
      review
    });
    this.applyReview(review, { savedAt: now, needsDoubanCovers: false });
  },

  async loadWereadSource(cached = null) {
    const info = await call('wereadStatus');
    if (this._destroyed || this.data.source !== 'weread') return;
    this.setData({ hasReport: !!(info && info.weread) });
    if (!info || !info.weread) {
      clearReportCache('weread');
      this.setData({ screen: 'weread_input', error: '' });
      return;
    }
    const savedAt = info.weread.savedAt || 0;
    if (cached && savedAt && cached.savedAt === savedAt) return;
    const review = buildWereadAnnualReview(info.weread, { includePersona: false });
    if (!review.summary.hasData) {
      clearReportCache('weread');
      this.setData({ screen: 'weread_input', error: '2026 年暂未读到微信读书记录。' });
      return;
    }
    const stamp = savedAt || Date.now();
    this._reviewVersion = String(stamp);
    writeReportCache('weread', {
      version: String(stamp),
      savedAt: stamp,
      needsDoubanCovers: false,
      weread: info.weread,
      review
    });
    this.applyReview(review, { savedAt: stamp, needsDoubanCovers: false });
  },

  applyReview(review, { savedAt = 0, needsDoubanCovers = false } = {}) {
    this._review = review;
    this._needsDoubanCovers = needsDoubanCovers;
    const { summary, details, vocab } = review;
    if (!summary.hasData) {
      this.setData({ screen: 'input', error: '没有可用于回顾的 2026 年记录。' });
      return;
    }
    // 只记真正展示过的报告，切到输入页或空页面不会覆盖上次选择。
    try {
      const app = typeof getApp === 'function' && getApp();
      const owner = app && app.globalData && app.globalData.openid;
      if (owner) wx.setStorageSync(annualEntry.lastKey(owner), this.data.source);
    } catch (_) {}
    if (!this.data.dataOnly) {
      this._studio = null;
      // 每次更换数据都重建组件，旧画布和正在下载的图片不会写到新海报上。
      const key = (this._studioKey || 0) + 1;
      this._studioKey = key;
      this.setData({ screen: 'report', studioKeys: [key] });
      return;
    }
    this._wallLimit = WALL_PAGE_SIZE;
    const { hero, gallery, picks, momentMovies, editorialQuote, keywords, ...reportDetails } = details;
    const busiest = summary.busiestMonth || 1;
    const busiestInfo = (reportDetails.monthlyHighlights && reportDetails.monthlyHighlights[busiest - 1]) || {};
    this.setData({
      screen: 'report',
      vocab: vocab || this.data.vocab,
      summary,
      details: reportDetails,
      savedAt: savedLabel(savedAt),
      selectedMonth: busiest,
      monthCount: summary.busiestMonthCount,
      monthLeadTitle: busiestInfo.leadTitle || ''
    });
    this.showGallery(hero, momentMovies || [], review.movies || []);
    this._galleryReady = needsDoubanCovers
      ? this.loadGallery(review, hero, gallery || hero, momentMovies || [])
      : Promise.resolve();
  },

  onIdInput(e) { this.setData({ idText: e.detail.value, error: '' }); },
  onWereadKeyInput(e) { this.setData({ wereadKey: e.detail.value, error: '' }); },

  onGoDailyAdd() {
    const isBook = this.data.source === 'daily_read';
    wx.navigateTo({ url: isBook ? '/pages/daily/read/add' : '/pages/daily/movie/add' });
  },

  onUpdateSource() {
    if (this.studioSaving() || this._importing || this._loading) return;
    if (this.data.source.startsWith('daily_')) return this.onRefreshDaily();
    this._studio = null;
    const screen = this.data.source === 'weread' ? 'weread_input' : 'input';
    this.setData({ screen, error: '' });
    wx.pageScrollTo({ scrollTop: 0, duration: 0 });
  },

  async onRefreshDaily() {
    clearReportCache(this.data.source);
    await this.loadReport({ force: true });
    if (!this._destroyed && this.data.screen === 'report') {
      wx.showToast({ title: '已更新为最新记录', icon: 'success' });
    }
  },

  showGallery(hero, momentMovies = [], allMovies = null) {
    const validCover = url => (url && (url.startsWith('cloud://') || url.startsWith('https://')) ? url : '');
    const tile = movie => ({
      key: movie.key,
      title: movie.title,
      year: movie.year,
      rating: movie.rating,
      roleLabel: movie.roleLabel || '',
      poster: this._needsDoubanCovers
        ? ((movie.poster || '').startsWith('cloud://') ? movie.poster : '')
        : validCover(movie.poster)
    });
    const coverByKey = new Map();
    for (const movie of [...hero, ...momentMovies]) {
      const url = this._needsDoubanCovers
        ? ((movie && movie.poster || '').startsWith('cloud://') ? movie.poster : '')
        : validCover(movie && movie.poster);
      if (movie && movie.key && url) coverByKey.set(movie.key, url);
    }
    const wallSource = Array.isArray(allMovies) ? allMovies : (this._review && this._review.movies) || [];
    const maxDisplayable = Math.min(wallSource.length, WALL_MAX_ITEMS);
    const limit = Math.min(this._wallLimit || WALL_PAGE_SIZE, maxDisplayable);
    const visibleWall = wallSource.slice(0, limit);
    const patch = {
      hero: hero.map(tile),
      wall: visibleWall.map(tile),
      wallCols: computeWallCols(maxDisplayable),
      wallTotal: wallSource.length,
      wallRemaining: Math.max(0, maxDisplayable - limit),
      wallCapped: wallSource.length > WALL_MAX_ITEMS
    };
    if (this.data.details && Array.isArray(this.data.details.moments)) {
      patch['details.moments'] = this.data.details.moments.map(item => ({
        ...item,
        poster: coverByKey.get(item.movieKey) || item.poster || ''
      }));
    }
    this.setData(patch);
  },

  async loadGallery(review, hero, gallery, momentMovies = []) {
    const priority = Array.from(new Set([...hero, ...gallery, ...momentMovies]));
    await this.resolveRecordCovers(priority);
    if (this._destroyed || this._review !== review || this.data.screen !== 'report') return;
    this.showGallery(hero, momentMovies, review.movies || []);
    // Only lazily fill covers for the currently visible wall slice (default first 100)
    const prioritySet = new Set(priority);
    const limit = Math.min(this._wallLimit || WALL_PAGE_SIZE, WALL_MAX_ITEMS);
    const rest = (review.movies || []).slice(0, limit).filter(m => !prioritySet.has(m));
    if (rest.length) {
      await this.resolveRecordCovers(rest);
      if (!this._destroyed && this._review === review && this.data.screen === 'report') {
        this.showGallery(hero, momentMovies, review.movies || []);
      }
    }
  },

  async onExpandWall() {
    if (!this._review || this._expandingWall) return;
    const all = this._review.movies || [];
    const maxDisplayable = Math.min(all.length, WALL_MAX_ITEMS);
    const prevLimit = this._wallLimit || WALL_PAGE_SIZE;
    if (prevLimit >= maxDisplayable) return;
    const nextLimit = Math.min(prevLimit + WALL_PAGE_SIZE, maxDisplayable);
    this._wallLimit = nextLimit;
    const { hero = [], momentMovies = [] } = (this._review && this._review.details) || {};
    this.showGallery(hero, momentMovies, all);
    if (!this._needsDoubanCovers) return;
    this._expandingWall = true;
    try {
      const slice = all.slice(prevLimit, nextLimit);
      await this.resolveRecordCovers(slice);
      if (!this._destroyed && this.data.screen === 'report') {
        this.showGallery(hero, momentMovies, all);
      }
    } finally {
      this._expandingWall = false;
    }
  },

  onStudioReady(e) {
    if (this.data.screen !== 'report' || Number(e.currentTarget.dataset.key) !== this._studioKey) return;
    const studio = this.selectComponent('#studio');
    if (!studio || studio === this._studio) return;
    this._studio = studio;
    return studio.start({
      route: this.route,
      review: this._review,
      source: this.data.source,
      reviewVersion: this._reviewVersion,
      needsDoubanCovers: this._needsDoubanCovers
    });
  },

  onViewData() {
    wx.navigateTo({ url: PATH + '?source=' + this.data.source + '&view=data' });
  },

  onBackToPoster() {
    wx.navigateBack();
  },

  onJump(e) {
    const { target } = e.currentTarget.dataset;
    wx.pageScrollTo({ selector: '#' + target, offsetTop: -56, duration: 260 });
  },

  onMonthTap(e) {
    const month = Number(e.currentTarget.dataset.month);
    const bar = this.data.summary.monthlyMovieBars[month - 1];
    const hi = (this.data.details && this.data.details.monthlyHighlights && this.data.details.monthlyHighlights[month - 1]) || {};
    if (bar) {
      this.setData({ selectedMonth: month, monthCount: bar.count, monthLeadTitle: hi.leadTitle || '' });
    }
  },

  async onSyncWeread() {
    const apiKey = this.data.wereadKey.trim();
    if (this._importing || !apiKey) return;
    this._importing = true;
    this.setData({ screen: 'importing', scanned: 0, total: 0, progress: 0, error: '' });
    try {
      const res = await call('wereadSync', { apiKey });
      if (this._destroyed) return;
      this.setData({ wereadKey: '' });
      const review = buildWereadAnnualReview(res.weread, { includePersona: false });
      if (!review.summary.hasData) {
        this.setData({ screen: 'weread_input', error: '2026 年暂未读到微信读书记录。' });
        return;
      }
      const stamp = (res.weread && res.weread.savedAt) || Date.now();
      this._reviewVersion = String(stamp);
      writeReportCache('weread', {
        version: String(stamp),
        savedAt: stamp,
        needsDoubanCovers: false,
        weread: res.weread,
        review
      });
      this.applyReview(review, { savedAt: stamp, needsDoubanCovers: false });
    } catch (error) {
      if (!this._destroyed) {
        this.setData({ screen: error.code === 'NOT_OPEN' ? 'closed' : 'weread_input', error: error.message });
      }
    } finally {
      this._importing = false;
    }
  },

  async onImport() {
    const uid = this.data.idText.trim();
    if (this._importing || !uid) return;
    this._importing = true;
    const isBook = this.data.source === 'douban_book';
    const mediaPayload = isBook ? { mediaType: 'book' } : {};
    track('douban_import', { step: 'annual_start', result: '', count: 0 });
    this.setData({ screen: 'importing', scanned: 0, total: 0, progress: 0, error: '' });
    try {
      let result = await call('annualStart', { ...mediaPayload, uid });
      const version = result.version;
      if (this._destroyed) return;
      this.setData({ pending: true });
      while (!this._destroyed) {
        const { scanned, total, nextStart } = result;
        this.setData({ scanned, total, progress: total > 0 ? Math.min(99, Math.round(scanned * 100 / total)) : 0 });
        result = await call('annualPage', { ...mediaPayload, uid, version, start: nextStart });
        if (this._destroyed) return;
        if (result.finished) {
          this.setData({ idText: '', progress: 100, pending: false });
          if (result.empty) {
            track('douban_import', { step: 'annual_done', result: 'empty', count: 0 });
            const noun = isBook ? '读过' : '看过';
            this.setData({ screen: 'input', error: `没有读到 2026 年的公开「${noun}」记录，请核对豆瓣主页。` });
            return;
          }
          clearReportCache(this.data.source);
          await this.loadReport({ force: true });
          if (!this._destroyed && this.data.screen === 'report') {
            track('douban_import', { step: 'annual_done', result: 'ok', count: this._review.summary.movieCount });
          }
          return;
        }
        await wait(PAGE_GAP_MS);
      }
    } catch (error) {
      track('douban_import', { step: 'annual_done', result: 'fail', count: 0 });
      if (!this._destroyed) this.setData({ screen: error.code === 'NOT_OPEN' ? 'closed' : 'input', error: error.message });
    } finally {
      this._importing = false;
    }
  },

  resolveRecordCovers(movies) {
    return resolveAnnualCovers(this, movies, call);
  },

  shareContent() {
    const active = this.data.screen === 'report';
    const state = active && this._studio && this._studio.data;
    const title = shareLine(active && this._review, state || {});
    return state && state.posterPath && !state.drawing ? { title, imageUrl: this._studio.shareImage() } : { title };
  },

  onShareAppMessage() {
    trackShare(THEME, 'appmsg', this.route);
    const suffix = this.data.source === 'douban_movie' ? '?from=share' : `?from=share&source=${this.data.source}`;
    return { ...this.shareContent(), path: PATH + suffix };
  },

  onShareTimeline() {
    trackShare(THEME, 'timeline', this.route);
    const q = this.data.source === 'douban_movie' ? 'from=share' : `from=share&source=${this.data.source}`;
    return { ...this.shareContent(), query: q };
  }
});
