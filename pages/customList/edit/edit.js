// 管理一份自建影单 / 书单：改名、调整顺序、移除条目（单个 / 批量）、删除整份清单，
// 以及去「添加」页（从榜单勾选 / 按名字搜索）。
const imageCacheManager = require('../../../utils/imageCacheManager.js');
const { MAX_ITEMS, TYPE_META, callList, listUrl, infoUrl, markDirty, subLine } = require('../common.js');

Page({
  data: {
    listId: '',
    type: 'movie',
    meta: TYPE_META.movie,
    title: '',
    description: '',
    items: [],
    count: 0,
    maxItems: MAX_ITEMS,
    isPublic: false,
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
      const items = (res.movies || []).map(it => ({
        _id: String(it._id),
        title: it.title,
        sub: subLine(it, type),
        thumb: imageCacheManager.getThumbnailUrl(it.cover, 'list'),
      }));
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
        meta: TYPE_META[type],
        title: list.title,
        description: list.description || '',
        isPublic: !!list.isPublic,
        items,
        count: items.length,
        loading: false,
        selectedMap,
        selectedCount,
        allSelected,
      });
      wx.setNavigationBarTitle({ title: `管理${TYPE_META[type].noun}` });
      // 刚创建的空清单：直接引导去添加
      if (this._fresh && !items.length) {
        this._fresh = false;
        this.onAddFromRanking();
      }
    } catch (e) {
      this.setData({ loading: false });
      wx.showToast({ title: e.message, icon: 'none' });
    }
  },

  // 名称 + 说明语在表单页 info 里改，保存后返回这里由 onShow 重拉
  onRename() {
    if (this.data.loading) return;
    const { listId, type, title, description } = this.data;
    wx.navigateTo({ url: infoUrl({ _id: listId, type, title, description }) });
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
    if (this.data.count >= MAX_ITEMS) {
      wx.showToast({ title: `已达上限 ${MAX_ITEMS} 条`, icon: 'none' });
      return;
    }
    wx.navigateTo({ url: `/pages/customList/add/add?listId=${this.data.listId}&type=${this.data.type}&mode=${mode}` });
  },

  onViewList() {
    const url = listUrl({ _id: this.data.listId, type: this.data.type, title: this.data.title });
    // 从列表页「编辑」进来的，返回即可回到列表页
    const pages = getCurrentPages();
    const prev = pages[pages.length - 2];
    if (prev && prev.route === TYPE_META[this.data.type].listPage.slice(1) && prev.data && prev.data.listId === this.data.listId) {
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
    if (idx > 0) actions.push({ label: '移到最前', run: () => this.move(id, 'top') });
    if (idx > 0) actions.push({ label: '上移一位', run: () => this.move(id, 'up') });
    if (idx < this.data.items.length - 1) actions.push({ label: '下移一位', run: () => this.move(id, 'down') });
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

  async moveToIndex(fromIdx, toIdx, extraData) {
    const items = this.data.items.slice();
    if (fromIdx < 0 || fromIdx >= items.length || toIdx < 0 || toIdx >= items.length || fromIdx === toIdx) {
      if (extraData) this.setData(extraData);
      return;
    }
    const [it] = items.splice(fromIdx, 1);
    items.splice(toIdx, 0, it);
    this.setData(extraData ? { ...extraData, items } : { items });
    return this._enqueueMove(async () => {
      try {
        await callList('moveItem', { listId: this.data.listId, id: it._id, toIndex: toIdx });
        markDirty(this.data.listId);
      } catch (e) {
        wx.showToast({ title: e.message, icon: 'none' });
        this.load();
      }
    });
  },

  // ─── 拖拽排序（按住右侧「☰」手柄触发，不影响正常列表滚动） ───
  onDragStart(e) {
    if (this.data.selecting || this.data.items.length < 2) return;
    const idx = Number(e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.index);
    const touch = e.touches && e.touches[0];
    if (!Number.isInteger(idx) || idx < 0 || idx >= this.data.items.length || !touch) return;
    this._dragFromIdx = idx;
    this._dragIdx = idx;
    this._dragStartY = touch.clientY;
    this._lastClientY = touch.clientY;
    this._dragStartScrollTop = this._scrollTop || 0;
    this._dragRowH = this._dragRowH || 81;
    this._maxScrollTop = Math.max(this._scrollTop || 0, this.data.items.length * this._dragRowH);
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
        q.select('.ed-row').boundingClientRect();
        if (q.selectViewport) q.selectViewport().scrollOffset();
        q.select('.cl-page').boundingClientRect();
        q.exec(res => {
          if (!Array.isArray(res)) return;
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
        });
      } catch (err) {}
    }
  },

  _updateDragPosition() {
    if (!this.data.dragging) return;
    const itemsLen = this.data.items.length;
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
      this.moveToIndex(from, to, resetDrag);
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
      this.setData({
        items,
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
      path: listUrl({ _id: this.data.listId, type: this.data.type, title: this.data.title })
    };
  },

  onDeleteList() {
    wx.showModal({
      title: `删除${this.data.meta.noun}`,
      content: `删除「${this.data.title}」后无法恢复（你的标记记录会保留）。删除后可以重新创建。`,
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
