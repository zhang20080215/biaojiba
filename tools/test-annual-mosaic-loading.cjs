const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { createRequire } = require('node:module');
const { resolveAnnualCovers } = require('../pages/doubanAnnualReview/coverRequests');
const { buildDoubanAnnualReview } = require('../utils/doubanAnnualReview');
const { buildIssue, mosaicSize } = require('../pages/doubanAnnualReview/issue');

test('annual gallery and poster reuse overlapping requests for one report, failures remain retryable', async () => {
  const page = { _review: {}, _needsDoubanCovers: true, _reviewVersion: 'v1', data: { source: 'douban_book' } };
  const items = Array.from({ length: 20 }, (_, i) => ({ doubanId: String(i + 1), sourcePage: Math.floor(i / 10) }));
  const copy = items.map(m => ({ ...m }));
  const ids = [];
  const call = async (action, data) => {
    assert.equal(action, 'annualCovers');
    assert.equal(data.mediaType, 'book');
    assert.equal(data.version, 'v1');
    assert.ok(data.ids.length <= 8);
    await new Promise(setImmediate);
    ids.push(...data.ids);
    return { covers: Object.fromEntries(data.ids.map(id => [id, 'cloud://' + id])) };
  };
  await Promise.all([resolveAnnualCovers(page, items, call), resolveAnnualCovers({ ...page }, copy, call)]);
  assert.equal(ids.length, 20);
  assert.equal(new Set(ids).size, 20);
  assert.deepEqual(copy, items);
  const missing = [{ doubanId: '21', sourcePage: 2 }];
  await resolveAnnualCovers(page, missing, async () => { throw Error('timeout'); });
  await resolveAnnualCovers(page, missing, call);
  assert.equal(missing[0].poster, 'cloud://21');
});

test('mosaic streams at most eight images, overlaps URL resolution, releases originals and stops on unload', async () => {
  const file = path.resolve(__dirname, '../pages/doubanAnnualReview/poster.js');
  const req = createRequire(file);
  let page, running = 0, peak = 0, cancel = false;
  const loaded = [], requests = [], drawn = new Set();
  const ctx = new Proxy({
    createLinearGradient: () => ({ addColorStop() {} }),
    measureText: s => ({ width: s.length * 24 }),
    drawImage: node => drawn.add(node.url)
  }, { get: (obj, k) => obj[k] || (() => {}) });
  const canvas = { getContext: () => ctx };
  class Helper {
    async loadImage(url) {
      loaded.push(url);
      peak = Math.max(peak, ++running);
      await Promise.resolve();
      running--;
      if (cancel) page._destroyed = true;
      if (url === 'https://img/29') throw Error('missing');
      return { width: 180, height: 250, url };
    }
  }
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    Component({ data, methods }) { page = { data, ...methods }; },
    require: id => id.endsWith('/canvasHelper') ? Helper : req(id),
    wx: { cloud: { async getTempFileURL({ fileList }) {
      requests.push({ size: fileList.length, started: loaded.length });
      return { fileList: fileList.map(fileID => ({ fileID, tempFileURL: fileID.replace('cloud://', 'https://img/') })) };
    } } }
  });
  const review = buildDoubanAnnualReview(Array.from({ length: 500 }, (_, i) => ({
    doubanId: String(i + 1), title: '片' + i, date: '2026-04-01', poster: 'cloud://' + i
  })));
  Object.assign(page, {
    _review: review, _issuePlan: buildIssue(review), _canvasCoverNodes: {}, _coverUrlCache: new Map(),
    setData(data) { Object.assign(this.data, data); }
  });
  const ok = await page.drawMosaicBatches(canvas, 'pinkBlue', mosaicSize(500));
  assert.equal(ok, false, 'partial result is not shared across sessions');
  assert.equal(peak, 8);
  assert.equal(requests.length, 10);
  assert.ok(requests.every(r => r.size === 50));
  assert.ok(requests[1].started < 50);
  assert.equal(drawn.size, 499);
  assert.equal(page.data.mosaicProgress, '500 / 500');
  assert.equal(Object.keys(page._canvasCoverNodes).length, 0);
  cancel = true;
  loaded.length = 0;
  drawn.clear();
  page._canvasCoverNodes = {};
  await page.drawMosaicBatches(canvas, 'pinkBlue', mosaicSize(500));
  assert.ok(loaded.length <= 8);
  assert.equal(drawn.size, 0);
});

test('mosaic loads downloaded paths directly and falls back to image info when needed', async () => {
  const CanvasHelper = require('../utils/canvasHelper');
  const helper = new CanvasHelper({ createImage() {
    return { set src(path) { if (path.endsWith('bad')) this.onerror(); else this.onload(); } };
  } }, {}, {});
  let downloads = 0, infos = 0;
  helper._downloadFile = async url => { downloads++; return 'wxfile://' + url.split('/').pop(); };
  helper._getImageInfo = async () => { infos++; return { path: 'wxfile://ok' }; };
  const opt = { directLocal: true };
  await helper.loadImage('https://test.invalid/good', 1, opt);
  await helper.loadImage('https://test.invalid/good', 1, opt);
  assert.equal(downloads, 1);
  assert.equal(infos, 0);
  await helper.loadImage('https://test.invalid/bad', 1, opt);
  assert.equal(infos, 1);
});
