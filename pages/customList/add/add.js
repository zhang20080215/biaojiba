// 往自建影单 / 书单里加东西（顶部 tab 切换）：
//   榜单：选一个现有榜单 → 勾选条目 → 一次性加入（条目沿用榜单原 _id，已有标记直接带过来）
//   搜索：按片名 / 书名搜豆瓣 → 单条「加入」
//   豆列导入（仅影单）：粘贴豆瓣豆列地址 → 预览 → 分页导入，最多前 MAX_ITEMS 部
//   每日电影（本机年度影单）：勾选观影记录，并带入个人评分和评语
// 上限由清单提供，存储端也会校验。
const DataLoader = require('../../../utils/dataLoader.js');
const imageCacheManager = require('../../../utils/imageCacheManager.js');
const { getThemeConfig: movieCfg } = require('../../../utils/genericThemeConfig.js');
const { getThemeConfig: bookCfg } = require('../../../utils/genericBookThemeConfig.js');
const { isLocalAnnualList, ANNUAL_MAX_ITEMS } = require('../../../utils/localAnnualList.js');
const { flattenMovies, dedupeMovies } = require('../../../utils/daily/movieEntries.js');
const { awardIdsOf, setAnnualNavigation, MAX_ITEMS, TYPE_META, callList, markDirty, subLine, rankingSources, snapshotFromRanking, snapshotFromSearch, snapshotFromDaily } = require('../common.js');

Page({
  data: {
    listId: '',
    localList: false,
    annualList: false,
    awardId: '',
    awardName: '',
    existingItems: [],
    replacingTitle: '',
    type: 'movie',
    meta: TYPE_META.movie,
    tab: 'rank',
    count: 0,
    maxItems: MAX_ITEMS,
    room: MAX_ITEMS,
    // 榜单
    sources: [],
    activeSource: '',
    rankLoading: false,
    rankItems: [],        // 当前榜单过滤后的展示行
    rankFilter: '',
    selectedMap: {},
    selectedCount: 0,
    // 每日电影
    dailyFilter: '',
    dailyItems: [],
    dailyLoading: false,
    dailyError: '',
    // 搜索
    keyword: '',
    searching: false,
    searched: false,
    results: [],
    // 豆列导入（仅影单）
    doulistUrl: '',
    doulistLoading: false,
    doulistError: '',
    doulistPreview: null,
    doulistImportCap: 0,
    doulistImporting: false,
    doulistDone: false,
    doulistScanned: 0,
    doulistTarget: 0,
    doulistProgressPct: 0,
    doulistSummary: { added: 0, skipped: 0, nonMovieSkipped: 0, overflow: 0, reachedLimit: false },
    // 已在清单里的
    inListMap: {},
    addingId: '',
  },

  async onLoad(options) {
    const type = options.type === 'book' ? 'book' : 'movie';
    const meta = TYPE_META[type];
    const localList = isLocalAnnualList(options.listId);
    const awardId = localList ? options.awardId || '' : '';
    const maxItems = localList ? ANNUAL_MAX_ITEMS : MAX_ITEMS;
    let tab = 'rank';
    if (options.mode === 'search') tab = 'search';
    else if (options.mode === 'daily' && localList) tab = 'daily';
    else if (options.mode === 'doulist' && type === 'movie' && !localList) tab = 'doulist';
    this.setData({
      listId: options.listId || '',
      localList,
      annualList: localList,
      awardId,
      maxItems,
      room: awardId ? 0 : maxItems,
      type,
      meta,
      tab,
      sources: rankingSources(type),
    });
    wx.setNavigationBarTitle({ title: awardId ? '为奖项选择电影' : `添加${meta.item}` });
    await this.loadExisting();
    if (this.data.tab === 'rank' && this.data.sources.length) this.selectSource(this.data.sources[0].theme);
    if (this.data.tab === 'daily') return this.loadDailyMovies();
  },

  onUnload() {
    this._unloaded = true;
    clearTimeout(this._filterTimer);
  },

  // 读清单现有条目：用来标「已在清单」、算剩余容量
  async loadExisting() {
    try {
      const res = await callList('get', { listId: this.data.listId });
      this._doubanIn = new Set();
      const inListMap = {};
      (res.movies || []).forEach(it => {
        inListMap[String(it._id)] = true;
        if (it.doubanId) this._doubanIn.add(String(it.doubanId));
      });
      const count = (res.movies || []).length;
      const maxItems = (res.list && res.list.max) || this.data.maxItems;
      const { awardId } = this.data;
      const award = awardId && (res.list.awards || []).find(item => item.id === awardId);
      if (awardId && !award) throw new Error('这个奖项不存在');
      this._existing = award ? (res.movies || []) : [];
      const replacing = this._existing.find(movie => awardIdsOf(movie).includes(awardId));
      const existingItems = this._existing.map(movie => ({
        _id: movie._id, title: movie.title, thumb: imageCacheManager.getThumbnailUrl(movie.cover, 'list'),
        sub: subLine(movie, 'movie'), ...this.pickerStatus(movie._id, movie.doubanId),
      }));
      const annualList = this.data.localList || !!(res.list && res.list.format === 'annual');
      if (annualList) setAnnualNavigation(wx);
      this.setData({
        annualList, inListMap, count, maxItems, existingItems,
        room: award ? (replacing || count < maxItems ? 1 : 0) : Math.max(0, maxItems - count),
        awardName: award ? award.name : '',
        replacingTitle: replacing ? replacing.title : '',
      });
      if (this._dailyAll) this.applyDailyFilter();
    } catch (e) {
      wx.showToast({ title: e.message, icon: 'none' });
    }
  },

  isInList(id, doubanId) {
    return !!(this.data.inListMap[id] || (doubanId && this._doubanIn && this._doubanIn.has(String(doubanId))));
  },

  pickerStatus(id, doubanId) {
    const { awardId } = this.data;
    if (!awardId) return { added: this.isInList(id, doubanId) };
    const movie = (this._existing || []).find(item => item._id === id ||
      (doubanId && String(item.doubanId) === String(doubanId)));
    if (!movie) return { added: false };
    if (awardIdsOf(movie).includes(awardId)) {
      return { added: true, awardHint: '当前获奖电影' };
    }
    const count = awardIdsOf(movie).length;
    return { added: false, awardHint: count ? `已获 ${count} 个奖项 · 可再选` : '' };
  },

  onTab(e) {
    const tab = e.currentTarget.dataset.tab;
    if (tab === this.data.tab || this._addingSelected) return;
    if (this.data.doulistImporting) {
      wx.showToast({ title: '正在导入豆列，请稍候', icon: 'none' });
      return;
    }
    const reset = this.data.awardId || tab === 'daily' || this.data.tab === 'daily';
    this.setData(reset ? { tab, selectedMap: {}, selectedCount: 0 } : { tab });
    if (tab === 'rank' && !this.data.activeSource && this.data.sources.length) this.selectSource(this.data.sources[0].theme);
    if (tab === 'daily' && !this._dailyAll) this.loadDailyMovies();
  },

  async loadDailyMovies() {
    if (!this.data.localList || this.data.dailyLoading || this._unloaded) return;
    this.setData({ dailyLoading: true, dailyError: '' });
    try {
      const res = await wx.cloud.callFunction({
        name: 'syncDailyLog',
        data: { action: 'getAll', theme: 'movie' },
      });
      if (this._unloaded) return;
      const result = res && res.result;
      if (!result || !result.success) throw new Error('每日电影读取失败');
      const movies = dedupeMovies(flattenMovies(result.days || []));
      this._dailyAll = movies
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || Number(b.ts) - Number(a.ts))
        .map(movie => {
          const snap = snapshotFromDaily(movie);
          return {
            snap,
            date: movie.date || '',
            title: snap.title,
            thumb: movie.posterThumb,
            // 列表预览只传一行，加入时使用快照中的完整评语。
            reviewPreview: String(snap.noteReview || '').replace(/\s+/g, ' ').slice(0, 72),
            sub: snap.noteRating ? `${movie.date} · ${movie.ratingText}` : movie.date,
          };
        });
      this.applyDailyFilter();
    } catch (error) {
      if (!this._unloaded) this.setData({ dailyError: '每日电影读取失败，请重试' });
    } finally {
      if (!this._unloaded) this.setData({ dailyLoading: false });
    }
  },

  onDailyFilter(e) {
    this.setData({ dailyFilter: e.detail.value });
    this.applyDailyFilter();
  },

  applyDailyFilter() {
    const query = this.data.dailyFilter.trim().toLowerCase();
    const dailyItems = (this._dailyAll || [])
      .filter(row => !query || row.title.toLowerCase().includes(query) || row.date.includes(query))
      .map(({ snap, title, thumb, sub, reviewPreview }) => ({
        _id: snap._id, title, thumb, sub, reviewPreview, ...this.pickerStatus(snap._id, snap.doubanId),
      }));
    this.setData({ dailyItems });
  },

  pickerRows() {
    if (this.data.tab === 'existing') return this.data.existingItems;
    return this.data.tab === 'daily' ? this.data.dailyItems : this.data.rankItems;
  },

  // ─── 榜单 ───
  onSourceTap(e) {
    this.selectSource(e.currentTarget.dataset.theme);
  },

  async selectSource(theme) {
    const src = this.data.sources.find(s => s.theme === theme);
    if (!src) return;
    this.setData({ activeSource: theme, rankLoading: true, rankItems: [], rankFilter: '', selectedMap: {}, selectedCount: 0 });
    const type = this.data.type;
    const cfg = type === 'book' ? bookCfg(theme) : movieCfg(theme);
    try {
      const raw = await DataLoader.loadThemeItems(theme, { orderByField: 'rank', orderDirection: src.orderDirection || cfg.orderDirection || 'asc' });
      if (this.data.activeSource !== theme) return; // 用户已切到别的榜单
      this._rankAll = raw.map((m, i) => {
        const snap = snapshotFromRanking(m, theme, type, cfg.source);
        return {
          _id: snap._id,
          rank: m.rank || i + 1,
          title: snap.title,
          sub: subLine(snap, type),
          thumb: imageCacheManager.getThumbnailUrl(snap.cover, 'list'),
          doubanId: snap.doubanId,
          snap,
        };
      });
      this.applyRankFilter();
    } catch (e) {
      console.error('[customList/add] 读取榜单失败', e);
      wx.showToast({ title: '榜单读取失败，请重试', icon: 'none' });
    } finally {
      if (this.data.activeSource === theme) this.setData({ rankLoading: false });
    }
  },

  onRankFilter(e) {
    this.setData({ rankFilter: e.detail.value });
    clearTimeout(this._filterTimer);
    this._filterTimer = setTimeout(() => this.applyRankFilter(), 200);
  },

  applyRankFilter() {
    const q = String(this.data.rankFilter || '').trim().toLowerCase();
    const rows = (this._rankAll || [])
      .filter(r => !q || String(r.title).toLowerCase().indexOf(q) >= 0)
      .map(r => ({ _id: r._id, rank: r.rank, title: r.title, sub: r.sub, thumb: r.thumb, ...this.pickerStatus(r._id, r.doubanId) }));
    this.setData({ rankItems: rows });
  },

  onPickToggle(e) {
    const id = e.currentTarget.dataset.id;
    const row = this.pickerRows().find(r => r._id === id);
    if (!row || row.added) return;
    const selectedMap = this.data.awardId ? {} : { ...this.data.selectedMap };
    if (this.data.selectedMap[id]) {
      delete selectedMap[id];
    } else {
      if (Object.keys(selectedMap).length >= this.data.room) {
        wx.showToast({ title: `最多还能加 ${this.data.room} ${this.data.meta.unit}`, icon: 'none' });
        return;
      }
      selectedMap[id] = true;
    }
    this.setData({ selectedMap, selectedCount: Object.keys(selectedMap).length });
  },

  // 全选当前可见（未加入的），超出容量截断
  onSelectAllVisible() {
    if (this.data.awardId) return;
    const selectedMap = { ...this.data.selectedMap };
    let n = Object.keys(selectedMap).length;
    const rows = this.pickerRows();
    const allOn = rows.filter(r => !r.added).every(r => selectedMap[r._id]);
    if (allOn) {
      rows.forEach(r => { delete selectedMap[r._id]; });
    } else {
      for (const r of rows) {
        if (r.added || selectedMap[r._id]) continue;
        if (n >= this.data.room) {
          wx.showToast({ title: `最多还能加 ${this.data.room} ${this.data.meta.unit}，已截断`, icon: 'none' });
          break;
        }
        selectedMap[r._id] = true;
        n++;
      }
    }
    this.setData({ selectedMap, selectedCount: Object.keys(selectedMap).length });
  },

  async onAddSelected() {
    const ids = Object.keys(this.data.selectedMap);
    if (!ids.length || this._addingSelected) return;
    const daily = this.data.tab === 'daily';
    const source = daily ? this._dailyAll : this._rankAll;
    const candidates = this.data.tab === 'existing' ? this._existing : (source || []).map(row => row.snap);
    const byId = new Map(candidates.map(movie => [movie._id, movie]));
    const items = ids.map(id => byId.get(id)).filter(Boolean);
    if (!items.length) return;
    this._addingSelected = true;
    wx.showLoading({ title: '加入中', mask: true });
    try {
      if (this.data.awardId) {
        await this.assignAward(items[0]);
        wx.hideLoading();
        wx.navigateBack();
        return;
      }
      const res = await this.addItems(items);
      this.setData({ selectedMap: {}, selectedCount: 0 });
      if (daily) this.applyDailyFilter();
      else this.applyRankFilter();
      wx.hideLoading();
      this.toastResult(res);
    } catch (e) {
      wx.hideLoading();
      wx.showToast({ title: e.message, icon: 'none' });
    } finally {
      this._addingSelected = false;
    }
  },

  // ─── 搜索 ───
  onKeywordInput(e) {
    this.setData({ keyword: e.detail.value });
  },

  async onSearch() {
    const keyword = String(this.data.keyword || '').trim();
    if (!keyword || this.data.searching) return;
    this.setData({ searching: true, searched: false, results: [] });
    try {
      const res = await wx.cloud.callFunction({ name: this.data.meta.searchFn, data: { keyword } });
      const r = res && res.result;
      if (!r || !r.success) throw new Error((r && r.error) || '搜索失败');
      this._searchSnaps = {};
      const results = (r.candidates || []).map(c => {
        const snap = snapshotFromSearch(c, this.data.type);
        this._searchSnaps[snap.doubanId] = snap;
        return {
          doubanId: snap.doubanId,
          title: snap.title,
          sub: subLine(snap, this.data.type),
          thumb: imageCacheManager.getThumbnailUrl(snap.cover, 'list'),
          ...this.pickerStatus('', snap.doubanId),
        };
      });
      this.setData({ results, searched: true });
    } catch (e) {
      console.error('[customList/add] 搜索失败', e);
      this.setData({ searched: true });
      wx.showToast({ title: '搜索失败，请稍后重试', icon: 'none' });
    } finally {
      this.setData({ searching: false });
    }
  },

  async onAddSearchItem(e) {
    const doubanId = e.currentTarget.dataset.id;
    const snap = this._searchSnaps && this._searchSnaps[doubanId];
    if (!snap || this.data.addingId || this.pickerStatus('', snap.doubanId).added) return;
    if (this.data.room <= 0) {
      wx.showToast({ title: `已达 ${this.data.maxItems} ${this.data.meta.unit}上限`, icon: 'none' });
      return;
    }
    this.setData({ addingId: doubanId });
    try {
      if (this.data.awardId) {
        await this.assignAward(snap);
        wx.navigateBack();
        return;
      }
      const res = await this.addItems([snap]);
      this.toastResult(res);
    } catch (err) {
      wx.showToast({ title: err.message, icon: 'none' });
    } finally {
      this.setData({ addingId: '' });
    }
  },

  async assignAward(movie) {
    const { listId, awardId } = this.data;
    await callList('assignAward', { listId, awardId, movie });
    markDirty(listId);
  },

  // ─── 豆列导入（仅影单） ───
  onDoulistUrlInput(e) {
    this.setData({ doulistUrl: e.detail.value, doulistError: '' });
  },

  onClearDoulistUrl() {
    if (this.data.doulistImporting) return;
    this.setData({
      doulistUrl: '',
      doulistError: '',
      doulistPreview: null,
      doulistImportCap: 0,
      doulistDone: false,
    });
  },

  async onPreviewDoulist() {
    const url = String(this.data.doulistUrl || '').trim();
    if (!url || this.data.doulistLoading || this.data.doulistImporting) return;
    this.setData({
      doulistLoading: true,
      doulistError: '',
      doulistPreview: null,
      doulistDone: false,
    });
    try {
      const res = await callList('previewDoulist', { url });
      if (this._unloaded) return;
      const dl = res.doulist;
      const cap = Math.min(dl.maxImport || 0, this.data.room);
      this.setData({
        doulistPreview: dl,
        doulistImportCap: cap,
        doulistError: dl.itemsCount === 0 ? '这个豆列里还没有条目' : '',
      });
    } catch (e) {
      if (this._unloaded) return;
      this.setData({ doulistError: e.message || '读取豆列失败，请检查地址后重试' });
    } finally {
      if (!this._unloaded) this.setData({ doulistLoading: false });
    }
  },

  async onStartDoulistImport() {
    const dl = this.data.doulistPreview;
    if (!dl || !dl.id || this.data.doulistImporting) return;
    if (this.data.room <= 0) {
      wx.showToast({ title: `已达 ${this.data.maxItems} ${this.data.meta.unit}上限`, icon: 'none' });
      return;
    }
    if (!dl.itemsCount) return;

    const target = Math.min(dl.itemsCount, MAX_ITEMS);
    const summary = { added: 0, skipped: 0, nonMovieSkipped: 0, overflow: 0, reachedLimit: false };
    this.setData({
      doulistImporting: true,
      doulistDone: false,
      doulistError: '',
      doulistScanned: 0,
      doulistTarget: target,
      doulistProgressPct: 0,
      doulistSummary: { ...summary },
    });

    let start = 0;
    try {
      while (start !== null && start < MAX_ITEMS && !this._unloaded) {
        const res = await callList('importDoulistPage', {
          listId: this.data.listId,
          doulistId: dl.id,
          start,
        });
        if (this._unloaded) return;

        summary.added += res.added || 0;
        summary.skipped += res.skipped || 0;
        summary.nonMovieSkipped += res.nonMovieSkipped || 0;
        summary.overflow += res.overflow || 0;
        if (res.reachedLimit) summary.reachedLimit = true;

        if (res.added) markDirty(this.data.listId);
        const inListMap = { ...this.data.inListMap };
        (res.addedIds || []).forEach(id => { inListMap[id] = true; });
        (res.addedDoubanIds || []).forEach(did => { if (this._doubanIn) this._doubanIn.add(String(did)); });

        const count = res.count != null ? res.count : this.data.count + (res.added || 0);
        const room = Math.max(0, this.data.maxItems - count);
        const scanned = res.scannedTo != null ? res.scannedTo : start;
        const pct = target > 0 ? Math.min(100, Math.round((scanned / target) * 100)) : 100;

        this.setData({
          inListMap,
          count,
          room,
          doulistImportCap: Math.min(dl.maxImport || 0, room),
          doulistScanned: scanned,
          doulistProgressPct: res.done ? 100 : pct,
          doulistSummary: { ...summary },
        });

        if (res.done || res.nextStart == null) break;
        start = res.nextStart;
        // 页间轻微停顿，降低豆瓣风控触发概率
        await new Promise(r => setTimeout(r, 200));
      }
      if (!this._unloaded) {
        this.setData({ doulistImporting: false, doulistDone: true, doulistProgressPct: 100 });
        if (this._rankAll && this._rankAll.length) this.applyRankFilter();
      }
    } catch (e) {
      if (this._unloaded) return;
      const partial = summary.added > 0 ? `（已成功导入 ${summary.added} 部）` : '';
      this.setData({
        doulistImporting: false,
        doulistError: (e.message || '导入中断，请稍后重试') + partial,
      });
    }
  },

  onResetDoulist() {
    this.setData({
      doulistUrl: '',
      doulistError: '',
      doulistPreview: null,
      doulistImportCap: 0,
      doulistDone: false,
      doulistScanned: 0,
      doulistTarget: 0,
      doulistProgressPct: 0,
    });
  },

  onBackToEdit() {
    wx.navigateBack();
  },

  // ─── 共用 ───
  async addItems(items) {
    const res = await callList('addItems', { listId: this.data.listId, items });
    if (res.added) markDirty(this.data.listId);
    const inListMap = { ...this.data.inListMap };
    (res.addedIds || []).forEach(id => { inListMap[id] = true; });
    const doubanIds = res.addedDoubanIds || items.map(item => item.doubanId).filter(Boolean);
    doubanIds.forEach(id => { if (this._doubanIn) this._doubanIn.add(String(id)); });
    const count = res.count != null ? res.count : this.data.count + (res.added || 0);
    const maxItems = res.max || this.data.maxItems;
    const results = this.data.results.map(r => ({ ...r, added: r.added || this.isInList('', r.doubanId) }));
    this.setData({ inListMap, count, maxItems, room: Math.max(0, maxItems - count), results });
    return res;
  },

  toastResult(res) {
    const unit = this.data.meta.unit;
    let title = res.added ? `已加入 ${res.added} ${unit}` : '没有新加入的条目';
    if (res.overflow) title += `，${res.overflow} ${unit}超出上限`;
    else if (res.skipped) title += `，${res.skipped} ${unit}已在清单`;
    wx.showToast({ title, icon: res.added ? 'success' : 'none' });
  },
});
