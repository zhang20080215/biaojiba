const { YEAR, vocabOfSource } = require('../../utils/doubanAnnualReview');
const { THEMES, OVERVIEW_PALETTES, OVERVIEW_CARDS, SPLIT_CARD_IDS, isSplitCard, getCardMovies, MAX_WALL_POSTERS, computeOverviewSize, drawAnnualOverview } = require('../../utils/doubanAnnualPoster');
const MoviePosterDrawer = require('../../utils/moviePosterDrawer');
const posterIndex = require('../../utils/poster/index');
const posterModel = require('../../utils/poster/model');
const { ensureFonts } = require('../../utils/poster/fonts');
const CanvasHelper = require('../../utils/canvasHelper');
const { ensureCoverNodes, mapLimit } = require('../../utils/posterCovers');
const rewardedSaveGate = require('../../utils/rewardedSaveGate');
const adConfig = require('../../utils/adConfig');
const { trackShare } = require('../../utils/track');

const FREE_OVERVIEW_PALETTES = new Set(['editorial', 'darkroom']);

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
const MAX_OVERVIEW_MOVIES = MAX_WALL_POSTERS || 512;
const RECORD_PAGE_SIZE = 100;
const CLASSIC_PAGE_SIZE = 200;
const COVER_BATCH_SIZE = 8;
const DISPLAY_STORAGE_KEY = 'annualRecordsDisplay';
const THEME = 'douban_annual_2026';
const SHARE_PATH = '/pages/doubanAnnualReview/index';

function chunkList(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function monthOfMovie(m) {
  const s = String((m && m.date) || '');
  const mm = Number(s.slice(5, 7));
  return mm >= 1 && mm <= 12 ? mm : 0;
}

function buildRecordPages(allMovies, rangeStyle, posterLayout, unit = '部') {
  const list = Array.isArray(allMovies) ? allMovies : [];
  if (!list.length) return [{ movies: [], label: `0 ${unit}`, shortLabel: '' }];
  const pageLimit = rangeStyle === 'classic' ? CLASSIC_PAGE_SIZE : RECORD_PAGE_SIZE;

  if (rangeStyle === 'classic' && posterLayout === 'month') {
    const byMonth = new Map();
    for (const m of list) {
      const mm = monthOfMovie(m);
      if (!byMonth.has(mm)) byMonth.set(mm, []);
      byMonth.get(mm).push(m);
    }
    const orderedMonths = Array.from(byMonth.keys()).sort((a, b) => (a || 99) - (b || 99));
    const pages = [];
    let cur = [];
    let curMonths = [];
    const flush = () => {
      if (!cur.length) return;
      const validM = curMonths.filter(Boolean);
      const rangeStr = validM.length > 1
        ? `${validM[0]}–${validM[validM.length - 1]}月`
        : validM.length === 1 ? `${validM[0]}月` : '其他';
      pages.push({ movies: cur, label: `${rangeStr}（${cur.length}${unit}）`, shortLabel: rangeStr });
      cur = [];
      curMonths = [];
    };
    for (const mm of orderedMonths) {
      const bucket = byMonth.get(mm);
      if (bucket.length > pageLimit) {
        flush();
        const parts = chunkList(bucket, pageLimit);
        parts.forEach((p, idx) => {
          const mLabel = mm ? `${mm}月` : '其他';
          pages.push({
            movies: p,
            label: `${mLabel} ${idx + 1}/${parts.length}（${p.length}${unit}）`,
            shortLabel: `${mLabel}(${idx + 1}/${parts.length})`
          });
        });
      } else {
        if (cur.length + bucket.length > pageLimit) flush();
        cur = cur.concat(bucket);
        curMonths.push(mm);
      }
    }
    flush();
    return pages.length ? pages : [{ movies: list, label: `${list.length}${unit}`, shortLabel: '' }];
  }

  if (rangeStyle === 'classic' && posterLayout === 'rating') {
    const starsOrder = [5, 4, 3, 2, 1, 0];
    const buckets = starsOrder.map(star => ({
      star,
      name: star > 0 ? `${star}★` : '未评分',
      movies: list.filter(m => (Number(m.rating) || 0) === star)
    })).filter(b => b.movies.length > 0);
    const pages = [];
    let cur = [];
    let curNames = [];
    const flush = () => {
      if (!cur.length) return;
      const rangeStr = curNames.length > 1 ? `${curNames[0]}–${curNames[curNames.length - 1]}` : curNames[0];
      pages.push({ movies: cur, label: `${rangeStr}（${cur.length}${unit}）`, shortLabel: rangeStr });
      cur = [];
      curNames = [];
    };
    for (const b of buckets) {
      if (b.movies.length > pageLimit) {
        flush();
        const parts = chunkList(b.movies, pageLimit);
        parts.forEach((p, idx) => {
          pages.push({
            movies: p,
            label: `${b.name} ${idx + 1}/${parts.length}（${p.length}${unit}）`,
            shortLabel: `${b.name}(${idx + 1}/${parts.length})`
          });
        });
      } else {
        if (cur.length + b.movies.length > pageLimit) flush();
        cur = cur.concat(b.movies);
        curNames.push(b.name);
      }
    }
    flush();
    return pages.length ? pages : [{ movies: list, label: `${list.length}${unit}`, shortLabel: '' }];
  }

  // tickets / statement: <= 100 per page; classic-whole: <= 200 per page
  const chunks = chunkList(list, pageLimit);
  return chunks.map((chunk, idx) => {
    const start = idx * pageLimit + 1;
    const end = start + chunk.length - 1;
    return {
      movies: chunk,
      label: `第 ${start}–${end} ${unit}`,
      shortLabel: `${idx + 1}/${chunks.length}`
    };
  });
}

function normalizePosterMode(mode, fallbackOverview = 'editorial') {
  if (mode === 'records') return 'records';
  if (mode && THEMES[mode]) return mode;
  return THEMES[fallbackOverview] ? fallbackOverview : 'editorial';
}

function toRangeEntries(movies) {
  return (movies || []).slice(0, RECORD_PAGE_SIZE).map((m, idx) => {
    const parsed = Date.parse(m.markedAt || '');
    const ts = (Number.isFinite(parsed) ? parsed : (idx + 1) * 1000) + idx;
    return { ...m, ts, rangeKey: `${m.date}-${ts}` };
  });
}

async function call(action, data = {}) {
  let res;
  try {
    res = await wx.cloud.callFunction({ name: 'importDoubanMarks', data: { ...data, action } });
  } catch (_) {
    throw new Error('网络异常，请重试');
  }
  const result = res && res.result;
  if (result && result.success) return result;
  throw new Error((result && result.error) || '暂时无法加载，请重试');
}

Page({
  data: {
    source: 'douban_movie',
    vocab: vocabOfSource('douban_movie'),
    poster: 'editorial',
    overviewPalettes: OVERVIEW_PALETTES,
    overviewPalette: 'editorial',
    overviewCards: OVERVIEW_CARDS,
    overviewCard: 'overview',
    showQr: false,
    rangeStyles: RANGE_STYLES,
    rangeStyle: 'tickets',
    classicLayouts: CLASSIC_LAYOUTS,
    posterLayout: 'whole',
    receiptPalettes: receiptLayout ? receiptLayout.PALETTE_LIST : [],
    receiptPalette: receiptLayout ? receiptLayout.DEFAULT_PALETTE : 'cloud',
    receiptInk: false,
    showTitle: true,
    showRating: true,
    hideWatermark: false,
    customTitle: '',
    appliedTitle: '',
    recordPageIndex: 0,
    recordPageCount: 1,
    recordPageLabel: '',
    posterPath: '',
    drawing: false,
    posterError: '',
    saving: false,
    savingAll: false,
    savingAllText: '',
    needRewardedAd: false,
    isVip: false,
    usingProFeature: false,
    proFeatureLabel: ''
  },

  syncVipState() {
    const isVip = typeof adConfig.isAdFree === 'function' ? !!adConfig.isAdFree() : false;
    const isOverview = this.data.poster !== 'records';
    const proPalette = isOverview && !FREE_OVERVIEW_PALETTES.has(this.data.overviewPalette || this.data.poster);
    const hideWatermark = isVip && !!this._preferNoWatermark;
    const watermarkChanged = !isOverview && hideWatermark !== this.data.hideWatermark;
    this.setData({
      isVip,
      hideWatermark,
      usingProFeature: !isVip && proPalette,
      proFeatureLabel: proPalette ? '限定配色' : ''
    });
    if (watermarkChanged && this._review && !this._destroyed) {
      if (this.data.drawing) this._displayDirty = true;
      else this.renderPoster('records');
    }
  },

  onShow() {
    if (this._review) {
      if (typeof adConfig.refreshAdFree === 'function') {
        Promise.resolve(adConfig.refreshAdFree()).then(() => {
          if (!this._destroyed) {
            this.syncVipState();
            rewardedSaveGate.refreshHint(this);
          }
        }).catch(() => {});
      }
      this.syncVipState();
    }
  },

  onOpenVip() {
    wx.navigateTo({ url: '/pages/vip/index?from=annual_poster' });
  },

  onResetFreeStyle() {
    if (this.data.drawing || this.data.saving) return;
    const nextPalette = FREE_OVERVIEW_PALETTES.has(this.data.overviewPalette) ? this.data.overviewPalette : 'editorial';
    this.setData({ overviewPalette: nextPalette });
    this.syncVipState();
    this.renderPoster(nextPalette);
  },

  onLoad(options) {
    const app = typeof getApp === 'function' ? getApp() : null;
    const payload = app && app.globalData && app.globalData.annualPosterPayload;
    if (!payload || !payload.review) {
      this.setData({ posterError: '请先返回年度回顾页加载数据' });
      return;
    }
    this._review = payload.review;
    this._reviewVersion = payload.reviewVersion || '';
    this._needsDoubanCovers = !!payload.needsDoubanCovers;
    const source = payload.source || 'douban_movie';
    const movieCount = (this._review && this._review.movies && this._review.movies.length) || 0;
    const cacheScope = `${source}:${this._reviewVersion}:${movieCount}`;
    if (app) {
      app.globalData = app.globalData || {};
      app.globalData.annualPosterCache = app.globalData.annualPosterCache || Object.create(null);
      if (!app.globalData.annualPosterCache[cacheScope]) {
        app.globalData.annualPosterCache[cacheScope] = new Map();
      }
      this._posterFiles = app.globalData.annualPosterCache[cacheScope];
      app.globalData.annualPosterCoverUrls = app.globalData.annualPosterCoverUrls || new Map();
      this._coverUrlCache = app.globalData.annualPosterCoverUrls;
    } else {
      this._posterFiles = new Map();
      this._coverUrlCache = new Map();
    }
    const initialPoster = normalizePosterMode((options && options.poster) || 'editorial');
    const vocab = (this._review && this._review.vocab) || vocabOfSource(source);
    let display = {};
    try { display = wx.getStorageSync(DISPLAY_STORAGE_KEY) || {}; } catch (_) {}
    this._preferNoWatermark = display.hideWatermark === true;
    const isVip = typeof adConfig.isAdFree === 'function' ? !!adConfig.isAdFree() : false;
    this._onVipChange = () => { if (!this._destroyed) this.syncVipState(); };
    if (typeof adConfig.onAdFreeChange === 'function') adConfig.onAdFreeChange(this._onVipChange);
    this._canvasCoverNodes = Object.create(null);
    this.setData({
      source,
      vocab,
      poster: initialPoster,
      overviewPalette: initialPoster === 'records' ? 'editorial' : initialPoster,
      showTitle: display.showTitle !== false,
      showRating: display.showRating !== false,
      hideWatermark: isVip && this._preferNoWatermark
    });
    this.syncVipState();
    rewardedSaveGate.refreshHint(this);
    wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
    this.renderPoster(initialPoster);
  },

  onUnload() {
    this._destroyed = true;
    if (this._onVipChange && typeof adConfig.offAdFreeChange === 'function') {
      adConfig.offAdFreeChange(this._onVipChange);
    }
  },

  onPosterTab(e) {
    const target = e.currentTarget.dataset.poster;
    this.renderPoster(target === 'overview' ? (this.data.overviewPalette || 'editorial') : target);
  },

  onPickOverviewPalette(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || id === this.data.overviewPalette || this.data.drawing || this.data.saving || this.data.savingAll) return;
    this.setData({ overviewPalette: id });
    this.renderPoster(id);
  },

  onPickOverviewCard(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || id === this.data.overviewCard || this.data.drawing || this.data.saving || this.data.savingAll) return;
    this.setData({ overviewCard: id });
    this.renderPoster(this.data.overviewPalette || 'editorial');
  },

  onPickRangeStyle(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || id === this.data.rangeStyle || this.data.drawing || this.data.saving) return;
    this.setData({ rangeStyle: id, recordPageIndex: 0 });
    this.renderPoster('records');
  },

  onPickClassicLayout(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || id === this.data.posterLayout || this.data.drawing || this.data.saving || this.data.savingAll) return;
    this.setData({ posterLayout: id, recordPageIndex: 0 });
    this.renderPoster('records');
  },

  onDisplayTap(e) {
    const key = e.currentTarget.dataset.key;
    if (this.data.drawing || this.data.saving || this.data.savingAll || !['showTitle', 'showRating', 'hideWatermark'].includes(key)) return;
    if (key === 'showRating' && this.data.rangeStyle === 'classic' && this.data.posterLayout === 'rating') return;
    if (key === 'hideWatermark' && !this.data.isVip) {
      wx.showModal({
        title: 'Pro 会员专享',
        content: '开通 Pro 会员即可去除海报底部水印，并享全站免广告与限定配色。',
        confirmText: '去开通 Pro',
        cancelText: '暂不开通',
        success: res => {
          if (res.confirm) this.onOpenVip();
        }
      });
      return;
    }
    const value = !this.data[key];
    if (key === 'hideWatermark') this._preferNoWatermark = value;
    this.setData({ [key]: value });
    const { showTitle, showRating } = this.data;
    try { wx.setStorageSync(DISPLAY_STORAGE_KEY, { showTitle, showRating, hideWatermark: this._preferNoWatermark }); } catch (_) {}
    this.renderPoster('records');
  },

  effectiveClassicLayout() {
    return this.data.posterLayout;
  },

  _displayOptions() {
    const lockScore = this.data.rangeStyle === 'classic' && this.data.posterLayout === 'rating';
    return {
      hideTitle: !this.data.showTitle,
      hideScore: lockScore ? false : !this.data.showRating,
      hideWatermark: this.data.hideWatermark && this.data.isVip
    };
  },

  onPrevRecordPage() {
    if (this.data.drawing || this.data.saving || this.data.recordPageIndex <= 0) return;
    this.setData({ recordPageIndex: this.data.recordPageIndex - 1 });
    this.renderPoster('records');
  },

  onNextRecordPage() {
    if (this.data.drawing || this.data.saving || this.data.recordPageIndex >= this.data.recordPageCount - 1) return;
    this.setData({ recordPageIndex: this.data.recordPageIndex + 1 });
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

  onCustomTitleInput(e) {
    this.setData({ customTitle: (e && e.detail && e.detail.value) || '' });
  },

  onApplyCustomTitle() {
    if (this.data.drawing || this.data.saving) return;
    const next = String(this.data.customTitle || '').trim().slice(0, 20);
    if (next === this.data.appliedTitle) return;
    this.setData({ customTitle: next, appliedTitle: next });
    this.renderPoster('records');
  },

  onClearCustomTitle() {
    if (this.data.drawing || this.data.saving) return;
    const changed = Boolean(this.data.appliedTitle);
    this.setData({ customTitle: '', appliedTitle: '' });
    if (changed) this.renderPoster('records');
  },

  onToggleQr() {
    if (this.data.drawing || this.data.saving) return;
    this.setData({ showQr: !this.data.showQr });
    this.syncVipState();
    this.renderPoster(this.data.poster);
  },

  onRetryPoster() { this.renderPoster(this.data.poster); },

  posterCacheKey(mode, cardOverride) {
    if (mode === 'records') {
      const { rangeStyle, receiptPalette, receiptInk, appliedTitle, recordPageIndex } = this.data;
      const layout = this.effectiveClassicLayout();
      const display = this._displayOptions();
      return `records:${rangeStyle}:${rangeStyle === 'classic' ? layout : '-'}:${receiptPalette}:${rangeStyle === 'statement' && receiptInk ? 'ink' : 'std'}:${display.hideTitle ? 'nt' : 't'}:${display.hideScore ? 'ns' : 's'}:${display.hideWatermark ? 'nw' : 'w'}:${appliedTitle || ''}:p${recordPageIndex || 0}`;
    }
    const card = cardOverride || this.data.overviewCard || 'overview';
    return `${mode}:${card}:${this.data.showQr ? 'qr' : 'bar'}`;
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
    const covers = this._canvasCoverNodes || (this._canvasCoverNodes = Object.create(null));
    const urlCache = this._coverUrlCache || new Map();
    await ensureCoverNodes({
      movies, nodes: covers,
      getTempFileURL: async fileList => {
        const result = [];
        const missing = [];
        for (const id of fileList) {
          if (urlCache.has(id)) result.push({ fileID: id, tempFileURL: urlCache.get(id) });
          else missing.push(id);
        }
        if (missing.length) {
          const fetched = await wx.cloud.getTempFileURL({ fileList: missing });
          for (const item of (fetched && fetched.fileList) || []) {
            if (item && item.fileID && item.tempFileURL) urlCache.set(item.fileID, item.tempFileURL);
            result.push(item);
          }
        }
        return { fileList: result };
      },
      load: url => helper.loadImage(url, 1),
      isCancelled: () => this._destroyed
    });
    return covers;
  },

  async renderOverviewToFile(canvas, mode, cardId) {
    const key = this.posterCacheKey(mode, cardId);
    const cached = this._posterFiles.get(key);
    if (cached) return cached;
    const size = computeOverviewSize(this._review, mode, cardId);
    canvas.width = size.width;
    canvas.height = size.height;
    const targetMovies = isSplitCard(cardId)
      ? getCardMovies(this._review, cardId)
      : (this._review.movies || []).slice(0, MAX_OVERVIEW_MOVIES);
    await this.resolveRecordCovers(targetMovies);
    if (this._destroyed) return '';
    const [covers, qrImage] = await Promise.all([
      targetMovies.length ? this.loadCanvasCovers(canvas, targetMovies) : Promise.resolve(Object.create(null)),
      this.loadQrImage(canvas)
    ]);
    if (this._destroyed) return '';
    drawAnnualOverview(canvas.getContext('2d'), this._review, covers, mode, { qrImage, card: cardId });
    const cacheable = targetMovies.every(movie => !movie.poster || covers[movie.key]);
    const image = await wx.canvasToTempFilePath({ canvas, fileType: 'jpg', quality: 0.92 });
    if (this._destroyed) return '';
    if (cacheable) this._posterFiles.set(key, image.tempFilePath);
    return image.tempFilePath;
  },

  async renderPoster(poster) {
    if (!this._review || this.data.drawing || this.data.saving || this.data.savingAll || this._destroyed) return;
    const mode = normalizePosterMode(poster, this.data.overviewPalette || 'editorial');
    const patch = { poster: mode, posterError: '' };
    if (mode !== 'records') {
      patch.overviewPalette = mode;
    } else {
      const unit = (this.data.vocab && this.data.vocab.unit) || '部';
      const pages = buildRecordPages(this._review.movies || [], this.data.rangeStyle, this.effectiveClassicLayout(), unit);
      const pageIdx = Math.max(0, Math.min(this.data.recordPageIndex || 0, pages.length - 1));
      patch.recordPageIndex = pageIdx;
      patch.recordPageCount = pages.length;
      patch.recordPageLabel = (pages[pageIdx] && pages[pageIdx].label) || '';
      this.data.recordPageIndex = pageIdx;
    }
    const key = this.posterCacheKey(mode);
    const cached = this._posterFiles.get(key);
    patch.posterPath = cached || '';
    this.setData(patch);
    this.syncVipState();
    if (cached) return;
    this.setData({ drawing: true });
    try {
      const canvas = await this.getCanvas();
      if (this._destroyed) return;
      let filePath = '';
      if (mode !== 'records') {
        filePath = await this.renderOverviewToFile(canvas, mode, this.data.overviewCard || 'overview');
      } else {
        const cacheable = await this.drawFullRecords(canvas);
        if (this._destroyed) return;
        const image = await wx.canvasToTempFilePath({ canvas, fileType: 'jpg', quality: 0.92 });
        if (this._destroyed) return;
        filePath = image.tempFilePath;
        if (cacheable) this._posterFiles.set(key, filePath);
      }
      if (this._destroyed || !filePath) return;
      this.setData({ posterPath: filePath });
    } catch (_) {
      if (!this._destroyed) this.setData({ posterError: '海报生成失败，点击重试' });
    } finally {
      if (!this._destroyed) this.setData({ drawing: false });
      if (!this._destroyed && this._displayDirty) {
        this._displayDirty = false;
        this.renderPoster(this.data.poster);
      }
    }
  },

  async drawFullRecords(canvas) {
    const allMovies = (this._review && this._review.movies) || [];
    const { rangeStyle, receiptPalette, receiptInk, appliedTitle, vocab } = this.data;
    const posterLayout = this.effectiveClassicLayout();
    const displayOptions = this._displayOptions();
    const unit = (vocab && vocab.unit) || '部';
    const pages = buildRecordPages(allMovies, rangeStyle, posterLayout, unit);
    const pageIdx = Math.max(0, Math.min(this.data.recordPageIndex || 0, pages.length - 1));
    const currentPage = pages[pageIdx] || { movies: [], label: '', shortLabel: '' };
    this.setData({
      recordPageIndex: pageIdx,
      recordPageCount: pages.length,
      recordPageLabel: currentPage.label
    });
    const pageMovies = currentPage.movies;
    const baseTitle = appliedTitle || vocab.listPosterTitle;
    const posterTitle = pages.length > 1 && currentPage.shortLabel
      ? `${baseTitle} (${currentPage.shortLabel})`.slice(0, 20)
      : baseTitle;
    const isBook = vocab && vocab.mediaType === 'book';
    let fontsReady = false;
    try { fontsReady = await ensureFonts(); } catch (_) {}
    if (this._destroyed) return false;

    if (rangeStyle !== 'classic') {
      const entries = toRangeEntries(pageMovies);
      const model = posterModel.fromDailyRange(entries, {
        mode: 'year',
        year: YEAR,
        vocab: isBook ? posterModel.VOCAB.book : posterModel.VOCAB.movie,
        ...displayOptions,
        customTitle: posterTitle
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

    await this.resolveRecordCovers(pageMovies);
    if (this._destroyed) return false;
    const classicMovies = pageMovies.map(m => {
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
      customTitle: posterTitle,
      periodLead: `${YEAR}年度`,
      fontsReady,
      ...displayOptions
    }, covers, receiptPalette, posterLayout);
    return classicMovies.every(movie => !movie.poster || covers[movie.key]);
  },

  async onSavePoster() {
    if (!this.data.posterPath || this.data.saving) return;
    this.syncVipState();
    if (this.data.usingProFeature && !this.data.isVip) {
      const label = this.data.proFeatureLabel || 'Pro 限定样式';
      wx.showModal({
        title: 'Pro 会员专享样式',
        content: `当前海报使用了「${label}」，开通 Pro 会员即可保存高清原图并免广告；也可以切回免费基础样式保存。`,
        confirmText: '去开通 Pro',
        cancelText: '切回基础样式',
        success: res => {
          if (res.confirm) this.onOpenVip();
          else if (res.cancel) this.onResetFreeStyle();
        }
      });
      return;
    }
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

  async onSaveAllCards() {
    if (!this._review || this.data.drawing || this.data.saving || this.data.savingAll) return;
    this.syncVipState();
    if (this.data.usingProFeature && !this.data.isVip) {
      const label = this.data.proFeatureLabel || 'Pro 限定样式';
      wx.showModal({
        title: 'Pro 会员专享样式',
        content: `当前海报使用了「${label}」，开通 Pro 会员即可保存高清原图并免广告；也可以切回免费基础样式保存。`,
        confirmText: '去开通 Pro',
        cancelText: '切回基础样式',
        success: res => {
          if (res.confirm) this.onOpenVip();
          else if (res.cancel) this.onResetFreeStyle();
        }
      });
      return;
    }
    this.setData({ savingAll: true, savingAllText: `保存中 1/${SPLIT_CARD_IDS.length}…` });
    try {
      const granted = await rewardedSaveGate.ensureGrant(this);
      if (!granted || this._destroyed) return;
      const canvas = await this.getCanvas();
      if (this._destroyed) return;
      const mode = normalizePosterMode(this.data.overviewPalette || this.data.poster, 'editorial');
      let saved = 0;
      for (let i = 0; i < SPLIT_CARD_IDS.length; i++) {
        if (this._destroyed) return;
        this.setData({ savingAllText: `保存中 ${i + 1}/${SPLIT_CARD_IDS.length}…` });
        const filePath = await this.renderOverviewToFile(canvas, mode, SPLIT_CARD_IDS[i]);
        if (!filePath || this._destroyed) return;
        await wx.saveImageToPhotosAlbum({ filePath });
        saved += 1;
      }
      if (!this._destroyed) wx.showToast({ title: `已保存 ${saved} 张分卡到相册`, icon: 'success' });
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
      if (!this._destroyed) this.setData({ savingAll: false, savingAllText: '' });
    }
  },

  shareTitle() {
    const count = this._review && this._review.summary.movieCount;
    const title = this._review && this._review.persona && this._review.persona.title;
    const v = this.data.vocab || vocabOfSource('douban_movie');
    if (count && title) return `2026 我是「${title}」，在${v.sourceName}${v.mediaType === 'book' ? '读过' : '看过'} ${count} ${v.itemNoun}`;
    return '生成你的 2026 年度观影与阅读特刊';
  },

  onShareAppMessage() {
    trackShare(THEME, 'appmsg', this.route);
    const suffix = this.data.source === 'douban_movie' ? '?from=share' : `?from=share&source=${this.data.source}`;
    return { title: this.shareTitle(), path: SHARE_PATH + suffix };
  },

  onShareTimeline() {
    trackShare(THEME, 'timeline', this.route);
    const q = this.data.source === 'douban_movie' ? 'from=share' : `from=share&source=${this.data.source}`;
    return { title: this.shareTitle(), query: q };
  }
});
