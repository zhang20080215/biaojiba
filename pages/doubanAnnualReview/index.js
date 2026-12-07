const {
  YEAR,
  SOURCES,
  vocabOfSource,
  buildDoubanAnnualReview,
  dailyDaysToAnnualRecords,
  buildWereadAnnualReview
} = require('../../utils/doubanAnnualReview');
const { computeOverviewSize, drawAnnualOverview } = require('../../utils/doubanAnnualPoster');
const MoviePosterDrawer = require('../../utils/moviePosterDrawer');
const posterIndex = require('../../utils/poster/index');
const posterModel = require('../../utils/poster/model');
const { ensureFonts } = require('../../utils/poster/fonts');
const CanvasHelper = require('../../utils/canvasHelper');
const { ensureCoverNodes, mapLimit } = require('../../utils/posterCovers');
const rewardedSaveGate = require('../../utils/rewardedSaveGate');
const { track, trackShare } = require('../../utils/track');

const RecordMoviePosterDrawer = MoviePosterDrawer.withVocab({ dayLabel: '标记日' });
const RecordBookPosterDrawer = MoviePosterDrawer.withVocab({
  icon: 'lamp',
  unit: '本',
  verb: '阅读',
  dayLabel: '阅读日',
  emptyNoun: '阅读',
  untitled: '未命名书籍',
  titleCol: '书名'
});
const receiptLayout = posterIndex.get('statement');
const RANGE_STYLES = posterIndex.options('range');
const CLASSIC_LAYOUTS = [
  { id: 'whole', name: '整体' },
  { id: 'month', name: '按月份' },
  { id: 'rating', name: '按评分' }
];
const MAX_RECORDS_MOVIES = 300;
const THEME = 'douban_annual_2026';
const PATH = '/pages/doubanAnnualReview/index';
const PAGE_GAP_MS = 800;
const COVER_BATCH_SIZE = 8;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function savedLabel(value) {
  return Number.isFinite(value) && value > 0 ? new Date(value + 28800000).toISOString().slice(0, 10) : '';
}

function normalizePosterMode(mode) {
  if (mode === 'overview' || !mode) return 'editorial';
  if (mode === 'darkroom' || mode === 'records') return mode;
  return 'editorial';
}

function normalizeSource(source) {
  return SOURCES.some(s => s.id === source) ? source : 'douban_movie';
}

function toRangeEntries(movies) {
  return (movies || []).slice(0, MAX_RECORDS_MOVIES).map((m, idx) => {
    const parsed = Date.parse(m.markedAt || '');
    const ts = (Number.isFinite(parsed) ? parsed : (idx + 1) * 1000) + idx;
    return { ...m, ts, rangeKey: `${m.date}-${ts}` };
  });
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
      review = buildWereadAnnualReview(raw.weread);
    } else if (Array.isArray(raw.records) && raw.records.length) {
      review = buildDoubanAnnualReview(raw.records, { source });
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
    persona: null,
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
    poster: 'editorial',
    showQr: true,
    rangeStyles: RANGE_STYLES,
    rangeStyle: 'tickets',
    classicLayouts: CLASSIC_LAYOUTS,
    posterLayout: 'whole',
    receiptPalettes: receiptLayout ? receiptLayout.PALETTE_LIST : [],
    receiptPalette: receiptLayout ? receiptLayout.DEFAULT_PALETTE : 'cloud',
    receiptInk: false,
    posterPath: '',
    drawing: false,
    posterError: '',
    saving: false,
    needRewardedAd: false,
  },

  onLoad(options) {
    this._fromShare = !!options && options.from === 'share';
    const source = normalizeSource(options && options.source);
    if (source !== this.data.source) {
      this.setData({ source, vocab: vocabOfSource(source) });
    }
    this.loadReport();
  },

  onShow() {
    if (this._opened && !this._loading && (this.data.source === 'daily_movie' || this.data.source === 'daily_read')) {
      this.loadReport();
    }
  },

  onUnload() {
    this._destroyed = true;
    this.disconnectPosterObserver();
  },

  disconnectPosterObserver() {
    if (this._posterObserver) {
      try { this._posterObserver.disconnect(); } catch (_) {}
      this._posterObserver = null;
    }
  },

  observePosterSection() {
    this.disconnectPosterObserver();
    if (typeof wx === 'undefined' || typeof wx.createIntersectionObserver !== 'function') return;
    const observer = wx.createIntersectionObserver(this);
    this._posterObserver = observer;
    observer.relativeToViewport({ bottom: 180 }).observe('#share', res => {
      if (this._destroyed || !res || res.intersectionRatio <= 0) return;
      this.disconnectPosterObserver();
      if (!this.data.posterPath && !this.data.drawing && !this.data.posterError) {
        this.renderPoster(this.data.poster);
      }
    });
  },

  onSwitchSource(e) {
    const next = normalizeSource(e.currentTarget.dataset.source);
    if (next === this.data.source || this._importing || this.data.drawing || this.data.saving) return;
    this.disconnectPosterObserver();
    this._review = null;
    this._posterFiles = new Map();
    this.setData({
      source: next,
      vocab: vocabOfSource(next),
      error: '',
      pending: false,
      hasReport: false,
      poster: 'editorial',
      posterPath: '',
      posterError: ''
    });
    this.loadReport();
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
      this.applyReview(cached.review, { savedAt: cached.savedAt, needsDoubanCovers: cached.needsDoubanCovers });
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
      const review = buildDoubanAnnualReview(allRecords, { source });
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
    const sig = `${records.length}:${records.map(r => `${r.key}|${r.title}|${r.userRating || 0}|${r.poster || ''}`).join(';')}`;
    if (cached && cached.signature === sig) return;
    const review = buildDoubanAnnualReview(records, { source });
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
    const review = buildWereadAnnualReview(info.weread);
    if (!review.summary.hasData) {
      clearReportCache('weread');
      this.setData({ screen: 'weread_input', error: '2026 年暂未读到微信读书记录。' });
      return;
    }
    const stamp = savedAt || Date.now();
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
    const { summary, persona, details, vocab } = review;
    if (!summary.hasData) {
      this.setData({ screen: 'input', error: '没有可用于回顾的 2026 年记录。' });
      return;
    }
    this._posterFiles = new Map();
    this._wallLimit = WALL_PAGE_SIZE;
    const { hero, gallery, picks, momentMovies, ...reportDetails } = details;
    const busiest = summary.busiestMonth || 1;
    const busiestInfo = (reportDetails.monthlyHighlights && reportDetails.monthlyHighlights[busiest - 1]) || {};
    this.setData({
      screen: 'report',
      vocab: vocab || this.data.vocab,
      summary,
      persona,
      details: reportDetails,
      savedAt: savedLabel(savedAt),
      selectedMonth: busiest,
      monthCount: summary.busiestMonthCount,
      monthLeadTitle: busiestInfo.leadTitle || '',
      poster: 'editorial',
      posterPath: '',
      posterError: ''
    });
    this.showGallery(hero, momentMovies || [], review.movies || []);
    this._galleryReady = needsDoubanCovers
      ? this.loadGallery(review, hero, gallery || hero, momentMovies || [])
      : Promise.resolve();
    rewardedSaveGate.refreshHint(this);
  },

  onIdInput(e) { this.setData({ idText: e.detail.value, error: '' }); },
  onWereadKeyInput(e) { this.setData({ wereadKey: e.detail.value, error: '' }); },

  onGoDailyAdd() {
    const isBook = this.data.source === 'daily_read';
    wx.navigateTo({ url: isBook ? '/pages/daily/read/add' : '/pages/daily/movie/add' });
  },

  onEditInput() {
    if (!this.data.drawing && !this.data.saving) {
      this.disconnectPosterObserver();
      const targetScreen = this.data.source === 'weread' ? 'weread_input' : 'input';
      this.setData({ screen: targetScreen, error: '' });
      wx.pageScrollTo({ scrollTop: 0, duration: 0 });
    }
  },

  async onRefreshDaily() {
    if (this._loading || this.data.drawing || this.data.saving) return;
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

  onOpenPosterStudio(e) {
    if (!this._review) return;
    const poster = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.poster) || 'editorial';
    const app = typeof getApp === 'function' ? getApp() : null;
    if (app) {
      app.globalData = app.globalData || {};
      app.globalData.annualPosterPayload = {
        review: this._review,
        source: this.data.source,
        reviewVersion: this._reviewVersion || '',
        needsDoubanCovers: !!this._needsDoubanCovers
      };
    }
    wx.navigateTo({ url: `/pages/doubanAnnualReview/poster?poster=${encodeURIComponent(poster)}` });
  },

  onJump(e) {
    const { target, poster } = e.currentTarget.dataset;
    if (target === 'share') {
      this.onOpenPosterStudio(e);
      return;
    }
    wx.pageScrollTo({ selector: '#' + target, offsetTop: -56, duration: 260 });
    if (poster) this.renderPoster(poster);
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
    this.setData({ screen: 'importing', scanned: 0, total: 0, error: '' });
    try {
      const res = await call('wereadSync', { apiKey });
      if (this._destroyed) return;
      this.setData({ wereadKey: '' });
      const review = buildWereadAnnualReview(res.weread);
      if (!review.summary.hasData) {
        this.setData({ screen: 'weread_input', error: '2026 年暂未读到微信读书记录。' });
        return;
      }
      const stamp = (res.weread && res.weread.savedAt) || Date.now();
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
            track('douban_import', { step: 'annual_done', result: 'ok', count: this.data.summary.movieCount });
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

  onPosterTab(e) { this.renderPoster(e.currentTarget.dataset.poster); },

  onPickRangeStyle(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || id === this.data.rangeStyle || this.data.drawing || this.data.saving) return;
    this.setData({ rangeStyle: id });
    this.renderPoster('records');
  },

  onPickClassicLayout(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || id === this.data.posterLayout || this.data.drawing || this.data.saving) return;
    this.setData({ posterLayout: id });
    this.renderPoster('records');
  },

  onPickPalette(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || id === this.data.receiptPalette || this.data.drawing || this.data.saving) return;
    this.setData({ receiptPalette: id });
    this.renderPoster('records');
  },

  onToggleInk() {
    if (this.data.drawing || this.data.saving) return;
    this.setData({ receiptInk: !this.data.receiptInk });
    this.renderPoster('records');
  },

  onToggleQr() {
    if (this.data.drawing || this.data.saving) return;
    this.setData({ showQr: !this.data.showQr });
    this.renderPoster(this.data.poster);
  },

  onPreviewPoster() {
    if (!this.data.posterPath) return;
    wx.previewImage({ current: this.data.posterPath, urls: [this.data.posterPath] });
  },

  onRetryPoster() { this.renderPoster(this.data.poster); },

  async loadQrImage(canvas) {
    if (!this.data.showQr) return null;
    if (canvas && typeof canvas.createImage === 'function') {
      try {
        return await new Promise((resolve, reject) => {
          const img = canvas.createImage();
          img.onload = () => resolve(img);
          img.onerror = () => reject(new Error('QR load failed'));
          img.src = '/images/mini-qr.jpg';
        });
      } catch (_) {
        return null;
      }
    }
    try {
      const ctx = canvas.getContext('2d');
      const helper = new CanvasHelper(canvas, ctx, { width: canvas.width, height: canvas.height });
      return await helper.loadImage('/images/mini-qr.jpg', 1);
    } catch (_) {
      return null;
    }
  },

  posterCacheKey(mode) {
    if (mode === 'records') {
      const { rangeStyle, posterLayout, receiptPalette, receiptInk } = this.data;
      return `${this.data.source}:records:${rangeStyle}:${rangeStyle === 'classic' ? posterLayout : '-'}:${receiptPalette}:${rangeStyle === 'statement' && receiptInk ? 'ink' : 'std'}`;
    }
    return `${this.data.source}:${mode}:${this.data.showQr ? 'qr' : 'bar'}`;
  },

  async renderPoster(poster) {
    if (!this._review || this.data.drawing || this.data.saving || this._destroyed) return;
    const mode = normalizePosterMode(poster);
    const key = this.posterCacheKey(mode);
    const cached = this._posterFiles.get(key);
    this.setData({ poster: mode, posterPath: cached || '', posterError: '' });
    if (cached) return;
    this.setData({ drawing: true });
    try {
      const canvas = await this.getCanvas();
      if (this._destroyed) return;
      let cacheable = true;
      if (mode === 'editorial' || mode === 'darkroom') {
        const size = computeOverviewSize(this._review, mode);
        canvas.width = size.width;
        canvas.height = size.height;
        await this._galleryReady;
        const featured = (this._review.details.hero && this._review.details.hero.length)
          ? this._review.details.hero
          : this._review.details.gallery;
        const [covers, qrImage] = await Promise.all([
          this.loadCanvasCovers(canvas, featured),
          this.loadQrImage(canvas)
        ]);
        if (this._destroyed) return;
        drawAnnualOverview(canvas.getContext('2d'), this._review, covers, mode, { qrImage });
        cacheable = featured.every(movie => !movie.poster || covers[movie.key]);
      } else {
        cacheable = await this.drawFullRecords(canvas);
      }
      if (this._destroyed) return;
      const image = await wx.canvasToTempFilePath({ canvas, fileType: 'jpg', quality: 0.92 });
      if (this._destroyed) return;
      if (cacheable) this._posterFiles.set(key, image.tempFilePath);
      this.setData({ posterPath: image.tempFilePath });
    } catch (error) {
      if (!this._destroyed) this.setData({ posterError: '海报生成失败，点击重试' });
    } finally {
      if (!this._destroyed) this.setData({ drawing: false });
    }
  },

  getCanvas() {
    return new Promise((resolve, reject) => {
      wx.createSelectorQuery().in(this).select('#review-poster').fields({ node: true }).exec(rows => {
        const canvas = rows && rows[0] && rows[0].node;
        if (canvas) resolve(canvas);
        else reject(new Error('Canvas unavailable'));
      });
    });
  },

  async resolveRecordCovers(movies) {
    if (!this._needsDoubanCovers) return;
    const version = this._reviewVersion;
    const isBook = this.data.source === 'douban_book';
    const mediaPayload = isBook ? { mediaType: 'book' } : {};
    const byPage = new Map();
    for (const movie of movies) {
      if ((movie.poster || '').startsWith('cloud://') || movie.sourcePage == null) continue;
      if (!byPage.has(movie.sourcePage)) byPage.set(movie.sourcePage, []);
      byPage.get(movie.sourcePage).push(movie);
    }
    const batches = [];
    for (const [index, records] of byPage) {
      for (let start = 0; start < records.length; start += COVER_BATCH_SIZE) {
        batches.push({ index, records: records.slice(start, start + COVER_BATCH_SIZE) });
      }
    }
    await mapLimit(batches, 2, async ({ index, records }) => {
      try {
        const { covers } = await call('annualCovers', {
          ...mediaPayload, version, index, ids: records.map(record => record.doubanId)
        });
        for (const record of records) {
          if (covers[record.doubanId]) record.poster = covers[record.doubanId];
        }
      } catch (_) {}
    }, () => this._destroyed);
  },

  async loadCanvasCovers(canvas, movies) {
    const ctx = canvas.getContext('2d');
    const helper = new CanvasHelper(canvas, ctx, { width: canvas.width, height: canvas.height });
    const covers = Object.create(null);
    await ensureCoverNodes({
      movies, nodes: covers,
      getTempFileURL: fileList => wx.cloud.getTempFileURL({ fileList }),
      load: url => helper.loadImage(url, 1),
      isCancelled: () => this._destroyed
    });
    return covers;
  },

  async drawFullRecords(canvas) {
    const allMovies = (this._review.movies || []).slice(0, MAX_RECORDS_MOVIES);
    const { rangeStyle, posterLayout, receiptPalette, receiptInk, vocab } = this.data;
    const isBook = vocab && vocab.mediaType === 'book';
    await this._galleryReady;

    let fontsReady = false;
    try { fontsReady = await ensureFonts(); } catch (_) {}
    if (this._destroyed) return false;

    if (rangeStyle !== 'classic') {
      const entries = toRangeEntries(allMovies);
      const model = posterModel.fromDailyRange(entries, {
        mode: 'year',
        year: YEAR,
        vocab: isBook ? posterModel.VOCAB.book : posterModel.VOCAB.movie,
        customTitle: vocab.listPosterTitle
      });
      const layoutMod = posterIndex.get(rangeStyle);
      const neededFilms = layoutMod.coverFilms ? Array.from(new Set(layoutMod.coverFilms(model))) : [];
      const entryByRangeKey = new Map(entries.map(e => [e.rangeKey, e]));
      const neededMovies = neededFilms.map(f => entryByRangeKey.get(f.key)).filter(Boolean);
      if (neededMovies.length) {
        await this.resolveRecordCovers(neededMovies);
        if (this._destroyed) return false;
      }
      const coverInputs = neededMovies.map(m => ({ ...m, key: m.rangeKey }));
      const covers = coverInputs.length ? await this.loadCanvasCovers(canvas, coverInputs) : Object.create(null);
      if (this._destroyed) return false;
      const size = layoutMod.measure(model);
      canvas.width = size.width;
      canvas.height = size.height;
      layoutMod.draw(canvas.getContext('2d'), model, covers, {
        s: 1,
        fontsReady,
        palette: receiptPalette,
        inked: rangeStyle === 'statement' && receiptInk
      });
      return coverInputs.every(m => !m.poster || covers[m.key]);
    }

    await this.resolveRecordCovers(allMovies);
    if (this._destroyed) return false;
    const classicMovies = allMovies.map(m => {
      const p = String(m.date || '').split('-');
      const dateLabel = p.length >= 3 ? `${Number(p[1])}月${Number(p[2])}日` : '';
      return { ...m, dateLabel };
    });
    const Drawer = isBook ? RecordBookPosterDrawer : RecordMoviePosterDrawer;
    const size = posterLayout === 'whole'
      ? Drawer.computeSize(Math.max(1, classicMovies.length))
      : Drawer.computeLayoutSize(posterLayout, classicMovies);
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    const covers = await this.loadCanvasCovers(canvas, classicMovies);
    if (this._destroyed) return false;
    new Drawer(canvas, ctx, size.width, size.height).draw({
      movies: classicMovies,
      customTitle: vocab.listPosterTitle,
      periodLead: `${YEAR}年度`,
      fontsReady
    }, covers, receiptPalette, posterLayout);
    return classicMovies.every(movie => !movie.poster || covers[movie.key]);
  },

  async onSavePoster() {
    if (!this.data.posterPath || this.data.saving) return;
    this.setData({ saving: true });
    try {
      const granted = await rewardedSaveGate.ensureGrant(this);
      if (!granted || this._destroyed) return;
      await wx.saveImageToPhotosAlbum({ filePath: this.data.posterPath });
      if (!this._destroyed) wx.showToast({ title: '已保存到相册', icon: 'success' });
    } catch (error) {
      if (this._destroyed) return;
      if (/auth deny|authorize/i.test(error.errMsg || '')) {
        wx.showModal({
          title: '需要相册权限',
          content: '请允许保存海报到相册。',
          confirmText: '去设置',
          success: result => { if (result.confirm) wx.openSetting(); }
        });
      } else {
        wx.showToast({ title: '保存失败，请重试', icon: 'none' });
      }
    } finally {
      if (!this._destroyed) this.setData({ saving: false });
    }
  },

  shareTitle() {
    const count = this._review && this._review.summary.movieCount;
    const title = this._review && this._review.persona && this._review.persona.title;
    const v = this.data.vocab || vocabOfSource('douban_movie');
    if (count && title) return `2026 我是「${title}」，在${v.sourceName}${v.mediaType === 'book' ? '读过' : '看过'} ${count} ${v.itemNoun}`;
    if (count) return `2026 年我在${v.sourceName}记录了 ${count} ${v.itemNoun}，来看看我的年度特刊`;
    return '生成你的 2026 年度观影与阅读特刊';
  },

  onShareAppMessage() {
    trackShare(THEME, 'appmsg', this.route);
    const suffix = this.data.source === 'douban_movie' ? '?from=share' : `?from=share&source=${this.data.source}`;
    return { title: this.shareTitle(), path: PATH + suffix };
  },

  onShareTimeline() {
    trackShare(THEME, 'timeline', this.route);
    const q = this.data.source === 'douban_movie' ? 'from=share' : `from=share&source=${this.data.source}`;
    return { title: this.shareTitle(), query: q };
  }
});
