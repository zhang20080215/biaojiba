const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const layouts = require('../utils/poster');

function posterPage(records, theme = 'movie') {
  const file = path.resolve(__dirname, '../pages/daily', theme, 'share.js');
  let page;
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    require: createRequire(file), Page(config) { page = config; }
  });
  page.setData = patch => Object.assign(page.data, patch);
  page.generatePoster = () => page.setData({ ready: true });
  page._all = records;
  page._today = '2026-12-23';
  page.setData({ ready: true, rangeYear: 2026, rangeMonth: 11, ...page._rangePatch('month', 2026, 11) });
  page._applyRange();
  return page;
}

const select = (page, mode) => page.onRangeMode({ currentTarget: { dataset: { mode } } });
const film = (date, ts, id = ts) => ({ date, ts, doubanId: String(id), title: '电影' + id });

test('全部跨年去重，重看仍计入日期跨度，切回年度/月度保留原位置与自定义标题', () => {
  const p = posterPage([
    film('2026-11-02', 4, 1), film('2025-11-01', 1), film('2025-11-02', 2), film('2026-02-01', 3)
  ]);
  assert.equal(p.posterData.totalCount, 1);
  p.posterData.customTitle = '我的私人影院';
  p.data.posterLayout = 'calendar';
  select(p, 'all');
  assert.equal(p.data.posterLayout, 'whole');
  assert.equal(p.data.calendarOk, false);
  assert.equal(p.data.canNextRange, false);
  p.onPrevRange();
  p.onNextRange();
  assert.equal(p.posterData.totalCount, 3);
  assert.equal(p.posterData.dateSpan, '2025.11.01 — 2026.11.02');
  const model = p._rangeModel();
  assert.equal(model.mode, 'all');
  assert.equal(model.title, '我的私人影院');
  assert.equal(model.spanText, p.posterData.dateSpan);
  assert.equal(model.ymDot, '2025–2026');
  assert.equal(model.stats.days, 4);
  assert.equal(model.monthsWithData, 3);
  assert.deepEqual(model.films.map(f => f.ts), [2, 3, 4]);
  select(p, 'year');
  assert.equal(p.data.rangeLabel, '2026年');
  assert.equal(p.posterData.totalCount, 2);
  assert.equal(p.posterData.dateSpan, undefined);
  select(p, 'month');
  assert.equal(p.data.rangeLabel, '2026年11月');
  assert.equal(p.data.calendarOk, true);
  assert.equal(p.posterData.customTitle, '我的私人影院');
  assert.equal(p.posterData.totalCount, 1);
});

test('全部超过展示上限时，票夹、小票、经典和分享文案保留完整部数与日期', () => {
  const records = Array.from({ length: 300 }, (_, i) => film('2024-01-01', i + 1));
  const p = posterPage([...records, film('2026-12-01', 301)]);
  assert.equal(p.data.empty, true);
  select(p, 'all');
  assert.equal(p.data.empty, false);
  const model = p._rangeModel();
  const tickets = layouts.get('tickets'), receipt = layouts.get('statement');
  assert.equal(tickets.coverFilms(model).length, tickets.MAX_TICKETS);
  assert.equal(receipt.layout(model).more, 301 - receipt.MAX_ROWS);
  assert.equal(model.stats.count, 301);
  assert.equal(p.posterData.movies.length, 301);
  assert.equal(p.posterData.fullStats.count, 301);
  assert.equal(p.posterData.dateSpan, '2024.01.01 — 2026.12.01');
  assert.match(p.onShareAppMessage().title, /一共看了 301 部/);
  assert.match(p.onShareTimeline().title, /记录了 301 部/);
});

const records = n => Array.from({ length: n }, (_, i) => ({ ...film('2026-10-01', i + 1), rating: i % 6 }));
const tap = (page, handler, dataset) => page[handler]({ currentTarget: { dataset } });

test('每日读书全量去重、按张排版和分享，切回月度日历不影响阅读天数或显示设置', () => {
  const books = records(400).map((m, i) => ({ ...m, title: '书' + i, author: '作者' + i }));
  const p = posterPage([...books, film('2025-11-01', 401), film('2026-11-01', 402, 401)], 'read');
  select(p, 'all');
  assert.equal(p.posterData.totalCount, 401);
  assert.equal(p.posterData.dateSpan, '2025.11.01 — 2026.11.01');
  assert.equal(p._rangeModel().stats.days, 3);
  assert.equal(p._rangeModel().vocab.unit, '本');
  assert.equal(p.posterData.movies[0].byline, '作者 作者0');
  assert.equal(p._displayOptions().hideTitle, true);
  assert.equal(p._displayOptions().hideScore, true);
  tap(p, 'onDisplayTap', { key: 'showRating' });
  assert.equal(p._displayOptions().hideScore, false);
  p._all = books;
  p._applyRange();
  p._resolveCanvasSize();
  assert.equal(p._canvasH, 4432);
  p._all = records(501);
  p._applyRange();
  assert.equal(p.data.pageMovies, 250);
  tap(p, 'onPosterPage', { dir: 1 });
  assert.equal(p.data.pageMovies, 251);
  p._previewTemp = 'books-2.jpg';
  for (const message of [p.onShareAppMessage(), p.onShareTimeline()]) {
    assert.match(message.title, /501 本书.*第 2\/2 张/);
    assert.equal(message.imageUrl, 'books-2.jpg');
  }
  p._all = [film('2026-11-02', 1), film('2026-11-03', 2, 1)];
  select(p, 'month');
  assert.equal(p.posterData.totalCount, 1);
  assert.equal(p._displayOptions().hideTitle, false);
  tap(p, 'onPickLayout', { layout: 'calendar' });
  assert.equal(p.posterData.totalCount, 2);
  assert.equal(p.data.posterPages, 1);
});

test('经典超过 200 部隐藏片名，超过 300 部默认纯封面，评分开关不覆盖普通片单', () => {
  for (const n of [100, 101, 200, 201, 300, 301, 400, 500]) {
    const p = posterPage(records(n));
    select(p, 'all');
    assert.equal(p.posterData.movies.length, n);
    assert.equal(p.data.posterPages, 1);
    assert.equal(p._displayOptions().hideTitle, n > 200);
    assert.equal(p._displayOptions().hideScore, n > 300);
    if (n > 300) {
      tap(p, 'onDisplayTap', { key: 'showRating' });
      assert.equal(p._displayOptions().hideScore, false);
      tap(p, 'onDisplayTap', { key: 'showRating' });
      assert.equal(p._displayOptions().hideScore, true);
      select(p, 'month');
      assert.equal(p._displayOptions().hideTitle, false);
      assert.equal(p._displayOptions().hideScore, false);
    }
  }
});

test('片单均分页、翻页不漏片、全量统计和自定义标题保持，按评分在全量上排序', () => {
  for (const n of [501, 1000, 1001]) {
    const p = posterPage(records(n));
    p.posterData.customTitle = '观影手帐';
    select(p, 'all');
    const pages = Math.ceil(n / 500);
    for (const layout of ['whole', 'month', 'rating']) {
      tap(p, 'onPickLayout', { layout });
      assert.equal(p.data.posterPage, 1);
      assert.equal(p.data.posterPages, pages);
      const seen = [];
      for (let i = 1; i <= pages; i++) {
        const d = p.posterData;
        assert.equal(d.posterPage, i);
        assert.equal(d.fullStats.count, n);
        assert.equal(d.customTitle, '观影手帐');
        assert.ok(Math.abs(d.movies.length - n / pages) < 1);
        assert.equal(p.data.pageMovies, d.movies.length);
        seen.push(...d.movies);
        p._previewTemp = 'image-' + i;
        assert.equal(p.onShareAppMessage().imageUrl, 'image-' + i);
        for (const msg of [p.onShareAppMessage(), p.onShareTimeline()]) {
          assert.equal(msg.imageUrl, 'image-' + i);
          assert.ok(msg.title.includes(n + ' 部'));
          assert.ok(msg.title.includes('第 ' + i + '/' + pages + ' 张'));
        }
        tap(p, 'onPosterPage', { dir: 1 });
      }
      assert.equal(p.data.posterPage, pages);
      assert.equal(new Set(seen.map(m => m.key)).size, n);
      if (layout === 'rating') assert.ok(seen.every((m, i) => !i || seen[i - 1].rating >= m.rating));
      else assert.equal(seen[n - 1].title, '电影' + n);
      tap(p, 'onPosterPage', { dir: -1 });
      assert.equal(p.data.posterPage, pages - 1);
    }
    select(p, 'month');
    assert.equal(p.data.posterPages, 1);
    assert.equal(p.data.dense, false);
  }
});

test('全部无记录时显示空态，只有一天时不重复起止日期', () => {
  const p = posterPage([]);
  select(p, 'all');
  assert.equal(p.data.empty, true);
  assert.equal(p._rangeModel().spanText, '');
  p._all = [film('2023-08-07', 1)];
  p._applyRange();
  assert.equal(p.data.empty, false);
  assert.equal(p.posterData.dateSpan, '2023.08.07');
  assert.equal(p._rangeModel().ymDot, '2023');
});
