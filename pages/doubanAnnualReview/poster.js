const { YEAR, vocabOfSource } = require('../../utils/doubanAnnualReview');
const { buildIssue, mosaicSize, startMosaic } = require('./issue');
const MoviePosterDrawer = require('../../utils/moviePosterDrawer');
const posterIndex = require('../../utils/poster/index');
const posterModel = require('../../utils/poster/model');
const { ensureFonts } = require('../../utils/poster/fonts');
const { resolveAnnualCovers } = require('./coverRequests');
const CanvasHelper = require('../../utils/canvasHelper');
const { ensureCoverNodes, mapLimit } = require('../../utils/posterCovers');
const rewardedSaveGate = require('../../utils/rewardedSaveGate');
const adConfig = require('../../utils/adConfig');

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
const recordStyle = require('./recordStyle');
const DEFAULT_COVER = recordStyle.options[0].id;
const FREE_OVERVIEW_PALETTES = new Set([DEFAULT_COVER, 'night']);
const RANGE_STYLES = posterIndex.options('range');
const POSTER_FORMATS = [
  { id: 'cover', name: '封面' },
  ...RANGE_STYLES.filter(item => item.id === 'classic'),
  ...RANGE_STYLES.filter(item => item.id !== 'classic')
];
const CLASSIC_LAYOUTS = [
  { id: 'whole', name: '整体' },
  { id: 'month', name: '按月份' },
  { id: 'rating', name: '按评分' }
];
const RECORD_PAGE_SIZE = 100;
const MOSAIC_WINDOW = 50; // 与豆瓣分页、云文件换链上限对齐
const MOSAIC_CONCURRENCY = 8;
const DISPLAY_STORAGE_KEY = 'annualRecordsDisplay';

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
  const pageLimit = MoviePosterDrawer.PAGE_SIZE;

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
        const parts = MoviePosterDrawer.splitClassicPages(bucket);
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
    const buckets = MoviePosterDrawer.ratingGroups(list).map(({ level, movies }) => ({
      name: level > 0 ? `${level}★` : '未评分', movies
    }));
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
        const parts = MoviePosterDrawer.splitClassicPages(b.movies);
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

  // 经典整体均分页，票夹和小票沿用每页 100 条。
  const chunks = rangeStyle === 'classic' ? MoviePosterDrawer.splitClassicPages(list) : chunkList(list, RECORD_PAGE_SIZE);
  let end = 0;
  return chunks.map((chunk, idx) => {
    const start = end + 1;
    end += chunk.length;
    return {
      movies: chunk,
      label: `第 ${start}–${end} ${unit}`,
      shortLabel: `${idx + 1}/${chunks.length}`
    };
  });
}

function normalizePosterMode(mode, fallbackOverview = DEFAULT_COVER) {
  if (mode === 'records') return mode;
  return recordStyle.options.some(item => item.id === mode) ? mode : recordStyle.get(fallbackOverview).id;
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

const studio = {
  data: {
    source: 'douban_movie',
    vocab: vocabOfSource('douban_movie'),
    poster: DEFAULT_COVER,
    overviewPalettes: recordStyle.options.map(item => ({ ...item, pro: !FREE_OVERVIEW_PALETTES.has(item.id) })),
    overviewPalette: DEFAULT_COVER,
    mosaicProgress: '',
    hasRecords: true,
    posterFormats: POSTER_FORMATS,
    pendingFormat: '',
    rangeStyle: 'tickets',
    classicLayouts: CLASSIC_LAYOUTS,
    posterLayout: 'whole',
    receiptPalettes: recordStyle.options,
    receiptPalette: recordStyle.options[0].id,
    receiptInk: false,
    showTitle: true,
    showRating: true,
    dense: false,
    largeList: false,
    largeRating: false,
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
    const watermarkChanged = hideWatermark !== this.data.hideWatermark;
    this.setData({
      isVip,
      hideWatermark,
      usingProFeature: !isVip && proPalette,
      proFeatureLabel: proPalette ? '限定配色' : ''
    });
    if (watermarkChanged && this._review && !this._destroyed) {
      if (this.data.drawing) this._displayDirty = true;
      else this.renderPoster(this.data.poster);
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
    const nextPalette = FREE_OVERVIEW_PALETTES.has(this.data.overviewPalette) ? this.data.overviewPalette : DEFAULT_COVER;
    this.setData({ overviewPalette: nextPalette });
    this.syncVipState();
    this.renderPoster(nextPalette);
  },

  start(payload, options = {}) {
    this.route = payload.route || 'pages/doubanAnnualReview/index';
    const app = typeof getApp === 'function' ? getApp() : null;
    this._review = payload.review;
    this._reviewVersion = payload.reviewVersion || '';
    this._needsDoubanCovers = !!payload.needsDoubanCovers;
    const source = payload.source || 'douban_movie';
    const movieCount = (this._review && this._review.movies && this._review.movies.length) || 0;
    this._issuePlan = buildIssue(this._review);
    this._partialMosaic = null;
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
    const initialPoster = movieCount ? normalizePosterMode(options && options.poster) : DEFAULT_COVER;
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
      defaultTitle: vocab.mediaType === 'book' ? '我的年度书单' : '我的年度影单',
      hasRecords: movieCount > 0,
      poster: initialPoster,
      overviewPalette: initialPoster === 'records' ? DEFAULT_COVER : initialPoster,
      showTitle: display.showTitle !== false,
      showRating: display.showRating !== false,
      hideWatermark: isVip && this._preferNoWatermark
    });
    this.syncVipState();
    rewardedSaveGate.refreshHint(this);
    return this.renderPoster(initialPoster);
  },

  onUnload() {
    this._destroyed = true;
    if (this._onVipChange && typeof adConfig.offAdFreeChange === 'function') {
      adConfig.offAdFreeChange(this._onVipChange);
    }
  },

  onPosterFormat(e) {
    const id = e.currentTarget.dataset.id;
    if (!this.data.hasRecords || this.data.saving ||
        !this.data.posterFormats.some(item => item.id === id)) return;
    const current = this.data.poster === 'records' ? this.data.rangeStyle : 'cover';
    if ((this.data.pendingFormat || current) === id) {
      // 再次点小票时恢复两列，保留当前页码和离开小票后的显示偏好。
      if (this.data.drawing || id !== 'statement' || (this.data.showTitle && this.data.showRating)) return;
      this.setData({ showTitle: true, showRating: true });
    }
    // 只保留最后一次选择，待当前画布停止写入后再复用。
    if (this.data.drawing) {
      this.setData({ pendingFormat: id });
      return;
    }
    return this.showPosterFormat(id);
  },

  showPosterFormat(id) {
    this.setData({ pendingFormat: '' });
    if (id === 'cover') return this.renderPoster(this.data.overviewPalette);
    if (this.data.rangeStyle !== id) this.setData({ rangeStyle: id, recordPageIndex: 0 });
    return this.renderPoster('records');
  },

  onPickOverviewPalette(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || id === this.data.overviewPalette || this.data.drawing || this.data.saving) return;
    this.setData({ overviewPalette: id });
    this.renderPoster(id);
  },

  onPickClassicLayout(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || id === this.data.posterLayout || this.data.drawing || this.data.saving) return;
    this.setData({ posterLayout: id, recordPageIndex: 0 });
    this.renderPoster('records');
  },

  onDisplayTap(e) {
    const key = e.currentTarget.dataset.key;
    if (this.data.drawing || this.data.saving || !['showTitle', 'showRating', 'hideWatermark'].includes(key)) return;
    if (this.data.poster !== 'records' && key !== 'hideWatermark') return;
    if (key === 'showRating' && this.data.poster === 'records' && this.data.rangeStyle === 'classic' && this.data.posterLayout === 'rating') return;
    if (key === 'showTitle' && this.data.dense) return;
    if (key === 'showRating' && this.data.largeList) {
      this.setData({ largeRating: !this.data.largeRating });
      return this.renderPoster('records');
    }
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
    const patch = { [key]: value };
    this.setData(patch);
    const { showTitle, showRating } = this._beforeStatement || this.data;
    try { wx.setStorageSync(DISPLAY_STORAGE_KEY, { showTitle, showRating, hideWatermark: this._preferNoWatermark }); } catch (_) {}
    this.renderPoster(this.data.poster);
  },

  effectiveClassicLayout() {
    return this.data.posterLayout;
  },

  _displayOptions(mode = this.data.poster) {
    const lockScore = mode === 'records' && this.data.rangeStyle === 'classic' && this.data.posterLayout === 'rating';
    return {
      hideTitle: this.data.dense || !this.data.showTitle,
      hideScore: lockScore ? false : !(this.data.largeList ? this.data.largeRating : this.data.showRating),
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

  onRetryPoster() { this.renderPoster(this.data.poster); },

  posterCacheKey(mode) {
    if (mode === 'records') {
      const { rangeStyle, receiptPalette, receiptInk, appliedTitle, recordPageIndex } = this.data;
      const layout = this.effectiveClassicLayout();
      const display = this._displayOptions(mode);
      return `records2:${rangeStyle}:${rangeStyle === 'classic' ? layout : '-'}:${receiptPalette}:${rangeStyle === 'statement' && receiptInk ? 'ink' : 'std'}:${display.hideTitle ? 'nt' : 't'}:${display.hideScore ? 'ns' : 's'}:${display.hideWatermark ? 'nw' : 'w'}:${appliedTitle || ''}:p${recordPageIndex || 0}`;
    }
    const { hideTitle, hideWatermark } = this._displayOptions(mode);
    return ['cover', mode, hideTitle, hideWatermark].join(':');
  },

  getCanvas(selector = '#review-poster') {
    return new Promise((resolve, reject) => {
      wx.createSelectorQuery().in(this).select(selector).fields({ node: true }).exec(rows => {
        const canvas = rows && rows[0] && rows[0].node;
        if (canvas) resolve(canvas);
        else reject(new Error('Canvas unavailable'));
      });
    });
  },

  // 聊天卡片为横图，朋友圈为方图。把整张竖版海报留在中心方形内，避免裁掉年份与标题。
  async prepareShareImage(posterPath) {
    const key = 'share:' + posterPath;
    if (this._posterFiles.has(key)) return;
    try {
      const canvas = await this.getCanvas('#share-thumb');
      if (this._destroyed || !canvas.createImage || this.data.posterPath !== posterPath) return;
      const img = canvas.createImage();
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = posterPath;
      });
      if (this._destroyed || this.data.posterPath !== posterPath) return;
      canvas.width = 750;
      canvas.height = 600;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#0a0e17';
      ctx.fillRect(0, 0, 750, 600);
      ctx.globalAlpha = .16;
      ctx.drawImage(img, 0, -201, 750, 1002);
      ctx.globalAlpha = 1;
      ctx.drawImage(img, 161, 14, 428, 572);
      const thumb = await wx.canvasToTempFilePath({ canvas, fileType: 'jpg', quality: .88 });
      if (!this._destroyed) this._posterFiles.set(key, thumb.tempFilePath);
    } catch (_) { /* 不支持缩略图时，分享仍可用原图。 */ }
  },

  shareImage() {
    const path = this.data.posterPath;
    return this._posterFiles.get('share:' + path) || path;
  },

  resolveRecordCovers(movies) {
    return resolveAnnualCovers(this, movies, call);
  },

  async coverUrls(fileList) {
    const result = [];
    const missing = [];
    const cache = this._coverUrlCache;
    for (const id of fileList) {
      if (cache.has(id)) result.push({ fileID: id, tempFileURL: cache.get(id) });
      else missing.push(id);
    }
    if (missing.length) {
      try {
        const fetched = await wx.cloud.getTempFileURL({ fileList: missing });
        for (const item of (fetched && fetched.fileList) || []) {
          if (item && item.fileID && item.tempFileURL) {
            cache.set(item.fileID, item.tempFileURL);
            result.push(item);
          }
        }
      } catch (_) { /* 保留已命中的地址，缺图由绘制器展示片名 */ }
    }
    return { fileList: result };
  },

  async loadCanvasCovers(canvas, movies, transient = false) {
    const ctx = canvas.getContext('2d');
    const helper = new CanvasHelper(canvas, ctx, { width: canvas.width, height: canvas.height });
    const cache = this._canvasCoverNodes || (this._canvasCoverNodes = Object.create(null));
    const covers = transient ? Object.create(cache) : cache;
    await ensureCoverNodes({
      movies, nodes: covers,
      getTempFileURL: ids => this.coverUrls(ids),
      load: url => helper.loadImage(url, 1),
      isCancelled: () => this._destroyed || !!this.data.pendingFormat
    });
    return covers;
  },

  async prepareMosaicWindow(movies) {
    await this.resolveRecordCovers(movies);
    if (this._destroyed || this.data.pendingFormat) return;
    const ids = new Set();
    for (const m of movies) {
      if (!this._canvasCoverNodes[m.key] && (m.poster || '').startsWith('cloud://')) ids.add(m.poster);
    }
    if (ids.size) await this.coverUrls([...ids]);
  },

  async drawMosaicBatches(canvas, mode, size) {
    const movies = this._issuePlan.cover;
    const ctx = canvas.getContext('2d');
    const options = this._displayOptions(mode);
    const mosaic = startMosaic(ctx, this._review, this._issuePlan, recordStyle.get(mode), options, size);
    const total = this._review.movies.length;
    const note = total > movies.length ? '（从 ' + total + ' ' + this.data.vocab.unit + '中选取）' : '';
    const cacheable = await this.drawCoverBatches(canvas, size, movies, (movie, node, index) => {
      mosaic.batch(index, [movie], { [movie.key]: node });
    }, note);
    if (this._destroyed || this.data.pendingFormat) return false;
    mosaic.finish();
    return cacheable;
  },

  // 年度封面和经典长图共用分批加载，绘完即释放原图。
  async drawCoverBatches(canvas, size, movies, draw, note = '') {
    const ctx = canvas.getContext('2d');
    const windows = chunkList(movies, MOSAIC_WINDOW);
    const pending = new Map();
    let cacheable = true;
    let done = 0;
    const progress = () => this.setData({ mosaicProgress: done + ' / ' + movies.length + note });
    if (movies.length && this.data.drawing) progress();

    // 只提前准备下一组的文件地址，不预先解码整组原图。每张就绪后直接画到预分配的位置。
    const ready = [];
    // 首批 8 张就绪即绘制，不等整页 50 张的云端转存完成。
    const split = this._needsDoubanCovers && movies.length > MOSAIC_CONCURRENCY &&
      windows[0].some(m => !(m.poster || '').startsWith('cloud://'));
    const first = split && this.prepareMosaicWindow(windows[0].slice(0, MOSAIC_CONCURRENCY));
    if (windows.length) ready[0] = this.prepareMosaicWindow(split ? windows[0].slice(MOSAIC_CONCURRENCY) : windows[0]);
    await mapLimit(movies, MOSAIC_CONCURRENCY, async (movie, index) => {
      const group = Math.floor(index / MOSAIC_WINDOW);
      await (first && index < MOSAIC_CONCURRENCY ? first : ready[group]);
      if (this._destroyed || this.data.pendingFormat) return;
      if ((!first || index >= MOSAIC_CONCURRENCY) && windows[group + 1] && !ready[group + 1]) {
        ready[group + 1] = this.prepareMosaicWindow(windows[group + 1]);
      }
      let node = this._canvasCoverNodes[movie.key];
      const url = this._coverUrlCache.get(movie.poster);
      if (!node && url) {
        if (!pending.has(url)) {
          // helper 有独立图片缓存，按请求创建使绘完的节点可及时释放。
          const helper = new CanvasHelper(canvas, ctx, size);
          pending.set(url, helper.loadImage(url, 1, { directLocal: true })
            .catch(() => null).finally(() => pending.delete(url)));
        }
        node = await pending.get(url);
        if (this._destroyed || this.data.pendingFormat) return;
        if (!node) this._coverUrlCache.delete(movie.poster);
      }
      if (!node && (movie.poster || this._needsDoubanCovers)) cacheable = false;
      draw(movie, node, index);
      done++;
      if (done === movies.length || done % (movies.length > 100 ? 16 : 4) === 0) progress();
    }, () => this._destroyed || !!this.data.pendingFormat);
    return !this._destroyed && !this.data.pendingFormat && cacheable;
  },

  // 缺图时仅在本页复用成图，翻回封面不用重新请求整年；重新进入可再试补图。
  cachedPoster(key) {
    return this._posterFiles.get(key) ||
      (this._partialMosaic && this._partialMosaic.key === key ? this._partialMosaic.path : '');
  },

  async renderCoverToFile(canvas, mode, key) {
    const size = mosaicSize(this._issuePlan.cover.length);
    canvas.width = size.width;
    canvas.height = size.height;
    const cacheable = await this.drawMosaicBatches(canvas, mode, size);
    if (this._destroyed || this.data.pendingFormat) return '';
    const image = await wx.canvasToTempFilePath({ canvas, fileType: 'jpg', quality: 0.92 });
    if (this._destroyed || this.data.pendingFormat) return '';
    if (cacheable) this._posterFiles.set(key, image.tempFilePath);
    else this._partialMosaic = { key, path: image.tempFilePath };
    return image.tempFilePath;
  },

  selectRecordPage() {
    const { rangeStyle, vocab, recordPageIndex } = this.data;
    const list = this._review.movies || [];
    const pages = buildRecordPages(list, rangeStyle, this.effectiveClassicLayout(), vocab.unit);
    const index = Math.max(0, Math.min(recordPageIndex || 0, pages.length - 1));
    const page = pages[index];
    // 按月份或星级分组时，单独成页的小组仍能显示标题。
    this.setData({
      recordPageIndex: index, recordPageCount: pages.length, recordPageLabel: page.label,
      ...MoviePosterDrawer.classicDisplay(rangeStyle === 'classic' ? page.movies.length : 0, list.length)
    });
    return page;
  },

  async renderPoster(poster) {
    if (!this._review || this.data.drawing || this.data.saving || this._destroyed) return;
    const mode = normalizePosterMode(poster, this.data.overviewPalette);
    // 小票没有封面。进入时打开两列，翻页或重绘时保留用户的临时选择。
    const { rangeStyle, showTitle, showRating } = this.data;
    const isStatement = mode === 'records' && rangeStyle === 'statement';
    if (isStatement && !this._beforeStatement) {
      this._beforeStatement = { showTitle, showRating };
      this.setData({ showTitle: true, showRating: true });
    } else if (!isStatement && this._beforeStatement) {
      this.setData(this._beforeStatement);
      this._beforeStatement = null;
    }
    const patch = { poster: mode, posterError: '', mosaicProgress: '' };
    let currentPage;
    if (mode !== 'records') {
      patch.overviewPalette = mode;
      this.setData({ dense: false, largeList: false });
    } else {
      currentPage = this.selectRecordPage();
    }
    const key = this.posterCacheKey(mode);
    const cached = this.cachedPoster(key);
    patch.posterPath = cached || '';
    const cover = mode !== 'records';
    this.setData(patch);
    this.syncVipState();
    if (cached) {
      if (cover) this.prepareShareImage(cached);
      return;
    }
    this.setData({ drawing: true });
    try {
      const canvas = await this.getCanvas();
      if (this._destroyed || this.data.pendingFormat) return;
      let filePath = '';
      if (mode !== 'records') {
        filePath = await this.renderCoverToFile(canvas, mode, key);
      } else {
        const cacheable = await this.drawFullRecords(canvas, currentPage);
        if (this._destroyed || this.data.pendingFormat) return;
        const image = await wx.canvasToTempFilePath({ canvas, fileType: 'jpg', quality: 0.92 });
        if (this._destroyed || this.data.pendingFormat) return;
        filePath = image.tempFilePath;
        if (cacheable) this._posterFiles.set(key, filePath);
      }
      if (this._destroyed || !filePath) return;
      this.setData({ posterPath: filePath });
      if (cover) this.prepareShareImage(filePath);
    } catch (_) {
      if (!this._destroyed) this.setData({ posterError: '海报生成失败，点击重试' });
    } finally {
      if (!this._destroyed) this.setData({ drawing: false });
      if (!this._destroyed && this.data.pendingFormat) {
        this._displayDirty = false;
        return this.showPosterFormat(this.data.pendingFormat);
      }
      if (!this._destroyed && this._displayDirty) {
        this._displayDirty = false;
        this.renderPoster(this.data.poster);
      }
    }
  },

  async drawFullRecords(canvas, currentPage = this.selectRecordPage()) {
    const { rangeStyle, receiptPalette, receiptInk, appliedTitle, vocab } = this.data;
    const posterLayout = this.effectiveClassicLayout();
    const displayOptions = this._displayOptions();
    const unit = (vocab && vocab.unit) || '部';
    const paged = this.data.recordPageCount > 1;
    const pageMovies = currentPage.movies;
    const recordTheme = recordStyle.get(receiptPalette);
    const baseTitle = appliedTitle || this.data.defaultTitle;
    const posterTitle = paged && currentPage.shortLabel
      ? `${baseTitle} (${currentPage.shortLabel})`.slice(0, 20)
      : baseTitle;
    const isBook = vocab && vocab.mediaType === 'book';
    let fontsReady = false;
    try { fontsReady = await ensureFonts(); } catch (_) {}
    if (this._destroyed || this.data.pendingFormat) return false;

    if (rangeStyle !== 'classic') {
      // 同一天的多条记录也要有独立的票根，封面则沿用年度封面的缓存。
      const byFilmKey = new Map();
      const entries = pageMovies.map((movie, index) => {
        const ts = index + 1;
        byFilmKey.set(`${movie.date}-${ts}`, movie);
        return { ...movie, ts };
      });
      const model = posterModel.fromDailyRange(entries, {
        mode: 'year',
        year: YEAR,
        vocab: isBook ? posterModel.VOCAB.book : posterModel.VOCAB.movie,
        ...displayOptions,
        customTitle: posterTitle
      });
      model.annual = true;
      model.spanText = [model.spanText, `${model.stats.count} ${unit}`].filter(Boolean).join(' · ');
      const layoutMod = posterIndex.get(rangeStyle);
      const neededFilms = layoutMod.coverFilms ? Array.from(new Set(layoutMod.coverFilms(model))) : [];
      const neededMovies = neededFilms.map(f => byFilmKey.get(f.key)).filter(Boolean);
      const size = layoutMod.measure(model);
      canvas.width = size.width;
      canvas.height = size.height;
      await this.resolveRecordCovers(neededMovies);
      if (this._destroyed || this.data.pendingFormat) return false;
      const nodes = neededMovies.length ? await this.loadCanvasCovers(canvas, neededMovies, paged) : {};
      if (this._destroyed || this.data.pendingFormat) return false;
      const covers = Object.create(null);
      for (const film of neededFilms) {
        const movie = byFilmKey.get(film.key);
        if (movie) covers[film.key] = nodes[movie.key];
      }
      layoutMod.draw(canvas.getContext('2d'), model, covers, {
        s: 1,
        fontsReady,
        recordTheme,
        inked: rangeStyle === 'statement' && receiptInk
      });
      return neededMovies.every(m => !m.poster || nodes[m.key]);
    }

    const { dense } = this.data;
    if (!dense) {
      await this.resolveRecordCovers(pageMovies);
      if (this._destroyed || this.data.pendingFormat) return false;
    }
    const classicMovies = dense ? pageMovies : pageMovies.map(m => {
      const p = String(m.date || '').split('-');
      const dateLabel = p.length >= 3 ? `${Number(p[1])}月${Number(p[2])}日` : '';
      return { ...m, dateLabel };
    });
    const Drawer = isBook ? RecordBookPosterDrawer : RecordMoviePosterDrawer;
    const size = Drawer.computeLayoutSize(posterLayout, classicMovies, { dense });
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    const coverJobs = dense ? new Map() : null;
    const covers = dense ? {} : await this.loadCanvasCovers(canvas, classicMovies, paged);
    if (this._destroyed || this.data.pendingFormat) return false;
    new Drawer(canvas, ctx, size.width, size.height).draw({
      movies: classicMovies,
      dense, coverJobs, numericMonths: dense,
      recordTheme,
      customTitle: posterTitle,
      periodLead: `${YEAR}年度`,
      fontsReady,
      ...displayOptions
    }, covers, receiptPalette, posterLayout);
    if (dense) {
      return this.drawCoverBatches(canvas, size, classicMovies, (movie, node) => coverJobs.get(movie)(node));
    }
    return classicMovies.every(movie => !movie.poster || covers[movie.key]);
  },

  async onSavePoster() {
    if (!this.data.posterPath || this.data.saving || this.data.drawing) return;
    this.syncVipState();
    if (this.data.drawing || !this.data.posterPath) return;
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

  onViewData() {
    this.triggerEvent('viewdata');
  },

  onUpdateSource() {
    this.triggerEvent('updatesource');
  }
};

const { data, onUnload, onShow, ...methods } = studio;
Component({
  options: { styleIsolation: 'apply-shared' },
  data,
  methods,
  lifetimes: {
    ready() { this.triggerEvent('studioready'); },
    detached: onUnload
  },
  pageLifetimes: { show: onShow }
});
