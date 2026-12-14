// 管理一份自建影单 / 书单：改名、调整顺序、移除条目（单个 / 批量）、删除整份清单，
// 以及去「添加」页（从榜单勾选 / 按名字搜索）。
const imageCacheManager = require('../../../utils/imageCacheManager.js');
const { awardIdsOf, annualHeading, annualAwards, setAnnualNavigation, MAX_ITEMS, TYPE_META, callList, listUrl, infoUrl, markDirty, subLine } = require('../common.js');

Page({
  data: {
    listId: '',
    type: 'movie',
    format: 'standard',
    meta: TYPE_META.movie,
    title: '',
    description: '',
    items: [],
    awards: [],
    sortingAwards: false,
    filledAwards: 0,
    count: 0,
    maxItems: MAX_ITEMS,
    isPublic: false,
    localList: false,
    loading: true,
    selecting: false,
    selectedMap: {},
    selectedCount: 0,
    allSelected: false,
    dragging: false,
    dragFromIdx: -1,
    dragIdx: -1,
    dragOffsetY: 0,
    dragRowH: 81,
  },

  onLoad(options) {
    this.setData({ listId: options.listId || '' });
    this._fresh = options.fresh === '1';
    this._scrollTop = 0;
    try {
      const info = wx.getWindowInfo ? wx.getWindowInfo() : (wx.getSystemInfoSync ? wx.getSystemInfoSync() : null);
      this._windowH = (info && info.windowHeight) || 667;
    } catch (e) {
      this._windowH = 667;
    }
  },

  onUnload() {
    this._stopAutoScroll();
  },

  onHide() {
    if (this.data.dragging) this.onDragCancel();
  },

  onPageScroll(e) {
    this._scrollTop = (e && e.scrollTop) || 0;
  },

  onShow() {
    this.load();
  },

  async load() {
    if (!this.data.listId) return;
    try {
      const res = await callList('get', { listId: this.data.listId });
      const list = res.list || {};
      if (!list.isOwner) {
        wx.showToast({ title: '只能管理自己的清单', icon: 'none' });
        setTimeout(() => wx.navigateBack(), 1200);
        return;
      }
      const type = list.type === 'book' ? 'book' : 'movie';
      const movies = (res.movies || []).map(it => ({
        _id: String(it._id),
        title: it.title,
        awardId: it.awardId || '',
        awardIds: awardIdsOf(it),
        noteTitle: list.format === 'annual' ? annualAwards(it).join(' · ') : it.noteTitle || '',
        noteDescription: it.noteDescription || '',
        noteRating: it.noteRating || 0,
        noteReview: it.noteReview || '',
        sub: subLine(it, type),
        thumb: imageCacheManager.getThumbnailUrl(it.cover, 'list'),
      }));
      const filmForAward = new Map();
      movies.forEach(movie => {
        movie.awardIds.forEach(id => filmForAward.set(id, movie));
      });
      const awards = (list.awards || []).map(award => ({ ...award, _id: award.id, movie: filmForAward.get(award.id) || null }));
      const items = list.local ? movies.filter(movie => !movie.awardId) : movies;
      const validIds = new Set(items.map(it => it._id));
      let selectedMap = {};
      if (this.data.selecting) {
        Object.keys(this.data.selectedMap || {}).forEach(id => {
          if (validIds.has(id)) selectedMap[id] = true;
        });
      }
      const selectedCount = Object.keys(selectedMap).length;
      const allSelected = this.data.selecting && items.length > 0 && selectedCount === items.length;
      this.setData({
        type,
        format: list.format || 'standard',
        meta: TYPE_META[type],
        title: list.title,
        annualTitle: list.format === 'annual' ? annualHeading(list.title) : {},
        description: list.description || '',
        isPublic: !!list.isPublic,
        localList: !!list.local,
        syncLabel: list.syncLabel || '',
        maxItems: list.max || MAX_ITEMS,
        awards,
        emptyAwards: awards.filter(award => !award.movie),
        filledAwards: awards.filter(award => award.movie).length,
        items,
        count: movies.length,
        loading: false,
        selectedMap,
        selectedCount,
        allSelected,
      });
      if (list.format === 'annual') setAnnualNavigation(wx);
      wx.setNavigationBarTitle({ title: list.format === 'annual' ? '管理个人年度影单' : `管理${TYPE_META[type].noun}` });
      if (this._fresh) {
        this._fresh = false;
        if (!list.local && !movies.length) this.onAddFromRanking();
      }
    } catch (e) {
      this.setData({ loading: false });
      wx.showToast({ title: e.message, icon: 'none' });
    }
  },

  async onAnnualSync() {
    const { listId, syncLabel } = this.data;
    if (syncLabel !== '版本冲突') return this.load();
    try {
      const remote = await callList('resolveAnnualSync', { listId });
      const name = remote.title ? '使用云端「' + remote.title + '」' + remote.count + ' 部' : '同步云端删除记录';
      const { tapIndex } = await wx.showActionSheet({
        itemList: [name, '保留本机版本并同步至云端']
      });
      const choice = tapIndex === 0 ? 'cloud' : 'device';
      const answer = await wx.showModal({
        title: '确认同步版本',
        content: choice === 'cloud' ? '本机将采用云端版本，当前本机版本会先备份。' :
          '本机版本将替换云端版本，原云端版本会先备份到本机。',
        confirmText: '确认同步'
      });
      if (!answer.confirm) return;
      await callList('resolveAnnualSync', { listId, choice, rev: remote.rev });
      markDirty(listId);
      if (choice === 'cloud') wx.redirectTo({ url: '/pages/customList/index/index' });
      else await this.load();
    } catch (err) {
      if (!/cancel/.test(err.errMsg || '')) wx.showToast({ title: err.message || '同步失败，请重试', icon: 'none' });
    }
  },

  // 名称 + 说明语在表单页 info 里改，保存后返回这里由 onShow 重拉
  onRename() {
    if (this.data.loading) return;
    const { listId, type, format, title, description } = this.data;
    wx.navigateTo({ url: infoUrl({ _id: listId, type, format, title, description }) });
  },

  onEditItemNote(e) {
    if (this.data.format !== 'annual' || this.data.selecting || this.data.dragging) return;
    const itemId = encodeURIComponent(e.currentTarget.dataset.id);
    wx.navigateTo({ url: `/pages/customList/info/info?listId=${this.data.listId}&itemId=${itemId}` });
  },

  onRenameAward(e) {
    this.renameAward(e.currentTarget.dataset.awardId);
  },

  renameAward(id) {
    const awardId = encodeURIComponent(id);
    wx.navigateTo({ url: `/pages/customList/info/info?listId=${this.data.listId}&awardId=${awardId}` });
  },

  onPickAward(e) {
    const id = e.currentTarget.dataset.awardId;
    const award = this.data.awards.find(item => item.id === id);
    if (!award) return;
    if (!award.movie && this.data.count >= this.data.maxItems) {
      wx.showToast({ title: `已达 ${this.data.maxItems} 部上限，请先移除电影`, icon: 'none' });
      return;
    }
    wx.navigateTo({ url: `/pages/customList/add/add?listId=${this.data.listId}&type=movie&awardId=${encodeURIComponent(id)}` });
  },

  async onExtraAward(e) {
    const { listId, awards, emptyAwards } = this.data;
    const award = emptyAwards[Number(e.detail.value)];
    const source = awards.find(item => item.id === e.currentTarget.dataset.awardId);
    if (!award || !source || !source.movie || this._assigning) return;
    this._assigning = true;
    try {
      await callList('assignAward', { listId, awardId: award.id, movie: source.movie });
      markDirty(listId);
      await this.load();
      wx.showToast({ title: '已添加奖项', icon: 'success' });
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' });
    } finally {
      this._assigning = false;
    }
  },

  onAwardMore(e) {
    const awardId = e.currentTarget.dataset.awardId;
    wx.showActionSheet({
      itemList: ['修改奖项名称', '清空奖项电影'],
      success: ({ tapIndex }) => {
        if (tapIndex === 0) this.renameAward(awardId);
        if (tapIndex === 1) this.clearAward(awardId);
      },
    });
  },

  clearAward(awardId) {
    const award = this.data.awards.find(item => item.id === awardId);
    if (!award || !award.movie) return;
    wx.showModal({
      title: '清空奖项电影',
      content: awardIdsOf(award.movie).length > 1
        ? `仅取消《${award.movie.title}》的「${award.name}」，保留其他奖项和文案？`
        : `移除《${award.movie.title}》及它在这份影单里的文案？`,
      confirmText: '清空',
      success: async res => {
        if (!res.confirm) return;
        const { listId } = this.data;
        try {
          await callList('clearAward', { listId, awardId, id: award.movie._id });
          markDirty(listId);
          await this.load();
        } catch (error) {
          wx.showToast({ title: error.message, icon: 'none' });
        }
      },
    });
  },

  onAddFromRanking() {
    this.goAdd('rank');
  },

  onAddBySearch() {
    this.goAdd('search');
  },

  onAddFromDoulist() {
    this.goAdd('doulist');
  },

  goAdd(mode) {
    if (this.data.loading) return;
    const { count, maxItems, meta } = this.data;
    if (count >= maxItems) {
      wx.showToast({ title: `已达 ${maxItems} ${meta.unit}上限`, icon: 'none' });
      return;
    }
    wx.navigateTo({ url: `/pages/customList/add/add?listId=${this.data.listId}&type=${this.data.type}&mode=${mode}` });
  },

  onViewList() {
    const url = listUrl({ _id: this.data.listId, type: this.data.type, title: this.data.title, format: this.data.format });
    // 从列表页「编辑」进来的，返回即可回到列表页
    const pages = getCurrentPages();
    const prev = pages[pages.length - 2];
    if (prev && prev.route === url.split('?')[0].slice(1) && prev.data && prev.data.listId === this.data.listId) {
      wx.navigateBack();
      return;
    }
    wx.navigateTo({ url });
  },

  onItemMore(e) {
    const id = e.currentTarget.dataset.id;
    const idx = this.data.items.findIndex(i => i._id === id);
    if (idx < 0) return;
    const actions = [];
    if (!this.data.localList) {
      if (idx > 0) actions.push({ label: '移到最前', run: () => this.move(id, 'top') });
      if (idx > 0) actions.push({ label: '上移一位', run: () => this.move(id, 'up') });
      if (idx < this.data.items.length - 1) actions.push({ label: '下移一位', run: () => this.move(id, 'down') });
    }
    actions.push({ label: `移出${this.data.meta.noun}`, run: () => this.remove([id]) });
    wx.showActionSheet({
      itemList: actions.map(a => a.label),
      success: (r) => actions[r.tapIndex] && actions[r.tapIndex].run(),
    });
  },

  _enqueueMove(task) {
    const prev = this._moveQueue || Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    this._moveQueue = next;
    return next;
  },

  async move(id, to) {
    // 乐观更新本地顺序，云端串行落库，失败再重拉
    const items = this.data.items.slice();
    const idx = items.findIndex(i => i._id === id);
    if (idx < 0) return;
    const target = to === 'top' ? 0 : to === 'up' ? idx - 1 : idx + 1;
    if (target < 0 || target >= items.length || target === idx) return;
    const [it] = items.splice(idx, 1);
    items.splice(target, 0, it);
    this.setData({ items });
    return this._enqueueMove(async () => {
      try {
        await callList('moveItem', { listId: this.data.listId, id, to });
        markDirty(this.data.listId);
      } catch (e) {
        wx.showToast({ title: e.message, icon: 'none' });
        this.load();
      }
    });
  },

  async onToggleAwardSort() {
    if (!this.data.localList || this.data.dragging || this.data.selecting) return;
    if (this._moveQueue) await this._moveQueue;
    this.setData({ sortingAwards: !this.data.sortingAwards });
    wx.pageScrollTo({ scrollTop: 0, duration: 0 });
  },

  async moveToIndex(fromIdx, toIdx, extraData) {
    const { sortingAwards, listId } = this.data;
    const items = (sortingAwards ? this.data.awards : this.data.items).slice();
    if (fromIdx < 0 || fromIdx >= items.length || toIdx < 0 || toIdx >= items.length || fromIdx === toIdx) {
      if (extraData) this.setData(extraData);
      return;
    }
    const [it] = items.splice(fromIdx, 1);
    items.splice(toIdx, 0, it);
    const patch = sortingAwards ? { awards: items, emptyAwards: items.filter(award => !award.movie) } : { items };
    this.setData({ ...extraData, ...patch });
    return this._enqueueMove(async () => {
      try {
        if (sortingAwards) {
          const saved = await callList('moveAward', { listId, awardId: it.id, toIndex: toIdx });
          if (saved?.syncLabel) this.setData({ syncLabel: saved.syncLabel });
        } else await callList('moveItem', { listId, id: it._id, toIndex: toIdx });
        markDirty(listId);
      } catch (e) {
        wx.showToast({ title: e.message, icon: 'none' });
        await this.load();
      }
    });
  },

  // ─── 拖拽排序（按住右侧「☰」手柄触发，不影响正常列表滚动） ───
  onDragStart(e) {
    const rows = this.data.sortingAwards ? this.data.awards : this.data.items;
    if (this.data.dragging || this.data.selecting || rows.length < 2) return;
    const idx = Number(e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.index);
    const touch = e.touches && e.touches[0];
    if (!Number.isInteger(idx) || idx < 0 || idx >= rows.length || !touch) return;
    this._dragCount = rows.length;
    this._dragFromIdx = idx;
    this._dragIdx = idx;
    this._dragStartY = touch.clientY;
    this._lastClientY = touch.clientY;
    this._dragStartScrollTop = this._scrollTop || 0;
    this._dragRowH = this._dragRowH || 81;
    this._maxScrollTop = Math.max(this._scrollTop || 0, rows.length * this._dragRowH);
    this._lastOffsetY = 0;
    this.setData({
      dragging: true,
      dragFromIdx: idx,
      dragIdx: idx,
      dragOffsetY: 0,
      dragRowH: this._dragRowH,
    });
    try { if (wx.vibrateShort) wx.vibrateShort({ type: 'light' }); } catch (err) {}
    if (wx.createSelectorQuery) {
      try {
        const q = wx.createSelectorQuery();
        q.select(this.data.sortingAwards ? '.ed-sort-row' : '.ed-row').boundingClientRect();
        if (q.selectViewport) q.selectViewport().scrollOffset();
        q.select('.cl-page').boundingClientRect();
        q.exec(res => {
          if (!this.data.dragging || this._dragFromIdx !== idx || !Array.isArray(res)) return;
          const rowRect = res[0];
          const viewport = q.selectViewport ? res[1] : null;
          const pageRect = q.selectViewport ? res[2] : res[1];
          if (rowRect && rowRect.height > 20) {
            this._dragRowH = rowRect.height;
            if (this.data.dragging) this.setData({ dragRowH: rowRect.height });
          }
          if (viewport && typeof viewport.scrollTop === 'number') {
            this._scrollTop = viewport.scrollTop;
            this._dragStartScrollTop = viewport.scrollTop;
          }
          if (pageRect && pageRect.height > 0) {
            this._maxScrollTop = Math.max(0, Math.ceil(pageRect.height - (this._windowH || 667)));
          }
          this._updateDragPosition();
        });
      } catch (err) {}
    }
  },

  _updateDragPosition() {
    if (!this.data.dragging) return;
    const itemsLen = this._dragCount;
    if (itemsLen < 2) return;
    const rowH = this._dragRowH || 81;
    const deltaY = (this._lastClientY - this._dragStartY) + ((this._scrollTop || 0) - this._dragStartScrollTop);
    const maxIdx = itemsLen - 1;
    const targetIdx = Math.max(0, Math.min(maxIdx, this._dragFromIdx + Math.round(deltaY / rowH)));
    const minOff = -this._dragFromIdx * rowH - 24;
    const maxOff = (maxIdx - this._dragFromIdx) * rowH + 24;
    const clampedOffset = Math.max(minOff, Math.min(maxOff, Math.round(deltaY)));
    const idxChanged = targetIdx !== this._dragIdx;
    if (!idxChanged && Math.abs(clampedOffset - (this._lastOffsetY || 0)) < 1) return;
    this._dragIdx = targetIdx;
    this._lastOffsetY = clampedOffset;
    this.setData(idxChanged ? { dragOffsetY: clampedOffset, dragIdx: targetIdx } : { dragOffsetY: clampedOffset });
    if (idxChanged) {
      try { if (wx.vibrateShort) wx.vibrateShort({ type: 'light' }); } catch (err) {}
    }
  },

  onDragMove(e) {
    if (!this.data.dragging) return;
    const touch = e.touches && e.touches[0];
    if (!touch) return;
    this._lastClientY = touch.clientY;
    this._updateDragPosition();
    const winH = this._windowH || 667;
    if (touch.clientY < 88) {
      this._startAutoScroll(-14);
    } else if (touch.clientY > winH - 110) {
      this._startAutoScroll(14);
    } else {
      this._stopAutoScroll();
    }
  },

  _startAutoScroll(step) {
    if (this._autoScrollTimer && this._autoScrollStep === step) return;
    this._stopAutoScroll();
    this._autoScrollStep = step;
    this._autoScrollTimer = setInterval(() => {
      if (!this.data.dragging) { this._stopAutoScroll(); return; }
      const curTop = this._scrollTop || 0;
      const maxTop = typeof this._maxScrollTop === 'number' ? this._maxScrollTop : curTop;
      const nextTop = Math.max(0, Math.min(maxTop, curTop + step));
      if (nextTop === curTop) return;
      this._scrollTop = nextTop;
      if (wx.pageScrollTo) wx.pageScrollTo({ scrollTop: nextTop, duration: 0 });
      this._updateDragPosition();
    }, 40);
  },

  _stopAutoScroll() {
    if (this._autoScrollTimer) {
      clearInterval(this._autoScrollTimer);
      this._autoScrollTimer = null;
    }
    this._autoScrollStep = 0;
  },

  onDragCancel() {
    this._dragIdx = this._dragFromIdx;
    this.onDragEnd();
  },

  onDragEnd() {
    this._stopAutoScroll();
    if (!this.data.dragging) return;
    const from = this._dragFromIdx;
    const to = this._dragIdx;
    this._dragFromIdx = -1;
    this._dragIdx = -1;
    this._lastOffsetY = 0;
    const resetDrag = { dragging: false, dragFromIdx: -1, dragIdx: -1, dragOffsetY: 0 };
    if (from >= 0 && to >= 0 && from !== to) {
      return this.moveToIndex(from, to, resetDrag);
    } else {
      this.setData(resetDrag);
    }
  },

  async remove(ids) {
    wx.showLoading({ title: '移除中', mask: true });
    try {
      const res = await callList('removeItems', { listId: this.data.listId, ids });
      const drop = new Set(ids);
      const items = this.data.items.filter(i => !drop.has(i._id));
      const awards = this.data.awards.map(award => award.movie && drop.has(award.movie._id) ? { ...award, movie: null } : award);
      this.setData({
        items,
        awards,
        syncLabel: res.syncLabel || this.data.syncLabel,
        filledAwards: awards.filter(award => award.movie).length,
        count: res.count != null ? res.count : items.length,
        selecting: false,
        selectedMap: {},
        selectedCount: 0,
        allSelected: false,
      });
      markDirty(this.data.listId);
      wx.hideLoading();
    } catch (e) {
      wx.hideLoading();
      wx.showToast({ title: e.message, icon: 'none' });
    }
  },

  onToggleSelecting() {
    if (this.data.dragging) return;
    this.setData({ selecting: !this.data.selecting, selectedMap: {}, selectedCount: 0, allSelected: false });
  },

  onToggleSelectAll() {
    if (!this.data.selecting) return;
    const items = this.data.items || [];
    if (!items.length) return;
    if (this.data.allSelected) {
      this.setData({ selectedMap: {}, selectedCount: 0, allSelected: false });
      return;
    }
    const selectedMap = {};
    items.forEach(it => { selectedMap[it._id] = true; });
    this.setData({ selectedMap, selectedCount: items.length, allSelected: true });
  },

  onToggleItem(e) {
    if (!this.data.selecting) return;
    const id = e.currentTarget.dataset.id;
    const selectedMap = { ...this.data.selectedMap };
    if (selectedMap[id]) delete selectedMap[id];
    else selectedMap[id] = true;
    const selectedCount = Object.keys(selectedMap).length;
    const allSelected = this.data.items.length > 0 && selectedCount === this.data.items.length;
    this.setData({ selectedMap, selectedCount, allSelected });
  },

  onRemoveSelected() {
    const ids = Object.keys(this.data.selectedMap);
    if (!ids.length) return;
    wx.showModal({
      title: '移除条目',
      content: `从${this.data.meta.noun}移除 ${ids.length} ${this.data.meta.unit}？已有的标记不受影响。`,
      confirmText: '移除',
      confirmColor: '#E64340',
      success: (r) => { if (r.confirm) this.remove(ids); },
    });
  },

  async onTogglePublic(e) {
    const next = !!(e && e.detail && e.detail.value);
    this.setData({ isPublic: next });
    try {
      await callList('setPublic', { listId: this.data.listId, isPublic: next });
      markDirty(this.data.listId);
      wx.showToast({ title: next ? '已开启只读分享' : '已设为仅自己可见', icon: 'none' });
    } catch (err) {
      this.setData({ isPublic: !next });
      wx.showToast({ title: err.message || '设置失败', icon: 'none' });
    }
  },

  onShareAppMessage() {
    if (!this.data.isPublic || !this.data.listId) {
      return { title: '标记吧', path: '/pages/category/category' };
    }
    return {
      title: `分享我的${this.data.meta.noun}《${this.data.title}》（${this.data.count} ${this.data.meta.unit}）`,
      path: listUrl({ _id: this.data.listId, type: this.data.type, title: this.data.title, format: this.data.format })
    };
  },

  onDeleteList() {
    wx.showModal({
      title: `删除${this.data.meta.noun}`,
      content: this.data.localList
        ? `将从本机和云端删除「${this.data.title}」，你的日常观影记录会保留。`
        : `删除「${this.data.title}」后无法恢复（你的标记记录会保留）。删除后可以重新创建。`,
      confirmText: '删除',
      confirmColor: '#E64340',
      success: async (r) => {
        if (!r.confirm) return;
        wx.showLoading({ title: '删除中', mask: true });
        try {
          await callList('remove', { listId: this.data.listId });
          // 页面栈里若还开着这份清单的列表页，回去时重拉并显示「已被删除」
          markDirty(this.data.listId);
          wx.hideLoading();
          wx.showToast({ title: '已删除', icon: 'success' });
          setTimeout(() => wx.redirectTo({ url: '/pages/customList/index/index' }), 800);
        } catch (e) {
          wx.hideLoading();
          wx.showToast({ title: e.message, icon: 'none' });
        }
      },
    });
  },
});
