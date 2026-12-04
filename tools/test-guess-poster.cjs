const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const rules = require('../cloudfunctions/guessPoster/logic');
const puzzle = { date: rules.today(), word: '霸王别姬', title: '霸王别姬', year: 1993, cover: 'cloud://env/poster.jpg' };
test('normalization and fixed character count handle punctuation and full-width Latin', () => {
  assert.equal(rules.normalize(' 《阿Ｑ正传：２》 '), '阿Q正传2');
});
test('daily selection is stable across DB order and filters unusable covers/TV/unknown titles', () => {
  const a = { _id: 'a', title: '霸王别姬', cover: 'cloud://env/a', ratingCount: 200000, memberOf: ['douban'], subtype: 'movie' };
  const b = { ...a, _id: 'b', title: '活着' };
  assert.equal(rules.choose([a, b], '2026-11-20')._id, rules.choose([b, a], '2026-11-20')._id);
  assert.notEqual(rules.choose([a, b], '2026-11-20')._id, rules.choose([a, b], '2026-11-21')._id);
  assert.equal(rules.eligible({ ...a, cover: 'https://example.com/a' }), false);
  assert.equal(rules.eligible({ ...a, subtype: 'tv' }), false);
  assert.throws(() => rules.choose([], '2026-11-20'));
});
test('free reveal and character hint are independent and still deduct points', () => {
  let r = rules.initial(1000);
  r = rules.apply(r, puzzle, 'reveal', { tile: 2 }, 2000);
  assert.equal(r.score, 90); assert.equal(r.revealCredits, 0); assert.equal(r.hintCredits, 1);
  assert.throws(() => rules.apply(r, puzzle, 'reveal', { tile: 3 }, 3000), /次数不足/);
  assert.throws(() => rules.apply(r, puzzle, 'reveal', { tile: 2 }, 3000), /已经/);
  r = rules.apply(r, puzzle, 'hint', {}, 3000, () => 0);
  assert.equal(r.score, 80); assert.deepEqual(r.hints, { 0: '霸' });
  assert.equal(r.hintCredits, 0);
});
test('invalid tile indices and incomplete answers never consume credits', () => {
  for (const tile of [-1, 6, 1.5, '0']) assert.throws(() => rules.apply(rules.initial(1), puzzle, 'reveal', { tile }, 2));
  assert.throws(() => rules.apply(rules.initial(1), puzzle, 'answer', { answer: '霸王' }, 2));
});
test('hints never reveal the entire answer', () => {
  let r = { ...rules.initial(1), hintCredits: 10 };
  for (let i = 0; i < 3; i++) r = rules.apply(r, puzzle, 'hint', {}, 2);
  assert.equal(Object.keys(r.hints).length, 3);
  assert.throws(() => rules.apply(r, puzzle, 'hint', {}, 2), /最后一个字/);
});
test('wrong answers cost points, score floors at zero; winning time is server-derived', () => {
  let r = { ...rules.initial(1000), activeMs: 80000 };
  for (let i = 0; i < 25; i++) r = rules.apply(r, puzzle, 'answer', { answer: '天龙八部' }, 2000);
  assert.equal(r.score, 0);
  r = rules.apply(r, puzzle, 'answer', { answer: '霸王别姬', score: 999, usedSeconds: 1 }, 81000);
  assert.equal(r.usedSeconds, 80); assert.equal(r.score, 0); assert.equal(r.finished, true);
  assert.throws(() => rules.apply(r, puzzle, 'hint', {}, 82000));
});
test('unfinished responses omit title, word and internal timing/reward state', () => {
  const r = rules.publicState(rules.initial(1000), puzzle, 2000);
  for (const key of ['title', 'word', 'createdAt', 'reward', 'openid']) assert.equal(key in r, false);
});
function harness() {
  const store = new Map();
  const ref = (collection, id) => ({ get: async () => ({ data: store.has(collection + '/' + id) ? { ...store.get(collection + '/' + id) } : null }),
    set: async ({ data }) => { store.set(collection + '/' + id, JSON.parse(JSON.stringify(data))); } });
  const db = { command: { in: list => ({ __in: list }) }, collection: name => ({ doc: id => ref(name, id), field: () => ({ skip: () => ({ limit: () => ({ get: async () => ({ data: [
    { _id: 'a', title: '霸王别姬', cover: 'cloud://env/a', ratingCount: 200000, memberOf: ['douban'] },
    { _id: 'b', title: '活着', cover: 'cloud://env/b', ratingCount: 200000, memberOf: ['douban'] }
  ] }) }) }) }), where: filter => {
    let offset = 0, limit = Infinity;
    const query = { field: () => query, orderBy: () => query, skip: n => { offset = n; return query; }, limit: n => { limit = n; return query; },
      get: async () => ({ data: [...store.entries()].filter(([key, row]) => key.startsWith(name + '/') && Object.entries(filter).every(([k, v]) => (v && v.__in ? v.__in.includes(row[k]) : row[k] === v))).map(([, row]) => row).slice(offset, offset + limit) }) };
    return query;
  } }), runTransaction: async fn => fn(db) };
  store.set('guess_puzzles/poster_' + puzzle.date, { ...puzzle, mode: 'poster' });
  const stub = { init() {}, DYNAMIC_CURRENT_ENV: 'test', database: () => db, getWXContext: () => ({ OPENID: 'test-player' }),
    getTempFileURL: async ({ fileList }) => ({ fileList: fileList.map(id => ({ fileID: id, tempFileURL: id.replace('cloud://', 'https://temp/') })) }) };
  const filename = path.resolve(__dirname, '../cloudfunctions/guessPoster/index.js');
  delete require.cache[filename];
  const load = Module._load;
  Module._load = function (request, parent, main) { return request === 'wx-server-sdk' ? stub : load.call(this, request, parent, main); };
  let main;
  try { main = require(filename).main; } finally { Module._load = load; }
  return { main, store };
}
test('cloud actions reject missing identity/date/request, restore state and deduplicate retries', async () => {
  const { main } = harness();
  assert.equal((await main({ action: 'state', date: '2999-01-01' })).code, 'DAY_CHANGED');
  assert.equal((await main({ action: 'hint' })).success, false);
  assert.equal((await main({ action: 'state' })).score, 100);
  const request = { action: 'reveal', tile: 1, requestId: 'reveal-1' };
  assert.equal((await main(request)).score, 90);
  assert.equal((await main(request)).score, 90);
  assert.deepEqual((await main({ action: 'state' })).revealed, [1]);
});
test('reward tickets bind to selected type and permit exactly one claim', async () => {
  const { main } = harness();
  const start = { action: 'rewardStart', kind: 'reveal', requestId: 'start' };
  const r = await main(start);
  assert(r.ticket); assert.equal((await main(start)).ticket, r.ticket);
  assert.equal((await main({ action: 'rewardClaim', ticket: 'wrong', requestId: 'bad' })).success, false);
  const claim = { action: 'rewardClaim', ticket: r.ticket, requestId: 'claim' };
  const a = await main(claim); assert.equal(a.revealCredits, 2); assert.equal(a.hintCredits, 1);
  assert.equal((await main(claim)).revealCredits, 2);
  assert.equal((await main({ ...claim, requestId: 'claim-again' })).success, false);
});
test('frontend does not grant reward for failed or abandoned video', async () => {
  const filename = path.resolve(__dirname, '../pages/guess/poster/index.js');
  const original = Module._load;
  let outcome = 'failed', page;
  Module._load = function (request, parent, main) {
    if (request.includes('rewardedAdManager')) return { showForReward: async () => outcome };
    return original.call(this, request, parent, main);
  };
  const previous = global.Page, previousWx = global.wx;
  global.Page = p => { page = p; }; global.wx = { showToast() {} };
  try {
    delete require.cache[filename]; require(filename);
    page.data = { busy: false, finished: false }; page._alive = true;
    page.setData = x => Object.assign(page.data, x);
    let claims = 0;
    page._mutate = async action => { if (action === 'rewardClaim') claims++; return { ticket: 'ticket' }; };
    for (const value of ['failed', 'abandoned']) { outcome = value; await page.onReward({ currentTarget: { dataset: { kind: 'hint' } } }); }
    assert.equal(claims, 0);
    outcome = 'watched'; await page.onReward({ currentTarget: { dataset: { kind: 'hint' } } }); assert.equal(claims, 1);
  } finally { Module._load = original; global.Page = previous; global.wx = previousWx; }
});

test('shared collections isolate poster progress and rankings from other modes', async () => {
  const { main, store } = harness();
  store.set('guess_puzzles/poster_' + puzzle.date + '_2', { ...puzzle, slot: 2, word: '活着', title: '活着' });
  store.set('guess_puzzles/poster_' + puzzle.date + '_3', { ...puzzle, slot: 3, word: '花样年华', title: '花样年华' });
  const crossKey = 'guess_records/test-player_cross_' + puzzle.date;
  const cross = { mode: 'cross', date: puzzle.date, openid: 'test-player', finished: true, score: 999 };
  store.set(crossKey, cross);
  await main({ action: 'state' });
  const record = store.get('guess_records/test-player_poster_' + puzzle.date);
  assert.equal(record.mode, 'poster');
  assert.deepEqual(store.get(crossKey), cross);
  assert.equal((await main({ action: 'rank' })).rows.length, 0);
  await main({ action: 'answer', slot: 1, answer: puzzle.title, requestId: 'win-1' });
  await main({ action: 'answer', slot: 2, answer: '活着', requestId: 'win-2' });
  await main({ action: 'answer', slot: 3, answer: '花样年华', requestId: 'win-3' });
  const rank = await main({ action: 'rank' });
  assert.equal(rank.rows.length, 1);
  assert.equal(rank.rows[0].score, 300);
  assert.ok([...store.keys()].every(key => !key.startsWith('guess_poster_')));
});

test('active time persists across visits, ignores duplicate/late ticks and freezes on finish', async () => {
  const { main } = harness();
  const timing = (session, milliseconds) => ({ session, milliseconds });
  let r = await main({ action: 'tick', timing: timing('visit1', 12000) });
  assert.equal(r.elapsed, 12);
  r = await main({ action: 'tick', timing: timing('visit1', 12000) });
  assert.equal(r.elapsed, 12);
  r = await main({ action: 'tick', timing: timing('visit1', 9000) });
  assert.equal(r.elapsed, 12);
  assert.equal((await main({ action: 'state' })).elapsed, 12);
  r = await main({ action: 'answer', answer: puzzle.title, requestId: 'finish', timing: timing('visit2', 3000) });
  assert.equal(r.elapsed, 15);
  r = await main({ action: 'tick', timing: timing('visit2', 999000) });
  assert.equal(r.elapsed, 15);
});

test('page clock excludes hidden time and does not restart while watching ads', () => {
  const vm = require('node:vm'), fs = require('node:fs');
  let page, now = 1000;
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../pages/guess/poster/index.js'), 'utf8'), {
    require: () => ({}), Page: p => page = p,
    Date: { now: () => now }, setInterval: () => 1, clearInterval() {}
  });
  page.data = { loading: false, finished: false }; page._visible = true;
  page._startClock(); now += 5000; page._pauseClock();
  now += 60000; assert.equal(page._clockMs(), 5000);
  page._visible = false; page._startClock(); now += 10000;
  assert.equal(page._clockMs(), 5000);
  page._visible = true; page._adBusy = true; page._startClock(); now += 30000;
  assert.equal(page._clockMs(), 5000);
  page._adBusy = false; page._startClock(); now += 2000;
  assert.equal(page._clockMs(), 7000);
});

test('top clock keeps running across same-day slots and stops when the day is complete', async () => {
  const vm = require('node:vm'), fs = require('node:fs');
  let page, now = 1000, timer;
  const storage = new Map();
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../pages/guess/poster/index.js'), 'utf8'), {
    require: () => ({}), Page: p => page = p,
    Date: class extends Date { static now() { return now; } },
    setInterval: callback => (timer = callback), clearInterval: () => { timer = null; },
    wx: { getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, value) }
  });
  page.setData = update => Object.assign(page.data, update);
  page._alive = page._visible = true;
  page._call = async () => { throw new Error('offline'); };
  page._loadSpots = async () => {};
  const date = puzzle.date;
  const slots = [1, 2, 3].map(slot => ({ slot, date, length: 4, score: 100, finished: slot === 2 }));
  const slotStatuses = slots.map(({ slot, finished }) => ({ slot, finished, score: finished ? 100 : 0 }));
  page._apply({ ...slots[0], slotStates: slots, slotStatuses, dayActiveMs: 8000 });
  const originalTimer = timer;
  now += 2000;
  await page.onSwitchSlot({ currentTarget: { dataset: { slot: 2 } } });
  assert.equal(page.data.timeText, '0:10');
  assert.equal(timer, originalTimer, 'switching to a solved slot keeps the same clock running');
  now += 3000;
  timer();
  assert.equal(page.data.timeText, '0:13');

  await page.onSwitchSlot({ currentTarget: { dataset: { slot: 3 } } });
  page._apply({ ...slots[2], slotStatuses, dayActiveMs: 5000 });
  assert.equal(page.data.timeText, '0:13', 'a stale cloud total cannot rewind the top clock');
  page.onHide();
  assert.equal(timer, null);
  assert.equal(storage.get('guessPosterDayTime:' + date), 13000);
  now += 30000;
  page.load = async () => {};
  page.onShow();
  now += 2000;
  timer();
  assert.equal(page.data.timeText, '0:15');

  page._apply({ ...slots[2], finished: true, slotStatuses: slotStatuses.map(s => ({ ...s, finished: true })) });
  assert.equal(timer, null);
  assert.equal(page.data.timeText, '0:15');
  const previousDay = '2026-11-28';
  storage.set('guessPosterDayTime:' + previousDay, 22000);
  page._apply({ ...slots[0], date: previousDay, slotStatuses, dayActiveMs: 2000 });
  assert.equal(page.data.timeText, '0:22', 'a different date restores its own stopwatch');
});

test('deprecated practiceStep mode is rejected', async () => {
  const { main } = harness();
  assert.equal((await main({ action: 'state', practiceStep: 1 })).success, false);
  assert.equal((await main({ action: 'state', practiceStep: -1 })).success, false);
});

test('text hints randomly select an unknown position and enlarging spotlight deducts 10 points', () => {
  let r = rules.apply(rules.initial(1), puzzle, 'hint', {}, 2, () => .99);
  assert.deepEqual(r.hints, { 3: '姬' });
  r.hintCredits = 1;
  r = rules.apply(r, puzzle, 'hint', {}, 3, () => .99);
  assert.deepEqual(r.hints, { 2: '别', 3: '姬' });
  const score = r.score;
  r = rules.apply(r, puzzle, 'enhance', {}, 4);
  assert.equal(r.enhanced, true); assert.equal(r.score, Math.max(0, score - rules.HELP_COST));
  assert.throws(() => rules.apply(r, puzzle, 'enhance', {}, 5), /次数不足/);
  assert.equal(rules.publicState(r, puzzle, 6).enhanced, true);
});

test('only submit button submits; keyboard confirm closes keyboard', () => {
  const fs = require('node:fs');
  const wxml = fs.readFileSync(path.resolve(__dirname, '../pages/guess/poster/index.wxml'), 'utf8');
  assert.match(wxml, /bindconfirm="onKeyboardDone"/);
  assert.doesNotMatch(wxml, /bindconfirm="onAnswer"/);
  assert.match(wxml, /bindtap="onAnswer"/);
});


test('plain input stays independent of hints and submits only the typed complete title', async () => {
  const vm = require('node:vm'), fs = require('node:fs'); let page;
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../pages/guess/poster/index.js'), 'utf8'), { require: () => ({}), Page: p => page = p, wx: { showToast() {} } });
  page.data = { input: '', length: 4 }; page._alive = true;
  page.setData = patch => Object.assign(page.data, patch); page._startClock = () => {};
  page.onInput({ detail: { value: '天龙八部' } });
  page._apply({ length: 4, hints: { 1: '王' }, revealed: [], elapsed: 0 });
  assert.equal(page.data.hintMask, '*王**'); assert.equal(page.data.input, '天龙八部');
  let answer; page._mutate = async (action, data) => { answer = data.answer; return null; };
  await page.onAnswer(); assert.equal(answer, '天龙八部');
});

test('enhancement expands spotlight by six points per use, capped at 86 percent', () => {
  let r = rules.initial(1);
  assert.equal(rules.publicState(r, puzzle, 1).spotSize, 26);
  r.enhanceCredits = 10;
  for (let n = 1; n <= 10; n++) {
    r = rules.apply(r, puzzle, 'enhance', {}, n + 1);
    assert.equal(rules.publicState(r, puzzle, 20).spotSize, Math.min(86, 26 + n * 6));
  }
  assert.throws(() => rules.apply(r, puzzle, 'enhance', {}, 30), /放到最大/);
});
test('video can replenish enhancement independently of other hints', async () => {
  const { main } = harness();
  await main({ action: 'enhance', requestId: 'enhance-first' });
  const start = await main({ action: 'rewardStart', kind: 'enhance', requestId: 'enhance-video' });
  const claim = await main({ action: 'rewardClaim', ticket: start.ticket, requestId: 'enhance-claim' });
  assert.equal(claim.enhanceCredits, 1); assert.equal(claim.hintCredits, 1);
  const r = await main({ action: 'enhance', requestId: 'enhance-second' });
  assert.equal(r.spotSize, 38); assert.equal(r.score, 80);
});

test('poster pool accepts all ranking membership and at least 100k votes', () => {
  const movie = { _id: 'popular', title: '活着', cover: 'cloud://env/a', subtype: 'movie', ratingCount: 100000, memberOf: ['douban'] };
  assert.equal(rules.eligible(movie), true);
  assert.equal(rules.eligible({ ...movie, memberOf: ['boxoffice'] }), true);
  assert.equal(rules.eligible({ ...movie, ratingCount: 99999 }), false);
  assert.equal(rules.eligible({ ...movie, memberOf: [] }), false);
  assert.equal(rules.eligible({ ...movie, memberOf: ['palmeDor'] }), true);
  assert.equal(rules.eligible({ ...movie, memberOf: ['oscar'] }), true);
  assert.equal(rules.eligible({ ...movie, memberOf: [' ', null] }), false);
  assert.equal(rules.eligible({ ...movie, subtype: 'tv' }), false);
  assert.equal(rules.eligible({ ...movie, memberOf: undefined }), false);
});


test('spotlight drag stays circular and inside the poster, expanding preserves boundaries', () => {
  const vm = require('node:vm'), fs = require('node:fs'); let page;
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../pages/guess/poster/index.js'), 'utf8'), { require: () => ({}), Page: p => page = p });
  page.data = { spotSize: 26, spotX: 50, spotY: 50 }; page._posterRect = { width: 200, height: 300 };
  page.setData = patch => Object.assign(page.data, patch);
  page.onSpotStart({ touches: [{ clientX: 100, clientY: 150 }] });
  page.onSpotMove({ touches: [{ clientX: 999, clientY: -999 }] });
  assert.equal(page.data.spotX, 87); assert.equal(page.data.spotY, 26 / 3);
  page.onSpotEnd(); assert.equal(page._drag, null);
  const bigger = page._boundSpot(99, 0, 86); assert.equal(bigger.x, 57); assert.equal(bigger.y, 86 / 3);
});

test('legacy completed progress and changed puzzles restart instead of exposing an answer', async () => {
  const { main, store } = harness(); const key = 'guess_records/test-player_poster_' + puzzle.date;
  store.set(key, { ...rules.initial(1), openid: 'test-player', mode: 'poster', date: puzzle.date, finished: true, usedSeconds: 10 });
  let state = await main({ action: 'state' });
  assert.equal(state.finished, false); assert.equal(state.title, undefined); assert.equal(state.score, 100);
  await main({ action: 'answer', answer: puzzle.title, requestId: 'win-before-change' });
  assert.equal((await main({ action: 'state' })).finished, true);
  store.set('guess_puzzles/poster_' + puzzle.date, { ...puzzle, word: '活着', title: '活着' });
  state = await main({ action: 'state' }); assert.equal(state.finished, false); assert.equal(state.title, undefined);
});

test('first drag dismisses spotlight onboarding and persists dismissal', () => {
  const vm = require('node:vm'), fs = require('node:fs'); let page, saved;
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../pages/guess/poster/index.js'), 'utf8'), { require: () => ({}), Page: p => page = p, wx: { setStorageSync: (key, value) => { saved = [key, value]; } } });
  page.data = { showSpotGuide: true, spotX: 50, spotY: 50 }; page._posterRect = { width: 200, height: 300 };
  page.setData = patch => Object.assign(page.data, patch);
  page.onSpotStart({ touches: [{ clientX: 100, clientY: 150 }] });
  assert.equal(page.data.showSpotGuide, false); assert.deepEqual(saved, ['guessPosterSpotGuideSeen', true]);
  assert.ok(page._drag);
});

test('winning spot is stored once with server size; distributions are gated and anonymous', async () => {
  const { main, store } = harness();
  assert.equal((await main({ action: 'spots' })).success, false);
  let r = await main({ action: 'answer', answer: puzzle.title, spot: { x: 40, y: 60 }, requestId: 'win-spot' });
  assert.equal(r.finished, true);
  const saved = store.get('guess_records/test-player_poster_' + puzzle.date);
  assert.deepEqual(saved.finalSpot, { x: 40, y: 60, size: 26 });
  await main({ action: 'answer', answer: puzzle.title, spot: { x: 80, y: 20 }, requestId: 'win-spot' });
  const dist = await main({ action: 'spots' });
  assert.equal(dist.total, 1); assert.equal(dist.mine.x, 40); assert.equal(dist.points[0].count, 1);
  assert.equal(JSON.stringify(dist).includes('test-player'), false);
  store.set('guess_records/other', { ...saved, openid: 'other', puzzleKey: 'different' });
  assert.equal((await main({ action: 'spots' })).total, 1);
});

test('onShowSpots toggles in-poster spots overlay open and closed; _apply computes hintCells and verdict', async () => {
  const vm = require('node:vm'), fs = require('node:fs'); let page;
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../pages/guess/poster/index.js'), 'utf8'), {
    require: () => ({}), Page: p => page = p, wx: { showToast() {}, pageScrollTo() {} }
  });
  page.data = { finished: true, showSpots: false, spotsLoading: false, date: '2026-11-21', input: '', length: 4 };
  page._alive = true; page.setData = patch => Object.assign(page.data, patch);
  page._startClock = () => {}; page._pauseClock = () => {};
  page._apply({ date: '2026-11-21', length: 4, hints: { 1: '王' }, revealed: [], elapsed: 12, finished: true, score: 100 });
  assert.equal(page.data.hintCells.length, 4);
  assert.equal(page.data.hintCells[1].ch, '王'); assert.equal(page.data.hintCells[1].known, true);
  assert.equal(page.data.verdict, '一眼定格');
  page._call = async () => ({ points: [{ key: '1', x: 50, y: 50, count: 2 }], total: 2, mine: { x: 40, y: 60, size: 26 } });
  await page.onShowSpots();
  assert.equal(page.data.showSpots, true); assert.equal(page.data.spotTotal, 2); assert.equal(page.data.mySpot.x, 40);
  await page.onShowSpots();
  assert.equal(page.data.showSpots, false);
  page.data.testSwitch = true; page.data.practiceStep = 0;
  page._call = async () => ({ points: [], total: 0, mine: { x: 40, y: 60, size: 26 } });
  await page.onShowSpots();
  assert.equal(page.data.showSpots, true); assert.equal(page.data.spotsDemo, true); assert.equal(page.data.spotTotal, 24);
  assert.equal(page.data.spotPoints.length, 24);
  assert.ok(page.data.spotPoints.every(p => p.size >= 26));
});

test('daily mode supports 3 distinct puzzles per day with independent progress and summed leaderboard', async () => {
  const pool3 = [
    { _id: 'a', title: '霸王别姬', cover: 'cloud://env/a', ratingCount: 200000, memberOf: ['douban'] },
    { _id: 'b', title: '活着', cover: 'cloud://env/b', ratingCount: 200000, memberOf: ['douban'] },
    { _id: 'c', title: '花样年华', cover: 'cloud://env/c', ratingCount: 200000, memberOf: ['douban'] }
  ];
  const picks = [1, 2, 3].map(s => rules.choose(pool3, '2026-11-29', s)._id);
  assert.equal(new Set(picks).size, 3, 'all 3 daily slots pick distinct movies');

  const { main, store } = harness();
  store.set('guess_puzzles/poster_' + puzzle.date + '_2', { ...puzzle, slot: 2, word: '活着', title: '活着', director: '张艺谋' });
  store.set('guess_puzzles/poster_' + puzzle.date + '_3', { ...puzzle, slot: 3, word: '花样年华', title: '花样年华', director: '王家卫' });

  const s1 = await main({ action: 'answer', slot: 1, answer: '霸王别姬', requestId: 'win-1', timing: { session: 's1', milliseconds: 10000 } });
  assert.equal(s1.finished, true);
  assert.equal(s1.dailySlots, 3);
  assert.equal(s1.dayElapsed, 10);
  assert.deepEqual(s1.slotStatuses.map(x => x.finished), [true, false, false]);

  const s2 = await main({ action: 'answer', slot: 2, answer: '活着', requestId: 'win-2', timing: { session: 's2', milliseconds: 15000 } });
  assert.equal(s2.finished, true);
  assert.equal(s2.director, '张艺谋');
  assert.equal(s2.dayElapsed, 25);
  assert.deepEqual(s2.slotStatuses.map(x => x.finished), [true, true, false]);

  const initialBundle = await main({ action: 'state', slot: 3 });
  assert.equal(initialBundle.slotStates.length, 3, 'state call pre-bundles all 3 daily slots for instant switching');
  assert.equal(initialBundle.dayElapsed, 25);

  const partialRank = await main({ action: 'rank' });
  assert.equal(partialRank.rows.length, 0, 'players must solve all 3 daily puzzles before appearing on the leaderboard');

  const s3 = await main({ action: 'answer', slot: 3, answer: '花样年华', requestId: 'win-3', timing: { session: 's3', milliseconds: 20000 } });
  assert.equal(s3.finished, true);
  assert.equal(s3.dayElapsed, 45);
  assert.deepEqual(s3.slotStatuses.map(x => x.finished), [true, true, true]);

  const rank = await main({ action: 'rank' });
  assert.equal(rank.rows.length, 1);
  assert.equal(rank.rows[0].score, 300);
  assert.equal(rank.rows[0].seconds, 45);
  assert.equal(rank.rows[0].solved, 3);
});

test('the page allows the prior three dates even when the cloud reports a longer window', async () => {
  const vm = require('node:vm'), fs = require('node:fs');
  let page;
  const visited = [], toasts = [];
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../pages/guess/poster/index.js'), 'utf8'), {
    require: () => ({}), Page: p => page = p,
    clearInterval() {}, wx: { showToast: ({ title }) => toasts.push(title) }
  });
  page.setData = update => Object.assign(page.data, update);
  page._alive = true;
  const today = '2026-11-03';
  const apply = date => page._apply({ date, today, length: 4, maxPastDays: 30 });
  page.load = async () => {
    const date = page.data.selectedDate || today;
    visited.push(date);
    apply(date);
  };
  apply(today);
  for (let i = 0; i < 4; i++) await page._shiftDay(-1);
  assert.deepEqual(visited, ['2026-11-02', '2026-11-01', '2026-10-31']);
  assert.equal(page.data.atOldest, true);
  assert.deepEqual(toasts, ['只能回看前 3 天的题']);
  await page._shiftDay(1);
  assert.equal(page.data.date, '2026-11-01');
  assert.equal(page.data.atOldest, false);
});

test('cloud allows the prior three dates and rejects earlier puzzles and rankings', async () => {
  const { main, store } = harness();
  const dateAtOffset = days => new Date(Date.parse(puzzle.date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
  const yesterday = dateAtOffset(-1);
  const oldest = dateAtOffset(-3);
  const tooOld = dateAtOffset(-4);
  const tomorrow = dateAtOffset(1);

  store.set('guess_puzzles/poster_' + yesterday, { ...puzzle, date: yesterday, word: '活着', title: '活着', director: '张艺谋', year: 1994 });
  store.set('guess_puzzles/poster_' + yesterday + '_2', { ...puzzle, date: yesterday, slot: 2, word: '霸王别姬', title: '霸王别姬', director: '陈凯歌', year: 1993 });
  store.set('guess_puzzles/poster_' + yesterday + '_3', { ...puzzle, date: yesterday, slot: 3, word: '花样年华', title: '花样年华', director: '王家卫', year: 2000 });

  const yState = await main({ action: 'state', date: yesterday });
  assert.equal(yState.success, true);
  assert.equal(yState.date, yesterday);
  assert.equal(yState.today, puzzle.date);
  assert.equal(yState.finished, false);

  const yWin = await main({ action: 'answer', date: yesterday, slot: 1, answer: '活着', requestId: 'win-y-1' });
  assert.equal(yWin.finished, true);
  assert.equal(yWin.title, '活着');
  await main({ action: 'answer', date: yesterday, slot: 2, answer: '霸王别姬', requestId: 'win-y-2' });
  await main({ action: 'answer', date: yesterday, slot: 3, answer: '花样年华', requestId: 'win-y-3' });

  // Today stays untouched
  const tState = await main({ action: 'state' });
  assert.equal(tState.date, puzzle.date);
  assert.equal(tState.finished, false);

  // Yesterday rank is isolated from today rank
  assert.equal((await main({ action: 'rank', date: yesterday })).rows.length, 1);
  assert.equal((await main({ action: 'rank' })).rows.length, 0);

  const oldestState = await main({ action: 'state', date: oldest });
  assert.equal(oldestState.success, true);
  assert.equal(oldestState.date, oldest);
  assert.equal(oldestState.maxPastDays, 3);
  assert.equal((await main({ action: 'state', date: tomorrow })).code, 'DAY_CHANGED');
  for (const action of ['state', 'rank']) {
    assert.deepEqual(await main({ action, date: tooOld }), { success: false, error: '只能回看前 3 天的题' });
  }
});

test('leaderboard loads masked nicknames, converts cloud avatar URLs, excludes incomplete players, and returns meAvatar', async () => {
  const { main, store } = harness();
  for (const suffix of ['', '_2', '_3']) {
    store.set('guess_records/p1_poster_' + puzzle.date + suffix, { _id: 'p1_poster_' + puzzle.date + suffix, openid: 'p1', mode: 'poster', date: puzzle.date, finished: true, score: 100, usedSeconds: 12, finishedAt: 1000 });
    store.set('guess_records/p2_poster_' + puzzle.date + suffix, { _id: 'p2_poster_' + puzzle.date + suffix, openid: 'p2', mode: 'poster', date: puzzle.date, finished: true, score: 80, usedSeconds: 20, finishedAt: 2000 });
  }
  for (const suffix of ['', '_2']) {
    store.set('guess_records/p3_poster_' + puzzle.date + suffix, { _id: 'p3_poster_' + puzzle.date + suffix, openid: 'p3', mode: 'poster', date: puzzle.date, finished: true, score: 100, usedSeconds: 5, finishedAt: 500 });
  }
  store.set('users/u1', { openid: 'p1', nickname: '牧羊少年', avatarUrl: 'cloud://env/avatars/p1.jpg' });
  store.set('users/me', { openid: 'test-player', nickname: '小鹿', avatarUrl: 'cloud://env/avatars/me.jpg' });
  const r = await main({ action: 'rank' });
  assert.equal(r.success, true);
  assert.equal(r.rows.length, 2);
  assert.equal(r.rows[0].name, '牧**年');
  assert.equal(r.rows[0].score, 300);
  assert.equal(r.rows[0].avatar, 'https://temp/env/avatars/p1.jpg');
  assert.match(r.rows[1].name, /^影迷 #\d{4}$/);
  assert.equal(r.rows[1].score, 240);
  assert.equal(r.rows[1].avatar, '');
  assert.equal(r.meAvatar, 'https://temp/env/avatars/me.jpg');
});
