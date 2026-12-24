const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { annualEntry, annualBookEntry, createAnnualReview } = require('../cloudfunctions/importDoubanMarks/annualReview');
const {
  buildDoubanAnnualReview,
  dailyDaysToAnnualRecords,
  buildWereadAnnualReview,
  POSTER_PAGE_SIZE
} = require('../utils/doubanAnnualReview');

const COLLECTION = 'douban_annual_reviews';
const DOUBAN_POSTER = 'https://img3.doubanio.com/view/photo/l/public/p12345.jpg';
const CLOUD_POSTER = 'cloud://annual/movie_covers/sample.jpg';
function interest(id, date, extra = {}) {
  return {
    create_time: date,
    rating: { value: 4 },
    subject: { id: String(id), title: '影片 ' + id, ...extra },
  };
}

function fakeService(pages = {}, coverIO = {}) {
  const collections = {
    app_config: { config: { key: 'ad_config', showDoubanAnnualReview2026: true } },
    [COLLECTION]: {},
    movie_facts: { 5: { year: 2012, genres: ['纪录片'], ratingCount: 1369, rating: 8.4 } },
    movies: {},
    generic_theme_movies: {},
    searched_movies: {},
    douban_books: {},
    generic_theme_books: {},
    weread_books: {},
    Marks: { untouched: { status: 'watched' } },
  };
  let failWrite = false;
  let failRead = false;
  let rateLimited = false;
  const reads = [];
  const writes = [];
  const accessedCollections = new Set();
  const command = {
    in: values => ({ values }),
    gt: min => ({ min }),
    set: value => ({ __set: true, value }),
  };
  function open(state, name) {
    accessedCollections.add(name);
    const rows = state[name];
    const all = () => Object.entries(rows).map(([_id, data]) => ({ _id, ...data }));
    const doc = id => ({
      async get() {
        if (!rows[id]) throw new Error('document not exist');
        return { data: structuredClone(rows[id]) };
      },
      async set({ data }) {
        writes.push(name);
        if (failWrite && data.kind === 'page') throw new Error('failed writing page');
        rows[id] = structuredClone(data);
      },
      async update({ data }) {
        assert.ok(rows[id]);
        writes.push(name);
        for (const [field, val] of Object.entries(data)) {
          if (val && typeof val === 'object' && val.__set) {
            rows[id][field] = structuredClone(val.value);
          } else if (val && typeof val === 'object' && !Array.isArray(val) && rows[id][field] === null) {
            throw new Error(`Cannot create field in element {${field}: null}`);
          } else {
            rows[id][field] = structuredClone(val);
          }
        }
      }
    });
    function where(cond) {
      const matched = all().filter(row => Object.entries(cond).every(([field, expected]) => {
        const value = field.split('.').reduce((from, key) => from && from[key], row);
        if (typeof expected !== 'object') return value === expected;
        return expected.values ? expected.values.includes(value) : value > expected.min;
      }));
      return {
        field() { return this; },
        limit() { return this; },
        async get() { return { data: matched }; },
        async count() { return { total: matched.length }; },
        async remove() { matched.forEach(row => { delete rows[row._id]; }); },
      };
    }
    return { doc, where };
  }
  const db = {
    command,
    collection: name => open(collections, name),
    async runTransaction(fn) {
      const draft = structuredClone(collections);
      const result = await fn({ collection: name => open(draft, name) });
      Object.assign(collections, draft);
      return result;
    },
  };
  const service = createAnnualReview({
    db,
    PAGE_SIZE: 2,
    MAX_ACTIVE: 5,
    countRegularActive: async () => 0,
    circuitOpen: async () => rateLimited,
    tripCircuit: async () => { rateLimited = true; },
    ...coverIO,
    async fetchInterests(uid, status, start, mapper) {
      assert.equal(status, 'done');
      reads.push(start);
      if (failRead) return { ok: false, error: 'NETWORK' };
      const data = pages[uid] || [];
      const raw = data.slice(start, start + 2);
      return { ok: true, total: data.length, pageLen: raw.length, entries: raw.map(mapper).filter(Boolean) };
    }
  });
  const call = (action, data = {}, user = 'owner') => service.handle({ action, ...data }, user);
  return {
    call, reads, writes, collections, accessedCollections,
    disable() { collections.app_config.config.showDoubanAnnualReview2026 = false; },
    failWrite(value) { failWrite = value; },
    failRead(value) { failRead = value; },
  };
}

test('filters by the original 2026 Douban date and preserves personal score separately', () => {
  const first = annualEntry(interest(1, '2026-01-01 00:00:00', {
    card_subtitle: '1998 / 中国大陆 / 剧情 科幻 / 导演', rating: { value: 9.1, count: 100 },
    pic: { large: 'https://img1.doubanio.com/view/photo/l/example.jpg' }
  }));
  assert.equal(first.date, '2026-01-01');
  assert.equal(first.markedAt, '2025-12-31T16:00:00.000Z');
  assert.equal(first.userRating, 4);
  assert.equal(first.doubanRating, 9.1);
  assert.deepEqual(first.genres, ['剧情', '科幻']);
  assert.deepEqual(first.countries, ['中国大陆']);
  assert.equal(annualEntry(interest(2, '2026-12-31 23:59:59')).markedAt, '2026-12-31T15:59:59.000Z');
  for (const date of ['2025-12-31 23:59:59', '2027-01-01 00:00:00', '2026-02-30', '', 'unknown']) {
    assert.equal(annualEntry(interest(3, date)), null);
  }
});

test('reads every source page, retains unmatched works, and never reads or writes Marks', async () => {
  const s = fakeService({ reader: [
    interest(1, '2027-01-01 01:00:00'),
    interest(2, '2026-12-31 23:59:59'),
    interest(3, '2026-11-30 12:00:00'),
    interest(4, '2024-08-10 12:00:00'),
    interest(5, '2026-01-01 00:00:00'),
  ] });
  const start = await s.call('annualStart', { uid: 'https://www.douban.com/people/reader/' });
  const version = start.version;
  const page0 = await s.call('annualPage', { uid: 'reader', version, start: 0 });
  assert.equal(page0.nextStart, 2);
  assert.equal((await s.call('annualStatus')).report, null);
  assert.equal((await s.call('annualPage', { uid: 'reader', version, start: 0 })).nextStart, 2);
  assert.deepEqual(s.reads, [0], 'retry skips an already committed page');
  await s.call('annualPage', { uid: 'reader', version, start: 2 });
  assert.equal((await s.call('annualPage', { uid: 'reader', version, start: 4 })).finished, true);
  const { report } = await s.call('annualStatus');
  const batches = await Promise.all([0, 1, 2].map(index => s.call('annualRecords', { version, index })));
  const review = buildDoubanAnnualReview(batches.flatMap(b => b.records));
  assert.equal(report.pages, 3);
  assert.deepEqual(s.reads, [0, 2, 4]);
  assert.deepEqual(review.movies.map(row => row.doubanId), ['5', '3', '2']);
  assert.deepEqual(review.movies[0].genres, ['纪录片']);
  assert.equal(review.movies[1].title, '影片 3');
  assert.ok(s.writes.every(table => table === COLLECTION));
  assert.ok(!s.accessedCollections.has('Marks'));
  assert.deepEqual(s.collections.Marks, { untouched: { status: 'watched' } });
  assert.equal((await s.call('annualRecords', { version, index: 0 }, 'another-user')).code, 'STALE');
  assert.equal((await s.call('annualRecords', { version, index: 3 })).code, 'BAD_PAGE');
});

test('stops scanning early once an entire page is older than 2026', async () => {
  const s = fakeService({
    veteran: [
      interest(1, '2026-11-10 12:00:00'),
      interest(2, '2026-02-01 12:00:00'),
      interest(3, '2025-12-31 23:00:00'),
      interest(4, '2025-10-15 12:00:00'),
      interest(5, '2024-06-01 12:00:00'),
      interest(6, '2023-05-01 12:00:00'),
    ]
  });
  const { version } = await s.call('annualStart', { uid: 'veteran' });
  const page0 = await s.call('annualPage', { uid: 'veteran', version, start: 0 });
  assert.equal(page0.finished, undefined);
  assert.equal(page0.nextStart, 2);
  const page1 = await s.call('annualPage', { uid: 'veteran', version, start: 2 });
  assert.equal(page1.finished, true);
  assert.equal(page1.empty, false);
  assert.deepEqual(s.reads, [0, 2], 'should not fetch pages 4+ after a full pre-2026 page');
  const { report } = await s.call('annualStatus');
  assert.equal(report.pages, 1);
  const batch = await s.call('annualRecords', { version, index: 0 });
  assert.deepEqual(batch.records.map(r => r.doubanId), ['1', '2']);
});

test('write failures leave the cursor in place and an empty import preserves the last report', async () => {
  const s = fakeService({ reader: [interest(2, '2026-12-06 10:00:00')] });
  const started = await s.call('annualStart', { uid: 'reader' });
  s.failWrite(true);
  await assert.rejects(s.call('annualPage', { uid: 'reader', version: started.version, start: 0 }), /failed writing/);
  s.failWrite(false);
  const resumed = await s.call('annualStart', { uid: 'reader' });
  assert.equal(resumed.version, started.version);
  assert.equal(resumed.nextStart, 0);
  await s.call('annualPage', { uid: 'reader', version: resumed.version, start: 0 });

  const second = await s.call('annualStart', { uid: 'empty' });
  s.failRead(true);
  assert.equal((await s.call('annualPage', { uid: 'empty', version: second.version, start: 0 })).code, 'NETWORK');
  s.failRead(false);
  const completed = await s.call('annualPage', { uid: 'empty', version: second.version, start: 0 });
  assert.deepEqual(completed, { success: true, finished: true, empty: true });
  assert.deepEqual(await s.call('annualPage', { uid: 'empty', version: second.version, start: 0 }), completed);
  assert.equal((await s.call('annualStatus')).report.version, started.version);
});

test('older annual lists resolve only their own stored covers and cache mirrored posters', async () => {
  const downloads = [];
  const uploads = [];
  const s = fakeService({ reader: [
    interest(2, '2026-12-06 10:00:00', { pic: { large: DOUBAN_POSTER } }),
    interest(5, '2026-12-05 10:00:00', { pic: { large: DOUBAN_POSTER } }),
    interest(9, '2026-12-04 10:00:00', { pic: { large: DOUBAN_POSTER } }),
    interest(10, '2026-12-03 10:00:00', { pic: { large: DOUBAN_POSTER } }),
  ] }, {
    async downloadCover(url) {
      downloads.push(url);
      return { buffer: Buffer.from('cover'), ext: 'jpg' };
    },
    async uploadFile({ cloudPath, fileContent }) {
      assert.equal(fileContent.toString(), 'cover');
      uploads.push(cloudPath);
      return { fileID: 'cloud://annual/' + cloudPath };
    },
  });
  const { version } = await s.call('annualStart', { uid: 'reader' });
  await s.call('annualPage', { uid: 'reader', version, start: 0 });
  await s.call('annualPage', { uid: 'reader', version, start: 2 });
  s.collections.movie_facts[5].cover = CLOUD_POSTER;
  s.collections.movies.top250 = { doubanId: '9', cover: 'cloud://annual/movie_covers/9.jpg' };
  s.collections.searched_movies.movie_search_10 = { poster: 'cloud://annual/searched_movie_covers/10.jpg' };
  const request = { version, index: 0, ids: ['2', '5', '99'], poster: 'https://example.org/injected.jpg' };
  assert.equal((await s.call('annualCovers', request, 'another-user')).code, 'STALE');
  assert.deepEqual((await s.call('annualCovers', { version, index: 1, ids: ['9', '10'] })).covers, {
    9: 'cloud://annual/movie_covers/9.jpg',
    10: 'cloud://annual/searched_movie_covers/10.jpg',
  });
  assert.deepEqual(downloads, []);
  const result = await s.call('annualCovers', request);
  assert.deepEqual(downloads, [DOUBAN_POSTER.replace('/l/', '/s_ratio_poster/')]);
  assert.equal(uploads.length, 1);
  assert.deepEqual(result.covers, { 2: 'cloud://annual/' + uploads[0], 5: CLOUD_POSTER });
  assert.deepEqual(await s.call('annualCovers', request), result);
  assert.equal(downloads.length, 1);
  assert.ok(!s.accessedCollections.has('Marks'));
});

test('configuration closes both the homepage entry and direct requests', async () => {
  const s = fakeService();
  s.disable();
  assert.equal((await s.call('annualStatus')).code, 'NOT_OPEN');
  assert.equal((await s.call('annualStart', { uid: 'reader' })).code, 'NOT_OPEN');
  assert.deepEqual(s.reads, []);
  const config = fs.readFileSync('utils/adConfig.js', 'utf8');
  const app = require('../app.json');
  const project = require('../project.config.json');
  assert.match(config, /showDoubanAnnualReview2026: false/);
  assert.match(config, /adConfig.showDoubanAnnualReview2026 = remote.showDoubanAnnualReview2026 === true/);
  const allPages = [
    ...(app.pages || []),
    ...(app.subpackages || []).flatMap(pkg => (pkg.pages || []).map(p => `${pkg.root.replace(/\/$/, '')}/${p}`))
  ];
  assert.ok(allPages.includes('pages/doubanAnnualReview/index'));
  assert.ok(!project.packOptions.ignore.some(rule => rule.value === 'utils/moviePersona.js' || rule.value === 'utils/annualReport.js'));
});

test('uses all unique annual records for counts, persona and paginated posters', () => {
  const records = Array.from({ length: 401 }, (_, index) =>
    annualEntry(interest(index + 1, '2026-02-12 11:30:00', { year: 1999, genres: ['动作'] }))
  );
  const duplicate = annualEntry(interest(1, '2026-12-12 12:30:00'));
  const result = buildDoubanAnnualReview([...records, duplicate]);
  assert.equal(result.summary.movieCount, 401);
  assert.equal(result.summary.monthlyMovieBars[1].count, 400);
  assert.equal(result.summary.monthlyMovieBars[11].count, 1);
  assert.equal(result.persona.count, 401);
  assert.equal(result.pages.length, Math.ceil(401 / POSTER_PAGE_SIZE));
  assert.equal(result.pages.flat().length, 401);
  assert.ok(!result.persona.axes.some(axis => axis.key === 'obscurity'));
  const sparse = buildDoubanAnnualReview([duplicate]);
  assert.equal(sparse.persona.count, 1);
  assert.deepEqual(sparse.persona.axes, []);
});

test('report chapters use known metadata and count dates, ratings, and repeated tags correctly', () => {
  const movies = [
    { doubanId: '1', date: '2026-01-01', userRating: 5, genres: ['剧情', '剧情', '科幻'], countries: ['日本'], year: 1997 },
    { doubanId: '2', date: '2026-01-02', userRating: 3, genres: ['科幻'], countries: ['日本', '美国'], year: 2026 },
    { doubanId: '3', date: '2026-01-03', year: 0 },
    { doubanId: '4', date: '2026-01-03', userRating: 19, genres: [] },
    { doubanId: '5', date: '2026-01-04', userRating: 5, year: 0 },
  ];
  const { details, summary } = buildDoubanAnnualReview(movies);
  assert.equal(summary.activeDays, 4);
  assert.equal(details.maxStreak, 4);
  assert.equal(details.weekendDays, 2);
  assert.equal(details.ratedCount, 3);
  assert.equal(details.fiveStars, 2);
  assert.deepEqual(details.genres.rows, [{ label: '科幻', count: 2, percent: 100 }, { label: '剧情', count: 1, percent: 50 }]);
  assert.equal(details.regions.covered, 2);
  assert.deepEqual(details.eras.rows.map(row => row.label), [1990, 2020]);
  assert.deepEqual(details.picks.map(movie => movie.key), ['5', '1']);
  assert.equal(buildDoubanAnnualReview([movies[2]]).details.pickTitle, '最近标记的作品');
});

test('annual data loads the wall on demand and shares only the public landing path', async () => {
  const server = fakeService({ reader: [interest(2, '2026-12-06 10:00:00', { pic: { large: DOUBAN_POSTER } })] }, {
    async downloadCover() { return { buffer: Buffer.from('cover'), ext: 'jpg' }; },
    async uploadFile() { return { fileID: CLOUD_POSTER }; },
  });
  const fixture = path.resolve('pages/doubanAnnualReview/index.js');
  const load = createRequire(fixture);
  let page;
  vm.runInNewContext(fs.readFileSync(fixture, 'utf8'), {
    Page(definition) { page = definition; },
    require(id) {
      if (id.includes('/track')) return { track() {}, trackShare() {} };
      return load(id);
    },
    wx: {
      cloud: {
        async callFunction({ data }) { return { result: await server.call(data.action, data) }; },
      },
      showShareMenu() {},
      showToast() {}
    },
    setTimeout,
  });
  page.setData = patch => {
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'details.moments' && page.data.details) page.data.details.moments = v;
      else page.data[k] = v;
    }
  };
  page.data.dataOnly = true;
  await page.loadReport();
  assert.equal(page.data.screen, 'input');
  page.onIdInput({ detail: { value: 'reader' } });
  await page.onImport();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.data.screen, 'report');
  assert.equal(page.data.summary.movieCount, 1);
  assert.equal(page.data.studioKeys.length, 0);
  assert.equal(page.data.hero[0].poster, CLOUD_POSTER);
  assert.equal(page.data.selectedMonth, 12);
  page.onMonthTap({ currentTarget: { dataset: { month: 1 } } });
  assert.equal(page.data.selectedMonth, 1);
  assert.equal(page.data.monthCount, 0);
  assert.equal(page.data.wall.length, 1);
  assert.equal(page.onShareAppMessage().path, '/pages/doubanAnnualReview/index?from=share');
});

test('computes signature moments, late-night marks, contrarian taste, hidden gem and seasons', () => {
  const movies = [
    {
      doubanId: '101', title: '东京物语', date: '2026-01-05',
      markedAt: '2026-01-04T18:15:00.000Z', // 02:15 CST
      userRating: 5, doubanRating: 9.2, ratingCount: 150000,
      year: 1953, genres: ['剧情', '家庭'], countries: ['日本']
    },
    {
      doubanId: '102', title: '小众实验片', date: '2026-05-03',
      markedAt: '2026-05-03T13:30:00.000Z', // 21:30 CST
      userRating: 5, doubanRating: 6.6, ratingCount: 1850,
      year: 2024, genres: ['剧情', '悬疑'], countries: ['法国']
    },
    {
      doubanId: '103', title: '热门商业片', date: '2026-05-03',
      markedAt: '2026-05-03T15:10:00.000Z', // 23:10 CST
      userRating: 2, doubanRating: 8.5, ratingCount: 680000,
      year: 2026, genres: ['科幻'], countries: ['美国']
    }
  ];
  const { details } = buildDoubanAnnualReview(movies);
  assert.equal(details.lateNightCount, 1);
  assert.equal(details.latestNight.title, '东京物语');
  assert.equal(details.latestNight.timeText, '02:15');
  assert.equal(details.busiestDay.date, '2026-05-03');
  assert.equal(details.busiestDay.count, 2);
  assert.equal(details.contrarianLove.title, '小众实验片');
  assert.equal(details.contrarianCool.title, '热门商业片');
  assert.equal(details.hiddenGem.title, '小众实验片');
  assert.equal(details.yearSpan, 73);
  assert.equal(details.yearRangeText, '1953 — 2026');
  assert.equal(details.seasons.find(s => s.key === 'spring').count, 2);
  assert.equal(details.monthlyHighlights[4].leadTitle, '小众实验片');
  assert.ok(details.moments.length >= 4);
  assert.equal(details.posterHighlights.length, 3);
  assert.ok(details.editorialQuote.includes('2026 年共看过 3 部作品'));
  assert.equal(details.estimatedHours, 6);
  assert.ok(details.hero.every(m => Boolean(m.roleLabel)));
  // Ensure distinct movies are preferred across award cards when alternatives exist
  const momentKeys = details.moments.map(m => m.movieKey).filter(Boolean);
  assert.ok(new Set(momentKeys).size >= 3);
});

test('supports Douban Books, WeRead skill sync, and XiaoBiaoji daily movie/read sources', async () => {
  // 1. Douban Book entry & isolated report
  const bookEntry = annualBookEntry({
    create_time: '2026-04-12 20:15:00',
    rating: { value: 5 },
    tags: ['科幻', '文学'],
    subject: {
      id: '2567698',
      title: '三体',
      author: ['刘慈欣'],
      press: ['重庆出版社'],
      pubdate: ['2008-1'],
      rating: { value: 8.9, count: 480000 },
      pic: { large: DOUBAN_POSTER }
    }
  });
  assert.equal(bookEntry.mediaType, 'book');
  assert.equal(bookEntry.author, '刘慈欣');
  assert.equal(bookEntry.year, 2008);
  const bookReview = buildDoubanAnnualReview([bookEntry], { source: 'douban_book' });
  assert.equal(bookReview.vocab.unit, '本');
  assert.equal(bookReview.vocab.issueTitle, '2026 年度阅读特刊');

  // 2. WeRead skill gateway sync
  const gatewayCalls = [];
  const s = fakeService({}, {
    async callWeread(apiKey, payload) {
      assert.equal(apiKey, 'wrk-test-token');
      gatewayCalls.push(payload.api_name);
      if (payload.api_name === '/readdata/detail') {
        return {
          totalReadTime: 360000, // 100 hours
          readDays: 120,
          dayAverageReadTime: 3000,
          preferTimeWord: '偏好夜间阅读',
          readStat: [{ stat: '笔记', counts: '86条' }],
          readTimes: { [Math.floor(Date.parse('2026-05-01T00:00:00+08:00') / 1000)]: 72000 },
          preferCategory: [{ categoryTitle: '文学', readingTime: 180000, readingCount: 6 }],
          preferAuthor: [{ name: '余华', count: 3, readTime: '18小时20分钟' }],
          readLongest: [{
            readTime: 43200,
            book: { bookId: '3300045871', title: '活着', author: '余华', cover: '', category: '文学' }
          }]
        };
      }
      return {
        books: [{ bookId: '3300045871', title: '活着', author: '余华', cover: '', category: '文学', readUpdateTime: Math.floor(Date.parse('2026-05-10T10:00:00+08:00') / 1000), finishReading: 1 }],
        albums: []
      };
    }
  });
  assert.equal((await s.call('wereadSync', { apiKey: 'bad-key' })).code, 'BAD_KEY');
  const synced = await s.call('wereadSync', { apiKey: 'wrk-test-token' });
  assert.equal(synced.success, true);
  assert.deepEqual(gatewayCalls.sort(), ['/readdata/detail', '/shelf/sync']);
  const wereadReview = buildWereadAnnualReview(synced.weread);
  assert.equal(wereadReview.summary.movieCount, 1);
  assert.equal(wereadReview.summary.activeDays, 120);
  assert.equal(wereadReview.details.durationDisplay, '100小时');
  assert.equal(wereadReview.vocab.sourceId, 'weread');

  // 3. XiaoBiaoji Daily Movie & Daily Read
  const dailyRecords = dailyDaysToAnnualRecords([
    { date: '2026-06-01', entries: [{ ts: 1780286400000, meta: { title: '悉达多', author: '黑塞', rating: 5, genres: ['哲学'] } }] },
    { date: '2025-12-31', entries: [{ ts: 1767153600000, meta: { title: '去年的书', rating: 4 } }] }
  ], 'book');
  assert.equal(dailyRecords.length, 1);
  const dailyReview = buildDoubanAnnualReview(dailyRecords, { source: 'daily_read' });
  assert.equal(dailyReview.summary.movieCount, 1);
  assert.equal(dailyReview.vocab.sourceName, '每日读书');
});

test('annual entry mounts a 3:4 poster without loading the gallery and opens data separately', async () => {
  // 1. Subpackage route registration in app.json
  const appConfig = JSON.parse(fs.readFileSync(path.resolve('app.json'), 'utf8'));
  const annualSubpkg = (appConfig.subpackages || []).find(s => s.root === 'pages/doubanAnnualReview');
  assert.ok(annualSubpkg, 'pages/doubanAnnualReview subpackage should exist');
  assert.ok(annualSubpkg.pages.includes('index'));
  assert.equal(require('../pages/doubanAnnualReview/index.json').usingComponents['annual-poster'], './poster');
  assert.equal(require('../pages/doubanAnnualReview/poster.json').component, true);

  // 2. Editorial poster strictly stays 1242x1660 (Xiaohongshu HD 3:4 ratio) for any count
  const { computeOverviewSize } = require('../utils/doubanAnnualPoster.js');
  for (const count of [1, 18, 65]) {
    const sample = Array.from({ length: count }, (_, idx) => ({
      doubanId: String(1000 + idx),
      title: `电影${idx + 1}`,
      date: `2026-${String((idx % 12) + 1).padStart(2, '0')}-15`,
      userRating: (idx % 5) + 1,
      doubanRating: 8.2,
      year: 2020,
      genres: ['剧情'],
      countries: ['中国'],
      poster: CLOUD_POSTER
    }));
    const rev = buildDoubanAnnualReview(sample);
    assert.deepEqual(computeOverviewSize(rev, 'editorial'), { width: 1242, height: 1660 });
  }

  // 3. index.js delivers the review directly to the inline component
  const server = fakeService({
    reader: [
      interest(301, '2026-12-01 20:00:00', { title: '千与千寻', year: '2001', genres: ['动画'], countries: ['日本'], pic: { large: DOUBAN_POSTER } }),
      interest(302, '2026-06-15 20:00:00', { title: '幽灵公主', year: '1997', genres: ['动画'], countries: ['日本'], pic: { large: DOUBAN_POSTER } })
    ]
  }, {
    async downloadCover() { return { buffer: Buffer.from('cover'), ext: 'jpg' }; },
    async uploadFile() { return { fileID: CLOUD_POSTER }; },
  });
  const appState = { globalData: {} };
  const navigated = [];
  const indexFixture = path.resolve('pages/doubanAnnualReview/index.js');
  const loadIndex = createRequire(indexFixture);
  let indexPage;
  vm.runInNewContext(fs.readFileSync(indexFixture, 'utf8'), {
    Page(def) { indexPage = def; },
    getApp() { return appState; },
    require(id) {
      if (id.includes('rewardedSaveGate')) return { refreshHint() {}, async ensureGrant() { return true; } };
      if (id.includes('/track')) return { track() {}, trackShare() {} };
      if (id.includes('canvasHelper')) return class { async loadImage(url) { return { url, width: 200, height: 300 }; } };
      return loadIndex(id);
    },
    wx: {
      cloud: {
        async callFunction({ data }) { return { result: await server.call(data.action, data) }; },
        async getTempFileURL({ fileList }) {
          return { fileList: fileList.map(f => ({ fileID: f, tempFileURL: 'https://example.org/cover.jpg' })) };
        }
      },
      navigateTo(opts) { navigated.push(opts.url); },
      showShareMenu() {},
      showToast() {}
    },
    setTimeout
  });
  indexPage.setData = patch => {
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'details.moments' && indexPage.data.details) indexPage.data.details.moments = v;
      else indexPage.data[k] = v;
    }
  };
  indexPage.onIdInput({ detail: { value: 'reader' } });
  await indexPage.onImport();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(indexPage.data.wall.length, 0);
  assert.equal(indexPage.data.summary, null);
  assert.equal(indexPage._review.persona, null);
  assert.equal(indexPage.data.studioKeys.length, 1);
  assert.deepEqual(navigated, []);
  indexPage.onViewData();
  assert.deepEqual(navigated, ['/pages/doubanAnnualReview/index?source=douban_movie&view=data']);

  // 4. Component renders the poster on ready.
  const exported = [];
  const drawnCovers = [];
  const ctx = new Proxy({
    drawImage(node) { drawnCovers.push(node.url || node.src); },
    measureText(value) { return { width: String(value).length * 16 }; },
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; }
  }, { get(target, key) { return target[key] || (() => {}); } });
  const canvas = {
    getContext() { return ctx; },
    createImage() {
      const img = { width: 240, height: 240 };
      Object.defineProperty(img, 'src', {
        set(v) { img._src = v; setImmediate(() => img.onload && img.onload()); },
        get() { return img._src; }
      });
      return img;
    }
  };
  const query = {
    in() { return this; },
    select() { return this; },
    fields() { return this; },
    exec(fn) { fn([{ node: canvas }]); }
  };
  const posterFixture = path.resolve('pages/doubanAnnualReview/poster.js');
  const loadPoster = createRequire(posterFixture);
  let posterPage;
  vm.runInNewContext(fs.readFileSync(posterFixture, 'utf8'), {
    Component({ data, methods }) { posterPage = { data, ...methods }; },
    getApp() { return appState; },
    require(id) {
      if (id.includes('rewardedSaveGate')) return { refreshHint() {}, async ensureGrant() { return true; } };
      if (id.includes('/track')) return { track() {}, trackShare() {} };
      if (id.includes('canvasHelper')) return class { async loadImage(url) { return { url, width: 200, height: 300 }; } };
      return loadPoster(id);
    },
    wx: {
      cloud: {
        async callFunction({ data }) { return { result: await server.call(data.action, data) }; },
        async getTempFileURL({ fileList }) {
          return { fileList: fileList.map(f => ({ fileID: f, tempFileURL: 'https://example.org/cover.jpg' })) };
        }
      },
      createSelectorQuery: () => query,
      showShareMenu() {},
      showToast() {},
      setNavigationBarTitle() {},
      async canvasToTempFilePath({ canvas: output }) {
        const name = 'studio-' + (exported.length + 1) + '.jpg';
        exported.push({ name, width: output.width, height: output.height });
        return { tempFilePath: name };
      }
    },
    setTimeout
  });
  posterPage.setData = patch => Object.assign(posterPage.data, patch);
  indexPage.selectComponent = () => posterPage;
  await indexPage.onStudioReady({ currentTarget: { dataset: { key: indexPage.data.studioKeys[0] } } });
  assert.equal(indexPage.onShareAppMessage().imageUrl, 'studio-1.jpg');
  assert.equal(indexPage.onShareTimeline().imageUrl, 'studio-1.jpg');
  assert.doesNotMatch(indexPage.onShareAppMessage().title, /人格|特刊/);
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(posterPage.data.poster, 'pinkBlue');
  assert.equal(posterPage.data.posterError, '');
  assert.equal(posterPage.data.posterPath, 'studio-1.jpg');
  assert.equal(indexPage.onShareAppMessage().imageUrl, 'studio-2.jpg');
  assert.equal(indexPage.onShareTimeline().imageUrl, 'studio-2.jpg');
  assert.deepEqual([exported[1].width, exported[1].height], [750, 600]);
  assert.deepEqual({ width: exported[0].width, height: exported[0].height }, { width: 1242, height: 1660 });
  assert.ok(drawnCovers.includes('https://example.org/cover.jpg'));

  assert.deepEqual(posterPage.data.overviewPalettes.map(({ pro, ...palette }) => palette), posterPage.data.receiptPalettes);
  assert.equal(posterPage.data.usingProFeature, false);
  await posterPage.renderPoster('night', 0);
  assert.equal(posterPage.data.poster, 'night');
  assert.equal(posterPage.data.overviewPalette, 'night');
  assert.equal(posterPage.data.usingProFeature, false);
  assert.equal(posterPage.data.posterError, '');
  for (const pal of ['cloud', 'greenMist', 'mist', 'sunset', 'olive']) {
    await posterPage.renderPoster(pal);
    assert.equal(posterPage.data.poster, pal);
    assert.equal(posterPage.data.overviewPalette, pal);
    assert.equal(posterPage.data.usingProFeature, true);
    assert.equal(posterPage.data.posterError, '');
  }
  await posterPage.renderPoster('records', 0);
  assert.equal(posterPage.data.poster, 'records');
  assert.equal(posterPage.data.usingProFeature, false);
  assert.equal(posterPage.data.posterError, '');
  posterPage.data.saving = true;
  const next = { currentTarget: { dataset: { source: 'daily_movie' } } };
  indexPage.onSwitchSource(next);
  assert.equal(indexPage.data.source, 'douban_movie');
  posterPage.data.saving = false;
  indexPage.onSwitchSource(next);
  assert.equal(indexPage.data.source, 'daily_movie');
  assert.equal(indexPage.onShareAppMessage().imageUrl, undefined);
  assert.equal(indexPage.onShareAppMessage().path, '/pages/doubanAnnualReview/index?from=share&source=daily_movie');
});

test('500+ movies: editorial extends vertically up to 16x32, wall paginates by 100 up to 500, and full-list paginates by 100 / month / rating', async () => {
  const { computeOverviewSize, MAX_WALL_POSTERS, drawAnnualOverview } = require('../utils/doubanAnnualPoster.js');
  assert.equal(MAX_WALL_POSTERS, 512);

  // 1. 550 movies -> editorial extends cleanly vertically, stays 1242px wide and <= 6000px tall
  const bigMovies = Array.from({ length: 550 }, (_, idx) => ({
    doubanId: String(10000 + idx),
    title: `电影${idx + 1}`,
    date: `2026-${String((idx % 12) + 1).padStart(2, '0')}-${String((idx % 28) + 1).padStart(2, '0')}`,
    userRating: (idx % 5) + 1,
    doubanRating: 8.1,
    year: 2020,
    genres: ['剧情'],
    countries: ['中国'],
    poster: ''
  }));
  const bigReview = buildDoubanAnnualReview(bigMovies);
  const bigSize = computeOverviewSize(bigReview, 'editorial');
  assert.equal(bigSize.width, 1242);
  assert.ok(bigSize.height > 1660, '550 movies should extend editorial poster vertically');
  assert.ok(bigSize.height <= 6000, `550 movies editorial height (${bigSize.height}) must stay <= 6000`);

  // 2. Poster studio pagination for 250 movies:
  //    - tickets: 3 pages (100, 100, 50)
  //    - statement: 3 pages
  //    - classic: all 250 fit on one page in each layout
  const review250 = buildDoubanAnnualReview(bigMovies.slice(0, 250));
  const appState = { globalData: { annualPosterPayload: { review: review250, source: 'douban_movie', reviewVersion: 'v250', needsDoubanCovers: false } } };
  const ctx = new Proxy({
    measureText(value) { return { width: String(value).length * 14 }; },
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; }
  }, { get(target, key) { return target[key] || (() => {}); } });
  const labels = [];
  ctx.fillText = text => labels.push(String(text));
  drawAnnualOverview(ctx, bigReview, {}, 'editorial', { card: 'overview', coverStyle: 'journal' });
  assert.ok(labels.includes('前 512 部  /  共 550 部'));
  assert.equal(labels.filter(s => /^电影\d+$/.test(s)).length, 512);
  assert.equal(labels.at(-1), '标记吧 · 小程序制作');
  const canvas = { getContext() { return ctx; } };
  const query = { in() { return this; }, select() { return this; }, fields() { return this; }, exec(fn) { fn([{ node: canvas }]); } };
  const posterFixture = path.resolve('pages/doubanAnnualReview/poster.js');
  const loadPoster = createRequire(posterFixture);
  let posterPage;
  let exportCount = 0;
  vm.runInNewContext(fs.readFileSync(posterFixture, 'utf8'), {
    Component({ data, methods }) { posterPage = { data, ...methods }; },
    getApp() { return appState; },
    require(id) {
      if (id.includes('rewardedSaveGate')) return { refreshHint() {}, async ensureGrant() { return true; } };
      if (id.includes('/track')) return { track() {}, trackShare() {} };
      if (id.includes('canvasHelper')) return class { async loadImage() { return null; } };
      return loadPoster(id);
    },
    wx: {
      cloud: { async getTempFileURL() { return { fileList: [] }; } },
      createSelectorQuery: () => query,
      getStorageSync(key) {
        return key === 'annualRecordsDisplay' ? { showTitle: false, showRating: false } : undefined;
      },
      showShareMenu() {},
      showToast() {},
      async canvasToTempFilePath() { return { tempFilePath: `big-${++exportCount}.jpg` }; }
    },
    setTimeout
  });
  posterPage.setData = patch => Object.assign(posterPage.data, patch);
  posterPage.start(appState.globalData.annualPosterPayload, { poster: 'records' });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(posterPage.data.rangeStyle, 'tickets');
  assert.equal(posterPage.data.showTitle, false);
  assert.equal(posterPage.data.showRating, false);
  assert.equal(posterPage.data.recordPageCount, 3);
  assert.equal(posterPage.data.recordPageIndex, 0);

  posterPage.onNextRecordPage();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(posterPage.data.recordPageIndex, 1);

  posterPage.onPosterFormat({ currentTarget: { dataset: { id: 'statement' } } });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(posterPage.data.showTitle, true, '历史缓存关闭片名时，进入小票也要打开');
  assert.equal(posterPage.data.showRating, true, '历史缓存关闭评分时，进入小票也要打开');
  assert.equal(posterPage.data.recordPageCount, 3);
  assert.equal(posterPage.data.recordPageIndex, 0);

  posterPage.onPosterFormat({ currentTarget: { dataset: { id: 'classic' } } });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(posterPage.data.showTitle, false);
  assert.equal(posterPage.data.showRating, false);
  assert.equal(posterPage.data.recordPageCount, 1);
  assert.equal(posterPage.data.dense, true);
  assert.equal(posterPage.data.posterError, '');

  posterPage.onPickClassicLayout({ currentTarget: { dataset: { id: 'month' } } });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(posterPage.data.recordPageCount, 1);
  assert.equal(posterPage.data.posterError, '');
  assert.ok(posterPage.data.recordPageLabel.includes('月'));

  posterPage.onPickClassicLayout({ currentTarget: { dataset: { id: 'rating' } } });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(posterPage.data.recordPageCount, 1);
  assert.equal(posterPage.data.posterError, '');
  assert.ok(posterPage.data.recordPageLabel.includes('★'));
});

test('limits a single user to at most 3 new Douban annual imports per hour per source', async () => {
  const s = fakeService({
    u1: [interest(1, '2026-06-01 10:00:00')],
    u2: [interest(2, '2026-06-02 10:00:00')],
    u3: [interest(3, '2026-06-03 10:00:00')],
    u4: [interest(4, '2026-06-04 10:00:00')]
  });
  for (const uid of ['u1', 'u2', 'u3']) {
    const started = await s.call('annualStart', { uid });
    assert.equal(started.success, true);
    const done = await s.call('annualPage', { uid, version: started.version, start: 0 });
    assert.equal(done.finished, true);
  }
  const blocked = await s.call('annualStart', { uid: 'u4' });
  assert.equal(blocked.success, false);
  assert.equal(blocked.code, 'RATE_LIMIT');

  // Book source has its own independent hourly quota
  const bookStarted = await s.call('annualStart', { uid: 'u1', mediaType: 'book' });
  assert.equal(bookStarted.success, true);
});

test('annual posters scroll inline without opening a native image viewer or long-press menu', () => {
  const dir = path.resolve('pages/doubanAnnualReview');
  for (const name of ['index', 'poster']) {
    assert.doesNotMatch(fs.readFileSync(path.join(dir, name + '.js'), 'utf8'), /wx\.preview(Image|Media)\b|onPreviewPoster/);
  }
  const markup = fs.readFileSync(path.join(dir, 'poster.wxml'), 'utf8');
  const image = markup.match(/<image\b[^>]*src="{{posterPath}}"[^>]*>/)?.[0];
  assert.ok(image);
  assert.match(image, /show-menu-by-longpress="{{false}}"/);
  assert.doesNotMatch(image, /(?:bind|catch):?(?:tap|longpress|longtap)/);
  assert.match(markup, /scroll-y="{{true}}"/);
  assert.match(markup, /bindtap="onSavePoster"/);
  assert.doesNotMatch(markup, /onSaveAllCards|保存全部/);
});

test('annual records keep the original ticket and statement layouts and reuse same-day cover keys', async () => {
  const file = path.resolve('pages/doubanAnnualReview/poster.js');
  let page;
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    Component({ data, methods }) { page = { data, ...methods }; }, require: createRequire(file)
  });
  const movies = ['甲', '乙'].map((title, i) => ({
    key: 'original-' + i, date: '2026-01-01', title, rating: 5, poster: 'cloud://poster-' + i
  }));
  const drawn = [];
  const labels = [];
  const stops = [];
  const ctx = new Proxy({
    fillText(str, x, y) { labels.push({ str, x, y }); },
    drawImage(node) { if (node.key) drawn.push(node.key); },
    measureText: s => ({ width: String(s).length * 14 }),
    createLinearGradient: () => ({ addColorStop(offset, color) { stops.push(color); } }),
    createRadialGradient: () => ({ addColorStop() {} })
  }, { get: (obj, key) => obj[key] ?? (() => {}) });
  const canvas = { getContext: () => ctx };
  page._review = { movies };
  page.setData = patch => Object.assign(page.data, patch);
  page.setData({ poster: 'records', defaultTitle: '我的年度影单' });
  page.loadCanvasCovers = async (_, items) => {
    assert.deepEqual(Array.from(items, m => m.key), movies.map(m => m.key));
    return Object.fromEntries(items.map(m => [m.key, { key: m.key, width: 100, height: 150 }]));
  };
  assert.ok(await page.drawFullRecords(canvas));
  assert.deepEqual([canvas.width, canvas.height], [1080, 1440]);
  assert.deepEqual(drawn, movies.map(m => m.key));
  const loadCovers = page.loadCanvasCovers;
  page.setData({ rangeStyle: 'statement' });
  page.loadCanvasCovers = () => assert.fail('小票不需要加载封面');
  assert.ok(await page.drawFullRecords(canvas));
  const model = require('../utils/poster/model').fromDailyRange(movies, { mode: 'year', year: 2026 });
  assert.deepEqual({ width: canvas.width, height: canvas.height }, require('../utils/poster/layouts/rangeStatement').measure(model));
  page.loadCanvasCovers = loadCovers;
  const style = require('../pages/doubanAnnualReview/recordStyle');
  assert.deepEqual(style.options.map(p => p.name), ['粉蓝', '云白', '青瓷', '暮紫', '日落', '午夜', '暗房']);
  const watermark = '标记吧 · 小程序制作';
  const { startMosaic, buildIssue, mosaicSize } = require('../pages/doubanAnnualReview/issue');
  const review = buildDoubanAnnualReview(movies.map((m, i) => ({ ...m, doubanId: String(i + 1) })));
  for (const { id } of style.options) {
    labels.length = stops.length = 0;
    const theme = style.get(id);
    startMosaic(ctx, review, buildIssue(review), theme, {}, mosaicSize(movies.length));
    assert.deepEqual(stops, theme.bg, '封面与经典使用相同的渐变底色 ' + id);
    assert.equal(labels.find(l => l.str === watermark).x, 1034);
    assert.ok(labels.every(l => l.y > 1182), '拼图上方不再放标题');
    assert.ok(labels.some(l => l.str === '部电影'));
    assert.ok(labels.some(l => l.str.replace(/ /g, '') === 'FILMSWATCHED'));
    labels.length = 0;
    startMosaic(ctx, review, buildIssue(review), theme, { hideWatermark: true }, mosaicSize(movies.length));
    assert.ok(!labels.some(l => l.str === watermark));
    assert.ok(labels.some(l => l.str === String(movies.length)));
  }
  for (const rangeStyle of ['tickets', 'statement', 'classic']) {
    for (const { id } of style.options) {
      labels.length = stops.length = 0;
      page.setData({ rangeStyle, receiptPalette: id, isVip: false, hideWatermark: false });
      assert.ok(await page.drawFullRecords(canvas));
      assert.ok(stops.includes(style.get(id).bg[0]), rangeStyle + ' / ' + id);
      assert.equal(labels.find(l => l.str === watermark).x, canvas.width / 2);
    }
    labels.length = 0;
    page.setData({ isVip: true, hideWatermark: true });
    await page.drawFullRecords(canvas);
    assert.ok(!labels.some(l => l.str === watermark));
  }
  labels.length = 0;
  movies[0].title = '那些在夏日午后电影院里一起度过的漫长时光和最后一场电影散场以后的故事';
  page.setData({ rangeStyle: 'tickets' });
  await page.drawFullRecords(canvas);
  const lines = labels.filter(l => movies[0].title.includes(l.str) && l.str.length > 1);
  assert.equal(lines.length, 2);
  assert.equal(lines.map(l => l.str).join(''), movies[0].title);
  assert.ok(lines[0].y < lines[1].y);
});

test('annual overview palettes use 2-char names and full records sync display switches', async () => {
  const { OVERVIEW_PALETTES } = require('../utils/doubanAnnualPoster');
  for (const palette of OVERVIEW_PALETTES) {
    assert.equal(Array.from(palette.name).length, 2, `年度特刊配色名应为 2 字：${palette.name}`);
  }

  const review = buildDoubanAnnualReview([
    { doubanId: '1', title: '千与千寻', date: '2026-05-01', markedAt: '2026-05-01T10:00:00.000Z', userRating: 5, genres: ['动画'], countries: ['日本'] },
    { doubanId: '2', title: '花样年华', date: '2026-06-02', markedAt: '2026-06-02T10:00:00.000Z', userRating: 4, genres: ['剧情'], countries: ['中国香港'] }
  ]);
  const storage = {};
  const drawnTexts = [];
  const ctx = new Proxy({ font: '20px sans-serif', fillStyle: '#000' }, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === 'fillText') return text => drawnTexts.push(String(text));
      if (prop === 'measureText') return text => ({ width: String(text).length * 16 });
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => ({ addColorStop() {} });
      return () => {};
    },
    set(target, prop, value) { target[prop] = value; return true; }
  });
  const canvas = { width: 0, height: 0, getContext: () => ctx };
  const query = { in() { return this; }, select() { return this; }, fields() { return this; }, exec(cb) { cb([{ node: canvas }]); } };
  let exportCount = 0;
  let posterPage;
  let pro = false;
  let dialogs = 0;
  const loadPage = (filePath, globals) => {
    const abs = path.resolve(__dirname, '..', filePath);
    const localReq = createRequire(abs);
    const mod = { exports: {} };
    vm.runInNewContext(fs.readFileSync(abs, 'utf8'), {
      module: mod, exports: mod.exports,
      require(id) {
        if (id.includes('rewardedSaveGate')) return { refreshHint() {}, async ensureGrant() { return true; } };
        if (id.includes('adConfig')) return { isAdFree: () => pro };
        if (id.includes('/track')) return { track() {}, trackShare() {} };
        if (id.includes('canvasHelper')) return class { async loadImage() { return null; } };
        return localReq(id);
      },
      console, Date, Math, Array, Object, Set, Map, Promise, Number, String, Boolean, Error,
      ...globals
    }, { filename: abs });
  };
  loadPage('pages/doubanAnnualReview/poster.js', {
    Component({ data, methods }) { posterPage = { data: structuredClone(data), ...methods }; },
    getApp: () => ({ globalData: {} }),
    wx: {
      cloud: {
        async getTempFileURL() { return { fileList: [] }; }
      },
      createSelectorQuery: () => query,
      getStorageSync: k => storage[k],
      setStorageSync: (k, v) => { storage[k] = v; },
      showShareMenu() {},
      showToast() {},
      showModal() { dialogs++; },
      async canvasToTempFilePath() { return { tempFilePath: `rec-${++exportCount}.jpg` }; }
    },
    setTimeout
  });
  posterPage.setData = patch => Object.assign(posterPage.data, patch);
  posterPage.start({ review, reviewVersion: 'v1' }, { poster: 'records' });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(posterPage.data.showTitle, true);
  assert.equal(posterPage.data.showRating, true);
  assert.ok(drawnTexts.some(t => t.includes('千与千寻')));

  // Switch to classic rating layout -> toggling showRating is blocked and hideScore stays false
  posterPage.onPosterFormat({ currentTarget: { dataset: { id: 'classic' } } });
  await new Promise(resolve => setTimeout(resolve, 30));
  posterPage.onPickClassicLayout({ currentTarget: { dataset: { id: 'rating' } } });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(posterPage.effectiveClassicLayout(), 'rating');

  posterPage.onDisplayTap({ currentTarget: { dataset: { key: 'showRating' } } });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(posterPage.data.showRating, true, '经典按评分不支持去除评分');
  assert.equal(posterPage._displayOptions().hideScore, false);

  // Switch to classic whole -> hiding rating works; switching back to rating still keeps hideScore=false
  posterPage.onPickClassicLayout({ currentTarget: { dataset: { id: 'whole' } } });
  await new Promise(resolve => setTimeout(resolve, 30));
  posterPage.onDisplayTap({ currentTarget: { dataset: { key: 'showRating' } } });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(posterPage.data.showRating, false);
  assert.equal(storage.annualRecordsDisplay.showRating, false);
  posterPage.onPickClassicLayout({ currentTarget: { dataset: { id: 'rating' } } });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(posterPage._displayOptions().hideScore, false, '切回按评分时自动保留评分');

  // Hide title -> title text is no longer drawn
  drawnTexts.length = 0;
  posterPage.onDisplayTap({ currentTarget: { dataset: { key: 'showTitle' } } });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(posterPage.data.showTitle, false);
  assert.ok(!drawnTexts.some(t => t.includes('千与千寻')));

  // 小票进入时恢复可读内容，手动开关仅作用于本次小票，不能覆盖其他版式的偏好。
  const settled = () => new Promise(resolve => setImmediate(resolve));
  const pickStyle = id => posterPage.onPosterFormat({ currentTarget: { dataset: { id } } });
  pickStyle('statement');
  await settled();
  assert.equal(posterPage.data.showTitle, true);
  assert.equal(posterPage.data.showRating, true);
  assert.ok(drawnTexts.includes('千与千寻'));
  assert.equal(posterPage._displayOptions().hideScore, false);
  assert.doesNotMatch(drawnTexts.join(''), /片长|时长|小时|分钟/);
  const receiptPath = posterPage.data.posterPath;
  assert.ok(receiptPath);
  posterPage.onDisplayTap({ currentTarget: { dataset: { key: 'showRating' } } });
  await settled();
  assert.equal(posterPage.data.showRating, false);
  assert.notEqual(posterPage.data.posterPath, receiptPath);
  assert.equal(storage.annualRecordsDisplay.showTitle, false);
  assert.equal(storage.annualRecordsDisplay.showRating, false);
  posterPage.onDisplayTap({ currentTarget: { dataset: { key: 'showTitle' } } });
  await settled();
  assert.equal(posterPage.data.showTitle, false);
  pickStyle('statement');
  await settled();
  assert.equal(posterPage.data.showTitle, true, '再次点选当前小票时自动打开片名');
  assert.equal(posterPage.data.showRating, true, '再次点选当前小票时自动打开评分');
  assert.equal(posterPage.data.posterPath, receiptPath, '应显示含片名和评分的缓存图');
  posterPage.onDisplayTap({ currentTarget: { dataset: { key: 'showRating' } } });
  await settled();
  pickStyle('statement');
  await settled();
  assert.equal(posterPage.data.showRating, true, '重新点小票也恢复评分');
  assert.equal(posterPage.data.posterPath, receiptPath);
  pickStyle('tickets');
  await settled();
  assert.equal(posterPage.data.showTitle, false);
  assert.equal(posterPage.data.showRating, false);
  pickStyle('statement');
  await settled();
  assert.equal(posterPage.data.posterPath, receiptPath);
  await posterPage.renderPoster('pinkBlue');
  assert.equal(posterPage._displayOptions().hideScore, true);
  assert.equal(posterPage._displayOptions().hideTitle, true);
  assert.doesNotMatch(require('../pages/doubanAnnualReview/issue').coverLine(review, true).join(''), /五星/);
  pickStyle('statement');
  await settled();
  assert.equal(posterPage.data.posterPath, receiptPath);
  await posterPage.renderPoster('pinkBlue');
  const marked = posterPage.data.posterPath;
  const watermarkTap = { currentTarget: { dataset: { key: 'hideWatermark' } } };
  posterPage.onDisplayTap(watermarkTap);
  assert.equal(dialogs, 1);
  assert.equal(posterPage.data.hideWatermark, false);
  pro = true;
  posterPage.syncVipState();
  posterPage.onDisplayTap(watermarkTap);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(posterPage.data.poster, 'pinkBlue');
  assert.equal(storage.annualRecordsDisplay.hideWatermark, true);
  assert.notEqual(posterPage.data.posterPath, marked);
  pro = false;
  posterPage.syncVipState();
  assert.equal(posterPage.data.hideWatermark, false);
  assert.equal(posterPage.data.posterPath, marked);
});

test('annual cover topics pair truthful headlines with original records and avoid duplicate art', () => {
  const { getCoverStories, getCardMovies } = require('../utils/doubanAnnualPoster');
  const input = Array.from({ length: 24 }, (_, i) => ({
    doubanId: String(i + 1), title: '作品 ' + i, date: '2026-06-' + String(i + 1).padStart(2, '0'),
    year: 1952 + i, poster: i < 2 ? 'same' : 'art-' + i, rating: i < 3 ? 5 : 4,
    genres: i < 4 ? ['音乐'] : ['剧情']
  }));
  const review = buildDoubanAnnualReview(input);
  const topics = getCoverStories(review);
  assert.deepEqual(topics.map(s => s.id), ['stars', 'genre', 'classic']);
  assert.deepEqual(topics[0].second, ['只给了', 3, '部五星']);
  assert.equal(topics[0].movies.length, 2);
  assert.ok(topics[0].movies.every(m => m.rating === 5 && review.movies.includes(m)));
  assert.ok(getCardMovies(review, 'cover', 'genre').every(m => m.genres.includes('剧情')));
  assert.equal(getCardMovies(review, 'cover', 'classic')[0], review.movies[0]);
  assert.equal(topics[2].second[1], 74);
  const taste = getCardMovies(review, 'taste');
  assert.equal(taste.length, 3);
  assert.equal(new Set(taste.map(m => m.poster)).size, 3);
  assert.deepEqual(taste.slice(0, 2).map(m => m.genres[0]), ['剧情', '音乐']);
  assert.deepEqual(getCardMovies(review, 'rhythm'), []);
  assert.deepEqual(review.movies.map(m => m.key), input.map(m => m.doubanId));

  const books = buildDoubanAnnualReview(input.map(m => ({ ...m, rating: 0, poster: '' })), { source: 'douban_book' });
  const bookStories = getCoverStories(books);
  assert.deepEqual(bookStories[0].first, ['读了', 24, '本书']);
  assert.ok(bookStories.every(s => !s.second.join('').includes('五星')));
  const weread = buildWereadAnnualReview({
    records: [{ title: '读完的书', finishReading: true }, { title: '在读的书', readTimeSec: 1600 }],
    readDays: 40, totalReadTimeSec: 7200
  });
  const reading = getCoverStories(weread);
  assert.deepEqual(reading[0].second, ['读完了', 1, '本']);
  assert.equal(reading[0].movies[0].title, '读完的书');
  assert.equal(reading[1].movies[0].title, '在读的书');
});

test('annual cover styles render distinct compositions without missing art or pixel access blocking export', () => {
  const { drawAnnualOverview } = require('../utils/doubanAnnualPoster');
  const { COVER_STYLES } = require('../utils/poster/reportCover');
  const records = Array.from({ length: 5 }, (_, i) => ({
    doubanId: String(i + 1), title: '影片' + i, date: '2026-03-12', rating: i === 0 ? 4 : 5
  }));
  const review = buildDoubanAnnualReview(records);
  const images = Object.fromEntries(review.movies.map(m => [m.key, { width: 480, height: 720 }]));
  const drawn = [];
  const ctx = new Proxy({
    fillText(str) { drawn.push(str); },
    measureText(str) { return { width: String(str).length * 22 }; },
    getImageData() { throw new Error('pixel access unavailable'); },
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; }
  }, { get(target, prop) { return target[prop] || (() => {}); } });
  const titles = { cinema: '这一年，我在电影里', festival: '我的私人影展', journal: '我 的 电 影 手 札' };
  assert.deepEqual(COVER_STYLES.map(s => s.id), Object.keys(titles));
  for (const { id } of COVER_STYLES) {
    for (const covers of [images, {}]) {
      drawn.length = 0;
      drawAnnualOverview(ctx, review, covers, 'editorial', { card: 'cover', coverStyle: id });
      assert.ok(drawn.includes(titles[id]));
      assert.ok(drawn.includes('01 / 06'));
    }
    drawn.length = 0;
    const reading = buildWereadAnnualReview({ readDays: 72, totalReadTimeSec: 7200 });
    drawAnnualOverview(ctx, reading, {}, 'darkroom', { card: 'cover', coverStyle: id });
    assert.doesNotMatch(drawn.join(''), /电影|五星|undefined|NaN/);
  }
});

test('annual favorites balance rows and split at 20 without dropping or duplicating movies', () => {
  const { favoriteRows, favoritePages } = require('../utils/poster/reportHighlights');
  const { getCardMovies, issuePlan } = require('../utils/doubanAnnualPosterCards');
  const expected = [
    [1], [2], [3], [2,2], [3,2], [3,3], [3,2,2], [3,3,2], [3,3,3],
    [4,3,3], [4,4,3], [4,4,4], [4,3,3,3], [4,4,3,3], [4,4,4,3], [4,4,4,4],
    [5,4,4,4], [5,5,4,4], [5,5,5,4], [5,5,5,5]
  ];
  expected.forEach((rows, i) => assert.deepEqual(favoriteRows(i + 1), rows));
  for (const [n, lengths] of [[1,[1]], [20,[20]], [21,[11,10]], [26,[13,13]], [40,[20,20]], [41,[14,14,13]]]) {
    const review = buildDoubanAnnualReview(Array.from({ length: n }, (_, i) => ({
      doubanId: String(i + 1), title: '电影' + i, rating: i % 2 ? 5 : 4, date: '2026-01-01'
    })));
    const plan = issuePlan(review);
    assert.deepEqual(favoritePages(review).map(p => p.length), lengths);
    const pages = plan.pages.filter(p => p.card === 'favorites');
    const selected = pages.flatMap(p => getCardMovies(review, p.card, null, p.pageIndex, plan));
    assert.equal(new Set(selected).size, n);
    assert.deepEqual(selected, review.movies.slice().sort((a, b) => b.rating - a.rating));
    assert.equal(plan.pages.length, 5 + lengths.length);
  }
});

test('annual highlights separate favorites from evidence-backed awards and paginate the entire wall', () => {
  const { getCardMovies } = require('../utils/doubanAnnualPoster');
  const { issuePlan } = require('../utils/doubanAnnualPosterCards');
  const { privateAwards } = require('../utils/poster/reportHighlights');
  const movies = Array.from({ length: 207 }, (_, i) => ({
    doubanId: String(i + 1), title: '片名' + i, poster: 'cover-' + i, date: '2026-03-12',
    year: i === 0 ? 1952 : 2024, rating: i === 1 ? 2 : 5,
    doubanRating: i === 1 ? 9.3 : 8.6, ratingCount: i === 2 ? 800 : 50000
  }));
  const review = buildDoubanAnnualReview(movies);
  const picks = getCardMovies(review, 'favorites');
  assert.equal(picks.length, 19);
  assert.ok(picks.every(m => m.rating === 5 && review.movies.includes(m)));
  const awards = privateAwards(review);
  assert.equal(new Set(awards.map(a => a.movie.key)).size, awards.length);
  assert.ok(awards.some(a => a.movie.key === '1' && a.reason.includes('1952')));
  assert.ok(awards.some(a => a.movie.key === '2' && a.reason.includes('2 星')));
  assert.ok(awards.some(a => a.movie.key === '3' && a.reason.includes('800 人评分')));
  assert.deepEqual(getCardMovies(review, 'awards'), awards.map(a => a.movie));
  const pages = [0, 1, 2].map(i => getCardMovies(review, 'wall', null, i));
  assert.deepEqual(pages.map(page => page.length), [100, 100, 7]);
  assert.deepEqual(pages.flat(), review.movies);
  const issue = issuePlan(review);
  assert.equal(issue.pages.length, 18);
  assert.deepEqual(issue.pages.slice(-3), [0, 1, 2].map(pageIndex => ({ card: 'wall', pageIndex })));
  const statsOnly = buildWereadAnnualReview({ readDays: 70, totalReadTimeSec: 36000 });
  assert.deepEqual(issuePlan(statsOnly).pages.map(p => p.card), ['cover', 'rhythm', 'taste']);
  const book = buildWereadAnnualReview({ records: [{ title: '书', readTimeSec: 7200 }] });
  assert.equal(privateAwards(book)[0].reason, '共读了 120 分钟');
});

test('removing monthly collages preserves the annual calendar and classic month layout', () => {
  const { issuePlan, isSplitCard } = require('../utils/doubanAnnualPosterCards');
  const { buildIssue } = require('../pages/doubanAnnualReview/issue');
  const review = buildDoubanAnnualReview(Array.from({ length: 12 }, (_, i) => ({
    doubanId: String(101 + i), title: '电影' + i, date: '2026-' + String(i + 1).padStart(2, '0') + '-15'
  })));
  assert.deepEqual(review.summary.monthlyMovieBars.map(m => m.count), Array(12).fill(1));
  assert.equal(isSplitCard('monthly'), false);
  assert.equal(issuePlan(review).cards.some(c => c.id === 'monthly'), false);
  assert.deepEqual(Object.keys(buildIssue(review)), ['cover']);
  const studio = fs.readFileSync(path.resolve('pages/doubanAnnualReview/poster.js'), 'utf8');
  assert.match(studio, /id: 'month', name: '按月份'/);
});

test('cover palettes and watermark are visible by default below the preview', () => {
  const markup = fs.readFileSync(path.resolve('pages/doubanAnnualReview/poster.wxml'), 'utf8');
  assert.doesNotMatch(markup, /issueSettings|onToggleIssueSettings|封面样式|收起样式/);
  assert.match(markup, /wx:if="{{poster !== 'records'}}" class="control-row control-row-top/);
  assert.match(markup, /wx:for="{{overviewPalettes}}".*bindtap="onPickOverviewPalette"/);
  assert.match(markup, /data-key="hideWatermark" bindtap="onDisplayTap"/);
  assert.ok(markup.indexOf('issue-preview') < markup.indexOf('overviewPalettes'));
  assert.ok(markup.indexOf('overviewPalettes') < markup.indexOf('poster-tools'));
  const tools = markup.slice(markup.indexOf('class="poster-tools"'), markup.indexOf('class="studio-actions"'));
  assert.match(tools, /data-key="hideWatermark"[\s\S]*bindtap="onViewData"[\s\S]*bindtap="onUpdateSource"/);
});

test('annual mosaic gives every work a visible place outside the digit holes', () => {
  const { mosaicLayout, mosaicSize, buildIssue } = require('../pages/doubanAnnualReview/issue');
  for (const n of [0, 1, 2, 3, 4, 5, 12, 18, 64, 84, 85, 128, 240, 365, 499, 500]) {
    const positions = mosaicLayout(n);
    assert.equal(positions.length, n);
    const used = new Set();
    for (const cells of positions) {
      assert.ok(cells.length);
      if (n > 4) assert.ok(cells[0].center && cells[0].fraction >= .66, 'visible primary tile for ' + n);
      for (const cell of cells) {
        const key = [cell.index, cell.x, cell.y].join('/');
        assert.ok(!used.has(key));
        used.add(key);
        assert.ok(cell.w > 0 && cell.h > 0 && cell.x + cell.w <= 500 && cell.y + cell.h <= 550);
      }
    }
  }
  assert.ok(mosaicSize(365).width > mosaicSize(128).width);
  assert.deepEqual(mosaicSize(500), { width: 1863, height: 2490 });
  const shared = buildDoubanAnnualReview([1, 2, 3].map(i => ({
    doubanId: String(i), date: '2026-02-04', title: '电影' + i, poster: i === 3 ? '' : 'cloud://same'
  })));
  assert.deepEqual(buildIssue(shared).cover, shared.movies);
});

test('annual mosaic caps cover requests only, retaining favorites and sampling the full year', () => {
  const { buildIssue, coverLine } = require('../pages/doubanAnnualReview/issue');
  for (const n of [499, 500, 501, 1000]) {
    const review = buildDoubanAnnualReview(Array.from({ length: n }, (_, i) => ({
      doubanId: String(i + 1), title: '影片' + i, userRating: [41, 199, 301].includes(i) ? 5 : 3,
      date: '2026-' + String(1 + Math.floor(i * 12 / n)).padStart(2, '0') + '-01'
    })));
    const plan = buildIssue(review);
    assert.equal(plan.cover.length, Math.min(n, 500));
    assert.equal(new Set(plan.cover).size, plan.cover.length);
    assert.ok(review.movies.filter(m => m.rating === 5).every(m => plan.cover.includes(m)));
    assert.equal(plan.cover[0], review.movies[0]);
    assert.equal(plan.cover.at(-1), review.movies.at(-1));
    assert.deepEqual(plan.cover, buildIssue(review).cover);
    assert.equal(new Set(plan.cover.map(m => m.date)).size, 12);
    assert.equal(review.movies.length, n);
    assert.equal(review.summary.movieCount, n);
    assert.ok(coverLine(review, false).join('').includes(n + ' 部电影'));
  }
});

test('annual ticket stub counts all works regardless of ratings and falls back to reading stats', () => {
  const { buildIssue, coverLine, shareLine } = require('../pages/doubanAnnualReview/issue');
  const records = Array.from({ length: 128 }, (_, i) => ({
    doubanId: String(i + 1), title: '影片' + i, date: '2026-05-01', userRating: i >= 125 ? 5 : 3
  }));
  const review = buildDoubanAnnualReview(records);
  const plan = buildIssue(review);
  assert.deepEqual(Object.keys(plan), ['cover']);
  assert.equal(plan.cover.length, 128);
  assert.equal(new Set(plan.cover).size, 128);
  assert.equal(coverLine(buildDoubanAnnualReview([])).join(''), '0 部电影');
  const line = '128 部电影';
  assert.equal(coverLine(review).join(''), line);
  assert.equal(shareLine(review), '我的 2026 · 128 部电影');
  records[0].userRating = 0;
  assert.equal(coverLine(buildDoubanAnnualReview(records)).join(''), line);
  const book = buildDoubanAnnualReview(records.slice(0, 1), { source: 'daily_read' });
  assert.equal(coverLine(book).join(''), '1 本书');
  const stats = buildWereadAnnualReview({ readDays: 75, totalReadTimeSec: 72000 });
  assert.equal(buildIssue(stats).cover.length, 0);
  assert.equal(coverLine(stats).join(''), '75 天阅读');
  const timeOnly = buildWereadAnnualReview({ totalReadTimeSec: 72000 });
  assert.equal(shareLine(timeOnly), '我的 2026 · 20小时阅读');
  const wr = buildWereadAnnualReview({ records: [50, 400, 900, 20].map((readTimeSec, i) => ({ title: '书' + i, readTimeSec })) });
  assert.equal(coverLine(wr).join(''), '4 本书');
  assert.equal(buildIssue(wr).cover.length, 4);
});

test('annual studio saves one 3:4 cover independently from legacy layouts', async () => {
  const { OVERVIEW_CARDS, SPLIT_CARD_IDS, computeOverviewSize, drawAnnualOverview } = require('../utils/doubanAnnualPoster');
  assert.deepEqual(SPLIT_CARD_IDS, ['cover', 'favorites', 'awards', 'rhythm', 'taste', 'wall']);
  assert.deepEqual(OVERVIEW_CARDS.map(c => c.id), [...SPLIT_CARD_IDS, 'overview']);

  const review = buildDoubanAnnualReview([
    { doubanId: '1', title: '千与千寻', year: 2001, date: '2026-01-12', markedAt: '2026-01-12T10:00:00.000Z', userRating: 5, doubanRating: 9.4, ratingCount: 2000000, genres: ['动画', '奇幻'], countries: ['日本'] },
    { doubanId: '2', title: '花样年华', year: 2000, date: '2026-05-02', markedAt: '2026-05-02T10:00:00.000Z', userRating: 5, doubanRating: 8.8, ratingCount: 600000, genres: ['剧情', '爱情'], countries: ['中国香港'] },
    { doubanId: '3', title: '小众佳片', year: 1998, date: '2026-09-20', markedAt: '2026-09-20T10:00:00.000Z', userRating: 4, doubanRating: 7.2, ratingCount: 1200, genres: ['剧情'], countries: ['法国'] }
  ]);
  const drawn = [];
  const ctx = new Proxy({ font: '20px sans-serif', fillStyle: '#000' }, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === 'fillText') return text => drawn.push(String(text));
      if (prop === 'measureText') return text => ({ width: String(text).length * 14 });
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => ({ addColorStop() {} });
      return () => {};
    },
    set(target, prop, value) { target[prop] = value; return true; }
  });

  for (const { id: card } of OVERVIEW_CARDS) {
    for (const coverStyle of ['cinema', 'festival', 'journal']) {
      drawn.length = 0;
      drawAnnualOverview(ctx, review, {}, 'editorial', {
        card, coverStyle, storyId: 'stars', hideTitle: true, hideScore: true, hideWatermark: true
      });
      const leaked = drawn.filter(t => /千与千寻|花样年华|小众佳片|五星|评分|标记吧/.test(t));
      assert.deepEqual(leaked, [], card + '/' + coverStyle + ' should respect display options');
    }
  }
  for (const coverStyle of ['cinema', 'festival', 'journal']) {
    drawn.length = 0;
    drawAnnualOverview(ctx, review, {}, 'editorial', { card: 'overview', coverStyle });
    const heading = '年度观影报告';
    assert.ok(drawn.includes(coverStyle === 'journal' ? Array.from(heading).join(' ') : heading));
    assert.ok(drawn.includes('标记吧 · 小程序制作'));
    assert.ok(!drawn.some(t => /undefined|NaN|^\d+ \/ \d+$/.test(t)));
  }

  // Every split card is strictly 1242x1660 (3:4) and draws cleanly in both light and dark themes
  for (const card of SPLIT_CARD_IDS) {
    assert.deepEqual(computeOverviewSize(review, 'editorial', card), { width: 1242, height: 1660 });
    for (const style of ['editorial', 'darkroom']) {
      for (const coverStyle of ['cinema', 'festival', 'journal']) {
        drawn.length = 0;
        assert.doesNotThrow(() => drawAnnualOverview(ctx, review, {}, style, { card, coverStyle }));
        assert.ok(drawn.includes('0' + (SPLIT_CARD_IDS.indexOf(card) + 1) + ' / 06'));
        if (card === 'favorites') assert.ok(drawn.includes('年度挚爱') || drawn.includes('年 度 挚 爱'));
        if (card === 'awards') assert.ok(drawn.includes('私人电影奖') || drawn.includes('私 人 电 影 奖'));
      }
    }
  }

  // The studio exports only the displayed poster.
  const canvas = { width: 0, height: 0, getContext: () => ctx };
  const query = { in() { return this; }, select() { return this; }, fields() { return this; }, exec(cb) { cb([{ node: canvas }]); } };
  const savedFiles = [];
  let exportCount = 0;
  let posterPage;
  const abs = path.resolve(__dirname, '..', 'pages/doubanAnnualReview/poster.js');
  const localReq = createRequire(abs);
  vm.runInNewContext(fs.readFileSync(abs, 'utf8'), {
    module: { exports: {} }, exports: {},
    require(id) {
      if (id.includes('rewardedSaveGate')) return { refreshHint() {}, async ensureGrant() { return true; } };
      if (id.includes('/track')) return { track() {}, trackShare() {} };
      if (id.includes('canvasHelper')) return class { async loadImage() { return null; } };
      return localReq(id);
    },
    Component({ data, methods }) { posterPage = { data: structuredClone(data), ...methods }; },
    getApp: () => ({ globalData: {} }),
    wx: {
      cloud: { async getTempFileURL() { return { fileList: [] }; } },
      createSelectorQuery: () => query,
      getStorageSync: () => null,
      setStorageSync() {},
      showShareMenu() {},
      showToast() {},
      async canvasToTempFilePath() { return { tempFilePath: `split-${++exportCount}.jpg` }; },
      async saveImageToPhotosAlbum({ filePath }) { savedFiles.push(filePath); }
    },
    console, Date, Math, Array, Object, Set, Map, Promise, Number, String, Boolean, Error, setTimeout
  }, { filename: abs });
  posterPage.setData = patch => Object.assign(posterPage.data, patch);
  posterPage.start({ review, reviewVersion: 'v-split' });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(posterPage.data.poster, 'pinkBlue');
  const firstCover = posterPage.data.posterPath;
  assert.ok(firstCover);
  assert.equal(posterPage.data.overviewPalettes.length, 7);
  assert.equal(canvas.width, 1242);
  assert.equal(canvas.height, 1660);
  assert.deepEqual(savedFiles, []);
  await posterPage.onSavePoster();
  assert.deepEqual(savedFiles, [firstCover]);
  for (const key of ['showTitle', 'showRating']) {
    posterPage.onDisplayTap({ currentTarget: { dataset: { key } } });
    assert.equal(posterPage.data[key], true);
    assert.equal(posterPage.data.posterPath, firstCover);
  }
  posterPage.onPickOverviewPalette({ currentTarget: { dataset: { id: 'night' } } });
  await new Promise(resolve => setImmediate(resolve));
  assert.notEqual(posterPage.data.posterPath, firstCover);
  posterPage.onPickOverviewPalette({ currentTarget: { dataset: { id: 'pinkBlue' } } });
  assert.equal(posterPage.data.posterPath, firstCover);

  const large = buildDoubanAnnualReview(Array.from({ length: 501 }, (_, i) => ({
    doubanId: String(i + 1), title: '作品' + i, rating: 5, date: '2026-02-05'
  })));
  Object.assign(review, large);
  savedFiles.length = 0;
  const batches = [];
  const prepare = posterPage.prepareMosaicWindow.bind(posterPage);
  posterPage.prepareMosaicWindow = async items => {
    batches.push(items.map(m => m.key));
    return prepare(items);
  };
  posterPage.start({ review, reviewVersion: 'v-split' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(posterPage.data.poster, 'pinkBlue');
  assert.deepEqual(batches.map(b => b.length), Array(10).fill(50));
  assert.deepEqual(batches.flat(), posterPage._issuePlan.cover.map(m => m.key));
  assert.equal(large.movies.length, 501);
  await posterPage.onSavePoster();
  assert.deepEqual(savedFiles, [posterPage.data.posterPath]);

  assert.equal(posterPage.onSaveAllCards, undefined);
});

test('annual sharing matches the cover and list settings stay in their own layouts', () => {
  const { coverLine, shareLine } = require('../pages/doubanAnnualReview/issue');
  const records = Array.from({ length: 12 }, (_, i) => ({
    doubanId: String(101 + i), date: '2026-' + String(i + 1).padStart(2, '0') + '-08',
    title: '书' + i, userRating: 5
  }));
  const books = buildDoubanAnnualReview(records, { source: 'daily_read', includePersona: false });
  assert.equal(books.persona, null);
  assert.equal(shareLine(books, { showRating: false }), '我的 2026 · ' + coverLine(books).join(''));
  assert.equal(shareLine(books, { poster: 'records' }), '我的 2026 书单 · 12 本书');
  assert.doesNotMatch(shareLine(null), /人格|特刊/);
  const wxml = fs.readFileSync(path.resolve('pages/doubanAnnualReview/poster.wxml'), 'utf8');
  assert.doesNotMatch(wxml, /swiper|年度挚爱|年度回忆|年度伴读|issuePages|issuePaths/);
  assert.doesNotMatch(wxml, /制作片单|制作书单|全年长图|返回封面|onPosterTab|onPickRangeStyle/);
  assert.match(wxml, /wx:if="{{hasRecords}}" class="cover-styles poster-formats/);
  assert.match(wxml, /wx:for="{{posterFormats}}".*bindtap="onPosterFormat"/);
  assert.doesNotMatch(wxml, /月份拼图|月单|monthly|onCardPage/);
  assert.match(wxml, /保存年度封面/);
});
