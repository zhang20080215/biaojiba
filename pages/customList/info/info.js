// 编辑清单信息，以及个人年度影单里的单片文案。
const {
  AWARDS, awardIdsOf, setAnnualNavigation, TYPE_META, TITLE_MAX, DESC_MAX, NOTE_TITLE_MAX, NOTE_DESC_MAX, NOTE_REVIEW_MAX,
  normalizeNoteRating, callList, markDirty,
} = require('../common.js');

Page({
  data: {
    mode: 'create',
    type: 'movie',
    meta: TYPE_META.movie,
    listId: '',
    itemId: '',
    awardId: '',
    movieTitle: '',
    format: 'standard',
    listLabel: '影单',
    defaultTitle: '',
    title: '',
    description: '',
    localNote: false,
    hasAward: false,
    awardOptions: [],
    chosenIds: [],
    chosenText: '',
    showAwards: false,
    awardsChanged: false,
    noteRating: 0,
    noteReview: '',
    reviewMax: NOTE_REVIEW_MAX,
    ratingOptions: ['未评分', ...Array.from({ length: 10 }, (_, i) => `${(i + 1) / 2} 星`)],
    titleMax: TITLE_MAX,
    descMax: DESC_MAX,
    loadingNote: false,
    noteError: '',
    saving: false,
  },

  onLoad(options) {
    const listId = options.listId || '';
    const type = options.type === 'book' ? 'book' : 'movie';
    const meta = TYPE_META[type];
    const decode = v => (v ? decodeURIComponent(v) : '');
    const itemId = listId ? decode(options.itemId) : '';
    const awardId = listId ? decode(options.awardId) : '';
    const annual = type === 'movie' && (options.format === 'annual' || !!itemId || !!awardId);
    if (annual) setAnnualNavigation(wx);
    const listLabel = annual ? '个人年度影单' : meta.noun;
    const defaultTitle = annual ? `${new Date().getFullYear()} 个人年度影单` : `我的${meta.noun}`;
    const titleMax = itemId || awardId ? NOTE_TITLE_MAX : TITLE_MAX;
    const descMax = itemId ? NOTE_DESC_MAX : DESC_MAX;
    this.setData({
      mode: awardId ? 'award' : itemId ? 'item' : listId ? 'edit' : 'create',
      type,
      meta,
      listId,
      itemId,
      awardId,
      format: annual ? 'annual' : 'standard',
      listLabel,
      defaultTitle,
      titleMax,
      descMax,
      title: decode(options.title).slice(0, titleMax),
      description: decode(options.description).slice(0, descMax),
    });
    wx.setNavigationBarTitle({ title: awardId ? '编辑奖项名称' : itemId ? '编辑电影文案' : listId ? `编辑${listLabel}信息` : `创建${listLabel}` });
    if (itemId || awardId) return this.loadItemNote();
  },

  async loadItemNote() {
    if (this.data.loadingNote) return;
    const { listId, itemId, awardId } = this.data;
    this.setData({ loadingNote: true, noteError: '' });
    try {
      const result = await callList('get', { listId });
      if (!result.list || !result.list.isOwner || result.list.format !== 'annual') {
        throw new Error('只能编辑自己的个人年度影单');
      }
      if (awardId) {
        const award = (result.list.awards || []).find(item => item.id === awardId);
        if (!award) throw new Error('这个奖项不存在');
        this.setData({ title: award.name });
        return;
      }
      const movie = (result.movies || []).find(item => String(item._id) === itemId);
      if (!movie) throw new Error('这部电影已不在影单中');
      const chosenIds = awardIdsOf(movie);
      const taken = new Set(result.movies.filter(it => String(it._id) !== itemId).flatMap(awardIdsOf));
      const awardOptions = (result.list.awards || AWARDS).map(award => ({
        ...award, selected: chosenIds.includes(award.id), disabled: taken.has(award.id)
      }));
      this.setData({
        movieTitle: movie.title,
        title: movie.noteTitle || '',
        awardOptions, chosenIds,
        chosenText: awardOptions.filter(it => it.selected).map(it => it.name).join(' · '),
        showAwards: !result.list.local && !chosenIds.length,
        awardsChanged: false,
        description: movie.noteDescription || '',
        localNote: !!result.list.local,
        hasAward: !!movie.awardId,
        noteRating: normalizeNoteRating(movie.noteRating),
        noteReview: movie.noteReview || '',
        descMax: NOTE_DESC_MAX,
      });
    } catch (error) {
      this.setData({ noteError: error.message });
    } finally {
      this.setData({ loadingNote: false });
    }
  },

  onTitleInput(e) {
    this.setData({ title: e.detail.value });
  },

  onToggleAwards() {
    this.setData({ showAwards: !this.data.showAwards });
  },

  onPickAward(e) {
    const { id } = e.currentTarget.dataset;
    const option = this.data.awardOptions.find(it => it.id === id);
    if (!option || option.disabled) return;
    const awardOptions = this.data.awardOptions.map(it => it.id === id ? { ...it, selected: !it.selected } : it);
    const chosen = awardOptions.filter(it => it.selected);
    this.setData({
      awardOptions,
      chosenIds: chosen.map(it => it.id),
      chosenText: chosen.map(it => it.name).join(' · '),
      awardsChanged: true,
    });
  },

  onDescInput(e) {
    this.setData({ description: e.detail.value });
  },

  onRatingChange(e) {
    this.setData({ noteRating: normalizeNoteRating(Number(e.detail.value) / 2) });
  },

  onReviewInput(e) {
    this.setData({ noteReview: e.detail.value });
  },

  async onSubmit() {
    if (this.data.saving || this.data.loadingNote || this.data.noteError) return;
    const { mode, type, format, defaultTitle, listId, listLabel, itemId, awardId, titleMax, descMax } = this.data;
    const title = String(this.data.title || '').trim().slice(0, titleMax);
    const description = String(this.data.description || '').trim().slice(0, descMax);
    if ((mode === 'edit' || mode === 'award') && !title) {
      wx.showToast({ title: mode === 'award' ? '奖项名称不能为空' : `${listLabel}名称不能为空`, icon: 'none' });
      return;
    }
    this.setData({ saving: true });
    try {
      if (mode === 'create') {
        const res = await callList('create', { type, ...(format === 'annual' ? { format } : {}), title: title || defaultTitle, description });
        wx.redirectTo({ url: `/pages/customList/edit/edit?listId=${res.listId}&fresh=1` });
      } else {
        if (mode === 'award') {
          await callList('renameAward', { listId, awardId, name: title });
        } else if (mode === 'item') {
          const payload = { listId, id: itemId, noteTitle: title, noteDescription: description };
          if (this.data.awardsChanged || this.data.hasAward) payload.awardIds = this.data.chosenIds;
          if (this.data.localNote) {
            if (this.data.hasAward && !this.data.chosenIds.length) throw new Error('请至少保留一个奖项');
            if (this.data.hasAward) payload.noteTitle = '';
            payload.noteRating = this.data.noteRating;
            payload.noteReview = String(this.data.noteReview || '').trim().slice(0, NOTE_REVIEW_MAX);
          }
          const saved = await callList('updateItemNote', payload);
          if (!this.data.localNote && payload.awardIds && !Array.isArray(saved.awardIds)) {
            throw new Error('云端暂未支持个人奖项，奖项未保存');
          }
        } else {
          await callList('rename', { listId, title, description });
        }
        markDirty(listId);
        wx.navigateBack();
      }
    } catch (e) {
      this.setData({ saving: false });
      wx.showToast({ title: e.message, icon: 'none' });
    }
  },
});
