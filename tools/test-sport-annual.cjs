const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { createRequire } = require('node:module');
const { buildSportYear, drawSportYear, sportHighlight, posterHeight } = require('../pages/daily/sport/annualPoster');

const day = (date, ...names) => ({ date, entries: names.map(type => ({
  meta: { type, duration: type === '跑步' ? 35 : null, note: '私人备注' }
})) });
const records = [
  day('2024-03-01', '跑步'), day('2024-02-28', '深蹲', '跑步'), day('2024-02-29', '跑步'),
  day('2024-03-01', '骑行'), day('2024-03-06', '骑行'), day('2023-12-31', '跑步'),
  day('2024-02-30', '跑步'), day('2024-06-01')
];

test('sport annual counts sessions separately, joins leap-day streaks and excludes notes', () => {
  const y = buildSportYear(records, 2024);
  assert.deepEqual([y.year, y.total, y.active, y.longest, y.minutes], [2024, 6, 4, 3, 105]);
  assert.deepEqual(y.types.map(t => [t.name, t.count]), [['跑步', 3], ['骑行', 2], ['深蹲', 1]]);
  assert.equal(y.months[1].length, 29);
  assert.equal(y.months[2][0], 2);
  assert.equal(buildSportYear(records, 2025).months[1].length, 28);
  assert.doesNotMatch(JSON.stringify(y), /私人备注/);
});

function canvasFixture() {
  const texts = [];
  const ctx = new Proxy({
    fillText(t) { texts.push(t); },
    measureText(t) { return { width: String(t).length * 28 }; },
    createLinearGradient() { return { addColorStop() {} }; }
  }, { get: (o, k) => o[k] || (() => {}) });
  return { texts, getContext: () => ctx, requestAnimationFrame: cb => cb() };
}

const yearFrom = (...items) => buildSportYear([{
  date: '2024-06-12', entries: items.map(meta => ({ meta }))
}], 2024);

test('cover combines meters and kilometers, with sport-specific wording and no unrelated comparisons', () => {
  const run = { type: '跑步', distance: '21.2', duration: 90 };
  const walk = { type: '快走', distance: 22500, distanceUnit: 'm' };
  const foot = yearFrom(run, walk);
  assert.equal(foot.meters, 43700);
  assert.equal(sportHighlight(foot).value, 43.7);
  assert.equal(sportHighlight(foot).title, '我走过了');
  assert.match(sportHighlight(foot).caption, /马拉松/);
  assert.equal(sportHighlight(yearFrom(run)).title, '我跑了');
  const cycling = { type: '骑行', distance: 55, distanceUnit: 'KM' };
  assert.equal(sportHighlight(yearFrom(cycling)).title, '我骑行了');
  assert.equal(sportHighlight(yearFrom(cycling, run)).caption, '');
  const swim = { type: '游泳', distance: 800 };
  const hero = sportHighlight(yearFrom(swim));
  assert.deepEqual([hero.value, hero.unit, hero.title], [800, '米', '我游了']);
  assert.equal(sportHighlight(yearFrom(swim, run)).value, 22);
});

test('cover chooses a representative metric and never counts invalid distances', () => {
  const yoga = { type: '瑜伽', duration: 30 };
  const run = { type: '跑步', distance: 4, duration: 30 };
  const lift = { type: '深蹲', sets: 3 };
  assert.equal(sportHighlight(yearFrom(run, lift)).key, 'distance');
  assert.equal(sportHighlight(yearFrom(yoga)).unit, '分钟');
  const timed = sportHighlight(yearFrom(run, yoga, yoga));
  assert.deepEqual([timed.key, timed.value, timed.unit], ['time', 1.5, '小时']);
  assert.equal(yearFrom({ distance: -3 }, { distance: Infinity }, { distance: 3, distanceUnit: '步' }).measured, 0);
  const count = sportHighlight(yearFrom(run, lift, lift));
  assert.deepEqual([count.key, count.value, count.unit], ['count', 3, '次']);
  for (const data of [yearFrom(lift), yearFrom(yoga), yearFrom(run)]) {
    for (const color of ['blue', 'mint', 'sakura', 'sunset']) {
      const canvas = canvasFixture();
      drawSportYear(canvas.getContext(), data, color, 'cover');
      assert.ok(canvas.texts.includes(String(sportHighlight(data).value)));
      assert.doesNotMatch(canvas.texts.join(''), /NaN|undefined|0 小时/);
    }
  }
});

test('annual poster only offers cover and receipt, with a single summary line below the distance', () => {
  const markup = fs.readFileSync('pages/daily/sport/share.wxml', 'utf8');
  assert.deepEqual(Array.from(markup.matchAll(/data-format="([^"]+)"/g), m => m[1]), ['cover', 'receipt']);
  const data = yearFrom({ type: '快走', distance: 12, duration: 150 }, { type: '跑步', distance: 6, duration: 45 });
  const canvas = canvasFixture();
  drawSportYear(canvas.getContext(), data, 'blue', 'cover');
  assert.deepEqual(canvas.texts.slice(0, 4), ['2024，我走过了', '18', 'KM', '2 次运动 · 1 天坚持 · 3.3 小时']);
  assert.equal(sportHighlight(yearFrom({ type: '跑步', distance: 292 })).caption,
    '相当于完成了近 7 个全程马拉松的距离');
});

test('cover and receipt support strength-only records, four colors and many sports', () => {
  const data = buildSportYear([day('2024-01-01', '深蹲')], 2024);
  const many = buildSportYear([day('2024-01-02', ...Array.from({ length: 18 }, (_, i) => '项目' + i))], 2024);
  for (const color of ['blue', 'mint', 'sakura', 'sunset']) {
    const c = canvasFixture();
    drawSportYear(c.getContext(), data, color, 'cover');
    assert.ok(c.texts.includes('1 天坚持 · 最长连练 1 天 · 1 种运动'));
    assert.doesNotMatch(c.texts.join(''), /小时|分钟/);
    drawSportYear(c.getContext(), data, color, 'receipt');
    assert.ok(c.texts.includes('深蹲'));
    drawSportYear(c.getContext(), many, color, 'receipt');
    for (const type of many.types) assert.ok(c.texts.includes(type.name));
    assert.ok(c.texts.includes('18'));
    assert.doesNotMatch(c.texts.join(''), /NaN|undefined|私人备注/);
  }
});

test('receipt lists a single total per sport across months with no other statistics', () => {
  const model = buildSportYear([day('2024-03-01', '跑步', '跑步'), day('2024-06-25', '跑步', '快走')], 2024);
  const c = canvasFixture();
  drawSportYear(c.getContext(), model, 'blue', 'receipt');
  assert.deepEqual(c.texts.slice(1, -2), [
    '#', '运动项目', '次数', '01', '跑步', '3', '02', '快走', '1', 'TOTAL', '次', '4'
  ]);
  assert.doesNotMatch(c.texts.join(''), /月|打卡|小时|分钟|连续|连练|其他项目/);
  assert.equal(posterHeight(model, 'receipt'), 1440);
});

test('cover lists every sport once and sums recorded distances and minutes across months', () => {
  const data = buildSportYear([
    { date: '2024-03-01', entries: [
      { meta: { type: '游泳', distance: 800, duration: 33 } },
      { meta: { type: '快走', distance: 6.4, duration: 82 } },
      { meta: { type: '深蹲', duration: null, distance: -10 } }
    ] },
    { date: '2024-05-27', entries: [
      { meta: { type: '游泳', distance: 1.2, distanceUnit: 'km', duration: 41 } },
      { meta: { type: '登山', duration: 50 } }
    ] }
  ], 2024);
  assert.deepEqual(data.types[0], { name: '游泳', count: 2, minutes: 74, meters: 2000 });
  const c = canvasFixture();
  drawSportYear(c.getContext(), data, 'blue', 'cover');
  for (const name of ['快走', '登山', '深蹲', '游泳']) {
    assert.equal(c.texts.filter(text => text === name).length, 1);
  }
  assert.ok(c.texts.includes('2 公里  ·  1 小时 14 分'));
  assert.ok(c.texts.includes('6.4 公里  ·  1 小时 22 分'));
  assert.ok(c.texts.includes('50 分钟'));
  assert.doesNotMatch(c.texts.join('|'), /其他项目|最常练|\b0 公里|\b0 分钟/);
});

const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(results) {
  const file = path.resolve('pages/daily/sport/share.js');
  const req = createRequire(file);
  const calls = [], saves = [];
  const canvas = canvasFixture();
  const query = { in: () => query, select: () => query, fields: () => query, exec: cb => cb([{ node: canvas }]) };
  let page, exports = 0;
  const wx = {
    cloud: { callFunction({ name, data, success }) {
      calls.push({ name, ...data });
      const result = results.shift();
      if (success) return success({ result });
      return Promise.resolve({ result });
    } },
    getStorageSync() {}, setStorageSync() {}, setNavigationBarColor() {}, setNavigationBarTitle() {},
    createSelectorQuery: () => query,
    canvasToTempFilePath: async () => ({ tempFilePath: 'poster-' + ++exports }),
    saveImageToPhotosAlbum: async ({ filePath }) => saves.push(filePath)
  };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    wx, console, Page(p) { page = p; }, require(id) {
      if (id.includes('rewardedSaveGate')) return { refreshHint() {}, ensureGrant: async () => true };
      if (id.includes('dailyToast')) return { show() {} };
      return req(id);
    }
  });
  page.setData = (patch, next) => { Object.assign(page.data, patch); if (next) next(); };
  return { page, calls, saves, canvas, wx };
}

test('annual entry loads the selected year once and shares and saves the selected poster', async () => {
  const { page, calls, saves, canvas, wx } = fixture([{ success: true, days: records }]);
  page.onLoad({ year: '2024' });
  page.onReady();
  await tick();
  assert.deepEqual(calls, [{ name: 'syncDailyLog', theme: 'sport', year: 2024, action: 'getYear' }]);
  assert.equal(page.data.ready, true);
  assert.equal(page.data.format, 'cover');
  assert.equal(page.onShareAppMessage().title, '2024 年，我运动了 1.8 小时');
  assert.deepEqual([canvas.width, canvas.height], [1080, 1440]);
  assert.equal(page.onShareAppMessage().imageUrl, 'poster-1');
  await page.onPickFormat({ currentTarget: { dataset: { format: 'receipt' } } });
  assert.ok(canvas.texts.includes('2024 运动小票'));
  wx.createOffscreenCanvas = canvasFixture;
  await page.onPickTheme({ currentTarget: { dataset: { id: 'mint' } } });
  await tick();
  const share = page.onShareAppMessage();
  assert.equal(share.title, '2024 年，我的运动小票，共 6 次');
  assert.equal(share.path, '/pages/daily/sport/index');
  assert.equal(share.imageUrl, 'poster-4');
  await page.saveImage();
  assert.deepEqual(saves, ['poster-3']);
  await page.onPickFormat({ currentTarget: { dataset: { format: 'calendar' } } });
  assert.equal(page.data.format, 'receipt');
  assert.equal(page.onShareAppMessage().imageUrl, 'poster-4');
  await page.onPickFormat({ currentTarget: { dataset: { format: 'cover' } } });
  assert.equal(page.data.format, 'cover');
  assert.equal(page.data.themeId, 'mint');
  assert.equal(calls.length, 1);
});

test('long cover and receipt keep every sport and their own preview and export sizes', async () => {
  const names = Array.from({ length: 70 }, (_, i) => '运动' + i);
  const { page, canvas } = fixture([{ success: true, days: [day('2024-01-12', ...names)] }]);
  page.onLoad({ year: '2024' });
  page.onReady();
  await tick();
  const original = page.data.previewH;
  const coverHeight = canvas.height;
  assert.ok(coverHeight > 1440 && coverHeight <= 6000);
  assert.equal(original, Math.round(page.data.previewW * coverHeight / canvas.width));
  assert.ok(names.every(name => canvas.texts.includes(name)));
  canvas.texts.length = 0;
  await page.onPickFormat({ currentTarget: { dataset: { format: 'receipt' } } });
  assert.ok(canvas.height > 1440 && canvas.height <= 6000);
  assert.ok(names.every(name => canvas.texts.includes(name)));
  assert.equal(page.data.previewH, Math.round(page.data.previewW * canvas.height / canvas.width));
  await page.onPickFormat({ currentTarget: { dataset: { format: 'cover' } } });
  assert.equal(canvas.height, coverHeight);
  assert.equal(page.data.previewH, original);
});

test('failed annual load retries independently of an empty year', async () => {
  const { page } = fixture([{ success: false }, { success: true, days: [] }]);
  page.onLoad({ year: '2024' });
  page.onReady();
  await tick();
  assert.ok(page.data.error);
  page.onRetry();
  await tick();
  assert.equal(page.data.empty, true);
  assert.equal(page.data.error, '');
  assert.equal(page.data.ready, false);
  assert.equal(page.onShareAppMessage().imageUrl, undefined);
});

test('single-day sport sharing still uses getRange and the original share path', async () => {
  const { page, calls } = fixture([{ success: true, days: [day('2024-02-29', '跑步')] }]);
  page.onLoad({ date: '2024-02-29' });
  page.onReady();
  await tick();
  assert.equal(calls[0].action, 'getRange');
  assert.equal(calls[0].from, '2024-02-29');
  assert.equal(page.data.ready, true);
  assert.equal(page.onShareAppMessage().title, '我的每日运动打卡');
});
