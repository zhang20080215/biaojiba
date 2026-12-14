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

test('the annual page imports, renders both poster modes and shares only the public landing path', async () => {
  const server = fakeService({ reader: [interest(2, '2026-12-06 10:00:00', { pic: { large: DOUBAN_POSTER } })] }, {
    async downloadCover() { return { buffer: Buffer.from('cover'), ext: 'jpg' }; },
    async uploadFile() { return { fileID: CLOUD_POSTER }; },
  });
  const drawnText = [];
  const drawnCovers = [];
  const exported = [];
  const saved = [];
  const previewed = [];
  const ctx = new Proxy({
    fillText(value) { drawnText.push(String(value)); },
    drawImage(node) { drawnCovers.push(node.url); },
    measureText(value) { return { width: String(value).length * 16 }; },
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; }
  }, { get(target, key) { return target[key] || (() => {}); } });
  const canvas = { getContext() { return ctx; } };
  const query = {
    in() { return this; },
    select() { return this; },
    fields() { return this; },
    exec(fn) { fn([{ node: canvas }]); }
  };
  const fixture = path.resolve('pages/doubanAnnualReview/index.js');
  const load = createRequire(fixture);
  let page;
  vm.runInNewContext(fs.readFileSync(fixture, 'utf8'), {
    Page(definition) { page = definition; },
    require(id) {
      if (id.includes('rewardedSaveGate')) return { refreshHint() {}, async ensureGrant() { return true; } };
      if (id.includes('/track')) return { track() {}, trackShare() {} };
      if (id.includes('canvasHelper')) return class {
        async loadImage(url) { return { url, width: 200, height: 300 }; }
      };
      return load(id);
    },
    wx: {
      cloud: {
        async callFunction({ data }) { return { result: await server.call(data.action, data) }; },
        async getTempFileURL({ fileList }) {
          assert.deepEqual(fileList, [CLOUD_POSTER]);
          return { fileList: [{ fileID: CLOUD_POSTER, tempFileURL: 'https://example.org/cover.jpg' }] };
        },
      },
      createSelectorQuery: () => query,
      showShareMenu() {},
      showToast() {},
      async canvasToTempFilePath({ canvas: output }) {
        const name = 'poster-' + (exported.length + 1) + '.jpg';
        exported.push({ name, width: output.width, height: output.height });
        return { tempFilePath: name };
      },
      async saveImageToPhotosAlbum({ filePath }) { saved.push(filePath); },
      previewImage(opts) { previewed.push(opts.current); },
    },
    setTimeout,
  });
  page.setData = patch => {
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'details.moments' && page.data.details) page.data.details.moments = v;
      else page.data[k] = v;
    }
  };
  await page.loadReport();
  assert.equal(page.data.screen, 'input');
  page.onIdInput({ detail: { value: 'reader' } });
  await page.onImport();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.data.screen, 'report');
  assert.equal(page.data.summary.movieCount, 1);
  assert.equal(page.data.posterPath, '');
  assert.equal(page.data.hero[0].poster, CLOUD_POSTER);
  assert.equal(page.data.selectedMonth, 12);
  page.onMonthTap({ currentTarget: { dataset: { month: 1 } } });
  assert.equal(page.data.selectedMonth, 1);
  assert.equal(page.data.monthCount, 0);
  await page.renderPoster('overview', 0);
  assert.equal(page.data.poster, 'editorial');
  assert.equal(page.data.posterPath, 'poster-1.jpg');
  assert.ok(drawnText.some(t => t.includes('2026 年度观影特刊')));
  page.onPreviewPoster();
  assert.deepEqual(previewed, ['poster-1.jpg']);
  await page.renderPoster('darkroom', 0);
  assert.equal(page.data.poster, 'darkroom');
  assert.equal(page.data.posterPath, 'poster-2.jpg');
  assert.ok(drawnText.some(t => t.includes('2026 银幕放映档案')));
  // Records mode: tickets (default), statement, classic + palette switch
  await page.renderPoster('records', 0);
  assert.equal(page.data.posterError, '');
  assert.equal(page.data.posterPath, 'poster-3.jpg');
  page.onPickRangeStyle({ currentTarget: { dataset: { id: 'statement' } } });
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.data.rangeStyle, 'statement');
  assert.equal(page.data.posterError, '');
  page.onPickRangeStyle({ currentTarget: { dataset: { id: 'classic' } } });
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.data.rangeStyle, 'classic');
  assert.equal(page.data.posterError, '');
  assert.ok(drawnCovers.includes('https://example.org/cover.jpg'));
  assert.ok(drawnCovers.includes('/images/mini-qr.jpg'));
  await page.onSavePoster();
  assert.equal(saved.length, 1);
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

test('editorial poster uses 3:4 ratio with full poster wall and dedicated poster studio page', async () => {
  // 1. Subpackage route registration in app.json
  const appConfig = JSON.parse(fs.readFileSync(path.resolve('app.json'), 'utf8'));
  const annualSubpkg = (appConfig.subpackages || []).find(s => s.root === 'pages/doubanAnnualReview');
  assert.ok(annualSubpkg, 'pages/doubanAnnualReview subpackage should exist');
  assert.ok(annualSubpkg.pages.includes('index'));
  assert.ok(annualSubpkg.pages.includes('poster'));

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

  // 3. index.js builds full wall & navigates to /pages/doubanAnnualReview/poster with payload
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
  assert.equal(indexPage.data.wall.length, 2);
  indexPage.onOpenPosterStudio();
  assert.deepEqual(navigated, ['/pages/doubanAnnualReview/poster?poster=editorial']);
  assert.ok(appState.globalData.annualPosterPayload);
  assert.equal(appState.globalData.annualPosterPayload.review.movies.length, 2);

  // 4. Dedicated poster.js renders editorial (1080x1440), darkroom, and records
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
    Page(def) { posterPage = def; },
    getApp() { return appState; },
    require(id) {
      if (id.includes('rewardedSaveGate')) return { refreshHint() {}, async ensureGrant() { return true; } };
      if (id.includes('/track')) return { track() {}, trackShare() {} };
      if (id.includes('canvasHelper')) return class { async loadImage(url) { return { url, width: 200, height: 300 }; } };
      return loadPoster(id);
    },
    wx: {
      cloud: {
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
  posterPage.onLoad({ poster: 'editorial' });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(posterPage.data.poster, 'editorial');
  assert.equal(posterPage.data.posterError, '');
  assert.equal(posterPage.data.posterPath, 'studio-1.jpg');
  assert.deepEqual({ width: exported[0].width, height: exported[0].height }, { width: 1242, height: 1660 });
  assert.ok(drawnCovers.includes('https://example.org/cover.jpg'));

  await posterPage.renderPoster('darkroom', 0);
  assert.equal(posterPage.data.poster, 'darkroom');
  assert.equal(posterPage.data.overviewPalette, 'darkroom');
  assert.equal(posterPage.data.usingProFeature, false);
  assert.equal(posterPage.data.posterError, '');
  for (const pal of ['celadon', 'klein', 'midnight', 'rosewood', 'arctic']) {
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
});

test('500+ movies: editorial extends vertically up to 16x32, wall paginates by 100 up to 500, and full-list paginates by 100 / month / rating', async () => {
  const { computeOverviewSize, MAX_WALL_POSTERS } = require('../utils/doubanAnnualPoster.js');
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
  //    - classic-whole: 3 pages
  //    - classic-month: split on whole-month boundaries
  //    - classic-rating: split on star-rating boundaries
  const review250 = buildDoubanAnnualReview(bigMovies.slice(0, 250));
  const appState = { globalData: { annualPosterPayload: { review: review250, source: 'douban_movie', reviewVersion: 'v250', needsDoubanCovers: false } } };
  const ctx = new Proxy({
    measureText(value) { return { width: String(value).length * 14 }; },
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; }
  }, { get(target, key) { return target[key] || (() => {}); } });
  const canvas = { getContext() { return ctx; } };
  const query = { in() { return this; }, select() { return this; }, fields() { return this; }, exec(fn) { fn([{ node: canvas }]); } };
  const posterFixture = path.resolve('pages/doubanAnnualReview/poster.js');
  const loadPoster = createRequire(posterFixture);
  let posterPage;
  let exportCount = 0;
  vm.runInNewContext(fs.readFileSync(posterFixture, 'utf8'), {
    Page(def) { posterPage = def; },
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
      showShareMenu() {},
      showToast() {},
      async canvasToTempFilePath() { return { tempFilePath: `big-${++exportCount}.jpg` }; }
    },
    setTimeout
  });
  posterPage.setData = patch => Object.assign(posterPage.data, patch);
  posterPage.onLoad({ poster: 'records' });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(posterPage.data.rangeStyle, 'tickets');
  assert.equal(posterPage.data.recordPageCount, 3);
  assert.equal(posterPage.data.recordPageIndex, 0);

  posterPage.onNextRecordPage();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(posterPage.data.recordPageIndex, 1);

  posterPage.onPickRangeStyle({ currentTarget: { dataset: { id: 'statement' } } });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(posterPage.data.recordPageCount, 3);
  assert.equal(posterPage.data.recordPageIndex, 0);

  posterPage.onPickRangeStyle({ currentTarget: { dataset: { id: 'classic' } } });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(posterPage.data.recordPageCount, 2);

  posterPage.onPickClassicLayout({ currentTarget: { dataset: { id: 'month' } } });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.ok(posterPage.data.recordPageCount >= 2);
  assert.ok(posterPage.data.recordPageLabel.includes('月'));

  posterPage.onPickClassicLayout({ currentTarget: { dataset: { id: 'rating' } } });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.ok(posterPage.data.recordPageCount >= 2);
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
  const loadPage = (filePath, globals) => {
    const abs = path.resolve(__dirname, '..', filePath);
    const localReq = createRequire(abs);
    const mod = { exports: {} };
    vm.runInNewContext(fs.readFileSync(abs, 'utf8'), {
      module: mod, exports: mod.exports,
      require(id) {
        if (id.includes('rewardedSaveGate')) return { refreshHint() {}, async ensureGrant() { return true; } };
        if (id.includes('/track')) return { track() {}, trackShare() {} };
        if (id.includes('canvasHelper')) return class { async loadImage() { return null; } };
        return localReq(id);
      },
      console, Date, Math, Array, Object, Set, Map, Promise, Number, String, Boolean, Error,
      ...globals
    }, { filename: abs });
  };
  loadPage('pages/doubanAnnualReview/poster.js', {
    Page: def => { posterPage = def; posterPage.data = structuredClone(def.data); },
    getApp: () => ({ globalData: { annualPosterPayload: { review, reviewVersion: 'v1', source: 'douban_movie' } } }),
    wx: {
      cloud: { async getTempFileURL() { return { fileList: [] }; } },
      createSelectorQuery: () => query,
      getStorageSync: k => storage[k],
      setStorageSync: (k, v) => { storage[k] = v; },
      showShareMenu() {},
      showToast() {},
      async canvasToTempFilePath() { return { tempFilePath: `rec-${++exportCount}.jpg` }; }
    },
    setTimeout
  });
  posterPage.setData = patch => Object.assign(posterPage.data, patch);
  posterPage.onLoad({ poster: 'records' });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(posterPage.data.showTitle, true);
  assert.equal(posterPage.data.showRating, true);
  assert.ok(drawnTexts.some(t => t.includes('千与千寻')));

  // Switch to classic rating layout -> toggling showRating is blocked and hideScore stays false
  posterPage.onPickRangeStyle({ currentTarget: { dataset: { id: 'classic' } } });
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
});

test('annual overview splits into 4 Xiaohongshu 3:4 cards and monthly shelf card with batch save', async () => {
  const { OVERVIEW_CARDS, SPLIT_CARD_IDS, computeOverviewSize, drawAnnualOverview } = require('../utils/doubanAnnualPoster');
  assert.deepEqual(OVERVIEW_CARDS.map(c => c.id), ['overview', 'monthly', 'cover', 'rhythm', 'awards', 'taste']);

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

  // Monthly shelf card is strictly 1242x1660 (3:4) and draws all 12 months
  assert.deepEqual(computeOverviewSize(review, 'editorial', 'monthly'), { width: 1242, height: 1660 });
  drawn.length = 0;
  assert.doesNotThrow(() => drawAnnualOverview(ctx, review, {}, 'editorial', { card: 'monthly' }));
  assert.ok(drawn.includes('观影清单'));
  assert.ok(drawn.includes('1月') && drawn.includes('12月'));
  assert.ok(drawn.some(t => t.includes('一部《千与千寻》')));

  // Every split card is strictly 1242x1660 (3:4) and draws cleanly in both light and dark themes
  for (const card of SPLIT_CARD_IDS) {
    assert.deepEqual(computeOverviewSize(review, 'editorial', card), { width: 1242, height: 1660 });
    for (const style of ['editorial', 'darkroom']) {
      drawn.length = 0;
      assert.doesNotThrow(() => drawAnnualOverview(ctx, review, {}, style, { card }));
      assert.ok(drawn.some(t => t.includes('/ 04')), `${card} (${style}) should render page number`);
    }
  }

  // Poster studio page switches cards and batch-saves all 4 cards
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
    Page: def => { posterPage = def; posterPage.data = structuredClone(def.data); },
    getApp: () => ({ globalData: { annualPosterPayload: { review, reviewVersion: 'v-split', source: 'douban_movie' } } }),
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
  posterPage.onLoad({ poster: 'editorial' });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(posterPage.data.overviewCard, 'overview');

  posterPage.onPickOverviewCard({ currentTarget: { dataset: { id: 'cover' } } });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(posterPage.data.overviewCard, 'cover');
  assert.equal(canvas.width, 1242);
  assert.equal(canvas.height, 1660);

  await posterPage.onSaveAllCards();
  assert.equal(savedFiles.length, 4, '一键保存应依次保存全部 4 张分卡');
});
