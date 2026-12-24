const test = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { buildDoubanAnnualReview, buildWereadAnnualReview } = require('../utils/doubanAnnualReview');

test('annual receipts have no runtime hint or retry action', () => {
  const markup = fs.readFileSync(path.resolve('pages/doubanAnnualReview/poster.wxml'), 'utf8');
  assert.doesNotMatch(markup, /片长|时长|runtimeNote|onRetryRuntime/);
});

function createStudio() {
  const file = path.resolve('pages/doubanAnnualReview/poster.js');
  const local = createRequire(file);
  const calls = [], texts = [], saves = [];
  const ctx = new Proxy({
    fillText: value => texts.push(String(value)),
    measureText: value => ({ width: String(value).length * 18 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} })
  }, { get: (o, k) => o[k] || (() => {}) });
  const canvas = { getContext: () => ctx };
  let studio;
  let exported = 0;
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    Component({ data, methods }) {
      studio = { data, ...methods, setData(patch) { Object.assign(data, patch); }, getCanvas: async () => canvas };
    },
    wx: {
      cloud: { database() { calls.push('database'); } },
      saveImageToPhotosAlbum: async ({ filePath }) => saves.push(filePath),
      showToast() {},
      canvasToTempFilePath: async () => ({ tempFilePath: 'file' + (++exported) })
    },
    require: id => id.includes('rewardedSaveGate') ? { refreshHint() {}, ensureGrant: async () => true } : local(id)
  });
  const tap = id => studio.onPosterFormat({ currentTarget: { dataset: { id } } });
  return { studio, calls, texts, tap, saves, canvas };
}

test('年度电影和阅读经典长图按本张数量排版，翻页、切换版式后保留显示偏好', async () => {
  for (const source of ['douban_movie', 'douban_book', 'weread', 'daily_read', 'daily_movie']) {
    const { studio, tap, canvas, texts } = createStudio();
    const records = Array.from({ length: 400 }, (_, i) => ({
      doubanId: String(i + 1), title: '作品' + i, date: '2026-04-01', userRating: 4
    }));
    const review = source === 'weread'
      ? buildWereadAnnualReview({ records })
      : buildDoubanAnnualReview(records, { source, includePersona: false });
    studio.setData({ rangeStyle: 'classic' });
    await studio.start({ source, review }, { poster: 'records' });
    assert.equal(studio.data.posterError, '');
    assert.equal(studio.data.recordPageCount, 1);
    assert.equal(studio.data.mosaicProgress, '400 / 400');
    assert.equal(canvas.height, 4432);
    assert.equal(studio._displayOptions().hideTitle, true);
    assert.equal(studio._displayOptions().hideScore, true);
    const first = studio.data.posterPath;
    await studio.onDisplayTap({ currentTarget: { dataset: { key: 'showRating' } } });
    assert.equal(texts.filter(t => t === '★ 4').length, 400);
    assert.notEqual(studio.data.posterPath, first);
    await tap('tickets');
    assert.equal(studio.data.recordPageCount, 4);
    assert.equal(studio._displayOptions().hideTitle, false);
    await tap('classic');
    assert.equal(studio._displayOptions().hideScore, false);
  }
});

test('年度经典超过 500 条时均分整张和超大单组，月份、星级保留分组边界', () => {
  const { studio } = createStudio();
  const movies = Array.from({ length: 501 }, (_, i) => ({ key: i, date: '2026-01-01', rating: 4 }));
  studio._review = { movies };
  for (const layout of ['whole', 'month', 'rating']) {
    studio.setData({ rangeStyle: 'classic', posterLayout: layout, recordPageIndex: 0 });
    const first = studio.selectRecordPage();
    assert.equal(studio.data.recordPageCount, 2);
    assert.equal(first.movies.length, 250);
    studio.setData({ recordPageIndex: 1 });
    const last = studio.selectRecordPage();
    assert.equal(last.movies.length, 251);
    assert.equal(new Set([...first.movies, ...last.movies]).size, 501);
    if (layout === 'whole') assert.match(last.label, /251–501/);
  }
  movies.slice(320).forEach(m => { m.rating = 2.5; m.date = '2026-02-02'; });
  for (const layout of ['month', 'rating']) {
    studio.setData({ posterLayout: layout, recordPageIndex: 0 });
    assert.equal(studio.selectRecordPage().movies.length, 320);
    studio.setData({ recordPageIndex: 1 });
    assert.equal(studio.selectRecordPage().movies.length, 181);
    assert.equal(studio.data.dense, false);
  }
});

test('Douban receipts honor the last tap, keep counts and skip runtime lookups', async () => {
  const { studio, calls, texts, tap } = createStudio();
  const movies = Array.from({ length: 101 }, (_, i) => ({
    doubanId: String(i + 1), title: '电影' + i, date: '2026-02-03', durationMin: 85
  }));
  const review = buildDoubanAnnualReview(movies, { includePersona: false });
  const initial = studio.start({ source: 'douban_movie', review });
  assert.deepEqual(Array.from(studio.data.posterFormats, f => f.name), ['封面', '经典', '票夹', '小票']);
  assert.equal(calls.length, 0);
  tap('tickets');
  tap('statement');
  await initial;
  assert.equal(studio.data.posterError, '');
  assert.equal(studio.data.posterPath, 'file1');
  assert.equal(studio.data.rangeStyle, 'statement');
  assert.equal(studio.data.recordPageCount, 2);
  assert.ok(texts.includes('100'));
  assert.ok(texts.includes('部'));
  assert.doesNotMatch(texts.join(''), /片长|时长|小时|分钟/);
  assert.equal(calls.length, 0);
  await tap('cover');
  assert.equal(studio.data.poster, 'pinkBlue');
  assert.equal(studio.data.posterPath, 'file2');
  await tap('statement');
  assert.equal(studio.data.posterPath, 'file1');
  assert.equal(calls.length, 0);
});

for (const source of ['douban_book', 'weread', 'daily_movie', 'daily_read']) {
  test(source + ' directly switches, exports and restores all four poster formats', async () => {
    const { studio, tap, calls, texts, saves } = createStudio();
    const book = source !== 'daily_movie';
    const records = [{ doubanId: '1', title: '春天', date: '2026-03-01', userRating: 4 }];
    const review = source === 'weread'
      ? buildWereadAnnualReview({ records, totalReadTimeSec: 4560 })
      : buildDoubanAnnualReview(records, { source });
    await studio.start({ source, review });
    assert.equal(studio.data.hasRecords, true);
    assert.equal(studio.data.defaultTitle, book ? '我的年度书单' : '我的年度影单');
    assert.deepEqual(Array.from(studio.data.posterFormats, item => item.id), ['cover', 'classic', 'tickets', 'statement']);
    const first = studio.data.posterPath;
    for (const format of ['cover', 'classic', 'tickets', 'statement']) {
      if (format !== 'cover') {
        texts.length = 0;
        await tap(format);
        assert.equal(studio.data.poster, 'records');
        assert.equal(studio.data.rangeStyle, format);
      }
      assert.equal(studio.data.posterError, '');
      assert.ok(studio.data.posterPath);
      await studio.onSavePoster();
      assert.equal(saves.at(-1), studio.data.posterPath);
    }
    assert.equal(new Set(saves).size, 4);
    assert.ok(texts.includes('春天'));
    assert.ok(texts.includes(book ? '本' : '部'));
    assert.doesNotMatch(texts.join(''), /片长|时长|小时|分钟/);
    assert.equal(calls.length, 0);
    await tap('cover');
    assert.equal(studio.data.posterPath, first);
  });
}

test('WeRead without titles stays on the cover, and estimated hours never appear on receipts', async () => {
  const { studio, tap } = createStudio();
  const review = buildWereadAnnualReview({ readDays: 9, totalReadTimeSec: 7200 });
  await studio.start({ source: 'weread', review }, { poster: 'records' });
  assert.equal(studio.data.hasRecords, false);
  assert.equal(review.details.durationDisplay, '2小时');
  assert.ok(studio.data.posterPath);
  for (const format of ['classic', 'tickets', 'statement']) await tap(format);
  assert.equal(studio.data.poster, 'pinkBlue');

  const withBook = createStudio();
  const records = [{ title: '春天', date: '2026-03-01' }];
  await withBook.studio.start({ source: 'weread', review: buildWereadAnnualReview({ records }) });
  await withBook.tap('statement');
  assert.equal(withBook.studio.data.posterError, '');
  assert.ok(!withBook.texts.includes('全年阅读时长'));
});
