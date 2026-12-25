const ads = require('../../../utils/rewardedAdManager');
const adConfig = require('../../../utils/adConfig');
const imageCacheManager = require('../../../utils/imageCacheManager');
const SLOT = 'guess_extra_rewarded';
const MAX_PAST_DAYS = 3;

function resolveGuessCover(url) {
  if (!url || typeof url !== 'string') return url || '';
  if (url.startsWith('cloud://') && typeof imageCacheManager.resolveExternalCoverUrl === 'function') {
    return imageCacheManager.resolveExternalCoverUrl(url, 'poster') || url;
  }
  return url;
}
const chars = text => Array.from(String(text || '').normalize('NFKC').toUpperCase()).filter(ch => /[\p{L}\p{N}]/u.test(ch));
const clock = seconds => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
function shiftDate(dateStr, delta) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.getUTCFullYear() + '-' + String(dt.getUTCMonth() + 1).padStart(2, '0') + '-' + String(dt.getUTCDate()).padStart(2, '0');
}
function dayDiff(a, b) {
  const toMs = s => {
    const [y, m, d] = String(s).split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((toMs(b) - toMs(a)) / 86400000);
}
function formatDateShort(dateStr) {
  if (!dateStr) return '';
  const parts = String(dateStr).split('-');
  return parts.length === 3 ? `${Number(parts[1])}/${Number(parts[2])}` : dateStr;
}
const verdictOf = score => {
  if (score >= 100) return '一眼定格';
  if (score >= 85) return '火眼金睛';
  if (score >= 60) return '渐入佳境';
  if (score > 0) return '顺利揭晓';
  return '绝地破案';
};
const buildMockSpots = (seedText, mine) => {
  let h = 2166136261;
  for (const ch of String(seedText || 'poster')) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const rand = () => {
    h = (Math.imul(h, 1664525) + 1013904223) >>> 0;
    return h / 4294967296;
  };
  const anchors = [
    { x: 50, y: 36, spreadX: 11, spreadY: 9, weight: 0.36 },
    { x: 50, y: 74, spreadX: 14, spreadY: 7, weight: 0.30 },
    { x: 34, y: 52, spreadX: 10, spreadY: 10, weight: 0.18 },
    { x: 68, y: 48, spreadX: 10, spreadY: 9, weight: 0.16 }
  ];
  const samples = mine ? [{ x: mine.x, y: mine.y, size: mine.size || 26, me: true }] : [];
  while (samples.length < 24) {
    let pick = rand(), anchor = anchors[0];
    for (const a of anchors) { if (pick <= a.weight) { anchor = a; break; } pick -= a.weight; }
    const gauss = () => (rand() + rand() + rand() - 1.5) / 1.5;
    const size = 26 + 6 * Math.floor(rand() * 3);
    samples.push({
      x: Math.round(Math.max(12, Math.min(88, anchor.x + gauss() * anchor.spreadX)) * 100) / 100,
      y: Math.round(Math.max(12, Math.min(88, anchor.y + gauss() * anchor.spreadY)) * 100) / 100,
      size,
      me: false
    });
  }
  return {
    total: samples.length,
    points: samples.map((s, i) => ({ key: 'm' + i, x: s.x, y: s.y, size: s.size, count: 1, me: s.me }))
  };
};
Page({
  data: { showSpots: false, spotsLoading: false, spotsDemo: false, spotPoints: [], spotTotal: 0, mySpot: null, showSpotGuide: true, spotX: 50, spotY: 45, spotSize: 26, testSwitch: false, slot: 1, dailySlots: 3, slotStatuses: [{ slot: 1, finished: false, score: 0 }, { slot: 2, finished: false, score: 0 }, { slot: 3, finished: false, score: 0 }], nextUnsolvedSlot: 0, allFinished: false, preloadCovers: [], loading: true, error: '', busy: false, date: '', today: '', selectedDate: '', dateShort: '', dayOffset: 0, atOldest: false, maxPastDays: MAX_PAST_DAYS, cover: '', length: 0, score: 100,
    tiles: [], cells: [], hintCells: [], verdict: '', input: '', focus: false, revealed: [], hints: {}, revealCredits: 1, hintCredits: 1, enhanceCredits: 1, enhanceCount: 0,
    finished: false, wrongCount: 0, elapsed: 0, timeText: '0:00', rows: [], rankedMe: false, meAvatar: '', imageFailed: false },
  onLoad() {
    // TEMP: only developer/experience builds expose the switch; remove before release.
    try { this.setData({ testSwitch: wx.getAccountInfoSync().miniProgram.envVersion !== 'release' }); } catch (e) {}
    try { this.setData({ showSpotGuide: !wx.getStorageSync('guessPosterSpotGuideSeen') }); } catch (e) {}
    this._visible = true; this._resetAnswerClock(); this._alive = true; ads.preload(SLOT, this); this.load(); },
  onShow() {
    this._alive = true; this._visible = true;
    if (this.data.date && !this.data.busy) this.load();
    this._startClock();
    this._resumeDayClock();
  },
  onHide() { this._visible = false; this._pauseDayClock(); this._pauseClock(); this._flushClock(); },
  onUnload() { this._visible = false; this._pauseDayClock(); this._pauseClock(); this._flushClock(); this._alive = false; },
  // 云端排行榜仍按答对题目的作答用时结算。
  _resetAnswerClock() {
    this._activeMs = 0;
    this._timeSession = Date.now() + '_' + Math.random().toString(36).slice(2);
  },
  _pauseClock() {
    if (this._activeSince != null) this._activeMs = (this._activeMs || 0) + Date.now() - this._activeSince;
    this._activeSince = null;
  },
  _clockMs() { return (this._activeMs || 0) + (this._activeSince != null ? Date.now() - this._activeSince : 0); },
  _startClock() {
    if (!this._visible || this._adBusy || this.data.finished || this.data.loading) return;
    if (this._activeSince == null) this._activeSince = Date.now();
  },
  _showDayClock() {
    const state = this._dayClock;
    if (!state) return;
    const elapsed = Math.floor((state.milliseconds + (state.since == null ? 0 : Date.now() - state.since)) / 1000);
    if (elapsed !== this.data.elapsed) this.setData({ elapsed, timeText: clock(elapsed) });
  },
  _pauseDayClock() {
    const state = this._dayClock;
    if (!state || state.since == null) return;
    state.milliseconds += Date.now() - state.since;
    state.since = null;
    clearInterval(this._dayTimer);
    try { wx.setStorageSync('guessPosterDayTime:' + state.date, state.milliseconds); } catch (e) {}
    this._showDayClock();
  },
  _resumeDayClock() {
    const state = this._dayClock;
    if (!state || state.since != null || !this._visible || this._adBusy || this.data.allFinished) return;
    state.since = Date.now();
    this._dayTimer = setInterval(() => this._showDayClock(), 1000);
  },
  _setDayClock(date, initialMs) {
    if (!date) return;
    if (!this._dayClock || this._dayClock.date !== date) {
      this._pauseDayClock();
      let savedMs = 0;
      try { savedMs = Number(wx.getStorageSync('guessPosterDayTime:' + date)) || 0; } catch (e) {}
      this._dayClock = { date, since: null, milliseconds: Math.max(savedMs, initialMs) };
    }
    if (this.data.allFinished) this._pauseDayClock(); else this._resumeDayClock();
    this._showDayClock();
  },
  _flushClock() {
    if (!this.data.date || this.data.loading || this.data.finished || !this._clockMs()) return;
    this._call({ action: 'tick', date: this.data.date }).catch(() => {});
  },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()); },
  async _call(data) {
    const targetDate = data.date || (this.data.selectedDate ? this.data.selectedDate : '');
    const targetSlot = data.slot != null ? data.slot : (this.data.slot || 1);
    const session = this._timeSession;
    const timing = data.action !== 'rank' && data.action !== 'spots' && session
      ? { session, milliseconds: this._clockMs() } : null;
    const { result: r } = await wx.cloud.callFunction({ name: 'guessPoster', data: { ...data,
      ...(targetDate ? { date: targetDate } : {}),
      ...(data.action !== 'rank' ? { slot: targetSlot } : {}),
      ...(timing ? { timing } : {}) } });
    if (!r || !r.success) {
      if (r && r.code === 'DAY_CHANGED' && session === this._timeSession) {
        this._pauseDayClock(); this._pauseClock(); this._resetAnswerClock();
        this._dayClock = null;
        this.setData({ date: '', selectedDate: '', input: '', loading: true }); this._pending = null;
        setTimeout(() => { if (this._alive) this.load(); }, 0);
      }
      throw new Error(r && r.error || '网络繁忙，请重试');
    }
    return r;
  },
  _apply(r) {
    if (!this._alive) return;
    const dayChanged = Boolean(this.data.date && this.data.date !== r.date);
    if (dayChanged) { this._pauseClock(); this._resetAnswerClock(); }
    const input = dayChanged ? '' : this.data.input;
    const hints = r.hints || {};
    const hintMask = Array.from({ length: r.length }, (_, i) => hints[i] || '*').join('');
    const hintCells = Array.from({ length: r.length }, (_, i) => ({ index: i, ch: hints[i] || '', known: Boolean(hints[i]) }));
    const activeSlot = r.slot || this.data.slot || 1;
    const spotKey = r.date + ':' + activeSlot;
    const spotSize = r.spotSize || Math.min(86, 26 + 6 * (r.enhanceCount || 0));
    const spot = this._spotKey === spotKey ? { x: this.data.spotX, y: this.data.spotY } : { x: 25 + Math.random() * 50, y: 25 + Math.random() * 50 };
    this._spotKey = spotKey;
    const bounded = this._boundSpot(spot.x, spot.y, spotSize);
    const { ticket, success, slotStates, dayActiveMs, dayElapsed, elapsed: answerElapsed, ...state } = r;
    const slotStatuses = Array.isArray(r.slotStatuses) && r.slotStatuses.length ? r.slotStatuses : this.data.slotStatuses;
    const dailySlots = r.dailySlots || this.data.dailySlots || 3;
    if (r.date) {
      this._slotCache = this._slotCache || {};
      if (Array.isArray(slotStates)) {
        for (const st of slotStates) {
          if (st && st.slot) this._slotCache[r.date + ':' + st.slot] = st;
        }
      }
      this._slotCache[r.date + ':' + activeSlot] = { ...state, slot: activeSlot };
    }
    const resolvedCover = resolveGuessCover(state.cover);
    const preloadCovers = (r.date && this._slotCache)
      ? Array.from(new Set(
        Array.from({ length: dailySlots }, (_, i) => this._slotCache[r.date + ':' + (i + 1)])
          .map(st => st && resolveGuessCover(st.cover))
          .filter(c => c && c !== resolvedCover)
      ))
      : [];
    const nextUnsolved = Array.isArray(slotStatuses)
      ? (slotStatuses.find(s => s.slot !== activeSlot && !s.finished) || {}).slot || 0
      : 0;
    const allFinished = Array.isArray(slotStatuses)
      && slotStatuses.length >= dailySlots && slotStatuses.every(s => s.finished);
    const today = r.today || this.data.today || r.date || '';
    const maxPastDays = Math.min(MAX_PAST_DAYS, r.maxPastDays || this.data.maxPastDays || MAX_PAST_DAYS);
    const dayOffset = today && r.date ? dayDiff(today, r.date) : 0;
    const atOldest = dayOffset <= -maxPastDays;
    const dateShort = formatDateShort(r.date);
    this.setData({ ...state, cover: resolvedCover, today, maxPastDays, dayOffset, atOldest, dateShort, input, hintMask, hintCells, dailySlots, slotStatuses, nextUnsolvedSlot: nextUnsolved, allFinished, preloadCovers, verdict: r.finished ? verdictOf(r.score) : '',
      ...(dayChanged ? { showSpots: false, spotPoints: [], spotTotal: 0, mySpot: null } : {}),
      spotSize, spotX: bounded.x, spotY: bounded.y, loading: false, error: '' });
    if (r.finished) this._pauseClock(); else this._startClock();
    this._setDayClock(r.date, dayActiveMs ?? (Number(dayElapsed ?? answerElapsed) || 0) * 1000);
  },
  async load() {
    if (this._loading || this.data.busy) return;
    this._loading = true;
    try {
      const r = await this._call({ action: 'state' });
      this._apply(r);
      if (this.data.allFinished) this.loadRank();
      if (r.finished && !this._spotsDismissed) this._loadSpots(false);
    }
    catch (e) { if (this._alive) this.setData({ loading: false, error: e.message }); }
    finally { this._loading = false; }
  },
  async _mutate(action, extra = {}) {
    if (this.data.busy || this.data.finished || this._loading) return null;
    this.setData({ busy: true });
    // Keep an identical request ID after a network error; cloud actions are idempotent.
    const key = JSON.stringify({ action, ...extra });
    if (!this._pending || this._pending.key !== key) this._pending = { key, requestId: Date.now() + '_' + Math.random().toString(36).slice(2) };
    try {
      const r = await this._call({ action, date: this.data.date, ...extra, requestId: this._pending.requestId });
      this._pending = null; this._apply(r); return r;
    } catch (e) { wx.showToast({ title: e.message, icon: 'none' }); return null; }
    finally { if (this._alive) this.setData({ busy: false }); }
  },
  onKeyboardDone() { wx.hideKeyboard(); },
  onBlur() { this.setData({ focus: false }); },
  onInput(e) { this.setData({ input: e.detail.value }); },
  async onAnswer() {
    if (chars(this.data.input).length !== this.data.length) { wx.showToast({ title: '请输入完整片名', icon: 'none' }); return; }
    const r = await this._mutate('answer', { answer: this.data.input, spot: { x: this.data.spotX, y: this.data.spotY } });
    if (!r) return;
    wx.showToast({ title: r.finished ? '猜对了！' : '再想想，扣5分', icon: r.finished ? 'success' : 'none' });
    if (r.finished) {
      this._spotsDismissed = false;
      this.setData({ focus: false });
      if (this.data.allFinished) this.loadRank();
      this._loadSpots(false);
    }
  },
  _boundSpot(x, y, size = this.data.spotSize) {
    const rx = size / 2, ry = size / 3;
    return { x: Math.max(rx, Math.min(100 - rx, x)), y: Math.max(ry, Math.min(100 - ry, y)) };
  },
  onPosterLoad() {
    wx.createSelectorQuery().in(this).select('#spotlightPoster').boundingClientRect(rect => { if (rect) this._posterRect = rect; }).exec();
  },
  onSpotStart(e) {
    if (this.data.finished || this.data.imageFailed) return;
    const t = e.touches && e.touches[0], rect = this._posterRect;
    if (!t || !rect) { this.onPosterLoad(); return; }
    this.setData({ showSpotGuide: false });
    try { wx.setStorageSync('guessPosterSpotGuideSeen', true); } catch (e) {}
    this._drag = { x: t.clientX, y: t.clientY, spotX: this.data.spotX, spotY: this.data.spotY };
  },
  onSpotMove(e) {
    const t = e.touches && e.touches[0], rect = this._posterRect, drag = this._drag;
    if (!t || !rect || !drag || this.data.finished) return;
    const next = this._boundSpot(drag.spotX + (t.clientX - drag.x) / rect.width * 100, drag.spotY + (t.clientY - drag.y) / rect.height * 100);
    this.setData({ spotX: next.x, spotY: next.y });
  },
  onSpotEnd() { this._drag = null; },
  onTextHelp() {
    if (this.data.hintCredits) return this.onHint();
    const vip = adConfig.isAdFree();
    wx.showModal({
      title: '增加文字提示',
      content: vip ? 'Pro 会员免看视频，可直接领取 1 次文字提示，使用仍扣 10 分。' : '看完视频可获得1次文字提示，使用仍扣10分。',
      confirmText: vip ? '直接领取' : '看视频',
      success: r => {
        if (r.confirm) this.onReward({ currentTarget: { dataset: { kind: 'hint' } } });
      }
    });
  },
  async onEnhance() {
    if (this.data.enhanceCredits) return this._mutate('enhance');
    const vip = adConfig.isAdFree();
    wx.showModal({
      title: '增加增大光圈机会',
      content: vip ? 'Pro 会员免看视频，可直接领取 1 次增大光圈机会，每次扩大探照圆圈的直径，使用仍扣 10 分。' : '看完视频可获得1次增大光圈机会，每次扩大探照圆圈的直径，使用仍扣10分。',
      confirmText: vip ? '直接领取' : '看视频',
      success: r => {
        if (r.confirm) this.onReward({ currentTarget: { dataset: { kind: 'enhance' } } });
      }
    });
  },
  async onHint() {
    if (!this.data.hintCredits) { wx.showToast({ title: adConfig.isAdFree() ? '请先领取提示次数' : '先看视频领取提示次数', icon: 'none' }); return; }
    await this._mutate('hint');
  },
  async onReward(e) {
    if (this._adBusy || this.data.busy || this.data.finished) return;
    this._adBusy = true;
    try {
      if (this._earnedTicket) {
        const claimed = await this._mutate('rewardClaim', { ticket: this._earnedTicket });
        if (claimed) { this._earnedTicket = null; wx.showToast({ title: '已获得1次机会', icon: 'success' }); }
        return;
      }
      const r = await this._mutate('rewardStart', { kind: e.currentTarget.dataset.kind });
      if (!r || !r.ticket) return;
      // Pro 会员免看激励视频：直接凭票据领取。不能落到 showForReward，否则 getPlacement 返回 null 会被判成 failed
      if (!adConfig.isAdFree()) {
        this.setData({ busy: true, focus: false });
        // show() also resolves on ad failure. Only showForReward's watched earns credit.
        this._pauseDayClock();
        this._pauseClock();
        const outcome = await ads.showForReward(SLOT, this);
        this.setData({ busy: false });
        if (outcome !== 'watched') { wx.showToast({ title: outcome === 'abandoned' ? '看完视频才可领取' : '暂无视频，请稍后再试', icon: 'none' }); return; }
      }
      this._earnedTicket = r.ticket;
      const claimed = await this._mutate('rewardClaim', { ticket: r.ticket });
      if (claimed) { this._earnedTicket = null; wx.showToast({ title: '已获得1次机会', icon: 'success' }); }
    } catch (e) { wx.showToast({ title: adConfig.isAdFree() ? '领取失败，请重试' : '视频领取失败，请重试', icon: 'none' });
    } finally { this._adBusy = false; this._startClock(); this._resumeDayClock(); if (this._alive) this.setData({ busy: false }); }
  },
  onPrevDay() { this._shiftDay(-1); },
  onNextDay() { this._shiftDay(1); },
  async _shiftDay(delta) {
    if (this.data.busy || this._loading || this._adBusy) return;
    const base = this.data.date || this.data.today;
    if (!base) return;
    const target = shiftDate(base, delta);
    const offset = dayDiff(this.data.today || base, target);
    if (offset > 0) {
      wx.showToast({ title: '明天的题目明天 0 点更新', icon: 'none' });
      return;
    }
    if (offset < -this.data.maxPastDays) {
      wx.showToast({ title: `只能回看前 ${this.data.maxPastDays} 天的题`, icon: 'none' });
      return;
    }
    this._pauseDayClock();
    this._dayClock = null;
    this._pauseClock();
    this._flushClock();
    this._resetAnswerClock();
    this._pending = null; this._earnedTicket = null; this._spotsDismissed = false;
    const isBackToToday = this.data.today && target === this.data.today;
    this.setData({
      selectedDate: isBackToToday ? '' : target,
      slot: 1,
      slotStatuses: [{ slot: 1, finished: false, score: 0 }, { slot: 2, finished: false, score: 0 }, { slot: 3, finished: false, score: 0 }],
      nextUnsolvedSlot: 0,
      allFinished: false,
      preloadCovers: [],
      loading: true, finished: false, input: '', title: '', director: '', year: '',
      showSpots: false, spotsDemo: false, spotPoints: [], spotTotal: 0, mySpot: null,
      rows: [], rankedMe: false, meAvatar: '', imageFailed: false, elapsed: 0, timeText: '0:00'
    });
    await this.load();
  },
  async onSwitchSlot(e) {
    const nextSlot = Number(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.slot);
    if (!nextSlot || nextSlot === this.data.slot || this.data.busy || this._loading || this._adBusy) return;
    await this._switchToSlot(nextSlot);
  },
  async onNextSlot() {
    if (!this.data.nextUnsolvedSlot || this.data.busy || this._loading || this._adBusy) return;
    await this._switchToSlot(this.data.nextUnsolvedSlot);
  },
  async _switchToSlot(nextSlot) {
    this._pauseClock();
    const prevDate = this.data.date;
    this._flushClock();
    this._resetAnswerClock();
    this._pending = null; this._earnedTicket = null; this._spotsDismissed = false;
    const cached = prevDate && this._slotCache && this._slotCache[prevDate + ':' + nextSlot];
    if (cached) {
      this.setData({
        slot: nextSlot, input: '', title: cached.title || '', director: cached.director || '', year: cached.year || '',
        showSpots: false, spotsDemo: false, spotPoints: [], spotTotal: 0, mySpot: null, imageFailed: false
      });
      this._apply({ ...cached, slot: nextSlot, slotStatuses: this.data.slotStatuses });
      if (cached.finished) this._loadSpots(false);
      return;
    }
    this.setData({
      slot: nextSlot, loading: true, finished: false, input: '', title: '', director: '', year: '',
      showSpots: false, spotsDemo: false, spotPoints: [], spotTotal: 0, mySpot: null,
      imageFailed: false
    });
    await this.load();
  },
  async onShowSpots() {
    if (!this.data.finished || this.data.spotsLoading) return;
    if (this.data.showSpots) { this._spotsDismissed = true; this.setData({ showSpots: false }); return; }
    this._spotsDismissed = false;
    await this._loadSpots(true);
  },
  async _loadSpots(scrollToTop = false) {
    if (!this.data.finished || this.data.spotsLoading) return;
    this.setData({ showSpots: true, spotsLoading: true });
    if (scrollToTop && typeof wx !== 'undefined' && wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 240 });
    try {
      const r = await this._call({ action: 'spots', date: this.data.date });
      if (!this._alive) return;
      if (this.data.testSwitch && (r.total || 0) <= 1) {
        const demo = buildMockSpots(this.data.date + ':' + (this.data.slot || 1), r.mine);
        this.setData({ spotPoints: demo.points, spotTotal: demo.total, mySpot: r.mine || null, spotsDemo: true });
      } else {
        const points = (r.points || []).map(p => ({ ...p, size: p.size || 26 }));
        this.setData({ spotPoints: points, spotTotal: r.total, mySpot: r.mine, spotsDemo: false });
      }
    } catch (e) {
      if (!this._alive) return;
      if (this.data.testSwitch && /未知操作/.test(e.message || '')) {
        const demo = buildMockSpots(this.data.date + ':' + (this.data.slot || 1), null);
        this.setData({ spotPoints: demo.points, spotTotal: demo.total, mySpot: null, spotsDemo: true });
      } else {
        this.setData({ showSpots: false }); wx.showToast({ title: e.message, icon: 'none' });
      }
    }
    finally { if (this._alive) this.setData({ spotsLoading: false }); }
  },
  async loadRank() {
    try {
      const r = await this._call({ action: 'rank' });
      if (this._alive) this.setData({ rankedMe: r.rows.some(row => row.me), meAvatar: r.meAvatar || '', rows: r.rows.map(row => ({ ...row, timeText: clock(row.seconds) })) });
    } catch (e) { wx.showToast({ title: '排行榜加载失败，请重试', icon: 'none' }); }
  },
  onRank() { this.setData({ showRank: !this.data.showRank }); if (this.data.showRank) this.loadRank(); },
  onRules() {
    wx.showModal({
      title: '海报猜片玩法',
      content: [
        `北京时间每天零点更新 ${this.data.dailySlots} 道题，所有人同题。可回看前 ${this.data.maxPastDays} 天。`,
        '拖动探照灯找线索，输入完整片名后点「提交答案」。答对即可查看完整海报和大家的位置分布。',
        '每题从 100 分开始，答错扣 5 分。文字提示随机揭开一个字，增大光圈可扩大视野。两种提示每题各有 1 次免广告机会，后续可看完视频领取。每次使用扣 10 分，最低 0 分。',
        '顶部计时切题继续，离开页面、切到后台或看广告时暂停。当天题目全部答对后停表，同时显示排行榜。榜单按答对题目的总分排序，同分时用时短者在前。'
      ].join('\n\n'),
      showCancel: false,
      confirmText: '知道了'
    });
  },
  onImageError() { this.setData({ imageFailed: true }); },
  onRetryImage() { this.setData({ imageFailed: false }); this.load(); },
  onShareAppMessage() { return { title: '这张海报你认得吗？每日电影海报猜片', path: '/pages/guess/poster/index' }; }
});
