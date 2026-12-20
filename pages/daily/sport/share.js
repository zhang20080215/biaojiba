const toast = require('../../../utils/dailyToast.js');
const rewardedSaveGate = require('../../../utils/rewardedSaveGate.js');
const SportPosterDrawer = require('../../../utils/sportPosterDrawer.js');
const { getNavMetrics, getWindowInfoCompat, todayStr, formatDateCN, flattenSports } = require('./common.js');

const { buildSportYear, drawSportYear, sportHighlight, posterHeight } = require('./annualPoster');

const CANVAS_W = 1080;
const CANVAS_H = 1440;
const WEEK_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const THEME_STORAGE_KEY = 'sportShareTheme';

// 右下角运动插画池 —— 把图片放进 pages/daily/sport/illus/ 后，在这里登记文件路径即可。
// 要求：PNG 透明底、四周裁紧；建议宽≈720px。留空则不画插画（海报照常居中）。
// 选图按日期稳定（同一天每次出图一致，便于反复分享）。
const SPORT_ILLUS = [
  // '/pages/daily/sport/illus/run.png',
  // '/pages/daily/sport/illus/kettlebell.png',
  // '/pages/daily/sport/illus/benchpress.png',
];

function pickIllus(dateStr) {
  if (!SPORT_ILLUS.length) return null;
  let sum = 0;
  for (let i = 0; i < String(dateStr).length; i++) sum += String(dateStr).charCodeAt(i);
  return SPORT_ILLUS[sum % SPORT_ILLUS.length];
}

// 运动向激励短句池（按日期稳定取一句，便于分享）
const CHEERS = [
  '坚持，是看得见的复利',
  '今天的汗水，明天的底气',
  '动起来，就已经赢了一半',
  '自律给我自由',
  '日拱一卒，不负光阴',
  '把运动变成习惯，把习惯变成热爱',
  '强大的身体，藏着自律的灵魂'
];

function weekdayOf(dateStr) {
  const p = String(dateStr || '').split('-').map(Number);
  if (p.length < 3 || p.some(isNaN)) return '';
  return WEEK_CN[new Date(p[0], p[1] - 1, p[2]).getDay()];
}

function pickCheer(dateStr) {
  let sum = 0;
  for (let i = 0; i < String(dateStr).length; i++) sum += String(dateStr).charCodeAt(i);
  return CHEERS[sum % CHEERS.length];
}

Page({
  data: {
    toast: { show: false, text: '', icon: '' },
    statusBarHeight: 20,
    navBarHeight: 48,
    navOffset: 68,

    date: '',
    year: 0,
    format: 'cover',
    error: '',
    empty: false,
    loading: true,
    ready: false,
    previewW: 300,
    previewH: 400,
    isGenerating: false,
    needRewardedAd: false,

    themes: SportPosterDrawer.THEMES,   // [{ id, name, swatch }]
    themeId: SportPosterDrawer.DEFAULT_THEME
  },

  posterData: null,
  _ready: false,
  _rendered: false,
  _destroyed: false,

  // 页面已卸载后禁止再 setData，避免 "parent not found" 报错
  safeSetData(obj) {
    if (this._destroyed) return;
    this.setData(obj);
  },

  onUnload() {
    this._destroyed = true;
  },

  onLoad(options) {
    const nav = getNavMetrics();
    const today = todayStr();
    const date = (options && options.date) || today;
    const thisYear = Number(today.slice(0, 4));
    const requested = Number(options && options.year);
    const year = options && options.year
      ? (Number.isInteger(requested) && requested >= 1970 && requested <= thisYear ? requested : thisYear)
      : 0;
    // 年度预览预留版式、配色及操作栏空间，单日卡片保持原尺寸。
    const win = getWindowInfoCompat();
    const screenW = win.windowWidth || 375;
    const safe = win.safeArea ? Math.max(0, win.screenHeight - win.safeArea.bottom) || 0 : 0;
    const space = (win.windowHeight || 700) - nav.navOffset - safe - screenW * 440 / 750;
    const previewW = year ? Math.floor(Math.min(screenW * .91, Math.max(218, space * .75), 460))
      : Math.min(Math.round(screenW * 0.84), 340);
    const previewH = Math.round(previewW * CANVAS_H / CANVAS_W);
    // 上次选过的主题色（本地记住），无则用默认
    let themeId = SportPosterDrawer.DEFAULT_THEME;
    try {
      const saved = wx.getStorageSync(THEME_STORAGE_KEY);
      if (saved && this.data.themes.some(t => t.id === saved)) themeId = saved;
    } catch (e) {}
    this.setData({
      statusBarHeight: nav.statusBarHeight,
      navBarHeight: nav.navBarHeight,
      navOffset: nav.navOffset,
      previewW,
      previewH,
      date,
      year,
      themeId
    });
    wx.setNavigationBarColor({ frontColor: '#000000', backgroundColor: '#FAFBFF' });
    wx.setNavigationBarTitle({ title: year ? '我的年度运动海报' : '分享运动卡片' });
    rewardedSaveGate.refreshHint(this);
    if (year) this.fetchYear();
    else this.fetchDay();
  },

  onReady() {
    // 首屏渲染完成后才允许出图（与 growth/result 一致：在视图树稳定后再查 canvas 节点绘制）
    this._ready = true;
    this.maybeGenerate();
  },

  onBack() {
    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.redirectTo({ url: '/pages/daily/sport/index' });
  },

  onShareAppMessage() {
    if (this.data.year && this.data.ready) {
      const hero = sportHighlight(this.posterData);
      return {
        title: this.data.year + ' 年，' + (this.data.format === 'cover'
          ? hero.title + ' ' + hero.value + ' ' + hero.unit
          : '我的运动小票，共 ' + this.posterData.total + ' 次'),
        path: '/pages/daily/sport/index',
        imageUrl: this._shareThumb || this._previewTemp
      };
    }
    return {
      title: '我的每日运动打卡',
      path: '/pages/daily/sport/index'
    };
  },

  // 切换主题色：更新选中态 → 本地记住 → 用新配色重绘 canvas
  onPickTheme(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || id === this.data.themeId) return;
    // 卡片还没首次出图，或正在重绘，先不响应（避免并发查节点）
    if (!this.data.ready || this.data.isGenerating || !this.posterData) return;
    try { wx.setStorageSync(THEME_STORAGE_KEY, id); } catch (err) {}
    this.setData({ themeId: id, ready: false });
    return this.generatePoster();
  },

  onPickFormat(e) {
    const format = e.currentTarget.dataset.format;
    if (!this.data.year || !this.data.ready || this.data.isGenerating ||
        !['cover', 'receipt'].includes(format) || format === this.data.format) return;
    const previewH = Math.round(this.data.previewW * posterHeight(this.posterData, format) / CANVAS_W);
    this.setData({ format, previewH, ready: false });
    return this.generatePoster();
  },

  async fetchYear() {
    const year = this.data.year;
    this.safeSetData({ loading: true, error: '', empty: false, ready: false });
    try {
      const response = await wx.cloud.callFunction({
        name: 'syncDailyLog', data: { action: 'getYear', theme: 'sport', year }
      });
      if (this._destroyed) return;
      const result = response && response.result;
      if (!result || !result.success || !Array.isArray(result.days)) throw new Error('getYear failed');
      const summary = buildSportYear(result.days, year);
      if (!summary.total) {
        this.safeSetData({ loading: false, empty: true });
        return;
      }
      this.posterData = summary;
      const previewH = Math.round(this.data.previewW * posterHeight(summary, this.data.format) / CANVAS_W);
      this.safeSetData({ loading: false, previewH });
      this.maybeGenerate();
    } catch (_) {
      this.safeSetData({ loading: false, error: '运动记录加载失败' });
    }
  },

  onRetry() {
    if (this.data.loading || !this.data.error) return;
    if (this.posterData) {
      this.setData({ error: '' }, () => this.maybeGenerate());
    } else if (this.data.year) {
      this.fetchYear();
    } else {
      this.setData({ error: '', loading: true });
      this.fetchDay();
    }
  },

  fetchDay() {
    const date = this.data.date;
    wx.cloud.callFunction({
      name: 'syncDailyLog',
      data: { action: 'getRange', theme: 'sport', from: date, to: date },
      success: res => {
        if (this._destroyed) return;
        const result = res && res.result;
        const days = (result && result.days) || [];
        const entries = flattenSports(days);
        if (!entries.length) {
          wx.showModal({
            title: '没有记录',
            content: '这一天还没有运动记录',
            showCancel: false,
            success: () => this.onBack()
          });
          return;
        }
        this.posterData = {
          dateLabel: formatDateCN(date),
          weekdayLabel: weekdayOf(date),
          count: entries.length,
          entries: entries.map(e => ({
            category: e.category,
            icon: e.icon,
            typeName: e.typeName,
            duration: e.duration,
            distance: e.distance,
            distanceUnit: e.distanceUnit,
            sets: e.sets,
            reps: e.reps,
            weight: e.weight
          })),
          cheer: pickCheer(date)
        };
        this.safeSetData({ loading: false });
        this.maybeGenerate();
      },
      fail: err => {
        if (this._destroyed) return;
        console.error('sport share getRange fail', err);
        this.safeSetData({ loading: false, error: '运动记录加载失败' });
      }
    });
  },

  // 仅当「首屏已渲染」且「数据已就绪」时才出图，且只出一次
  maybeGenerate() {
    if (this._rendered || this._destroyed) return;
    if (!this._ready || !this.posterData) return;
    this._rendered = true;
    this.generatePoster();
  },

  // 查节点 → 绘制 → 导出 → 预览（与 growth/result 同步骤，避免渲染期 setData 竞态）
  async generatePoster() {
    try {
      const canvas = await new Promise((resolve, reject) => {
        wx.createSelectorQuery().in(this).select('#sportCard').fields({ node: true, size: true }).exec(res => {
          if (!res || !res[0] || !res[0].node) reject(new Error('Canvas 节点获取失败'));
          else resolve(res[0].node);
        });
      });
      if (this._destroyed) return;
      canvas.width = CANVAS_W;
      canvas.height = this.data.year ? posterHeight(this.posterData, this.data.format) : CANVAS_H;
      const ctx = canvas.getContext('2d');

      if (this.data.year) {
        drawSportYear(ctx, this.posterData, this.data.themeId, this.data.format);
      } else {
        const illus = await this._loadIllus(canvas, pickIllus(this.data.date));
        if (this._destroyed) return;
        new SportPosterDrawer(canvas, ctx, CANVAS_W, CANVAS_H).draw(this.posterData, illus, this.data.themeId);
      }

      // 双帧让 Canvas 2D 把绘制提交到 bitmap，避免导出空白
      await new Promise(resolve => {
        canvas.requestAnimationFrame(() => canvas.requestAnimationFrame(resolve));
      });
      if (this._destroyed) return;
      // canvas 已直接显示在屏幕上；再导出一份临时文件供「保存到相册」用
      const res = await wx.canvasToTempFilePath({ canvas, fileType: 'png', quality: 1 });
      if (this._destroyed) return;
      this._previewTemp = res.tempFilePath;
      this._shareThumb = '';
      this.safeSetData({ ready: true });
      if (this.data.year) this.prepareShareThumb(canvas, res.tempFilePath);
    } catch (err) {
      console.error('sport share render fail', err);
      this._rendered = false;
      this.safeSetData({ ready: false, error: '海报生成失败' });
    }
  },

  // 好友分享使用横向缩略图，长海报按原比例缩放。
  async prepareShareThumb(canvas, path) {
    if (!wx.createOffscreenCanvas) return;
    try {
      const thumb = wx.createOffscreenCanvas({ type: '2d', width: 750, height: 600 });
      const ctx = thumb.getContext('2d');
      ctx.fillStyle = '#e9edfa';
      ctx.fillRect(0, 0, 750, 600);
      const width = Math.round(576 * canvas.width / canvas.height);
      ctx.drawImage(canvas, Math.round((750 - width) / 2), 12, width, 576);
      const file = await wx.canvasToTempFilePath({ canvas: thumb, fileType: 'jpg', quality: .92 });
      if (!this._destroyed && this._previewTemp === path) this._shareThumb = file.tempFilePath;
    } catch (_) { /* 不支持离屏画布时直接分享原图。 */ }
  },

  // 加载本地插画为 canvas Image；无路径或失败都返回 null（海报照常出图）
  _loadIllus(canvas, path) {
    return new Promise(resolve => {
      if (!path || !canvas || !canvas.createImage) return resolve(null);
      const img = canvas.createImage();
      img.onload = () => resolve(img);
      img.onerror = () => { console.warn('sport illus load fail:', path); resolve(null); };
      img.src = path;
    });
  },

  async saveImage() {
    if (this.data.isGenerating) return;
    if (!this.data.ready || !this._previewTemp) {
      toast.show(this, '图片还没生成好');
      return;
    }
    this.setData({ isGenerating: true });
    try {
      const hasGrant = await rewardedSaveGate.ensureGrant(this);
      if (!hasGrant || this._destroyed) return;
      await wx.saveImageToPhotosAlbum({ filePath: this._previewTemp });
      if (!this._destroyed) toast.show(this, '已保存到相册', { icon: 'success' });
    } catch (err) {
      if (this._destroyed) return;
      console.error('sport share save fail', err);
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
  }
});
