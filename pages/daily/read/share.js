const toast = require('../../../utils/dailyToast.js');
const rewardedSaveGate = require('../../../utils/rewardedSaveGate.js');
const adConfig = require('../../../utils/adConfig.js');
const BookPosterDrawer = require('../../../utils/bookPosterDrawer.js');
const CanvasHelper = require('../../../utils/canvasHelper.js');
const { ensureCoverNodes } = require('../../../utils/posterCovers.js');
const posterIndex = require('../../../utils/poster/index.js');
const posterModel = require('../../../utils/poster/model.js');
const VOCAB = posterModel.VOCAB.book;
const { ensureFonts } = require('../../../utils/poster/fonts.js');
const { prepareTint } = require('../../../utils/poster/tint.js');
const { getNavMetrics, getWindowInfoCompat, formatDateCN, todayStr, flattenBooks, dedupeBooks } = require('./common.js');

// 每日电影分享页（pages/daily/movie/share）的读书版：版式、选项面板、取数 / 筛选 / 出图流程逐行对应 ——
// 改电影那份时这份跟着改。差别只有：绘制器 bookPosterDrawer、数据 flattenBooks / dedupeBooks、
// 新版式传读书词表（posterModel.VOCAB.book：本 / 阅读 / 书名，范围海报的放映机换成台灯）、storage key 前缀 read*。
// 两种进入方式：
//   1. 日历页条目「分享」：app.globalData.bookPosterSelection = [一本] → 单本海报（票根 / 金句 / 拍立得 / 小票 / 经典）
//   2. 日历页「海报」：?year=&month= → 范围海报：拉全部记录，按「年度 / 月度」范围筛选，
//      版式 票夹 / 小票 / 经典；经典下面才有 整体 / 按月份 / 按评分 / 日历（仅月度）。
const MODE_STORAGE_KEY = 'readPosterMode';   // 'xhs'(小红书 3:4) | 'raw'(原始封面比例)
const HIDE_RATINGS_KEY = 'readPosterHideRatings';   // 单本海报是否隐藏豆瓣评分
const DISPLAY_KEY = 'readPosterDisplay';
const LAYOUT_STORAGE_KEY = 'readPosterLayout';       // 范围版式：'whole' | 'month' | 'rating' | 'calendar'(仅月度)
const LAYOUTS = ['whole', 'month', 'rating', 'calendar'];
// 单本海报的版式（utils/poster 注册表：票根 / 金句 / 拍立得 / 小票 / 经典）；经典 = 原来的封面海报，比例开关只对它生效
const SINGLE_STYLE_KEY = 'readPosterStyleSingle';
const SINGLE_STAGE_KEY = 'readPosterStageSingle';   // 新版式的场景底：dark | light
// 范围海报的版式：用户选过才有值；没选过按月度 / 年度各走默认
const RANGE_STYLE_KEY = 'readPosterStyleRange';
const RANGE_STAGE_KEY = 'readPosterStageRange';
const RECEIPT_PALETTE_KEY = 'readShareTheme';             // 配色（沿用改版前经典背景的 key，存过的选择继续有效）
const RECEIPT_INK_KEY = 'readPosterReceiptInk';           // 油墨字：'on' = 开；默认关
const receiptLayout = posterIndex.get('statement');
const ORDINAL_WAIT = 2500;                             // 「我记录的第 N 本」最多等这么久，超时就先不画
const TITLE_MAX = 20;                                  // 自定义标题字数上限
const MAX_BOOKS = 300;                                 // 绘制器上限：超出按日期取前 300 本，统计仍按全量、海报页脚注明

function keyOf(m) { return `${m.date}-${m.ts}`; }

// 'YYYY-MM-DD' → 'YYYY.M'
function ymOf(dateStr) {
  const p = String(dateStr || '').split('-');
  return p.length >= 2 ? `${p[0]}.${Number(p[1])}` : '';
}

// 'YYYY-MM-DD' → 'YYYY年M月D日阅读'
function readDateOf(dateStr) {
  const p = String(dateStr || '').split('-');
  return p.length >= 3 ? `${p[0]}年${Number(p[1])}月${Number(p[2])}日阅读` : '';
}

function pad2(n) { return String(n).padStart(2, '0'); }

Page({
  data: {
    toast: { show: false, text: '', icon: '' },
    coverText: '',      // 忙碌提示里的封面加载进度「加载封面 32/120」
    statusBarHeight: 20,
    navBarHeight: 48,
    navOffset: 68,

    loading: true,
    ready: false,
    empty: false,        // 范围内没有读书记录（画空态，保存按钮禁用）
    previewW: 300,
    previewH: 400,
    slotH: 400,          // 预览槽固定高度：切换比例时按钮不跳动
    isGenerating: false,
    needRewardedAd: false,


    // 单本海报比例：xhs=小红书 3:4（可能裁切封面）/ raw=原始封面比例（不裁）
    singleBook: false,
    singleStyles: [],    // [{ id, name }]，只列已实现的版式 + 经典
    singleStyle: 'classic',
    singleStage: 'dark',  // 场景底深 / 浅（只对 hasStage 的版式有意义）
    stageOk: false,
    posterMode: 'xhs',
    hasRatings: false,   // 单本书是否有豆瓣评分（决定是否显示开关）
    hideRatings: false,  // 单本书是否隐藏豆瓣评分
    showBookTitle: true,
    showRating: true,
    posterPro: false,
    hideWatermark: false,

    // 范围海报
    rangeMode: 'month',  // 'year' | 'month'；每次进来都是月度，年度封面多、出图慢，要的人自己切
    rangeYear: 0,
    rangeMonth: 0,
    rangeLabel: '',
    canNextRange: false,
    rangeStyles: [],     // [{ id, name }]
    rangeStyle: 'classic',
    receiptPalettes: receiptLayout.PALETTE_LIST,
    receiptPalette: receiptLayout.DEFAULT_PALETTE,
    receiptInk: false,
    posterLayout: 'whole',   // 经典下的四种排法
    calendarOk: false,   // 范围粒度为月度时才能选「日历」
    customTitle: '',     // 自定义标题（≤20 字，空 = 各版式默认标题）
    titleMax: TITLE_MAX
  },

  posterData: null,   // 传给绘制器的数据
  _all: null,         // 范围模式：全部读书记录（展平、未去重）
  _canvasW: 1242,
  _canvasH: 1660,
  _coverNodes: {},    // key → ImageNode|null，跨范围/主题切换复用
  _ready: false,
  _rendered: false,
  _destroyed: false,

  safeSetData(obj) { if (!this._destroyed) this.setData(obj); },
  onUnload() {
    this._destroyed = true;
    adConfig.offAdFreeChange(this._onPosterProChange);
  },

  onShow() { this.syncPosterPro(); },

  syncPosterPro() {
    const posterPro = adConfig.isAdFree();
    if (this._destroyed || posterPro === this.data.posterPro) return;
    const hideWatermark = posterPro && !!this._preferNoWatermark;
    const redraw = this.data.hideWatermark !== hideWatermark && this._rendered;
    this.setData({ posterPro, hideWatermark });
    if (redraw) {
      this._previewTemp = '';
      if (this.data.ready) {
        this.setData({ ready: false });
        this.generatePoster();
      } else this._displayDirty = true;
    }
  },

  onDisplayTap(e) {
    const key = e.currentTarget.dataset.key;
    if (!this.data.ready || this.data.isGenerating || !['showBookTitle', 'showRating', 'hideWatermark'].includes(key)) return;
    if (key === 'showRating' && !this._isSingle && this._style() === 'classic' && this.data.posterLayout === 'rating') return;
    if (key === 'hideWatermark' && !adConfig.isAdFree()) {
      wx.showModal({
        title: 'Pro 会员专享',
        content: '开通 Pro 会员即可去除海报底部水印，并享全站免广告权益。',
        confirmText: '去开通 Pro',
        cancelText: '暂不开通',
        success: res => {
          if (res.confirm) wx.navigateTo({ url: '/pages/vip/index?from=poster_watermark' });
        }
      });
      return;
    }
    const value = !this.data[key];
    if (key === 'hideWatermark') this._preferNoWatermark = value;
    this.setData({ [key]: value, ready: false });
    const { showRating, showBookTitle } = this.data;
    try { wx.setStorageSync(DISPLAY_KEY, { showRating, showBookTitle, hideWatermark: this._preferNoWatermark }); } catch (_) {}
    this.generatePoster();
  },

  onLoad(options) {
    const nav = getNavMetrics();
    const app = getApp();
    const selection = (app && app.globalData && app.globalData.bookPosterSelection) || [];
    if (app && app.globalData) app.globalData.bookPosterSelection = null;   // 一次性，别留给下次

    let posterMode = 'xhs';
    let posterLayout = 'whole';
    let hideRatings = false;
    let display = {};
    try {
      const savedMode = wx.getStorageSync(MODE_STORAGE_KEY);
      if (savedMode === 'xhs' || savedMode === 'raw') posterMode = savedMode;
      const savedLayout = wx.getStorageSync(LAYOUT_STORAGE_KEY);
      if (LAYOUTS.indexOf(savedLayout) >= 0) posterLayout = savedLayout;
      hideRatings = !!wx.getStorageSync(HIDE_RATINGS_KEY);
      display = wx.getStorageSync(DISPLAY_KEY) || {};
    } catch (e) {}
    this._hideRatings = hideRatings;
    this._preferNoWatermark = display.hideWatermark === true;
    this._onPosterProChange = () => this.syncPosterPro();
    adConfig.onAdFreeChange(this._onPosterProChange);
    const posterPro = adConfig.isAdFree();
    wx.setNavigationBarTitle({ title: '分享阅读海报' });

    // 首屏只发一次 setData：canvas 是原生组件，其相邻 wx:if 文本节点若在首次渲染前
    // 被多批 setData 反复增删，渲染层会报 insertTextView:fail parent not found。
    const patch = {
      statusBarHeight: nav.statusBarHeight,
      navBarHeight: nav.navBarHeight,
      navOffset: nav.navOffset,
      posterMode,
      posterLayout,
      rangeMode: 'month',
      showBookTitle: display.showBookTitle !== false,
      showRating: display.showRating !== false,
      posterPro,
      hideWatermark: posterPro && this._preferNoWatermark,
      hideRatings
    };

    // ---- 单本：直接出图 ----
    if (selection.length) {
      this._isSingle = true;
      this._singleEntry = selection[0];
      // 版式按这条记录筛：没写短评就没有「金句」；存过的版式这条用不了就退回默认
      const model0 = posterModel.fromDailySingle(selection[0], { vocab: VOCAB });
      let style = posterIndex.defaultFor('single', null, model0);
      let stage = 'dark';
      try {
        style = posterIndex.resolve('single', wx.getStorageSync(SINGLE_STYLE_KEY), style, model0);
        if (wx.getStorageSync(SINGLE_STAGE_KEY) === 'light') stage = 'light';
      } catch (e) {}
      this._stage = stage;
      this._posterLayout = this._layoutTag(style);   // poster_view / poster_save 按版式上报
      // 新版式要用的：数字字体、「第 N 本」，和封面加载同时跑，不拖慢出图
      if (style !== 'classic') { ensureFonts(); this._loadOrdinal(); }
      Object.assign(patch, this._buildPosterData(selection.slice(0, 1)), {
        singleStyles: posterIndex.options('single', model0), singleStyle: style,
        singleStage: stage, stageOk: posterIndex.hasStage(style)
      });
      if (style !== 'classic') {
        const size = posterIndex.get(style).measure(model0);
        this._canvasW = size.width;
        this._canvasH = size.height;
      }
      Object.assign(patch, this._previewSizePatch(), { loading: false, singleBook: true });
      this.setData(patch);
      rewardedSaveGate.refreshHint(this);   // 异步，setData 落在首屏渲染之后
      return;
    }

    // ---- 范围：默认当前月度（日历页正在看的那个月），拉全量后再筛 ----
    this._isSingle = false;
    const today = todayStr();
    const y = Number(options && options.year) || Number(today.slice(0, 4));
    const m = Number(options && options.month) || Number(today.slice(5, 7));
    this._today = today;
    let savedStyle = '';
    let stage = 'dark';
    try {
      savedStyle = posterIndex.resolve('range', wx.getStorageSync(RANGE_STYLE_KEY), '');
      // readShareTheme 就是改版前经典背景存的 key（id 和配色表一致），老用户的选择直接沿用
      const savedPalette = wx.getStorageSync(RECEIPT_PALETTE_KEY);
      if (receiptLayout.PALETTE[savedPalette]) patch.receiptPalette = savedPalette;
      if (wx.getStorageSync(RECEIPT_INK_KEY) === 'on') patch.receiptInk = true;
      if (wx.getStorageSync(RANGE_STAGE_KEY) === 'light') stage = 'light';
    } catch (e) {}
    this._stage = stage;
    const rangeStyle = savedStyle || posterIndex.defaultFor('range', 'month');
    this._posterLayout = this._layoutTag(rangeStyle, patch);
    if (rangeStyle !== 'classic') ensureFonts();
    Object.assign(patch, { rangeYear: y, rangeMonth: m }, this._rangePatch('month', y, m), {
      rangeStyles: posterIndex.options('range'), rangeStyle,
      singleStage: stage, stageOk: posterIndex.hasStage(rangeStyle)
    });
    if (patch.posterLayout === 'calendar' && !patch.calendarOk) patch.posterLayout = 'whole';
    this.setData(patch);
    rewardedSaveGate.refreshHint(this);
    this.fetchAll();
  },

  onReady() {
    this._ready = true;
    this.maybeGenerate();
  },

  onBack() {
    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.redirectTo({ url: '/pages/daily/read/index' });
  },

  onShareAppMessage() {
    return { title: '我的读书记录', path: '/pages/daily/read/index' };
  },

  // ================= 范围模式：取数 + 筛选 =================
  fetchAll() {
    wx.cloud.callFunction({
      name: 'syncDailyLog',
      data: { action: 'getAll', theme: 'read' },
      success: res => {
        if (this._destroyed) return;
        const result = res && res.result;
        if (!result || !result.success) {
          toast.show(this, '加载失败');
          this.setData({ loading: false });
          return;
        }
        this._all = flattenBooks(result.days || []);
        this._applyRange();
        this.setData(Object.assign({ loading: false }, this._previewSizePatch()));
        this.maybeGenerate();
      },
      fail: err => {
        console.error('read share getAll fail', err);
        if (this._destroyed) return;
        toast.show(this, '加载失败');
        this.setData({ loading: false });
      }
    });
  },

  // 范围文案 / 下一段是否可用 / 日历是否可选
  _rangePatch(mode, y, m) {
    const today = this._today || todayStr();
    const curY = Number(today.slice(0, 4)), curM = Number(today.slice(5, 7));
    const isMonth = mode === 'month';
    return {
      rangeMode: mode,
      rangeLabel: isMonth ? `${y}年${m}月` : `${y}年`,
      canNextRange: isMonth ? (y < curY || (y === curY && m < curM)) : y < curY,
      calendarOk: isMonth
    };
  },

  // 按当前范围筛出书 → 重建 posterData（除日历外按「本」去重，与日历页书墙口径一致）
  _applyRange() {
    const { rangeMode, rangeYear, rangeMonth } = this.data;
    const prefix = rangeMode === 'month' ? `${rangeYear}-${pad2(rangeMonth)}` : String(rangeYear);
    let list = (this._all || []).filter(m => String(m.date || '').indexOf(prefix) === 0);
    this._rangeRaw = list;   // 新版式的 model 自己去重：阅读日要按去重前的记录算
    if (this._layout() !== 'calendar') list = dedupeBooks(list);
    list.sort((a, b) => (a.date !== b.date) ? (a.date < b.date ? -1 : 1) : ((a.ts || 0) - (b.ts || 0)));
    const lead = rangeMode === 'month' ? `${rangeYear}年${rangeMonth}月` : `${rangeYear}年度`;
    const keepTitle = this.posterData ? (this.posterData.customTitle || '') : '';
    this._buildPosterData(list);
    this.posterData.periodLead = lead;
    this.posterData.customTitle = keepTitle;
    this.safeSetData({ empty: list.length === 0 });
  },

  onRangeMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (!mode || mode === this.data.rangeMode || !this.data.ready) return;
    const patch = this._rangePatch(mode, this.data.rangeYear, this.data.rangeMonth);
    // 年度下没有「日历」：退回整体
    if (!patch.calendarOk && this.data.posterLayout === 'calendar') patch.posterLayout = 'whole';
    this._reRange(patch);
  },

  onPrevRange() { this._stepRange(-1); },
  onNextRange() { if (this.data.canNextRange) this._stepRange(1); },

  _stepRange(dir) {
    if (!this.data.ready) return;
    let { rangeMode, rangeYear: y, rangeMonth: m } = this.data;
    if (rangeMode === 'month') {
      m += dir;
      if (m < 1) { m = 12; y -= 1; }
      if (m > 12) { m = 1; y += 1; }
    } else {
      y += dir;
    }
    this._reRange(Object.assign({ rangeYear: y, rangeMonth: m }, this._rangePatch(rangeMode, y, m)));
  },

  _reRange(patch) {
    this.setData(Object.assign({ ready: false }, patch));
    this._applyRange();
    this.generatePoster();
  },

  // ---- 组装海报数据（标题/副标题/均分/逐本字段）；返回需要 setData 的补丁，由调用方合批 ----
  _buildPosterData(selection) {
    // 绘制器最多渲染 300 本：超出的按日期截前 300，但统计（本数/平均分/阅读日）按全量算，海报页脚会注明
    const totalCount = selection.length;
    const fullStats = BookPosterDrawer.summarize(selection);
    if (selection.length > MAX_BOOKS) selection = selection.slice(0, MAX_BOOKS);
    const n = selection.length;
    let subtitle = '';
    if (n) {
      const first = selection[0].date;
      const last = selection[n - 1].date;
      if (n === 1) subtitle = `${ymOf(first)} · 共 1 本`;
      else if (ymOf(first) === ymOf(last)) subtitle = `${ymOf(first)} · 共 ${n} 本`;
      else subtitle = `${ymOf(first)} - ${ymOf(last)} · 共 ${n} 本`;
    }
    const rated = selection.filter(m => Number(m.rating) > 0);
    let avgText = '';
    if (rated.length) {
      const avg = rated.reduce((s, m) => s + Number(m.rating), 0) / rated.length;
      avgText = `平均 ${(avg * 2).toFixed(1)}`;
    }
    const movies = selection.map(m => ({
      key: keyOf(m),
      date: m.date,          // 'YYYY-MM-DD'，按月份 / 日历版式分组用
      poster: m.poster || '',
      title: m.title,
      year: m.year,
      // 绘制器的通用字段：署名行 + 标签胶囊（单本封面海报用）：作者 / 阅读进度（已读 N/M 页 · 已读 N 天）
      byline: m.author ? `作者 ${m.author}` : '',
      tags: [m.progressLabel, m.readDaysLabel].filter(Boolean),
      dateLabel: formatDateCN(m.date),
      watchDateText: readDateOf(m.date),
      rating: Number(m.rating) || 0,
      moodEmoji: m.moodEmoji || '',
      moodLabel: m.moodLabel || '',
      note: m.note || '',
      platformRatings: m.platformRatings || []
    }));
    this.posterData = { title: '我的阅读记录', subtitle, avgText, movies, customTitle: '', periodLead: '', totalCount, fullStats };

    // 单本书：记住完整豆瓣评分，按开关整体隐藏
    let hasRatings = false;
    if (this._isSingle && n) {
      this._rawRatings = movies[0].platformRatings || [];
      hasRatings = this._rawRatings.length > 0;
      this._applyRatingsFilter();
    }
    const size = this._isSingle
      ? BookPosterDrawer.computeSize(Math.max(1, n))
      : BookPosterDrawer.computeLayoutSize(this._layout(), movies);
    this._canvasW = size.width;
    this._canvasH = size.height;
    return { hasRatings };
  },

  // 计算预览尺寸：宽 = 页面内容宽（与上方选项面板左右对齐）。单本用固定高度的预览槽
  // （= previewW*1.5，容纳 3:4 与原始封面比例），画布在槽内居中——切换比例时下方控件不跳动。
  _previewSizePatch() {
    const screenW = getWindowInfoCompat().windowWidth || 375;
    const maxW = Math.round(screenW * (1 - 64 / 750));   // .content 左右各 32rpx
    let previewW = maxW;
    let previewH = Math.round(maxW * this._canvasH / this._canvasW);
    let slotH;
    if (this._isSingle) {
      slotH = Math.round(maxW * 1.5);
      if (previewH > slotH) {                       // 极窄海报：限高、按比例收窄
        previewH = slotH;
        previewW = Math.round(slotH * this._canvasW / this._canvasH);
      }
    } else {
      slotH = previewH;                             // 长图：槽高跟内容
    }
    return { previewW, previewH, slotH };
  },

  onPickMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (!mode || mode === this.data.posterMode) return;
    if (!this.data.ready) return;
    try { wx.setStorageSync(MODE_STORAGE_KEY, mode); } catch (err) {}
    this.setData({ posterMode: mode, ready: false });
    this.generatePoster();
  },

  onPickLayout(e) {
    const layout = e.currentTarget.dataset.layout;
    if (!layout || layout === this.data.posterLayout) return;
    if (layout === 'calendar' && !this.data.calendarOk) { toast.show(this, '日历版式只在「月度」范围下可用'); return; }
    if (!this.data.ready) return;
    try { wx.setStorageSync(LAYOUT_STORAGE_KEY, layout); } catch (err) {}
    const wasCal = this._layout() === 'calendar';
    this.setData({ posterLayout: layout, ready: false });
    // 日历不去重（同一本书多天各占一格），其余版式按本去重：跨过日历边界要重筛
    if (wasCal !== (layout === 'calendar')) this._applyRange();
    this.generatePoster();
  },

  onToggleRatings() {
    if (!this.data.ready) return;
    const hide = !this._hideRatings;
    this._hideRatings = hide;
    try { wx.setStorageSync(HIDE_RATINGS_KEY, hide); } catch (err) {}
    this._applyRatingsFilter();
    this.setData({ hideRatings: hide, ready: false });
    this.generatePoster();
  },

  // 依据开关整体隐藏单本书的豆瓣评分卡（改写 posterData 供绘制器读取）
  _applyRatingsFilter() {
    if (!this._isSingle || !this.posterData || !this.posterData.movies.length) return;
    this.posterData.movies[0].platformRatings =
      this._hideRatings ? [] : (this._rawRatings || []);
  },

  // ---- 新版式（utils/poster）----
  _style() {
    return (this._isSingle ? this.data.singleStyle : this.data.rangeStyle) || 'classic';
  },

  onPickRangeStyle(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || id === this.data.rangeStyle || !this.data.ready) return;
    try { wx.setStorageSync(RANGE_STYLE_KEY, id); } catch (err) {}
    this._posterLayout = this._layoutTag(id);
    if (id !== 'classic') ensureFonts();
    const wasCal = this._layout() === 'calendar';
    this.setData({ rangeStyle: id, stageOk: posterIndex.hasStage(id), ready: false });
    // 只有经典的日历不去重：跨过这个边界要重筛
    if (wasCal !== (this._layout() === 'calendar')) this._applyRange();
    this.generatePoster();
  },

  onPickStyle(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || id === this.data.singleStyle || !this.data.ready) return;
    try { wx.setStorageSync(SINGLE_STYLE_KEY, id); } catch (err) {}
    this._posterLayout = this._layoutTag(id);
    if (id !== 'classic') { ensureFonts(); this._loadOrdinal(); }
    this.setData({ singleStyle: id, stageOk: posterIndex.hasStage(id), ready: false });
    this.generatePoster();
  },

  onPickPalette(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || id === this.data.receiptPalette || !this.data.ready) return;
    try { wx.setStorageSync(RECEIPT_PALETTE_KEY, id); } catch (err) {}
    this._posterLayout = this._layoutTag(this._style(), { receiptPalette: id });
    this.setData({ receiptPalette: id, ready: false });
    this.generatePoster();
  },

  onToggleInk() {
    if (!this.data.ready) return;
    const on = !this.data.receiptInk;
    try { wx.setStorageSync(RECEIPT_INK_KEY, on ? 'on' : 'off'); } catch (err) {}
    this._posterLayout = this._layoutTag(this._style(), { receiptInk: on });
    this.setData({ receiptInk: on, ready: false });
    this.generatePoster();
  },

  onPickStage(e) {
    const id = e.currentTarget.dataset.id === 'light' ? 'light' : 'dark';
    if (id === this._stage || !this.data.ready) return;
    try { wx.setStorageSync(this._isSingle ? SINGLE_STAGE_KEY : RANGE_STAGE_KEY, id); } catch (err) {}
    this._stage = id;
    this._posterLayout = this._layoutTag(this._style());
    this.setData({ singleStage: id, ready: false });
    this.generatePoster();
  },

  // 埋点里的版式名：能切深浅底的版式带上底色（ticket / ticket_light），
  // 小票带配色和油墨、票夹带配色（statement_cloud_ink / tickets_night），好比较用户存哪种
  _layoutTag(style, receipt) {
    if (style === 'statement' || style === 'tickets') {
      const r = Object.assign({}, this.data, receipt);
      return `${style}_${r.receiptPalette}${style === 'statement' && r.receiptInk ? '_ink' : ''}`;
    }
    return posterIndex.hasStage(style) && this._stage === 'light' ? style + '_light' : style;
  },

  // 「我记录的第 N 本」：拉全量记录数这一条之前（含）有几条。只拉一次；失败 / 超时就不画序号
  _loadOrdinal() {
    if (this._ordinalP) return this._ordinalP;
    this._ordinalP = new Promise(resolve => {
      wx.cloud.callFunction({
        name: 'syncDailyLog',
        data: { action: 'getAll', theme: 'read' },
        success: res => {
          const r = res && res.result;
          if (!r || !r.success) return resolve(null);
          resolve(posterModel.ordinalOf(flattenBooks(r.days || []), this._singleEntry));
        },
        fail: () => resolve(null)
      });
    });
    return this._ordinalP;
  },

  // 新版式的数据 + 绘制环境：字体、序号最多等一会儿，封面模糊底按需准备
  async _prepareStyle(style) {
    const [fontsReady, ordinal] = await Promise.all([
      ensureFonts(),
      Promise.race([this._loadOrdinal(), new Promise(r => setTimeout(() => r(null), ORDINAL_WAIT))])
    ]);
    const model = posterModel.fromDailySingle(this._singleEntry, {
      ordinal, hideRatings: this._hideRatings, vocab: VOCAB, ...this._displayOptions()
    });
    const key = model.film.key;
    const tints = { [key]: await prepareTint(this._coverNodes[key]) };
    const layout = posterIndex.get(style);
    const env = { s: 1, fontsReady, tints, stage: this._stage || 'dark' };
    // 版式自己要的素材（小票的黑白热敏封面）：失败就不带，版式自己退回
    if (layout.prepare) {
      try { Object.assign(env, await layout.prepare(model, this._coverNodes)); } catch (e) {}
    }
    return { layout, model, env };
  },

  _displayOptions() {
    const lockScore = !this._isSingle && this._style() === 'classic' && this.data.posterLayout === 'rating';
    return {
      hideTitle: !this.data.showBookTitle,
      hideScore: lockScore ? false : !this.data.showRating,
      hideWatermark: this.data.hideWatermark && adConfig.isAdFree()
    };
  },

  // 范围海报新版式的数据：这段时间的记录
  _rangeModel() {
    const { rangeMode, rangeYear, rangeMonth } = this.data;
    return posterModel.fromDailyRange(this._rangeRaw || [], {
      mode: rangeMode, year: rangeYear, month: rangeMonth,
      dedupe: dedupeBooks,
      vocab: VOCAB,
      ...this._displayOptions(),
      customTitle: this.posterData ? this.posterData.customTitle : ''
    });
  },

  // 范围新版式的绘制环境：配色小票、票夹共用，油墨只有小票有
  async _prepareRange(style, model) {
    const fontsReady = await ensureFonts();
    const { receiptPalette, receiptInk } = this.data;
    return { layout: posterIndex.get(style), model, env: { s: 1, fontsReady, palette: receiptPalette, inked: style === 'statement' && receiptInk } };
  },

  // 经典下的排法（单本没有这个概念，恒为 whole；新版式不用它，也恒为 whole；日历只在月度下生效）
  _layout() {
    if (this._isSingle || this._style() !== 'classic') return 'whole';
    const l = this.data.posterLayout;
    if (l === 'calendar' && !this.data.calendarOk) return 'whole';
    return LAYOUTS.indexOf(l) >= 0 ? l : 'whole';
  },

  // 自定义标题：输入时只记值，失焦/回车再重绘（避免每敲一个字就出一张图）
  onTitleInput(e) {
    const v = String(e.detail.value || '').slice(0, TITLE_MAX);
    this.setData({ customTitle: v });
  },
  onTitleCommit() {
    const v = String(this.data.customTitle || '').trim().slice(0, TITLE_MAX);
    if (!this.posterData || v === (this.posterData.customTitle || '')) return;
    this.posterData.customTitle = v;
    if (!this.data.ready) { this._titleDirty = true; return; }
    this.setData({ ready: false });
    this.generatePoster();
  },

  // 依据模式确定画布尺寸：raw 单本跟随封面真实比例（不裁切）；长图版式高随内容；其余走 3:4
  _resolveCanvasSize() {
    const layout = this._layout();
    const movies = this.posterData.movies;
    const base = (this._isSingle || (layout === 'whole' && movies.length))
      ? BookPosterDrawer.computeSize(Math.max(1, movies.length))
      : BookPosterDrawer.computeLayoutSize(layout, movies);
    let W = base.width, H = base.height;
    if (this.data.posterMode === 'raw' && this._isSingle && movies.length) {
      const node = this._coverNodes[movies[0].key];
      if (node && node.width && node.height) {
        H = Math.round(W * node.height / node.width);
      }
    }
    this._canvasW = W;
    this._canvasH = H;
  },

  // 预览框跟随画布比例（CSS 缩放，避免变形）
  _syncPreviewToCanvas() {
    this.safeSetData(this._previewSizePatch());
  },

  maybeGenerate() {
    if (this._rendered || this._destroyed) return;
    if (!this._ready || !this.posterData) return;
    this._rendered = true;
    this.generatePoster();
  },

  async generatePoster() {
    this._previewTemp = '';
    try {
      const canvas = await new Promise((resolve, reject) => {
        wx.createSelectorQuery().in(this).select('#bookCard').fields({ node: true, size: true }).exec(res => {
          if (!res || !res[0] || !res[0].node) reject(new Error('Canvas 节点获取失败'));
          else resolve(res[0].node);
        });
      });
      if (this._destroyed) return;
      const ctx = canvas.getContext('2d');

      // 范围内没有记录：新版式没东西可画，走经典的空态（保存按钮是禁用的）
      const style = !this._isSingle && !(this._rangeRaw || []).length ? 'classic' : this._style();
      const rangeModel = !this._isSingle && style !== 'classic' ? this._rangeModel() : null;

      // 只加载还没缓存的封面（createImage 不依赖画布尺寸；切范围/主题/版式重绘复用）。
      // 新版式只要画得到的那几张，年度几百本不用全等
      const coverList = rangeModel
        ? Array.from(new Set(posterIndex.get(style).coverFilms(rangeModel)))
        : this.posterData.movies;
      await this._ensureCovers(canvas, ctx, coverList);
      if (this._destroyed) return;

      let next = null;
      if (rangeModel) next = await this._prepareRange(style, rangeModel);
      else if (style !== 'classic') next = await this._prepareStyle(style);
      else this.posterData.fontsReady = await ensureFonts();
      if (this._destroyed) return;

      // 封面就绪后再定画布尺寸（raw 单本要用封面真实比例），随后同步预览框
      if (next) {
        const size = next.layout.measure(next.model);
        this._canvasW = size.width;
        this._canvasH = size.height;
      } else {
        this._resolveCanvasSize();
      }
      canvas.width = this._canvasW;
      canvas.height = this._canvasH;
      this._syncPreviewToCanvas();

      if (next) {
        next.layout.draw(ctx, next.model, this._coverNodes, next.env);
      } else {
        const drawer = new BookPosterDrawer(canvas, ctx, this._canvasW, this._canvasH);
        drawer.draw({ ...this.posterData, ...this._displayOptions() }, this._coverNodes, this.data.receiptPalette, this._layout());
      }

      await new Promise(resolve => {
        canvas.requestAnimationFrame(() => canvas.requestAnimationFrame(resolve));
      });
      if (this._destroyed) return;
      const res = await wx.canvasToTempFilePath({ canvas, fileType: 'jpg', quality: 0.92 });
      if (this._destroyed) return;
      if (this._displayDirty) {
        this._displayDirty = false;
        return this.generatePoster();
      }
      this._previewTemp = res.tempFilePath;
      this.safeSetData({ ready: true });
      if (this._titleDirty) { this._titleDirty = false; this.onTitleCommit(); }
    } catch (err) {
      console.error('read share render fail', err);
      this._rendered = false;
      if (!this._destroyed) {
        toast.show(this, '生成失败');
        this.safeSetData({ ready: true });   // 别把控件锁死，让用户能换个范围/版式再试
      }
    }
  },

  // 加载缺失的封面为 image 节点（并发加载、只认 cloud:// 封面，见 utils/posterCovers.js）；
  // 要加载的多于 12 张时，忙碌提示显示进度，年度海报不至于干等。
  async _ensureCovers(canvas, ctx, movies) {
    const helper = new CanvasHelper(canvas, ctx, { width: this._canvasW, height: this._canvasH });
    await ensureCoverNodes({
      movies,
      nodes: this._coverNodes,
      getTempFileURL: fileList => wx.cloud.getTempFileURL({ fileList }),
      load: url => helper.loadImage(url, 2),
      isCancelled: () => this._destroyed,
      onProgress: (done, total) => {
        if (total <= 12) return;
        if (done === total) this.safeSetData({ coverText: '' });
        else if (done === 1 || done % 4 === 0) this.safeSetData({ coverText: `加载封面 ${done}/${total}` });
      }
    });
  },

  async saveImage() {
    this.syncPosterPro();
    if (this.data.isGenerating || this.data.empty || !this.data.ready) return;
    if (!this._previewTemp) { toast.show(this, '图片还没生成好'); return; }
    const path = this._previewTemp;
    const hasGrant = await rewardedSaveGate.ensureGrant(this);
    this.syncPosterPro();
    if (!hasGrant || this._destroyed || !this.data.ready || path !== this._previewTemp) return;
    try {
      this.setData({ isGenerating: true });
      await wx.saveImageToPhotosAlbum({ filePath: this._previewTemp });
      toast.show(this, '已保存到相册', { icon: 'success' });
    } catch (err) {
      console.error('read share save fail', err);
      if (err.errMsg && err.errMsg.includes('auth deny')) {
        wx.showModal({
          title: '权限提示',
          content: '需要授权保存图片到相册',
          confirmText: '去设置',
          success: r => { if (r.confirm) wx.openSetting(); }
        });
      } else {
        toast.show(this, '保存失败');
      }
    } finally {
      this.safeSetData({ isGenerating: false });
    }
  },

  onShareAppMessage() {
    const books = (this.posterData && this.posterData.movies) || [];
    let title = '我的每日阅读海报，来标记吧做同款';
    if (this._isSingle && this.data.showBookTitle && books[0] && books[0].title) {
      title = `正在读《${books[0].title}》，分享我的阅读卡片`;
    } else if (!this._isSingle && books.length > 0) {
      const period = this.data.rangeMode === 'year'
        ? `${this.data.rangeYear} 年`
        : `${this.data.rangeMonth} 月`;
      title = `我 ${period}读了 ${books.length} 本书，这是我的阅读海报`;
    }
    return {
      title,
      path: '/pages/daily/read/index',
      imageUrl: this._previewTemp || ''
    };
  },

  onShareTimeline() {
    const books = (this.posterData && this.posterData.movies) || [];
    const title = this._isSingle && this.data.showBookTitle && books[0] && books[0].title
      ? `正在读《${books[0].title}》，分享我的阅读卡片`
      : books.length > 0
        ? `我记录了 ${books.length} 本书，来看看我的阅读海报`
        : '用标记吧记录每日阅读，生成专属读书小票';
    return { title, query: '' };
  }
});
