// 记录页每日推荐大海报（utils/recordsHero.js）：选片规则、缓存、降级。
const test = require('node:test');
const assert = require('node:assert/strict');
const hero = require('../utils/recordsHero');

const DAY = 86400000;
// 2026-12-01 10:00 北京时间
const NOW = Date.UTC(2026, 11, 1, 2, 0, 0);

function memoryStorage(seed) {
  const map = new Map(Object.entries(seed || {}));
  return { map, get: k => map.get(k), set: (k, v) => map.set(k, v) };
}

// 假云数据库：按 collection(+theme) 存文档，where 里只认 theme / isTop250 / rating（数字或字符串都按 ≥ 8.5 过滤）
function fakeDb(tables, log) {
  const command = {
    gte: n => ({ op: 'gte', n, or: other => ({ op: 'or', list: [{ op: 'gte', n }, other] }) }),
    in: list => ({ op: 'in', list }),
    neq: v => ({ op: 'neq', v })
  };
  const matchRating = (cond, value) => {
    if (cond.op === 'or') return cond.list.some(c => matchRating(c, value));
    if (cond.op === 'gte') return typeof value === 'number' && value >= cond.n;
    if (cond.op === 'in') return cond.list.includes(value);
    return false;
  };
  return {
    command,
    collection(name) {
      const rows = tables[name] || [];
      let filtered = rows, skip = 0, limit = 20, failed = false;
      const q = {
        where(w) {
          if (tables.__fail && tables.__fail.includes(name + ':' + (w.theme || ''))) failed = true;
          filtered = rows.filter(r => (!w.theme || r.theme === w.theme)
            && (!w.isTop250 || r.isTop250 !== false)
            && (!w.rating || matchRating(w.rating, r.rating)));
          if (log) log.push(name + ':' + (w.theme || ''));
          return q;
        },
        orderBy(field, dir) { filtered = filtered.slice().sort((a, b) => (dir === 'asc' ? 1 : -1) * ((a[field] || 0) - (b[field] || 0))); return q; },
        skip(n) { skip = n; return q; },
        limit(n) { limit = n; return q; },
        field() { return q; },
        async count() { if (failed) throw new Error('network'); return { total: filtered.length }; },
        async get() { if (failed) throw new Error('network'); return { data: filtered.slice(skip, skip + limit) }; }
      };
      return q;
    }
  };
}

const movie = (i, extra) => ({ _id: 'm' + i, title: '电影' + i, cover: 'cloud://c/' + i + '.jpg', rating: 9, rank: i, year: '1994', director: '导演甲、导演乙', ...extra });

test('cnDayIndex / cnToday follow Beijing time across midnight', () => {
  const beforeMidnight = Date.UTC(2026, 10, 30, 15, 59, 0); // 23:59 北京
  const afterMidnight = Date.UTC(2026, 10, 30, 16, 1, 0);   // 次日 00:01 北京
  assert.equal(hero.cnToday(beforeMidnight), '2026-11-30');
  assert.equal(hero.cnToday(afterMidnight), '2026-12-01');
  assert.equal(hero.cnDayIndex(afterMidnight) - hero.cnDayIndex(beforeMidnight), 1);
});

test('source order is a rotation of every list, stable within a day and varies across days', () => {
  const day = hero.cnDayIndex(NOW);
  const a = hero.sourceOrder(day), b = hero.sourceOrder(day);
  assert.deepEqual(a.map(s => s.themeId), b.map(s => s.themeId));
  assert.equal(new Set(a.map(s => s.themeId)).size, hero.SOURCES.length);
  const starts = new Set();
  for (let d = 0; d < 30; d++) starts.add(hero.sourceOrder(day + d)[0].themeId);
  assert.ok(starts.size >= 5, 'a month of days starts from many different lists');
});

test('pickOffset stays in range and spreads across a pool', () => {
  const seen = new Set();
  for (let d = 0; d < 200; d++) {
    const o = hero.pickOffset(20000 + d, 37);
    assert.ok(o >= 0 && o < 37);
    seen.add(o);
  }
  assert.ok(seen.size > 20);
  assert.equal(hero.pickOffset(1, 0), 0);
});

test('rating filter accepts numeric and string ratings at or above 8.5 only', () => {
  assert.ok(hero.RATING_STRINGS.includes('8.5') && hero.RATING_STRINGS.includes('9.7') && hero.RATING_STRINGS.includes('10'));
  assert.ok(!hero.RATING_STRINGS.includes('8.4'));
  const where = hero.whereOf({ collection: 'movies', top: true }, fakeDb({}).command);
  assert.equal(where.isTop250.op, 'neq');
  assert.equal(where.theme, undefined);
  assert.equal(hero.whereOf({ theme: 'palmeDor' }, fakeDb({}).command).theme, 'palmeDor');
});

test('normalize keeps poster fields, drops low-rated or cover-less docs, keeps only short quotes', () => {
  const src = hero.SOURCES[0];
  const m = hero.normalize(movie(1, { description: '希望让人自由。' }), src, '2026-12-01');
  assert.equal(m.title, '电影1');
  assert.equal(m.rating, '9.0');
  assert.equal(m.ratingLabel, '豆瓣');
  assert.equal(m.director, '导演甲');
  assert.equal(m.meta, '1994 · 导演甲');
  assert.equal(m.quote, '希望让人自由。');
  assert.equal(m.themeId, 'douban_movies');
  assert.equal(hero.normalize(movie(2, { rating: 8.4 }), src, 'd'), null);
  assert.equal(hero.normalize(movie(3, { cover: '' }), src, 'd'), null);
  assert.equal(hero.normalize(movie(4, { description: 'No description available' }), src, 'd').quote, '');
  assert.equal(hero.normalize(movie(5, { description: '很长'.repeat(30) }), src, 'd').quote, '');
  assert.equal(hero.normalize(movie(6, { cover: '', coverUrl: 'https://img/x.jpg', rating: '8.8' }), src, 'd').cover, 'https://img/x.jpg');
});

test('dateParts renders month abbreviation, zero-padded day and weekday', () => {
  assert.deepEqual(hero.dateParts('2026-12-01'), { month: 'DEC', day: '01', week: '周二', label: '12月1日 · 周二' });
  assert.equal(hero.dateParts('bad').label, '');
});

test('load picks one ≥8.5 movie from the day\'s list, caches it for the day and reuses the cache', async () => {
  const pool = Array.from({ length: 12 }, (_, i) => movie(i + 1));
  const tables = { movies: pool.concat([movie(99, { rating: 7.9 })]), imdb_movies: pool, generic_theme_movies: hero.SOURCES.filter(s => s.theme).flatMap(s => pool.map(m => ({ ...m, theme: s.theme }))) };
  const log = [];
  const storage = memoryStorage();
  const first = await hero.load({ db: fakeDb(tables, log), storage, now: NOW, titleOf: id => (id === 'douban_movies' ? '豆瓣电影 Top 250' : '') });
  assert.ok(first.movie && !first.cached);
  assert.ok(Number(first.movie.rating) >= 8.5);
  assert.notEqual(first.movie.id, 'm99');
  assert.equal(storage.get(hero.STORAGE_KEY).date, '2026-12-01');
  const calls = log.length;
  const again = await hero.load({ db: fakeDb(tables, log), storage, now: NOW + 3600000 });
  assert.equal(again.cached, true);
  assert.equal(again.movie.id, first.movie.id);
  assert.equal(log.length, calls, 'same day: no database query');
  const sameDayOther = await hero.load({ db: fakeDb(tables), storage: memoryStorage(), now: NOW + 7200000 });
  assert.equal(sameDayOther.movie.id, first.movie.id, 'everyone sees the same pick on the same day');
  const nextDay = await hero.load({ db: fakeDb(tables), storage, now: NOW + DAY });
  assert.equal(nextDay.cached, false, 'cache expires at the next Beijing day');
});

test('load falls through empty or failing lists and returns null when nothing qualifies', async () => {
  const day = hero.cnDayIndex(NOW);
  const order = hero.sourceOrder(day);
  const third = order[2];
  const key = (third.collection || 'generic_theme_movies');
  const failing = [order[0], order[1]].map(s => (s.collection || 'generic_theme_movies') + ':' + (s.theme || ''));
  const tables = { __fail: failing, [key]: [movie(7, third.theme ? { theme: third.theme } : {})] };
  const got = await hero.load({ db: fakeDb(tables), storage: memoryStorage(), now: NOW });
  assert.ok(got.movie, 'third list in the rotation still yields a movie');
  assert.equal(got.movie.themeId, third.themeId);
  const none = await hero.load({ db: fakeDb({ movies: [movie(1, { rating: 8 })] }), storage: memoryStorage(), now: NOW });
  assert.equal(none.movie, null);
});

test('readStale returns the last cached movie even from an earlier day', () => {
  const storage = memoryStorage({ [hero.STORAGE_KEY]: { date: '2026-11-20', movie: { id: 'old', title: '旧片' } } });
  assert.equal(hero.readStale(storage).id, 'old');
  assert.equal(hero.readStale(memoryStorage()), null);
});

// ── 页面接线：用真实 hubPage 工厂跑一遍记录页 ──
const createFixture = require('./navigation-fixture.cjs');
const tick = () => new Promise(resolve => setImmediate(resolve));

test('records page shows the daily poster, shares it, and falls back when the cover breaks', async () => {
  const pool = Array.from({ length: 5 }, (_, i) => movie(i + 1, { cover: 'https://img.example/' + i + '.jpg' }));
  const tables = { movies: pool, imdb_movies: pool, generic_theme_movies: hero.SOURCES.filter(s => s.theme).flatMap(s => pool.map(m => ({ ...m, theme: s.theme }))) };
  const f = createFixture('records', { openid: 'o_x', database: fakeDb(tables) });
  assert.equal(f.page.data.heroState, 'loading');
  f.page.onLoad(); f.page.onShow();
  await tick(); await tick(); await tick();
  assert.equal(f.page.data.heroState, 'ready');
  assert.ok(f.page.data.heroMovie && Number(f.page.data.heroMovie.rating) >= 8.5);
  assert.ok(f.page.data.heroMovie.sourceTitle, 'source list name resolved');
  assert.ok(f.wx.getStorageSync(hero.STORAGE_KEY).movie, 'pick cached locally');
  const share = f.page.onShareAppMessage();
  assert.ok(share.title.includes(f.page.data.heroMovie.title));
  assert.equal(share.path, '/pages/records/index');
  assert.ok(/^https:/.test(share.imageUrl));
  f.page.onHeroCoverError();
  assert.equal(f.page.data.heroMovie, null);
  assert.equal(f.page.data.heroState, 'empty');
  assert.equal(f.page.onShareAppMessage().path, '/pages/category/category');
  f.page.onUnload();
});

test('records page without any qualifying movie settles on the plain themed hero', async () => {
  const f = createFixture('records', { openid: 'o_x', database: fakeDb({}) });
  f.page.onLoad(); f.page.onShow();
  await tick(); await tick(); await tick();
  assert.equal(f.page.data.heroMovie, null);
  assert.equal(f.page.data.heroState, 'empty');
  f.page.onUnload();
});

test('only the records page subscribes to scroll events', () => {
  assert.equal(typeof createFixture('records', { openid: 'o_x' }).page.onPageScroll, 'function');
  for (const kind of ['home', 'discover', 'profile']) assert.equal(createFixture(kind).page.onPageScroll, undefined);
});

test('onSwitchHero picks a different >=8.5 movie poster and updates the daily cache', async () => {
  const pool = Array.from({ length: 10 }, (_, i) => movie(i + 1, { cover: 'https://img.example/' + i + '.jpg' }));
  const tables = { movies: pool, imdb_movies: pool, generic_theme_movies: hero.SOURCES.filter(s => s.theme).flatMap(s => pool.map(m => ({ ...m, theme: s.theme }))) };
  const f = createFixture('records', { openid: 'o_x', database: fakeDb(tables) });
  f.page.onLoad(); f.page.onShow();
  await tick(); await tick(); await tick();
  const firstId = f.page.data.heroMovie.id;
  await f.page.onSwitchHero();
  assert.equal(f.page.data.heroSwitching, false);
  assert.ok(f.page.data.heroMovie && f.page.data.heroMovie.id !== firstId, 'switches to a different movie');
  assert.equal(f.wx.getStorageSync(hero.STORAGE_KEY).movie.id, f.page.data.heroMovie.id, 'persists switched movie in daily cache');
  f.page.onUnload();
});

test('pulling down at the top of records expands the hero poster and springs back on release', () => {
  const f = createFixture('records', { openid: 'o_x' });
  f.page.onLoad(); f.page.onShow();
  f.page.onRecordsTouchStart({ touches: [{ clientX: 100, clientY: 200 }] });
  f.page.onRecordsTouchMove({ touches: [{ clientX: 102, clientY: 360 }] });
  assert.equal(f.page.data.heroPulling, true);
  assert.ok(f.page.data.heroPull > 180 && f.page.data.heroPull <= 460);
  f.page.onRecordsTouchEnd();
  assert.equal(f.page.data.heroPull, 0);
  assert.equal(f.page.data.heroPulling, false);
  // 页面已经向下滚动时不再拦截下拉
  f.page.onPageScroll({ scrollTop: 80 });
  f.page.onRecordsTouchStart({ touches: [{ clientX: 100, clientY: 200 }] });
  f.page.onRecordsTouchMove({ touches: [{ clientX: 100, clientY: 360 }] });
  assert.equal(f.page.data.heroPull, 0);
  f.page.onUnload();
});
