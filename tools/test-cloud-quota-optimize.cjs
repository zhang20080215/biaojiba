const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function clearModule(relPath) {
  delete require.cache[require.resolve(path.join(ROOT, relPath))];
}

function withWxEnv(setup, fn) {
  const prevWx = global.wx;
  const prevGetApp = global.getApp;
  const store = Object.create(null);
  const env = {
    store,
    dbQueries: [],
    fnCalls: [],
  };
  const dbCommand = {
    neq: v => ({ $neq: v }),
    gt: v => ({ $gt: v }),
  };
  global.wx = {
    getStorageSync: k => (k in store ? store[k] : ''),
    setStorageSync: (k, v) => { store[k] = v; },
    removeStorageSync: k => { delete store[k]; },
    reportEvent: () => {},
    cloud: {
      callFunction: async args => {
        env.fnCalls.push(args);
        if (setup && setup.onCallFunction) return setup.onCallFunction(args);
        return { result: { success: true } };
      },
      database: () => ({
        command: dbCommand,
        collection: col => {
          const state = { col, where: null, orderBy: null, limit: null };
          const q = {
            where(w) { state.where = w; return q; },
            orderBy(f, d) { state.orderBy = [f, d]; return q; },
            field() { return q; },
            limit(n) { state.limit = n; return q; },
            async get() {
              env.dbQueries.push(state);
              if (setup && setup.onDbGet) return setup.onDbGet(state);
              return { data: [{ cover: `cloud://env.bucket/${col}_covers/1.jpg` }] };
            }
          };
          return q;
        }
      })
    }
  };
  global.getApp = () => ({ globalData: { openid: 'o_test_user', theme: 'theme-green' } });
  return Promise.resolve()
    .then(() => fn(env))
    .finally(() => {
      if (prevWx === undefined) delete global.wx;
      else global.wx = prevWx;
      if (prevGetApp === undefined) delete global.getApp;
      else global.getApp = prevGetApp;
    });
}

test('hubPage.loadDynamicCovers: 24h 缓存命中 0 查库，新增主题只补差量，过期或 force 才全量刷新', async () => {
  await withWxEnv({}, async env => {
    clearModule('utils/adConfig.js');
    clearModule('utils/imageCacheManager.js');
    clearModule('utils/hubPage.js');
    const createHubPage = require('../utils/hubPage.js');
    const page = createHubPage('home');
    page.data = {
      ...page.data,
      activeTab: 'all',
      themes: [{ id: 'douban_movies', title: '豆瓣电影' }, { id: 'new_cloud_card', title: '新榜单' }],
    };
    page.setData = patch => Object.assign(page.data, patch);
    page.filterThemes = () => {};

    // 1. 首次无缓存：全量查库并写入时间戳
    await page.loadDynamicCovers();
    const firstBatchCount = env.dbQueries.length;
    assert.ok(firstBatchCount >= 25, '首次无缓存应全量查询硬编码动态封面主题');
    assert.ok(Number(env.store.categoryDynCoversTs) > 0, '应记录全量刷新时间戳');

    // 2. 缓存有效期内再次调用：0 次查库
    env.dbQueries.length = 0;
    await page.loadDynamicCovers();
    assert.equal(env.dbQueries.length, 0, '24h 缓存全命中时应 0 次查库');

    // 3. 云端新增 1 个主题：只补查这 1 个缺失项
    page._cloudThemeDocs = [{ cardId: 'new_cloud_card', theme: 'newCloudTheme', type: 'movie' }];
    await page.loadDynamicCovers();
    assert.equal(env.dbQueries.length, 1, '24h 缓存有效期内应只补查缺失的新主题');
    assert.equal(env.dbQueries[0].where.theme, 'newCloudTheme');

    // 4. 再调一次：新主题也进缓存，回归 0 次查库
    env.dbQueries.length = 0;
    await page.loadDynamicCovers();
    assert.equal(env.dbQueries.length, 0);

    // 5. 缓存过期超过 24h：触发全量刷新
    env.store.categoryDynCoversTs = Date.now() - 25 * 60 * 60 * 1000;
    await page.loadDynamicCovers();
    assert.equal(env.dbQueries.length, firstBatchCount + 1, '超过 24h 后应重新全量刷新');
  });
});

test('hubPage.loadCloudRegistry: 24h 缓存有效期内跳过 getThemeRegistry，force=true 才强制拉取', async () => {
  await withWxEnv({
    onCallFunction: async () => ({ result: { success: true, themes: [] } })
  }, async env => {
    clearModule('utils/themeRegistry.js');
    clearModule('utils/hubPage.js');
    const themeRegistry = require('../utils/themeRegistry.js');
    const createHubPage = require('../utils/hubPage.js');
    const page = createHubPage('home');
    page._mergeCloudThemes = () => false;

    // 写入新鲜缓存
    themeRegistry.writeAll([]);
    await page.loadCloudRegistry();
    assert.equal(env.fnCalls.length, 0, '缓存有效期内不应调用 getThemeRegistry');

    // 下拉刷新传 force=true
    await page.loadCloudRegistry(true);
    assert.equal(env.fnCalls.length, 1);
    assert.equal(env.fnCalls[0].name, 'getThemeRegistry');
  });
});

test('adConfig.fetchRemoteConfig 与 adFree.refresh: 热启动节流不重复请求，force=true 可立即刷新', async () => {
  await withWxEnv({
    onDbGet: async () => ({ data: [{ enabled: true, cloudImageThumb: true }] }),
    onCallFunction: async () => ({ result: { success: true, openid: 'o_test_user', isVip: false } })
  }, async env => {
    clearModule('utils/adFree.js');
    clearModule('utils/adFreePass.js');
    clearModule('utils/adConfig.js');
    const adConfig = require('../utils/adConfig.js');

    // 冷启动首次调用
    adConfig.fetchRemoteConfig();
    await adConfig.refreshAdFree();
    await new Promise(r => setImmediate(r));
    assert.equal(env.dbQueries.length, 1, '冷启动应查 1 次 app_config');
    assert.equal(env.fnCalls.length, 1, '冷启动应调 1 次 getVipStatus');

    // 热启动再次调用（节流期内）
    adConfig.fetchRemoteConfig();
    await adConfig.refreshAdFree();
    await new Promise(r => setImmediate(r));
    assert.equal(env.dbQueries.length, 1, '节流期内不应重复查 app_config');
    assert.equal(env.fnCalls.length, 1, '节流期内不应重复调 getVipStatus');

    // force=true 强制刷新
    adConfig.fetchRemoteConfig(true);
    await adConfig.refreshAdFree(true);
    await new Promise(r => setImmediate(r));
    assert.equal(env.dbQueries.length, 2, 'force=true 应立即查 app_config');
    assert.equal(env.fnCalls.length, 2, 'force=true 应立即调 getVipStatus');
  });
});

test('posterCovers.ensureCoverNodes: 会话内复用 tempFileURL 缓存，避免重复换链', async () => {
  clearModule('utils/posterCovers.js');
  const { ensureCoverNodes, clearTempUrlCache } = require('../utils/posterCovers.js');
  clearTempUrlCache();

  let tempCalls = 0;
  const loadedUrls = [];
  const getTempFileURL = async list => {
    tempCalls += 1;
    return { fileList: list.map(fileID => ({ fileID, tempFileURL: `https://cdn.example/${tempCalls}/${fileID}` })) };
  };

  const nodes1 = {};
  await ensureCoverNodes({
    movies: [{ key: 'm1', poster: 'cloud://env.bucket/movie_covers/1.jpg' }],
    nodes: nodes1,
    getTempFileURL,
    load: async url => { loadedUrls.push(url); return `img:${url}`; }
  });
  assert.equal(tempCalls, 1);

  // 模拟再次进入海报页（新的 nodes 对象，但同一会话内）
  const nodes2 = {};
  await ensureCoverNodes({
    movies: [{ key: 'm1', poster: 'cloud://env.bucket/movie_covers/1.jpg' }],
    nodes: nodes2,
    getTempFileURL,
    load: async url => { loadedUrls.push(url); return `img:${url}`; }
  });
  assert.equal(tempCalls, 1, '同一 fileID 在会话内应复用 tempFileURL 缓存，不重复调 getTempFileURL');
  assert.equal(loadedUrls[0], loadedUrls[1], '应传给 loader 完全相同的 URL 以命中本地文件缓存');
  clearTempUrlCache();
});

test('imageCacheManager: cloudImageThumb 开关控制 cloud:// 列表图是否转 HTTPS WebP 缩略图', async () => {
  await withWxEnv({}, async () => {
    clearModule('utils/adFree.js');
    clearModule('utils/adFreePass.js');
    clearModule('utils/adConfig.js');
    clearModule('utils/imageCacheManager.js');
    const adConfig = require('../utils/adConfig.js');
    const imageCacheManager = require('../utils/imageCacheManager.js');
    const raw = 'cloud://cloud1-abc.636c-cloud1-abc-123456/douban_covers/m1.jpg';

    // 默认关闭：*_covers/ 原样返回 cloud://
    assert.equal(adConfig.isCloudImageThumbEnabled(), false);
    assert.equal(imageCacheManager.getThumbnailUrl(raw, 'list'), raw);

    // 打开开关：list 走 HTTPS CDN + WebP 缩略图，poster 仍保持原图
    adConfig.adConfig.cloudImageThumb = true;
    assert.equal(
      imageCacheManager.getThumbnailUrl(raw, 'list'),
      'https://636c-cloud1-abc-123456.tcb.qcloud.la/douban_covers/m1.jpg?imageMogr2/thumbnail/240x/format/webp/quality/75'
    );
    assert.equal(imageCacheManager.getThumbnailUrl(raw, 'poster'), raw);
  });
});

test('getThemeHub/statsCache: 统计榜单时顺手采集榜首 cover（含奖项最新届），0 额外查库', async () => {
  const createStatsCache = require('../cloudfunctions/getThemeHub/statsCache.js');
  const logic = require('../cloudfunctions/getThemeHub/logic.js');
  let storedDoc = { rows: {} };
  const fakeDb = {
    command: { exists: v => ({ $exists: v }), neq: v => ({ $neq: v }) },
    createCollection: async () => {},
    collection: () => ({
      doc: () => ({
        get: async () => ({ data: storedDoc }),
        set: async ({ data }) => { storedDoc = data; }
      })
    }),
    runTransaction: async fn => fn({
      collection: () => ({
        doc: () => ({
          get: async () => ({ data: storedDoc }),
          set: async ({ data }) => { storedDoc = data; }
        })
      })
    })
  };
  const datasets = {
    movies: [
      { _id: 'm2', rank: 2, cover: 'cloud://env.bucket/movies_covers/2.jpg' },
      { _id: 'm1', rank: 1, cover: 'cloud://env.bucket/movies_covers/1.jpg' },
    ],
    oscar_movies: [
      { _id: 'o1', rank: 1, cover: 'cloud://env.bucket/oscar_covers/1929.jpg' },
      { _id: 'o97', rank: 97, cover: 'cloud://env.bucket/oscar_covers/2025.jpg' },
    ],
  };
  const scan = async col => (datasets[col] || []);
  const localCatalog = [
    { id: 'douban_movies', collection: 'movies', topFiltered: true },
    { id: 'oscar_movies', collection: 'oscar_movies', topFiltered: false },
  ];
  const statsCache = createStatsCache({
    db: fakeDb,
    localCatalog,
    logic,
    scan,
    count: async () => ({ users: 123, estimated: false }),
    now: () => Date.parse('2026-12-25T05:00:00Z'),
  });

  const first = await statsCache.read();
  assert.ok(first.refreshToken, '首次读取应拿到刷新锁');
  const computed = await statsCache.compute(first.refreshToken);
  assert.equal(computed.rows.douban_movies.cover, 'cloud://env.bucket/movies_covers/1.jpg');
  assert.equal(computed.rows.oscar_movies.cover, 'cloud://env.bucket/oscar_covers/2025.jpg');
});

test('hubPage._applyCoversFromStats: stats 带回全部封面后，新用户首次 loadDynamicCovers 0 查库', async () => {
  await withWxEnv({}, async env => {
    clearModule('utils/adConfig.js');
    clearModule('utils/imageCacheManager.js');
    clearModule('utils/hubPage.js');
    const createHubPage = require('../utils/hubPage.js');
    const page = createHubPage('home');
    page.setData = patch => Object.assign(page.data, patch);
    page.filterThemes = () => {};

    // 构造模拟的 getThemeHub 返回（覆盖所有动态封面主题）
    const rows = {};
    (page.data.themes || []).forEach(t => {
      rows[t.id] = { users: 100, valid: true, total: 250, cover: `cloud://env.bucket/${t.id}/1.jpg` };
    });
    page._applyCoversFromStats({ rows });
    assert.ok(Number(env.store.categoryDynCoversTs) > 0, '覆盖足够多主题时应写缓存时间戳');

    await page.loadDynamicCovers();
    assert.equal(env.dbQueries.length, 0, 'stats 已带回全部封面，新用户首次进首页应 0 次查库');
  });
});

test('externalCoverBase: 静态封面切流 COS（列表 WebP / 海报原图），用户上传路径保持云存储', async () => {
  await withWxEnv({}, async () => {
    clearModule('utils/adFree.js');
    clearModule('utils/adFreePass.js');
    clearModule('utils/adConfig.js');
    clearModule('utils/imageCacheManager.js');
    clearModule('utils/posterCovers.js');
    const adConfig = require('../utils/adConfig.js');
    const imageCacheManager = require('../utils/imageCacheManager.js');
    const { ensureCoverNodes, clearTempUrlCache } = require('../utils/posterCovers.js');
    clearTempUrlCache();

    adConfig.adConfig.cosCoverBase = 'https://biaojiba-1360913831.cos.ap-guangzhou.myqcloud.com';

    const staticCover = 'cloud://cloud1-abc.636c-cloud1-abc-123/douban_covers/m1.jpg';
    const userUpload = 'cloud://cloud1-abc.636c-cloud1-abc-123/daily_uploads/u1/p1.jpg';
    const dynamicCovers = [
      'cloud://cloud1-abc.636c-cloud1-abc-123/custom_list_covers/movie_37215318.jpg',
      'cloud://cloud1-abc.636c-cloud1-abc-123/daily_boxoffice_covers/u1_123.jpg',
      'cloud://cloud1-abc.636c-cloud1-abc-123/searched_movie_covers/m1.jpg',
      'cloud://cloud1-abc.636c-cloud1-abc-123/searched_book_covers/b1.jpg',
      'cloud://cloud1-abc.636c-cloud1-abc-123/douban_annual_covers/a1.jpg',
    ];

    assert.equal(
      imageCacheManager.getThumbnailUrl(staticCover, 'list'),
      'https://biaojiba-1360913831.cos.ap-guangzhou.myqcloud.com/douban_covers/m1.jpg?imageMogr2/thumbnail/240x/format/webp/quality/75'
    );
    assert.equal(
      imageCacheManager.getThumbnailUrl(staticCover, 'poster'),
      'https://biaojiba-1360913831.cos.ap-guangzhou.myqcloud.com/douban_covers/m1.jpg'
    );
    assert.equal(imageCacheManager.resolveExternalCoverUrl(userUpload, 'list'), '');
    for (const dyn of dynamicCovers) {
      assert.equal(imageCacheManager.resolveExternalCoverUrl(dyn, 'list'), '', `动态目录不应切到 COS: ${dyn}`);
    }

    // posterCovers 命中外部 COS 静态封面时跳过 getTempFileURL，非静态路径照常换链
    const tempRequested = [];
    const nodes = {};
    await ensureCoverNodes({
      movies: [
        { key: 's', poster: staticCover },
        { key: 'u', poster: userUpload },
      ],
      nodes,
      getTempFileURL: async list => {
        tempRequested.push(...list);
        return { fileList: list.map(fileID => ({ fileID, tempFileURL: 'https://tcb.tmp/' + fileID })) };
      },
      load: async url => `loaded:${url}`,
    });
    assert.deepEqual(tempRequested, [userUpload]);
    assert.equal(nodes.s, 'loaded:https://biaojiba-1360913831.cos.ap-guangzhou.myqcloud.com/douban_covers/m1.jpg');
    assert.equal(nodes.u, `loaded:https://tcb.tmp/${userUpload}`);
    clearTempUrlCache();
  });
});

test('sync-covers-to-cos: 提取静态封面路径并生成标准 COS v5 签名', () => {
  const syncCos = require('./sync-covers-to-cos.cjs');
  const map = new Map();
  syncCos.extractCloudUrlsFromText(
    JSON.stringify([
      'cloud://env.636c-env-123/douban_covers/a.jpg',
      'cloud://env.636c-env-123/category_covers/icon.jpg',
      'cloud://env.636c-env-123/user_avatars/u1.jpg',
    ]),
    map
  );
  assert.deepEqual([...map.keys()].sort(), ['category_covers/icon.jpg', 'douban_covers/a.jpg']);

  const auth = syncCos.signCosRequest({
    method: 'PUT',
    pathname: '/douban_covers/a.jpg',
    host: 'biaojiba-1360913831.cos.ap-guangzhou.myqcloud.com',
    secretId: 'AKID_TEST',
    secretKey: 'SECRET_TEST',
    nowSec: 1700000000,
  });
  assert.match(auth, /^q-sign-algorithm=sha1&q-ak=AKID_TEST&q-sign-time=1699999940;1700000600&q-key-time=1699999940;1700000600&q-header-list=host&q-url-param-list=&q-signature=[0-9a-f]{40}$/);
});



test('P0-1/P0-3: COS 失败先回退原始 cloud://，连续 5 张失败触发会话熔断', async () => {
  await withWxEnv({}, async () => {
    clearModule('utils/adFree.js');
    clearModule('utils/adFreePass.js');
    clearModule('utils/adConfig.js');
    clearModule('utils/imageCacheManager.js');
    const adConfig = require('../utils/adConfig.js');
    const imageCacheManager = require('../utils/imageCacheManager.js');
    imageCacheManager.resetExternalCoverCircuit();
    adConfig.adConfig.cosCoverBase = 'https://biaojiba-1360913831.cos.ap-guangzhou.myqcloud.com';

    const raw = 'cloud://env.bucket/movie_covers/m1.jpg';
    const cosUrl = imageCacheManager.getThumbnailUrl(raw, 'list');
    assert.ok(cosUrl.startsWith('https://biaojiba-1360913831.cos.ap-guangzhou.myqcloud.com/'));

    const item = { cover: raw, thumbCover: cosUrl, originalCover: 'https://douban.example/1.jpg' };
    const fallback1 = imageCacheManager.nextFallbackUrl(item, cosUrl, 'placeholder');
    assert.equal(fallback1, raw);
    assert.equal(imageCacheManager.resolveExternalCoverUrl(raw, 'list'), '');

    for (let i = 2; i <= 5; i++) {
      imageCacheManager.markExternalCoverFailed(`https://biaojiba-1360913831.cos.ap-guangzhou.myqcloud.com/movie_covers/m${i}.jpg`);
    }
    assert.equal(imageCacheManager.isExternalCoverCircuitOpen(), true);
    assert.equal(imageCacheManager.resolveExternalCoverUrl('cloud://env.bucket/movie_covers/fresh.jpg', 'list'), '');
    imageCacheManager.resetExternalCoverCircuit();
  });
});

test('P0-1: posterCovers 在 COS 加载失败时当场回退微信云存储 getTempFileURL 重试', async () => {
  await withWxEnv({}, async () => {
    clearModule('utils/adFree.js');
    clearModule('utils/adFreePass.js');
    clearModule('utils/adConfig.js');
    clearModule('utils/imageCacheManager.js');
    clearModule('utils/posterCovers.js');
    const adConfig = require('../utils/adConfig.js');
    const imageCacheManager = require('../utils/imageCacheManager.js');
    const { ensureCoverNodes, clearTempUrlCache } = require('../utils/posterCovers.js');
    imageCacheManager.resetExternalCoverCircuit();
    clearTempUrlCache();

    adConfig.adConfig.cosCoverBase = 'https://biaojiba-1360913831.cos.ap-guangzhou.myqcloud.com';
    const raw = 'cloud://env.bucket/movie_covers/missing_on_cos.jpg';
    const nodes = {};
    let tempCalls = 0;
    await ensureCoverNodes({
      movies: [{ key: 'a', poster: raw }],
      nodes,
      getTempFileURL: async list => {
        tempCalls += 1;
        return { fileList: list.map(fileID => ({ fileID, tempFileURL: 'https://tcb.fallback/' + fileID })) };
      },
      load: async url => {
        if (url.includes('cos.ap-guangzhou')) throw new Error('COS 404');
        return 'ok:' + url;
      }
    });
    assert.equal(tempCalls, 1, 'COS 失败后应自动回退调 getTempFileURL');
    assert.equal(nodes.a, `ok:https://tcb.fallback/${raw}`);
    imageCacheManager.resetExternalCoverCircuit();
    clearTempUrlCache();
  });
});

test('P0-1/P0-3: hubPage onCoverError 先回退 cloud://，清空 cosCoverBase 后可见卡片立即重算', async () => {
  await withWxEnv({}, async () => {
    clearModule('utils/adFree.js');
    clearModule('utils/adFreePass.js');
    clearModule('utils/adConfig.js');
    clearModule('utils/imageCacheManager.js');
    clearModule('utils/hubPage.js');
    const adConfig = require('../utils/adConfig.js');
    const imageCacheManager = require('../utils/imageCacheManager.js');
    imageCacheManager.resetExternalCoverCircuit();
    adConfig.adConfig.cosCoverBase = 'https://biaojiba-1360913831.cos.ap-guangzhou.myqcloud.com';

    const createHubPage = require('../utils/hubPage.js');
    const page = createHubPage('home');
    const raw = 'cloud://env.bucket/movie_covers/1.jpg';
    const cos = imageCacheManager.resolveExternalCoverUrl(raw, 'list', 240);
    page.data = {
      ...page.data,
      activeTab: 'all',
      themes: [
        { id: 'douban_movies', dynamicCover: { cover: cos, rawCover: raw } },
        { id: 'imdb_movies', dynamicCover: { cover: cos, rawCover: raw } },
      ],
    };
    page.setData = patch => Object.assign(page.data, patch);
    page.filterThemes = () => {};

    page.onCoverError({ currentTarget: { dataset: { id: 'douban_movies' } } });
    assert.equal(page.data.themes[0].dynamicCover.cover, raw);

    adConfig.adConfig.cosCoverBase = '';
    page._refreshDisplayedCovers();
    assert.equal(page.data.themes[1].dynamicCover.cover, raw);
    imageCacheManager.resetExternalCoverCircuit();
  });
});

test('P1-8: adFree.refresh(true) 遇到在途旧请求时，等旧请求结束后追加新查询不复用旧结果', async () => {
  let resolveFirst;
  let calls = 0;
  await withWxEnv({
    onCallFunction: () => {
      calls += 1;
      if (calls === 1) {
        return new Promise(r => { resolveFirst = r; });
      }
      return Promise.resolve({ result: { success: true, openid: 'o_vip', isVip: true, expireAt: null } });
    }
  }, async () => {
    clearModule('utils/adFree.js');
    const adFree = require('../utils/adFree.js');

    const p1 = adFree.refresh(false);
    const p2 = adFree.refresh(true);
    resolveFirst({ result: { success: true, openid: 'o_vip', isVip: false, expireAt: null } });
    await Promise.all([p1, p2]);

    assert.equal(calls, 2, '强制刷新应在旧请求结束后追加第二次查询');
    assert.equal(adFree.isAdFree(), true, '应拿到最新会员状态而非支付前的 false');
  });
});

test('P2-1: canvasHelper.getCloudTempUrl 自动 50 个微批量合并 + 50 分钟缓存 + COS 直连', async () => {
  const tempBatches = [];
  await withWxEnv({}, async () => {
    global.wx.cloud.getTempFileURL = async ({ fileList }) => {
      tempBatches.push(fileList.length);
      return {
        fileList: fileList.map(item => ({
          fileID: item.fileID,
          tempFileURL: 'https://tcb.batch/' + item.fileID,
        })),
      };
    };
    clearModule('utils/adFree.js');
    clearModule('utils/adFreePass.js');
    clearModule('utils/adConfig.js');
    clearModule('utils/imageCacheManager.js');
    clearModule('utils/canvasHelper.js');
    const adConfig = require('../utils/adConfig.js');
    const imageCacheManager = require('../utils/imageCacheManager.js');
    const CanvasHelper = require('../utils/canvasHelper.js');
    imageCacheManager.resetExternalCoverCircuit();
    const helper = new CanvasHelper(null, null, {});

    // 1. 未开 COS 时：60 个并发请求自动合并成 50 + 10 两次批量换链
    const ids = Array.from({ length: 60 }, (_, i) => `cloud://env.bucket/movie_covers/p${i}.jpg`);
    const urls = await Promise.all(ids.map(id => helper.getCloudTempUrl(id)));
    assert.deepEqual(tempBatches, [50, 10]);
    assert.equal(urls[0], 'https://tcb.batch/cloud://env.bucket/movie_covers/p0.jpg');

    // 2. 再次请求同一批：全部命中会话缓存，0 次换链
    await Promise.all(ids.map(id => helper.getCloudTempUrl(id)));
    assert.deepEqual(tempBatches, [50, 10]);

    // 3. 开启 COS 后：新静态封面直连 COS，0 次微信换链
    adConfig.adConfig.cosCoverBase = 'https://biaojiba-1360913831.cos.ap-guangzhou.myqcloud.com';
    const cosUrl = await helper.getCloudTempUrl('cloud://env.bucket/movie_covers/new_cos.jpg');
    assert.equal(cosUrl, 'https://biaojiba-1360913831.cos.ap-guangzhou.myqcloud.com/movie_covers/new_cos.jpg');
    assert.deepEqual(tempBatches, [50, 10]);
  });
});

test('P2-3: dataLoader 跨榜单共享 3 分钟 Marks 会话缓存，标记变更后立即失效', async () => {
  await withWxEnv({
    onCallFunction: async req => {
      if (req.data && req.data.marksOnly) {
        return { result: { success: true, marks: [{ movieId: 'm1', status: 'watched' }], listVersion: 'v1' } };
      }
      return {
        result: {
          success: true,
          movies: [{ _id: 'm1', title: '肖申克的救赎' }],
          marks: [{ movieId: 'm1', status: 'watched' }],
          listVersion: 'v1',
        },
      };
    },
  }, async env => {
    clearModule('utils/dataLoader.js');
    clearModule('utils/markSync.js');
    const dataLoader = require('../utils/dataLoader.js');
    const markSync = require('../utils/markSync.js');
    dataLoader.invalidateMarksCache();

    // 预置两个不同电影榜单的 24h 本地条目缓存
    env.store.cache_movies_douban = { ts: Date.now(), version: 'v1', data: [{ _id: 'm1', title: 'A' }] };
    env.store.cache_movies_imdb = { ts: Date.now(), version: 'v1', data: [{ _id: 'm2', title: 'B' }] };

    // 1. 打开第 1 个榜单：拉 1 次 marksOnly 并写入共享会话缓存
    const r1 = await dataLoader.loadMoviesData('douban', 'o_user_1', false, {}, { silent: true });
    assert.equal(r1.marks.length, 1);
    assert.equal(env.fnCalls.length, 1);

    // 2. 紧接着打开第 2 个电影榜单：命中共享 Marks 缓存，0 次云函数调用
    const r2 = await dataLoader.loadMoviesData('imdb', 'o_user_1', false, {}, { silent: true });
    assert.equal(r2.marks.length, 1);
    assert.equal(env.fnCalls.length, 1, '3 分钟内连续切不同电影榜单应复用共享 Marks 缓存');

    // 3. 发生标记同步（markSync.sync）后缓存立即失效，再进榜单会重新拉取最新标记
    markSync.sync('m1', 'wish');
    const callsAfterSync = env.fnCalls.length;
    await dataLoader.loadMoviesData('imdb', 'o_user_1', false, {}, { silent: true });
    assert.equal(env.fnCalls.length, callsAfterSync + 1, '标记写入后共享 Marks 缓存应立即失效');
  });
});
