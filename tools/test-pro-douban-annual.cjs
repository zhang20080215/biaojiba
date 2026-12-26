const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function clearModule(rel) {
  delete require.cache[require.resolve(path.join(ROOT, rel))];
}

function withWxMock(fn) {
  const prevWx = global.wx;
  const prevGetApp = global.getApp;
  const store = Object.create(null);
  const modals = [];
  const navs = [];
  global.wx = {
    getStorageSync: k => (k in store ? store[k] : ''),
    setStorageSync: (k, v) => { store[k] = v; },
    removeStorageSync: k => { delete store[k]; },
    reportEvent: () => {},
    showModal: opts => {
      if (opts && typeof opts.confirmText === 'string' && opts.confirmText.length > 4) {
        throw new Error(`showModal:fail confirmText exceeds 4 chars: "${opts.confirmText}"`);
      }
      if (opts && typeof opts.cancelText === 'string' && opts.cancelText.length > 4) {
        throw new Error(`showModal:fail cancelText exceeds 4 chars: "${opts.cancelText}"`);
      }
      modals.push(opts);
      if (opts && typeof opts.success === 'function') opts.success({ confirm: true });
    },
    navigateTo: opts => { navs.push(opts.url); },
  };
  global.getApp = () => ({ globalData: { openid: 'o_normal_user' } });
  try {
    return fn({ store, modals, navs });
  } finally {
    if (prevWx === undefined) delete global.wx;
    else global.wx = prevWx;
    if (prevGetApp === undefined) delete global.getApp;
    else global.getApp = prevGetApp;
  }
}

test('proListGate: 普通榜单放行；Pro 专属榜单对非 Pro 拦截并按灰度引导开通，Pro 会员直接放行', () => {
  withWxMock(({ modals, navs }) => {
    clearModule('utils/adFree.js');
    clearModule('utils/adFreePass.js');
    clearModule('utils/adConfig.js');
    clearModule('utils/vipEntryGate.js');
    clearModule('utils/openidWaiter.js');

    const adConfig = require('../utils/adConfig.js');
    const proListGate = require('../utils/vipEntryGate.js');

    // 1. 普通榜单直接放行
    assert.equal(proListGate.ensureProListAccess({ data: { theme: 'letterboxd500', cfg: { title: 'Letterboxd', proOnly: false } } }, '标记'), true);
    assert.equal(modals.length, 0);

    // 2. Pro 榜单 + 非 Pro + 灰度未开：拦截，仅提示不跳转
    adConfig.adConfig.grayRollout.vip_purchase = 0;
    adConfig.adConfig.grayForceIn.vip_purchase = [];
    const page = { data: { theme: 'doubanAnnualMovies', openid: 'o_normal_user', cfg: { title: '豆瓣年度电影', proOnly: true } } };
    assert.equal(proListGate.ensureProListAccess(page, '标记观影进度'), false);
    assert.equal(modals.length, 1);
    assert.equal(modals[0].showCancel, false);
    assert.equal(navs.length, 0);

    // 3. Pro 榜单 + 非 Pro + 灰度开启：拦截并引导跳转 /pages/vip/index
    adConfig.adConfig.grayRollout.vip_purchase = 100;
    assert.equal(proListGate.ensureProListAccess(page, '生成专属海报'), false);
    assert.equal(modals.length, 2);
    assert.equal(modals[1].showCancel, true);
    assert.equal(navs[0], '/pages/vip/index?from=pro_list_doubanAnnualMovies');

    // 4. Pro 会员直接放行
    const prevIsAdFree = adConfig.isAdFree;
    adConfig.isAdFree = () => true;
    try {
      assert.equal(proListGate.ensureProListAccess(page, '标记观影进度'), true);
    } finally {
      adConfig.isAdFree = prevIsAdFree;
    }
  });
});

test('发版前未硬编码注册，且支持通过 theme_registry 免发版动态注册 Pro 榜单', () => {
  // 1. 硬编码表不包含这两个榜单（发版前对线上用户不可见）
  const catalog = require('../utils/themeCatalog.js');
  assert.equal(catalog.some(t => t.id === 'douban_annual_movies' || t.id === 'douban_annual_books'), false);
  const { THEME_CONFIG: movieHardcoded } = require('../utils/genericThemeConfig.js');
  const { THEME_CONFIG: bookHardcoded } = require('../utils/genericBookThemeConfig.js');
  assert.equal('doubanAnnualMovies' in movieHardcoded, false);
  assert.equal('doubanAnnualBooks' in bookHardcoded, false);

  // 2. 写入 theme_registry 缓存后，客户端自动识别 proOnly、配置与路由
  const registryDocs = require('./douban-annual-seed/doubanAnnual.registry.json');
  assert.equal(registryDocs.length, 2);
  withWxMock(() => {
    clearModule('utils/themeRegistry.js');
    clearModule('utils/genericThemeConfig.js');
    clearModule('utils/genericBookThemeConfig.js');
    clearModule('utils/dataLoader.js');

    const themeRegistry = require('../utils/themeRegistry.js');
    themeRegistry.writeAll(registryDocs);

    const movieCfg = require('../utils/genericThemeConfig.js').getThemeConfig('doubanAnnualMovies');
    const bookCfg = require('../utils/genericBookThemeConfig.js').getThemeConfig('doubanAnnualBooks');
    assert.equal(movieCfg.title, '豆瓣年度电影');
    assert.equal(movieCfg.proOnly, true);
    assert.equal(movieCfg.showEdition, true);
    assert.equal(movieCfg.catalogType, 'movie');
    assert.equal(movieCfg.useCache, true);

    assert.equal(bookCfg.title, '豆瓣年度书籍');
    assert.equal(bookCfg.proOnly, true);
    assert.equal(bookCfg.showEdition, true);
    assert.equal(bookCfg.source, 'doubanAnnualBooks');
    assert.equal(bookCfg.catalogType, 'book');
    assert.equal(bookCfg.useCache, true);

    // 自建清单保持 useCache: false，普通内置通用榜单默认 useCache: true
    assert.equal(require('../utils/genericThemeConfig.js').getThemeConfig('customMovie').useCache, false);
    assert.equal(require('../utils/genericBookThemeConfig.js').getThemeConfig('customBook').useCache, false);
    assert.equal(require('../utils/genericThemeConfig.js').getThemeConfig('letterboxd500').useCache, true);
    assert.equal(require('../utils/genericBookThemeConfig.js').getThemeConfig('maodun').useCache, true);

    // 验证 hubPage._buildCloudCard 透传 proOnly
    clearModule('utils/hubPage.js');
    const createHubPage = require('../utils/hubPage.js');
    const opts = createHubPage('discover');
    const movieCard = opts._buildCloudCard.call(opts, registryDocs[0]);
    const bookCard = opts._buildCloudCard.call(opts, registryDocs[1]);
    assert.equal(movieCard.proOnly, true);
    assert.equal(movieCard.url, '/pages/genericList/list/list?theme=doubanAnnualMovies');
    assert.equal(bookCard.proOnly, true);
    assert.equal(bookCard.url, '/pages/genericBookList/list/list?theme=doubanAnnualBooks');
  });

  // 3. 种子数据完整性校验
  const movies = require('./douban-annual-seed/doubanAnnualMovies.json');
  const books = require('./douban-annual-seed/doubanAnnualBooks.json');
  assert.ok(movies.length >= 800, '电影种子应含 12 年完整分榜（含冷门佳片/类型榜）');
  assert.ok(books.length >= 1200, '书籍种子应含 12 年完整分榜（含文学/社科/推理等）');
  assert.ok(movies.some(m => /冷门佳片/.test(m.edition)), '电影种子应包含冷门佳片');
  assert.ok(books.some(b => /中国文学/.test(b.edition)), '书籍种子应包含中国文学等细分榜');
  assert.ok(movies.every((m, i) => m.rank === i + 1 && m.doubanId && m.edition));
  assert.ok(books.every((b, i) => b.rank === i + 1 && b.doubanId && b.edition));
});
