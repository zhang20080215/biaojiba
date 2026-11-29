const userStore = require('../../utils/userStore.js');
const rewardedSaveGate = require('../../utils/rewardedSaveGate.js');
const palette = require('../../utils/daily/palette.js');
const { ensureFonts } = require('../../utils/poster/fonts.js');
const { NUM_FAMILY } = require('../../utils/poster/tokens.js');
const { track, trackShare } = require('../../utils/track.js');

Page({
  data: {
    themeClass: 'theme-green',
    headerPadTop: 44,
    menuBtnHeight: 32,
    userInfo: null,
    mode: 'mine', // 'mine' | 'compare'
    fromShareId: '',
    loading: true,
    error: '',
    unlocked: false,
    count: 0,
    minFilms: 30,
    remaining: 30,
    progressPercent: 0,
    snapshot: null,
    serialNo: '0000',
    topGenresText: '',
    friend: null,
    mySnapshot: null,
    compatibility: null,
    needRewardedAd: false,
    savingPoster: false
  },

  onLoad(options) {
    let headerPadTop = 44, menuBtnHeight = 32;
    try {
      const mb = wx.getMenuButtonBoundingClientRect();
      if (mb && mb.top > 0) { headerPadTop = mb.top; menuBtnHeight = mb.height || 32; }
    } catch (e) {}
    const fromShareId = (options && options.from) || '';
    this.setData({
      themeClass: palette.currentClass(),
      headerPadTop,
      menuBtnHeight,
      userInfo: userStore.getUserInfo(),
      fromShareId,
      mode: fromShareId ? 'compare' : 'mine'
    });
    rewardedSaveGate.refreshHint(this);
    this.loadPage();
  },

  onShow() {
    const themeClass = palette.currentClass();
    const userInfo = userStore.getUserInfo();
    if (this.data.themeClass !== themeClass || userInfo !== this.data.userInfo) {
      this.setData({ themeClass, userInfo });
    }
  },

  onUnload() { this._destroyed = true; },

  onBack() {
    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.switchTab({ url: '/pages/category/category' });
  },

  async loadPage() {
    this.setData({ loading: true, error: '' });
    if (this.data.mode === 'compare' && this.data.fromShareId) {
      await this._loadCompare(this.data.fromShareId);
    } else {
      await this._loadMine(false);
    }
  },

  onRetry() { this.loadPage(); },

  async _loadCompare(shareId) {
    try {
      const res = await wx.cloud.callFunction({ name: 'moviePersona', data: { action: 'compare', shareId } });
      const r = res && res.result;
      if (!r || !r.success) {
        this.setData({ loading: false, error: (r && r.error) || '加载好友观影人格失败' });
        return;
      }
      if (r.friend && r.friend.isSelf) {
        this.setData({ mode: 'mine' });
        await this._loadMine(false);
        return;
      }
      this.setData({
        loading: false,
        friend: r.friend,
        mySnapshot: r.mySnapshot || null,
        compatibility: r.compatibility || null
      });
    } catch (e) {
      this.setData({ loading: false, error: '网络异常，请稍后重试' });
    }
  },

  async _loadMine(forceCompute) {
    try {
      if (!forceCompute) {
        const res = await wx.cloud.callFunction({ name: 'moviePersona', data: { action: 'get' } });
        const r = res && res.result;
        if (r && r.success && r.exists && r.snapshot) {
          this._applyMineSnapshot(r.snapshot);
          return;
        }
      }
      const user = this.data.userInfo || userStore.getUserInfo() || {};
      const comp = await wx.cloud.callFunction({
        name: 'moviePersona',
        data: { action: 'compute', nickname: user.nickName || '', avatarUrl: user.avatarUrl || '' }
      });
      const cr = comp && comp.result;
      if (!cr || !cr.success) {
        this.setData({ loading: false, error: (cr && cr.error) || '计算观影人格失败' });
        return;
      }
      if (!cr.unlocked) {
        const pct = Math.min(100, Math.round(((cr.count || 0) / (cr.minFilms || 30)) * 100));
        this.setData({
          loading: false, unlocked: false,
          count: cr.count || 0, minFilms: cr.minFilms || 30, remaining: cr.remaining || 0, progressPercent: pct
        });
        return;
      }
      this._applyMineSnapshot(cr.snapshot);
      track('persona_compute', { title: cr.snapshot.persona && cr.snapshot.persona.title, count: cr.snapshot.count });
    } catch (e) {
      this.setData({ loading: false, error: '网络异常，请稍后重试' });
    }
  },

  _applyMineSnapshot(snapshot) {
    const genres = (snapshot && snapshot.persona && snapshot.persona.topGenres) || [];
    const serialNo = String(snapshot.count || 0).padStart(4, '0');
    this.setData({
      loading: false,
      unlocked: true,
      snapshot,
      serialNo,
      topGenresText: genres.join(' · ')
    });
  },

  async onGenerateMine() {
    this.setData({ loading: true, error: '' });
    const user = this.data.userInfo || userStore.getUserInfo() || {};
    try {
      const comp = await wx.cloud.callFunction({
        name: 'moviePersona',
        data: { action: 'compute', nickname: user.nickName || '', avatarUrl: user.avatarUrl || '' }
      });
      const cr = comp && comp.result;
      if (!cr || !cr.success) { this.setData({ loading: false, error: (cr && cr.error) || '计算失败' }); return; }
      if (!cr.unlocked) {
        const pct = Math.min(100, Math.round(((cr.count || 0) / (cr.minFilms || 30)) * 100));
        this.setData({ mode: 'mine', loading: false, unlocked: false, count: cr.count || 0, minFilms: cr.minFilms || 30, remaining: cr.remaining || 0, progressPercent: pct });
        return;
      }
      await this._loadCompare(this.data.fromShareId);
    } catch (e) {
      this.setData({ loading: false, error: '网络异常，请稍后重试' });
    }
  },

  onSwitchToMine() { this.setData({ mode: 'mine' }); this._loadMine(false); },
  onRecompute() { this.setData({ loading: true, error: '' }); this._loadMine(true); },
  onGoDoubanList() { wx.navigateTo({ url: '/pages/douban/list/list' }); },
  onGoDoubanImport() { wx.navigateTo({ url: '/pages/doubanImport/index' }); },

  async onSavePoster() {
    if (this.data.savingPoster || !this.data.snapshot) return;
    const ok = await rewardedSaveGate.ensureGrant(this);
    if (!ok) return;
    this.setData({ savingPoster: true });
    wx.showLoading({ title: '生成票根海报中…', mask: true });
    try {
      const fontsReady = await ensureFonts();
      const filePath = await this._drawPoster(this.data.snapshot, fontsReady);
      await new Promise((resolve, reject) => {
        wx.saveImageToPhotosAlbum({ filePath, success: resolve, fail: reject });
      });
      wx.hideLoading();
      wx.showToast({ title: '已保存到相册', icon: 'success' });
    } catch (err) {
      wx.hideLoading();
      const msg = (err && err.errMsg) || '';
      if (/auth deny|authorize/i.test(msg)) {
        wx.showModal({ title: '需要相册权限', content: '请允许保存图片到相册', confirmText: '去设置', success: r => { if (r.confirm) wx.openSetting(); } });
      } else {
        wx.showToast({ title: '保存失败，请重试', icon: 'none' });
      }
    } finally {
      if (!this._destroyed) this.setData({ savingPoster: false });
    }
  },

  _drawPoster(snapshot, fontsReady) {
    return new Promise((resolve, reject) => {
      const q = wx.createSelectorQuery().in(this);
      q.select('#personaCanvas').fields({ node: true }).exec(res => {
        const canvas = res && res[0] && res[0].node;
        if (!canvas) { reject(new Error('Canvas 不可用')); return; }
        const W = 1080, H = 1440;
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext('2d');
        const p = palette.current();
        const numFont = fontsReady ? NUM_FAMILY : 'sans-serif';
        const persona = snapshot.persona;

        // 1. 暖纸质感背景（与全站主题色零色差）
        const bgTop = palette.mix(p.tint, '#FFFFFF', 0.25);
        const bgBot = palette.mix(p.hero, '#F7F4EC', 0.65);
        const grad = ctx.createLinearGradient(0, 0, W, H);
        grad.addColorStop(0, bgTop);
        grad.addColorStop(1, bgBot);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, W, H);

        // 柔和装饰圆
        ctx.fillStyle = '#FFFFFF';
        ctx.globalAlpha = 0.26;
        ctx.beginPath(); ctx.arc(W - 80, 120, 260, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(90, H - 140, 220, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1;

        // 2. 电影票根主卡（含左右半圆打孔缺口）
        const pad = 72, cardX = pad, cardY = 104, cardW = W - pad * 2, cardH = H - 228;
        const notchY = 548, notchR = 26;

        ctx.save();
        ctx.shadowColor = 'rgba(40, 32, 18, 0.10)';
        ctx.shadowBlur = 40;
        ctx.shadowOffsetY = 16;
        ctx.fillStyle = '#FFFEFA';
        this._ticketPath(ctx, cardX, cardY, cardW, cardH, 36, notchY, notchR);
        ctx.fill();
        ctx.restore();

        ctx.strokeStyle = 'rgba(0, 0, 0, 0.05)';
        ctx.lineWidth = 2;
        this._ticketPath(ctx, cardX, cardY, cardW, cardH, 36, notchY, notchR);
        ctx.stroke();

        // 顶部编号 + 印章
        const innerX = cardX + 60, innerW = cardW - 120;
        ctx.fillStyle = p.inkMuted;
        ctx.font = `700 24px ${numFont}`;
        ctx.fillText(`MARKBAR ARCHIVE · NO.${String(snapshot.count || 0).padStart(4, '0')}`, innerX, cardY + 76);

        // 倾斜印章
        if (persona.badges && persona.badges[0]) {
          ctx.save();
          ctx.translate(cardX + cardW - 155, cardY + 76);
          ctx.rotate(-0.08);
          ctx.font = 'bold 26px sans-serif';
          const stw = ctx.measureText(persona.badges[0]).width;
          ctx.strokeStyle = p.accent;
          ctx.lineWidth = 3;
          this._roundRect(ctx, -stw / 2 - 22, -26, stw + 44, 52, 10);
          ctx.stroke();
          ctx.fillStyle = p.accent;
          ctx.fillText(persona.badges[0], -stw / 2, 10);
          ctx.restore();
        }

        // 主人格标题
        ctx.fillStyle = p.heroInk;
        ctx.font = 'bold 76px sans-serif';
        ctx.fillText(persona.title || '', innerX, cardY + 196);

        // 双特征胶囊
        let bx = innerX;
        (persona.badges || []).forEach(b => {
          ctx.font = 'bold 28px sans-serif';
          const tw = ctx.measureText(b).width;
          ctx.fillStyle = p.tint;
          this._roundRect(ctx, bx, cardY + 234, tw + 44, 52, 26);
          ctx.fill();
          ctx.fillStyle = p.accent;
          ctx.fillText(b, bx + 22, cardY + 269);
          bx += tw + 62;
        });

        // 简介
        ctx.fillStyle = p.inkSoft;
        ctx.font = '30px sans-serif';
        const desc = persona.desc || '';
        ctx.fillText(desc.slice(0, 24), innerX, cardY + 344);
        if (desc.length > 24) ctx.fillText(desc.slice(24, 48), innerX, cardY + 392);

        // 虚线撕口
        ctx.save();
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.12)';
        ctx.lineWidth = 2;
        ctx.setLineDash([12, 10]);
        ctx.beginPath();
        ctx.moveTo(cardX + notchR + 18, notchY);
        ctx.lineTo(cardX + cardW - notchR - 18, notchY);
        ctx.stroke();
        ctx.restore();

        // 四轴刻度标尺
        let y = notchY + 76;
        (persona.axes || []).forEach(ax => {
          ctx.fillStyle = p.ink;
          ctx.font = 'bold 30px sans-serif';
          ctx.fillText(ax.name, innerX, y);
          ctx.fillStyle = p.inkSoft;
          ctx.font = `500 24px ${numFont}, sans-serif`;
          const vw = ctx.measureText(ax.valueText).width;
          ctx.fillText(ax.valueText, innerX + innerW - vw, y);

          ctx.fillStyle = p.tint;
          this._roundRect(ctx, innerX, y + 22, innerW, 16, 8);
          ctx.fill();

          // 三道刻度线
          [0.25, 0.5, 0.75].forEach(t => {
            ctx.fillStyle = t === 0.5 ? 'rgba(0,0,0,0.18)' : 'rgba(0,0,0,0.08)';
            ctx.fillRect(innerX + innerW * t - 1, y + (t === 0.5 ? 16 : 19), 2, t === 0.5 ? 28 : 22);
          });

          const dx = innerX + (innerW * (ax.percent || 50)) / 100;
          ctx.fillStyle = p.accent;
          ctx.beginPath(); ctx.arc(dx, y + 30, 17, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 5; ctx.stroke();

          ctx.fillStyle = p.inkMuted;
          ctx.font = '22px sans-serif';
          ctx.fillText(ax.leftLabel, innerX, y + 76);
          const rw = ctx.measureText(ax.rightLabel).width;
          ctx.fillText(ax.rightLabel, innerX + innerW - rw, y + 76);
          y += 140;
        });

        // 底部摘要条
        const footY = cardY + cardH - 60;
        ctx.fillStyle = p.inkMuted;
        ctx.font = `500 24px ${numFont}, sans-serif`;
        const meta = [`已看 ${snapshot.count} 部电影`, (persona.topGenres || []).slice(0, 2).join(' · '), persona.topDecade].filter(Boolean).join('  |  ');
        ctx.fillText(meta, innerX, footY);

        // 页脚合规署名
        ctx.fillStyle = p.heroSoft;
        ctx.font = '25px sans-serif';
        const sign = '使用小程序「标记吧」生成';
        const sw = ctx.measureText(sign).width;
        ctx.fillText(sign, (W - sw) / 2, H - 52);

        wx.canvasToTempFilePath({ canvas, fileType: 'jpg', quality: 0.92, success: r => resolve(r.tempFilePath), fail: reject });
      });
    });
  },

  _ticketPath(ctx, x, y, w, h, r, ny, nr) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, ny - nr);
    ctx.arc(x + w, ny, nr, -Math.PI / 2, Math.PI / 2, true);
    ctx.lineTo(x + w, y + h - r);
    ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h);
    ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, ny + nr);
    ctx.arc(x, ny, nr, Math.PI / 2, -Math.PI / 2, true);
    ctx.lineTo(x, y + r);
    ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
  },

  _roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  },

  onShareAppMessage() {
    trackShare('persona', 'appmsg', this.route);
    const snap = this.data.snapshot || this.data.mySnapshot;
    if (snap && snap.shareId && snap.persona) {
      return { title: `我的观影人格是【${snap.persona.title}】，测测我们看电影有多合拍？`, path: `/pages/persona/index?from=${snap.shareId}` };
    }
    return { title: '测测你的观影人格，看看和好友看电影有多合拍', path: '/pages/persona/index' };
  },

  onShareTimeline() {
    trackShare('persona', 'timeline', this.route);
    const snap = this.data.snapshot || this.data.mySnapshot;
    if (snap && snap.shareId && snap.persona) {
      return { title: `我的观影人格是【${snap.persona.title}】，测测我们看电影有多合拍？`, query: `from=${snap.shareId}` };
    }
    return { title: '测测你的观影人格与好友合拍度', query: '' };
  }
});
