const { buildAnnualSummary } = require('../../utils/annualReport.js');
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
    year: 2026,
    loading: true,
    error: '',
    report: null,
    needRewardedAd: false,
    savingPoster: false
  },

  onLoad(options) {
    let headerPadTop = 44, menuBtnHeight = 32;
    try {
      const mb = wx.getMenuButtonBoundingClientRect();
      if (mb && mb.top > 0) { headerPadTop = mb.top; menuBtnHeight = mb.height || 32; }
    } catch (e) {}
    const year = Number(options && options.year) || new Date().getFullYear();
    this.setData({ themeClass: palette.currentClass(), headerPadTop, menuBtnHeight, year });
    rewardedSaveGate.refreshHint(this);
    this.loadReport();
  },

  onShow() {
    const cls = palette.currentClass();
    if (this.data.themeClass !== cls) this.setData({ themeClass: cls });
  },

  onUnload() { this._destroyed = true; },

  onBack() {
    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.switchTab({ url: '/pages/category/category' });
  },

  async loadReport() {
    this.setData({ loading: true, error: '' });
    try {
      const [mvRes, rdRes, psRes] = await Promise.allSettled([
        wx.cloud.callFunction({ name: 'syncDailyLog', data: { action: 'getAll', theme: 'movie' } }),
        wx.cloud.callFunction({ name: 'syncDailyLog', data: { action: 'getAll', theme: 'read' } }),
        wx.cloud.callFunction({ name: 'moviePersona', data: { action: 'get' } })
      ]);
      if (this._destroyed) return;
      const movieDays = mvRes.status === 'fulfilled' && mvRes.value && mvRes.value.result && mvRes.value.result.days || [];
      const readDays = rdRes.status === 'fulfilled' && rdRes.value && rdRes.value.result && rdRes.value.result.days || [];
      const personaSnap = psRes.status === 'fulfilled' && psRes.value && psRes.value.result && psRes.value.result.snapshot || null;

      if (mvRes.status === 'rejected' && rdRes.status === 'rejected') {
        this.setData({ loading: false, error: '加载记录失败，请稍后重试' });
        return;
      }

      const report = buildAnnualSummary({
        year: this.data.year,
        movieDays,
        readDays,
        persona: personaSnap && personaSnap.persona
      });
      this.setData({ loading: false, report });
      track('annual_report_view', { year: this.data.year, movies: report.movieCount, books: report.bookCount });
    } catch (e) {
      if (!this._destroyed) this.setData({ loading: false, error: '网络异常，请稍后重试' });
    }
  },

  onGoDailyMovie() { wx.navigateTo({ url: '/pages/daily/movie/add' }); },
  onGoDailyRead() { wx.navigateTo({ url: '/pages/daily/read/add' }); },
  onGoPersona() { wx.navigateTo({ url: '/pages/persona/index' }); },
  onGoMoviePoster() { wx.navigateTo({ url: `/pages/daily/movie/share?year=${this.data.year}` }); },

  async onSavePoster() {
    if (this.data.savingPoster || !this.data.report || !this.data.report.hasData) return;
    const ok = await rewardedSaveGate.ensureGrant(this);
    if (!ok) return;
    this.setData({ savingPoster: true });
    wx.showLoading({ title: '生成年度海报中…', mask: true });
    try {
      const fontsReady = await ensureFonts();
      const filePath = await this._drawPoster(this.data.report, fontsReady);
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

  _drawPoster(report, fontsReady) {
    return new Promise((resolve, reject) => {
      const q = wx.createSelectorQuery().in(this);
      q.select('#annualCanvas').fields({ node: true }).exec(res => {
        const canvas = res && res[0] && res[0].node;
        if (!canvas) { reject(new Error('Canvas 不可用')); return; }
        const W = 1080, H = 1440;
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext('2d');
        const p = palette.current();
        const numFont = fontsReady ? NUM_FAMILY : 'sans-serif';

        // 1. 暖纸质感渐变底
        const bgTop = palette.mix(p.tint, '#FFFFFF', 0.25);
        const bgBot = palette.mix(p.hero, '#F7F4EC', 0.65);
        const grad = ctx.createLinearGradient(0, 0, W, H);
        grad.addColorStop(0, bgTop);
        grad.addColorStop(1, bgBot);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, W, H);

        ctx.fillStyle = '#FFFFFF';
        ctx.globalAlpha = 0.24;
        ctx.beginPath(); ctx.arc(W - 90, 120, 260, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(90, H - 140, 220, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1;

        // 2. 年度档案票卡（左右半圆打孔 + 虚线撕口）
        const pad = 72, cardX = pad, cardY = 100, cardW = W - pad * 2, cardH = H - 224;
        const notchY = 588, notchR = 26;

        ctx.save();
        ctx.shadowColor = 'rgba(40, 32, 18, 0.10)';
        ctx.shadowBlur = 40;
        ctx.shadowOffsetY = 16;
        ctx.fillStyle = '#FFFEFA';
        this._ticketPath(ctx, cardX, cardY, cardW, cardH, 36, notchY, notchR);
        ctx.fill();
        ctx.restore();

        const innerX = cardX + 58, innerW = cardW - 116;
        ctx.fillStyle = p.inkMuted;
        ctx.font = `700 24px ${numFont}`;
        ctx.fillText(`MARKBAR · ${report.year} ANNUAL ISSUE`, innerX, cardY + 74);

        if (report.topMoodLabel) {
          ctx.font = 'bold 26px sans-serif';
          const mw = ctx.measureText(report.topMoodLabel).width;
          ctx.fillStyle = p.tint;
          this._roundRect(ctx, innerX + innerW - mw - 36, cardY + 42, mw + 36, 46, 23);
          ctx.fill();
          ctx.fillStyle = p.accent;
          ctx.fillText(report.topMoodLabel, innerX + innerW - mw - 18, cardY + 74);
        }

        ctx.fillStyle = p.heroInk;
        ctx.font = 'bold 48px sans-serif';
        const hl = report.headline || '';
        ctx.fillText(hl.slice(0, 17), innerX, cardY + 158);
        if (hl.length > 17) ctx.fillText(hl.slice(17, 36), innerX, cardY + 222);

        // 三格指标
        const boxW = (innerW - 44) / 3;
        const kpis = [
          { num: String(report.movieCount), label: '观影（部）' },
          { num: String(report.bookCount), label: '阅读（本）' },
          { num: String(report.activeDays), label: '记录天数' }
        ];
        kpis.forEach((k, i) => {
          const x = innerX + i * (boxW + 22);
          ctx.fillStyle = p.tint;
          this._roundRect(ctx, x, cardY + 276, boxW, 168, 22);
          ctx.fill();
          ctx.fillStyle = p.accent;
          ctx.font = `800 66px ${numFont}`;
          const nw = ctx.measureText(k.num).width;
          ctx.fillText(k.num, x + (boxW - nw) / 2, cardY + 364);
          ctx.fillStyle = p.inkSoft;
          ctx.font = '25px sans-serif';
          const lw = ctx.measureText(k.label).width;
          ctx.fillText(k.label, x + (boxW - lw) / 2, cardY + 414);
        });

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

        // 12 个月观影节奏柱图
        let y = notchY + 72;
        if (report.movieCount > 0) {
          ctx.fillStyle = p.ink;
          ctx.font = 'bold 30px sans-serif';
          ctx.fillText('全年观影节奏', innerX, y);
          if (report.busiestMonth) {
            ctx.fillStyle = p.accent;
            ctx.font = `700 25px ${numFont}, sans-serif`;
            const sub = `${report.busiestMonth} 月最热 · ${report.busiestMonthCount} 部`;
            const sw = ctx.measureText(sub).width;
            ctx.fillText(sub, innerX + innerW - sw, y);
          }
          const colW = innerW / 12;
          const baseY = y + 188;
          (report.monthlyMovieBars || []).forEach((b, i) => {
            const bh = Math.round((b.heightPct / 100) * 136);
            const bx = innerX + i * colW + colW * 0.2;
            ctx.fillStyle = b.month === report.busiestMonth ? p.accent : p.tint;
            this._roundRect(ctx, bx, baseY - bh, colW * 0.6, bh, 8);
            ctx.fill();
            ctx.fillStyle = p.inkMuted;
            ctx.font = `500 21px ${numFont}`;
            ctx.fillText(String(b.month), bx + 6, baseY + 32);
          });
          y = baseY + 86;
        }

        // 年度挚爱作品
        const favs = (report.topMovies || []).concat(report.topBooks || []).slice(0, 6);
        if (favs.length) {
          ctx.fillStyle = p.ink;
          ctx.font = 'bold 30px sans-serif';
          ctx.fillText('年度挚爱佳作', innerX, y);
          y += 50;
          ctx.font = '27px sans-serif';
          favs.forEach((f, idx) => {
            const col = idx % 2;
            const row = Math.floor(idx / 2);
            const x = innerX + col * (innerW / 2);
            const ry = y + row * 54;
            ctx.fillStyle = p.inkSoft;
            ctx.fillText(`《${String(f.title).slice(0, 12)}》`, x, ry);
          });
          y += Math.ceil(favs.length / 2) * 54 + 28;
        }

        if (report.personaTitle) {
          const py = Math.min(y, cardY + cardH - 156);
          ctx.fillStyle = p.tint;
          this._roundRect(ctx, innerX, py, innerW, 108, 22);
          ctx.fill();
          ctx.fillStyle = p.accent;
          ctx.font = 'bold 24px sans-serif';
          ctx.fillText('年度观影人格', innerX + 34, py + 44);
          ctx.fillStyle = p.heroInk;
          ctx.font = 'bold 36px sans-serif';
          ctx.fillText(report.personaTitle, innerX + 34, py + 88);
        }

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
    trackShare('annual_report', 'appmsg', this.route);
    const r = this.data.report;
    const title = r && r.hasData
      ? `我的 ${r.year} 年度报告：看了 ${r.movieCount} 部电影、读了 ${r.bookCount} 本书`
      : `生成你的 ${this.data.year} 年度观影与阅读报告`;
    return { title, path: `/pages/annualReport/index?year=${this.data.year}` };
  },

  onShareTimeline() {
    trackShare('annual_report', 'timeline', this.route);
    const r = this.data.report;
    const title = r && r.hasData
      ? `我的 ${r.year} 年度报告：看了 ${r.movieCount} 部电影、读了 ${r.bookCount} 本书`
      : `生成你的 ${this.data.year} 年度观影与阅读报告`;
    return { title, query: `year=${this.data.year}` };
  }
});
