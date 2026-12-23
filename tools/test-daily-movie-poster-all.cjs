const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const layouts = require('../utils/poster');

function posterPage(records) {
  const file = path.resolve(__dirname, '../pages/daily/movie/share.js');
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
  assert.equal(p.posterData.movies.length, 300);
  assert.equal(p.posterData.fullStats.count, 301);
  assert.equal(p.posterData.dateSpan, '2024.01.01 — 2026.12.01');
  assert.match(p.onShareAppMessage().title, /一共看了 301 部/);
  assert.match(p.onShareTimeline().title, /记录了 301 部/);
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
