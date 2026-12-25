// 每日电影、每日读书的范围切换和分页。计数与日期取全量，绘制和保存只用当前张。
const posterModel = require('../poster/model');

function pad2(n) { return String(n).padStart(2, '0'); }

function posterRangeMethods({ Drawer, dedupe, todayStr, theme, adConfig, wx }) {
  return {
    canSelectRange(mode) {
      if (mode !== 'all') return true;
      this.syncPosterPro();
      if (this.data.posterPro) {
        this._previousRange = this.data.rangeMode;
        return true;
      }
      if (this._allRangePrompt) return false;
      this._allRangePrompt = true;
      const records = theme === 'read' ? '阅读记录' : '观影记录';
      wx.showModal({
        title: 'Pro 会员专享',
        content: `开通 Pro 后，可以把历年的${records}汇总成海报。年度和月度海报仍可免费使用。`,
        confirmText: '去购买',
        cancelText: '暂不开通',
        complete: () => { this._allRangePrompt = false; },
        success: res => {
          if (res.confirm && !this._destroyed) wx.navigateTo({ url: `/pages/vip/index?from=${theme}_poster_all` });
        }
      });
      return false;
    },

    _allRangeLocked() {
      return !this._isSingle && this.data.rangeMode === 'all' && !adConfig.isAdFree();
    },

    syncPosterPro() {
      const posterPro = adConfig.isAdFree();
      if (this._destroyed) return;
      if (!posterPro && !this._isSingle && this.data.rangeMode === 'all') {
        // 会员到期或撤销时，作废当前图片和仍在绘制的全部范围海报。
        this._previewTemp = '';
        this._displayDirty = false;
        const { rangeYear, rangeMonth } = this.data;
        this._reRange({
          ...this._rangePatch(this._previousRange || 'month', rangeYear, rangeMonth),
          posterPro: false, hideWatermark: false, previewPath: '', coverText: ''
        });
        return;
      }
      if (posterPro === this.data.posterPro) return;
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

    _posterSelection(list, page) {
      const layout = this._layout();
      const classic = !this._isSingle && this._style() === 'classic' && layout !== 'calendar';
      // 小票和票夹直接从 _rangeRaw 建模。日历保留现有的绘制上限。
      const pages = classic ? Drawer.splitClassicPages(list, layout) : [list.slice(0, 300)];
      return {
        selection: pages[page - 1], layout,
        stats: {
          totalCount: list.length, fullStats: Drawer.summarize(list),
          posterPage: page, posterPages: pages.length,
          ...Drawer.classicDisplay(classic ? pages[page - 1].length : 0, list.length)
        }
      };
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

    // 只给日历保留重复记录，其他布局按作品去重
    _applyRange(page = 1) {
      const { rangeMode, rangeYear, rangeMonth } = this.data;
      const prefix = rangeMode === 'month' ? `${rangeYear}-${pad2(rangeMonth)}` : String(rangeYear);
      const all = this._all || [];
      let list = rangeMode === 'all' ? all : all.filter(m => String(m.date || '').indexOf(prefix) === 0);
      this._rangeRaw = list;   // 新版式的 model 自己去重：活跃日要按去重前的记录算
      if (this._layout() !== 'calendar') list = dedupe(list);
      list.sort((a, b) => (a.date !== b.date) ? (a.date < b.date ? -1 : 1) : ((a.ts || 0) - (b.ts || 0)));
      const lead = rangeMode === 'month' ? `${rangeYear}年${rangeMonth}月` : `${rangeYear}年度`;
      const keepTitle = this.posterData ? (this.posterData.customTitle || '') : '';
      this._buildPosterData(list, page);
      const { movies, dense, largeList, posterPages, totalCount } = this.posterData;
      this.posterData.numericMonths = true;
      this.posterData.periodLead = rangeMode === 'all' ? '我的' : lead;
      if (rangeMode === 'all' || posterPages > 1) this.posterData.dateSpan = posterModel.allTimePeriod(this._rangeRaw).spanText;
      this.posterData.crossYear = list.length > 1 && String(list[0].date).slice(0, 4) !== String(list[list.length - 1].date).slice(0, 4);
      this.posterData.customTitle = keepTitle;
      this.safeSetData({
        empty: !totalCount, dense, largeList,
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
      if (!mode || mode === this.data.rangeMode) return;
      if (!this.canSelectRange(mode) || !this.data.ready) return;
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

    _pageSuffix() {
      const { posterPage, posterPages } = this.data;
      return posterPages > 1 ? `（第 ${posterPage}/${posterPages} 张）` : '';
    }
  };
}

module.exports = { posterRangeMethods };
