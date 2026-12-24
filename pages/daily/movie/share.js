const toast = require('../../../utils/dailyToast.js');
const rewardedSaveGate = require('../../../utils/rewardedSaveGate.js');
const adConfig = require('../../../utils/adConfig.js');
const MoviePosterDrawer = require('../../../utils/moviePosterDrawer.js');
const CanvasHelper = require('../../../utils/canvasHelper.js');
const { ensureCoverNodes } = require('../../../utils/posterCovers.js');
const posterIndex = require('../../../utils/poster/index.js');
const posterModel = require('../../../utils/poster/model.js');
const { ensureFonts } = require('../../../utils/poster/fonts.js');
const { prepareTint } = require('../../../utils/poster/tint.js');
const { getNavMetrics, getWindowInfoCompat, formatDateCN, todayStr, flattenMovies, dedupeMovies } = require('./common.js');

// 两种进入方式：
//   1. 时间轴条目「分享」：app.globalData.moviePosterSelection = [一部] → 单部海报（比例 / 隐藏评分）
//   2. 日历页右上「海报」：?year=&month= → 范围海报：拉全部记录，按「全部 / 年度 / 月度」筛选，
//      版式 票夹 / 小票（utils/poster）+ 经典；经典下面才有 整体 / 按月份 / 按评分 / 日历（仅月度）
//      和三套背景（对齐豆瓣 TOP250 海报页），这部分是上线已久的旧逻辑。
const MODE_STORAGE_KEY = 'moviePosterMode';   // 'xhs'(小红书 3:4) | 'raw'(原始海报比例)
const HIDE_RATINGS_KEY = 'moviePosterHideRatings';   // 单部海报是否隐藏全部平台评分（豆瓣/IMDb/烂番茄）
const DISPLAY_KEY = 'moviePosterDisplay';
const LAYOUT_STORAGE_KEY = 'moviePosterLayout';       // 范围版式：'whole' | 'month' | 'rating' | 'calendar'(仅月度)
const LAYOUTS = ['whole', 'month', 'rating', 'calendar'];
// 单部海报的版式（utils/poster 注册表：票根 / 杂志 / … / 经典）；经典 = 原来的封面海报，比例开关只对它生效
const SINGLE_STYLE_KEY = 'moviePosterStyleSingle';
const SINGLE_STAGE_KEY = 'moviePosterStageSingle';   // 新版式的场景底：dark | light
// 范围海报的版式：用户选过才有值；没选过按月度 / 年度各走默认
const RANGE_STYLE_KEY = 'moviePosterStyleRange';
const RANGE_STAGE_KEY = 'moviePosterStageRange';
const RECEIPT_PALETTE_KEY = 'moviePosterReceiptPalette';   // 小票配色
const RECEIPT_INK_KEY = 'moviePosterReceiptInk';           // 油墨字：'on' = 开；默认关
const receiptLayout = posterIndex.get('statement');
const ORDINAL_WAIT = 2500;                             // 「我记录的第 N 部」最多等这么久，超时就先不画
const TITLE_MAX = 20;                                  // 自定义标题字数上限

function keyOf(m) { return `${m.date}-${m.ts}`; }

// 'YYYY-MM-DD' → 'YYYY.M'
function ymOf(dateStr) {
  const p = String(dateStr || '').split('-');
  return p.length >= 2 ? `${p[0]}.${Number(p[1])}` : '';
}

// 'YYYY-MM-DD' → 'YYYY年M月D日观影'
function watchDateOf(dateStr) {
  const p = String(dateStr || '').split('-');
  return p.length >= 3 ? `${p[0]}年${Number(p[1])}月${Number(p[2])}日观影` : '';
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
    empty: false,        // 范围内没有观影记录（画空态，保存按钮禁用）
    previewW: 300,
    previewH: 400,
    previewPath: '',
    slotH: 400,          // 预览槽固定高度：切换比例时按钮不跳动
    isGenerating: false,
    needRewardedAd: false,


    // 单部海报比例：xhs=小红书 3:4（可能裁切海报）/ raw=原始海报比例（不裁）
    singleMovie: false,
    singleStyles: [],    // [{ id, name }]，只列已实现的版式 + 经典
    singleStyle: 'classic',
    singleStage: 'dark',  // 场景底深 / 浅（只对 hasStage 的版式有意义）
    stageOk: false,
    posterMode: 'xhs',
    hasRatings: false,   // 单部电影是否有平台评分（决定是否显示开关）
    hideRatings: false,  // 单部电影是否隐藏全部平台评分
    showFilmTitle: true,
    showRating: true,
    dense: false,
    largeList: false,
    largeRating: false,   // 超过 300 部时单独记住本次选择，不覆盖普通片单的偏好
    posterPage: 1,
    posterPages: 1,
    pageMovies: 0,
    posterPro: false,
    hideWatermark: false,

    // 范围海报
    rangeMode: 'month',  // 'all' | 'year' | 'month'，默认月度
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
  _all: null,         // 范围模式：全部观影记录（展平、未去重）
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
    if (!this.data.ready || this.data.isGenerating || !['showFilmTitle', 'showRating', 'hideWatermark'].includes(key)) return;
    if (key === 'showRating' && !this._isSingle && this._style() === 'classic' && this.data.posterLayout === 'rating') return;
    if (key === 'showFilmTitle' && this.data.dense) return;
    if (key === 'showRating' && this.data.largeList) {
      this.setData({ largeRating: !this.data.largeRating, ready: false });
      this.generatePoster();
      return;
    }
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
    const { showRating, showFilmTitle } = this.data;
    try { wx.setStorageSync(DISPLAY_KEY, { showRating, showFilmTitle, hideWatermark: this._preferNoWatermark }); } catch (_) {}
    this.generatePoster();
  },

  onLoad(options) {
    const nav = getNavMetrics();
    const app = getApp();
    const selection = (app && app.globalData && app.globalData.moviePosterSelection) || [];
    if (app && app.globalData) app.globalData.moviePosterSelection = null;   // 一次性，别留给下次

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
    wx.setNavigationBarTitle({ title: '分享观影海报' });

    // 首屏只发一次 setData：canvas 是原生组件，其相邻 wx:if 文本节点若在首次渲染前
    // 被多批 setData 反复增删，渲染层会报 insertTextView:fail parent not found。
    const patch = {
      statusBarHeight: nav.statusBarHeight,
      navBarHeight: nav.navBarHeight,
      navOffset: nav.navOffset,
      posterMode,
      posterLayout,
      rangeMode: 'month',
      showFilmTitle: display.showFilmTitle !== false,
      showRating: display.showRating !== false,
      posterPro,
      hideWatermark: posterPro && this._preferNoWatermark,
      hideRatings
    };

    // ---- 单部：直接出图 ----
    if (selection.length) {
      this._isSingle = true;
      this._singleEntry = selection[0];
      // 版式按这条记录筛：没写短评就没有「金句」；存过的版式这条用不了就退回默认
      const model0 = posterModel.fromDailySingle(selection[0]);
      let style = posterIndex.defaultFor('single', null, model0);
      let stage = 'dark';
      try {
        style = posterIndex.resolve('single', wx.getStorageSync(SINGLE_STYLE_KEY), style, model0);
        if (wx.getStorageSync(SINGLE_STAGE_KEY) === 'light') stage = 'light';
      } catch (e) {}
      this._stage = stage;
      this._posterLayout = this._layoutTag(style);   // poster_view / poster_save 按版式上报
      // 新版式要用的：数字字体、「第 N 部」，和封面加载同时跑，不拖慢出图
      if (style !== 'classic') { ensureFonts(); this._loadOrdinal(); }
      Object.assign(patch, this._buildPosterData(selection.slice(0, 1)), {
        singleStyles: posterIndex.options('single', model0), singleStyle: style,
        singleStage: stage, stageOk: posterIndex.hasStage(style)
      });
      if (style !== 'classic') {
        const size = posterIndex.get(style).measure(posterModel.fromDailySingle(selection[0]));
        this._canvasW = size.width;
        this._canvasH = size.height;
      }
      Object.assign(patch, this._previewSizePatch(), { loading: false, singleMovie: true });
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
      // 改版前的配色存在 movieShareTheme：老用户选过暖金、青雾的，第一次打开新版还是那个颜色
      const savedPalette = wx.getStorageSync(RECEIPT_PALETTE_KEY) || wx.getStorageSync('movieShareTheme');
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
    else wx.redirectTo({ url: '/pages/daily/movie/index' });
  },

  // ================= 范围模式：取数 + 筛选 =================
  fetchAll() {
    wx.cloud.callFunction({
      name: 'syncDailyLog',
      data: { action: 'getAll', theme: 'movie' },
      success: res => {
        if (this._destroyed) return;
        const result = res && res.result;
        if (!result || !result.success) {
          toast.show(this, '加载失败');
          this.setData({ loading: false });
          return;
        }
        this._all = flattenMovies(result.days || []);
        this._applyRange();
        this.setData(Object.assign({ loading: false }, this._previewSizePatch()));
        this.maybeGenerate();
      },
      fail: err => {
        console.error('movie share getAll fail', err);
        if (this._destroyed) return;
        toast.show(this, '加载失败');
        this.setData({ loading: false });
      }
    });
  },

  // 范围文案 / 下一段是否可用 / 日历是否可选
  _rangePatch(mode, y, m) {
    if (mode === 'all') return { rangeMode: mode, rangeLabel: '全部', canNextRange: false, calendarOk: false };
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

  // 按当前范围筛出电影 → 重建 posterData（除日历外按「部」去重，与日历页统计口径一致）
  _applyRange(page = 1) {
    const { rangeMode, rangeYear, rangeMonth } = this.data;
    const prefix = rangeMode === 'month' ? `${rangeYear}-${pad2(rangeMonth)}` : String(rangeYear);
    const all = this._all || [];
    let list = rangeMode === 'all' ? all : all.filter(m => String(m.date || '').indexOf(prefix) === 0);
    this._rangeRaw = list;   // 新版式的 model 自己去重：观影日要按去重前的记录算
    if (this._layout() !== 'calendar') list = dedupeMovies(list);
    list.sort((a, b) => (a.date !== b.date) ? (a.date < b.date ? -1 : 1) : ((a.ts || 0) - (b.ts || 0)));
    const lead = rangeMode === 'month' ? `${rangeYear}年${rangeMonth}月` : `${rangeYear}年度`;
    const keepTitle = this.posterData ? (this.posterData.customTitle || '') : '';
    this._buildPosterData(list, page);
    const { movies, dense, posterPages, totalCount } = this.posterData;
    this.posterData.numericMonths = true;
    this.posterData.periodLead = rangeMode === 'all' ? '我的' : lead;
    if (rangeMode === 'all' || posterPages > 1) this.posterData.dateSpan = posterModel.allTimePeriod(this._rangeRaw).spanText;
    this.posterData.crossYear = list.length > 1 && String(list[0].date).slice(0, 4) !== String(list[list.length - 1].date).slice(0, 4);
    this.posterData.customTitle = keepTitle;
    this.safeSetData({
      empty: !totalCount, dense, largeList: dense && totalCount > 300,
      posterPage: page, posterPages, pageMovies: movies.length
    });
  },

  onPosterPage(e) {
    const { ready, isGenerating, posterPage, posterPages } = this.data;
    const dir = Number(e.currentTarget.dataset.dir);
    const page = posterPage + dir;
    if (!ready || isGenerating || Math.abs(dir) !== 1 || page < 1 || page > posterPages) return;
    this.setData({ ready: false });
    this._applyRange(page);
    this.generatePoster();
  },

  onRangeMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (!mode || mode === this.data.rangeMode || !this.data.ready) return;
    const patch = this._rangePatch(mode, this.data.rangeYear, this.data.rangeMonth);
    // 离开月度时日历退回整体
    if (!patch.calendarOk && this.data.posterLayout === 'calendar') patch.posterLayout = 'whole';
    this._reRange(patch);
  },

  onPrevRange() { this._stepRange(-1); },
  onNextRange() { if (this.data.canNextRange) this._stepRange(1); },

  _stepRange(dir) {
    if (!this.data.ready || this.data.rangeMode === 'all') return;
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

  // ---- 组装海报数据（标题/副标题/均分/逐部字段）；返回需要 setData 的补丁，由调用方合批 ----
  _buildPosterData(selection, posterPage = 1) {
    const totalCount = selection.length;
    const fullStats = MoviePosterDrawer.summarize(selection);
    const layout = this._layout();
    const classic = !this._isSingle && this._style() === 'classic' && layout !== 'calendar';
    const dense = classic && totalCount > 200;
    const posterPages = classic ? Math.max(1, Math.ceil(totalCount / MoviePosterDrawer.PAGE_SIZE)) : 1;
    if (posterPages > 1) {
      // 先按全量排星级，再均分，避免末张只剩一两部。
      if (layout === 'rating') selection = MoviePosterDrawer.orderByRating(selection);
      const boundary = i => Math.floor(i * totalCount / posterPages);
      selection = selection.slice(boundary(posterPage - 1), boundary(posterPage));
    } else if (!classic) {
      selection = selection.slice(0, 300);
    }
    const n = selection.length;
    let subtitle = '';
    if (n) {
      const first = selection[0].date;
      const last = selection[n - 1].date;
      if (n === 1) subtitle = `${ymOf(first)} · 共 1 部`;
      else if (ymOf(first) === ymOf(last)) subtitle = `${ymOf(first)} · 共 ${n} 部`;
      else subtitle = `${ymOf(first)} - ${ymOf(last)} · 共 ${n} 部`;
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
      // 绘制器的通用字段：署名行 + 标签胶囊（单部封面海报用），每日读书传的是「作者」+ 阅读进度
      byline: m.director ? `导演 ${m.director}` : '',
      tags: Array.isArray(m.genres) ? m.genres : [],
      dateLabel: formatDateCN(m.date),
      watchDateText: watchDateOf(m.date),
      rating: Number(m.rating) || 0,
      moodEmoji: m.moodEmoji || '',
      moodLabel: m.moodLabel || '',
      note: m.note || '',
      platformRatings: m.platformRatings || []
    }));
    this.posterData = { title: '我的观影记录', subtitle, avgText, movies, customTitle: '', periodLead: '', totalCount, fullStats, dense, posterPage, posterPages };

    // 单部电影：记住完整平台评分，按开关整体隐藏
    let hasRatings = false;
    if (this._isSingle && n) {
      this._rawRatings = movies[0].platformRatings || [];
      hasRatings = this._rawRatings.length > 0;
      this._applyRatingsFilter();
    }
    const size = this._isSingle
      ? MoviePosterDrawer.computeSize(Math.max(1, n))
      : MoviePosterDrawer.computeLayoutSize(layout, movies, this.posterData);
    this._canvasW = size.width;
    this._canvasH = size.height;
    return { hasRatings };
  },

  // 计算预览尺寸：宽 = 页面内容宽（与上方选项面板左右对齐）。单部用固定高度的预览槽
  // （= previewW*1.5，容纳 3:4 与原始海报比例），画布在槽内居中——切换比例时下方控件不跳动。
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
    this.setData({ posterLayout: layout, ready: false });
    this._applyRange();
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

  // 依据开关整体隐藏单部电影的平台评分卡（豆瓣/IMDb/烂番茄，改写 posterData 供绘制器读取）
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
    this.setData({ rangeStyle: id, stageOk: posterIndex.hasStage(id), ready: false });
    this._applyRange();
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

  // 「我记录的第 N 部」：拉全量记录数这一条之前（含）有几条。只拉一次；失败 / 超时就不画序号
  _loadOrdinal() {
    if (this._ordinalP) return this._ordinalP;
    this._ordinalP = new Promise(resolve => {
      wx.cloud.callFunction({
        name: 'syncDailyLog',
        data: { action: 'getAll', theme: 'movie' },
        success: res => {
          const r = res && res.result;
          if (!r || !r.success) return resolve(null);
          resolve(posterModel.ordinalOf(flattenMovies(r.days || []), this._singleEntry));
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
      ordinal, hideRatings: this._hideRatings, ...this._displayOptions()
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
      hideTitle: this.data.dense || !this.data.showFilmTitle,
      hideScore: lockScore ? false : !(this.data.largeList ? this.data.largeRating : this.data.showRating),
      hideWatermark: this.data.hideWatermark && adConfig.isAdFree()
    };
  },

  // 范围海报新版式的数据：这段时间的记录
  _rangeModel() {
    const { rangeMode, rangeYear, rangeMonth } = this.data;
    return posterModel.fromDailyRange(this._rangeRaw || [], {
      mode: rangeMode, year: rangeYear, month: rangeMonth,
      dedupe: dedupeMovies,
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

  // 经典下的排法（单部没有这个概念，恒为 whole；新版式不用它，也恒为 whole；日历只在月度下生效）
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

  // 依据模式确定画布尺寸：raw 单部跟随海报真实比例（不裁切）；长图版式高随内容；其余走 3:4
  _resolveCanvasSize() {
    const layout = this._layout();
    const movies = this.posterData.movies;
    const base = this._isSingle
      ? MoviePosterDrawer.computeSize(Math.max(1, movies.length))
      : MoviePosterDrawer.computeLayoutSize(layout, movies, this.posterData);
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
    if (this.data.previewPath) this.safeSetData({ previewPath: '' });
    try {
      const canvas = await new Promise((resolve, reject) => {
        wx.createSelectorQuery().in(this).select('#movieCard').fields({ node: true, size: true }).exec(res => {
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
      // 新版式只要画得到的那几张，年度几百部不用全等
      const coverList = rangeModel
        ? Array.from(new Set(posterIndex.get(style).coverFilms(rangeModel)))
        : this.posterData.movies;
      // 大片单先画底图，封面加载一张就画一张，不同时持有几百张原图。
      const jobs = this.posterData.dense ? new Map() : null;
      if (jobs) this._coverNodes = {};
      else await this._ensureCovers(canvas, ctx, coverList);
      if (this._destroyed) return;

      let next = null;
      if (rangeModel) next = await this._prepareRange(style, rangeModel);
      else if (style !== 'classic') next = await this._prepareStyle(style);
      else this.posterData.fontsReady = await ensureFonts();
      if (this._destroyed) return;

      // 封面就绪后再定画布尺寸（raw 单部要用海报真实比例），随后同步预览框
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
        const drawer = new MoviePosterDrawer(canvas, ctx, this._canvasW, this._canvasH);
        drawer.draw({ ...this.posterData, ...this._displayOptions(), coverJobs: jobs }, this._coverNodes, this.data.receiptPalette, this._layout());
        if (jobs) {
          await this._ensureCovers(canvas, ctx, coverList, (movie, node) => jobs.get(movie)(node));
          if (this._destroyed) return;
        }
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
      this.safeSetData({ ready: true, previewPath: jobs ? this._previewTemp : '' });
      if (this._titleDirty) { this._titleDirty = false; this.onTitleCommit(); }
    } catch (err) {
      console.error('movie share render fail', err);
      this._rendered = false;
      if (!this._destroyed) {
        toast.show(this, '生成失败');
        this.safeSetData({ ready: true, coverText: '' });   // 别把控件锁死，让用户能换个范围/版式再试
      }
    }
  },

  // 加载缺失的封面为 image 节点（并发加载、只认 cloud:// 封面，见 utils/posterCovers.js）；
  // 要加载的多于 12 张时，忙碌提示显示进度，年度海报不至于干等。
  async _ensureCovers(canvas, ctx, movies, onCover) {
    const size = { width: this._canvasW, height: this._canvasH };
    // CanvasHelper 也会缓存解码后的图片。逐张绘制时只在单次加载中使用它。
    const helper = onCover ? null : new CanvasHelper(canvas, ctx, size);
    await ensureCoverNodes({
      movies,
      nodes: this._coverNodes,
      onCover,
      getTempFileURL: fileList => wx.cloud.getTempFileURL({ fileList }),
      load: url => helper ? helper.loadImage(url, 2) : new CanvasHelper(canvas, ctx, size).loadImage(url, 2, { directLocal: true }),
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
      console.error('movie share save fail', err);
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

  _pageSuffix() {
    const { posterPage, posterPages } = this.data;
    return posterPages > 1 ? `（第 ${posterPage}/${posterPages} 张）` : '';
  },

  onShareAppMessage() {
    const movies = (this.posterData && this.posterData.movies) || [];
    const count = (this.posterData && this.posterData.totalCount) || movies.length;
    let title = '我的每日观影海报，来标记吧做同款';
    if (this._isSingle && this.data.showFilmTitle && movies[0] && movies[0].title) {
      title = `刚看完《${movies[0].title}》，分享我的电影票根`;
    } else if (!this._isSingle && movies.length > 0) {
      const period = this.data.rangeMode === 'year' ? `${this.data.rangeYear} 年` : `${this.data.rangeMonth} 月`;
      title = this.data.rangeMode === 'all'
        ? `我一共看了 ${count} 部电影，这是我的观影海报`
        : `我 ${period}看了 ${count} 部电影，这是我的观影海报`;
    }
    return {
      title: title + this._pageSuffix(),
      path: '/pages/daily/movie/index',
      imageUrl: this._previewTemp || ''
    };
  },

  onShareTimeline() {
    const movies = (this.posterData && this.posterData.movies) || [];
    const count = (this.posterData && this.posterData.totalCount) || movies.length;
    const title = this._isSingle && this.data.showFilmTitle && movies[0] && movies[0].title
      ? `刚看完《${movies[0].title}》，分享我的电影票根`
      : movies.length > 0
        ? `我记录了 ${count} 部电影，来看看我的观影海报`
        : '用标记吧记录每日观影，生成专属电影票根';
    const message = { title: title + this._pageSuffix(), query: '' };
    if (this.data.posterPages > 1 && this._previewTemp) message.imageUrl = this._previewTemp;
    return message;
  }
});
