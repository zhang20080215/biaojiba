const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function withWxMock(fn) {
  const prevWx = global.wx;
  const store = Object.create(null);
  global.wx = {
    getStorageSync: (k) => (k in store ? store[k] : ''),
    setStorageSync: (k, v) => { store[k] = v; },
    removeStorageSync: (k) => { delete store[k]; },
    reportEvent: () => {},
  };
  try {
    return fn(store);
  } finally {
    if (prevWx === undefined) delete global.wx;
    else global.wx = prevWx;
  }
}

test('xpayProducts: annual plan is ¥49.90 and mergeForView respects server prices', () => {
  const xpayProducts = require('../utils/xpayProducts.js');
  const local = xpayProducts.listForView();
  const year = local.find((s) => s.sku === 'vip_year');
  assert.ok(year, 'vip_year exists');
  assert.equal(year.priceFen, 4990);
  assert.equal(year.priceText, '¥49.90');

  const merged = xpayProducts.mergeForView([
    { sku: 'vip_day', priceFen: 100, days: 1, configured: false, title: '天卡' },
    { sku: 'vip_year', priceFen: 4990, days: 365, configured: true, title: '年卡' },
    { sku: 'vip_forever', priceFen: 6880, lifetime: true, configured: true, title: '不限期', originalPriceFen: 9800, tagText: '早鸟价' },
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].sku, 'vip_year');
  assert.equal(merged[0].priceText, '¥49.90');
  assert.equal(merged[1].sku, 'vip_forever');
  assert.equal(merged[1].originalPriceText, '¥98.00');
  assert.equal(merged[1].tagText, '早鸟价');
});

test('xpayCreateOrder server PRODUCTS matches ¥49.90 annual price', () => {
  const src = fs.readFileSync(path.join(ROOT, 'cloudfunctions/xpayCreateOrder/index.js'), 'utf8');
  assert.match(src, /vip_year:\s*\{[^}]*goodsPrice:\s*4990/);
});

test('vipEntryGate: respects openid, grayRollout, and grayForceIn', () => {
  withWxMock(() => {
    delete require.cache[require.resolve('../utils/adFree.js')];
    delete require.cache[require.resolve('../utils/adFreePass.js')];
    delete require.cache[require.resolve('../utils/adConfig.js')];
    delete require.cache[require.resolve('../utils/vipEntryGate.js')];

    const adConfig = require('../utils/adConfig.js');
    const vipEntryGate = require('../utils/vipEntryGate.js');

    assert.equal(vipEntryGate.isVisible(''), false);
    assert.equal(vipEntryGate.isVisible('o_random_user_1'), false);
    assert.equal(vipEntryGate.isVisible('ozCMC7vB3JQinqbeqyXzY_7TwSMo'), true);

    adConfig.adConfig.grayRollout.vip_purchase = 100;
    assert.equal(vipEntryGate.isVisible('o_random_user_1'), true);

    adConfig.adConfig.grayRollout.vip_purchase = 0;
    adConfig.adConfig.grayForceIn.vip_purchase = [];
    assert.equal(vipEntryGate.isVisible('o_random_user_1'), false);
    assert.equal(vipEntryGate.isVisible('ozCMC7vB3JQinqbeqyXzY_7TwSMo'), false);
  });
});

test('getVipStatus returns success:false on non-not_found DB error to protect VIP cache', () => {
  const src = fs.readFileSync(path.join(ROOT, 'cloudfunctions/getVipStatus/index.js'), 'utf8');
  assert.match(src, /if \(!notFound\)[\s\S]*return\s*\{\s*success:\s*false/);
});

test('adFree does not grant local Pro benefits without a paid status in storage', () => {
  withWxMock(store => {
    const previousGetApp = global.getApp;
    const app = { globalData: { openid: '' } };
    global.getApp = () => app;
    try {
      delete require.cache[require.resolve('../utils/adFree.js')];
      const adFree = require('../utils/adFree.js');
      assert.equal(adFree.isAdFree(), false);
      app.globalData.openid = 'ozCMC7vB3JQinqbeqyXzY_7TwSMo';
      assert.equal(adFree.isAdFree(), false);
      assert.equal(adFree.getExpireAt(), null);
      assert.equal(store[adFree.STORAGE_KEY], undefined);
      app.globalData.openid = 'another-user';
      assert.equal(adFree.isAdFree(), false);
    } finally {
      global.getApp = previousGetApp;
    }
  });
});

test('guess games bypass rewarded video for Pro VIP users', () => {
  const posterJs = fs.readFileSync(path.join(ROOT, 'pages/guess/poster/index.js'), 'utf8');
  assert.match(posterJs, /require\(['"]\.\.\/\.\.\/\.\.\/utils\/adConfig['"]\)/);
  assert.match(posterJs, /if\s*\(!adConfig\.isAdFree\(\)\)\s*\{[\s\S]*ads\.showForReward/);

  const crossJs = fs.readFileSync(path.join(ROOT, 'pages/guess/cross/index.js'), 'utf8');
  assert.match(crossJs, /require\(['"]\.\.\/\.\.\/\.\.\/utils\/adConfig['"]\)/);
  assert.match(crossJs, /if\s*\(adConfig\.isAdFree\(\)\)\s*return\s+true/);
});

test('app registration, live ad clearing, and Pro VIP entry points are wired', () => {
  const appJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
  const allPages = [
    ...(appJson.pages || []),
    ...(appJson.subpackages || []).flatMap(pkg => (pkg.pages || []).map(p => `${pkg.root.replace(/\/$/, '')}/${p}`))
  ];
  assert.ok(allPages.includes('pages/vip/index'), 'pages/vip/index registered in app.json');

  const appJs = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  assert.match(appJs, /showRecordsAd/);
  assert.match(appJs, /showAdFreeTip/);
  assert.match(appJs, /pages\/vip\/index/);

  const hubWxml = fs.readFileSync(path.join(ROOT, 'templates/hub.wxml'), 'utf8');
  assert.match(hubWxml, /theme-toggle[\s\S]*hub-pro-pill[\s\S]*Pro会员/);
  assert.match(hubWxml, /pageKind === 'profile'[\s\S]*hub-pro-pill[\s\S]*data-from="profile"/);

  const overlaysWxml = fs.readFileSync(path.join(ROOT, 'templates/hub-overlays.wxml'), 'utf8');
  assert.match(overlaysWxml, /member-vip-row[\s\S]*data-from="panel"/);
});
