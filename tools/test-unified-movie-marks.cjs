const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const unifiedMarks = require('./unified-marks/unifiedMarks.js');
const hubLogic = require('../cloudfunctions/getThemeHub/logic.js');

const ROOT = path.resolve(__dirname, '..');

function createCloudBaseMockDb(hooks = {}) {
  const store = new Map();
  const colReads = new Map();
  let reads = 0;
  let writes = 0;
  const REMOVE_TOKEN = Symbol('REMOVE');
  const SET_TAG = Symbol('SET');
  const INC_TAG = Symbol('INC');
  const command = {
    remove: () => REMOVE_TOKEN,
    set: (val) => ({ [SET_TAG]: true, value: val }),
    inc: (n) => ({ [INC_TAG]: true, value: n }),
    gt: (v) => ({ $gt: v }),
    neq: (v) => ({ $neq: v }),
    in: (arr) => ({ $in: arr }),
    exists: (b) => ({ $exists: b }),
    and: (arr) => ({ $and: arr }),
  };

  function getCol(name) {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name);
  }

  function bumpRead(name) {
    reads++;
    colReads.set(name, (colReads.get(name) || 0) + 1);
  }

  function matchCondition(doc, cond) {
    if (!cond || typeof cond !== 'object') return true;
    for (const [k, expected] of Object.entries(cond)) {
      const actual = doc[k];
      if (expected && typeof expected === 'object') {
        if ('$neq' in expected) {
          if (actual === expected.$neq) return false;
          continue;
        }
        if ('$gt' in expected) {
          if (!(actual > expected.$gt)) return false;
          continue;
        }
        if ('$in' in expected) {
          if (!expected.$in.includes(actual)) return false;
          continue;
        }
        if ('$exists' in expected) {
          const exists = actual !== undefined;
          if (exists !== expected.$exists) return false;
          continue;
        }
        if ('$and' in expected) {
          if (!expected.$and.every(sub => matchCondition(doc, sub))) return false;
          continue;
        }
      }
      if (actual !== expected) return false;
    }
    return true;
  }

  // 真实模拟 CloudBase MongoDB 合并语义：普通对象按字段深合并，只有 _.set(val) 才整项替换（捕获 P0-08）
  function applyPathUpdate(target, dottedKey, value) {
    const parts = dottedKey.split('.');
    let cur = target;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
      cur = cur[parts[i]];
    }
    const last = parts[parts.length - 1];
    if (value === REMOVE_TOKEN) {
      delete cur[last];
    } else if (value && value[SET_TAG]) {
      cur[last] = JSON.parse(JSON.stringify(value.value));
    } else if (value && value[INC_TAG]) {
      cur[last] = (typeof cur[last] === 'number' ? cur[last] : 0) + value.value;
    } else if (value && typeof value === 'object' && !Array.isArray(value) && cur[last] && typeof cur[last] === 'object') {
      cur[last] = { ...cur[last], ...JSON.parse(JSON.stringify(value)) };
    } else {
      cur[last] = JSON.parse(JSON.stringify(value));
    }
  }

  const db = {
    command,
    collection(name) {
      const col = getCol(name);
      return {
        where(cond) {
          return {
            orderBy() { return this; },
            field() { return this; },
            skip() { return this; },
            limit() { return this; },
            async count() {
              bumpRead(name);
              const total = Array.from(col.values()).filter(v => matchCondition(v, cond)).length;
              return { total };
            },
            async get() {
              bumpRead(name);
              if (hooks.onWhereGet) {
                const override = await hooks.onWhereGet(name, cond);
                if (override !== undefined) return override;
              }
              const list = Array.from(col.values())
                .filter(v => matchCondition(v, cond))
                .map(v => JSON.parse(JSON.stringify(v)));
              return { data: list };
            },
            async update({ data }) {
              writes++;
              if (hooks.onWhereUpdate) {
                const override = await hooks.onWhereUpdate(name, cond, data, col);
                if (override !== undefined) return override;
              }
              let updated = 0;
              for (const cur of col.values()) {
                if (!matchCondition(cur, cond)) continue;
                for (const [k, v] of Object.entries(data)) applyPathUpdate(cur, k, v);
                updated++;
              }
              return { stats: { updated } };
            },
          };
        },
        async add({ data }) {
          writes++;
          const id = data._id || ('id_' + (col.size + 1));
          if (col.has(id)) {
            const err = new Error('E11000 duplicate key error');
            err.errCode = -502001;
            throw err;
          }
          col.set(id, JSON.parse(JSON.stringify({ ...data, _id: id })));
          return { _id: id };
        },
        doc(id) {
          return {
            async get() {
              bumpRead(name);
              if (hooks.onDocGet) {
                const override = await hooks.onDocGet(name, id);
                if (override !== undefined) return override;
              }
              if (!col.has(id)) {
                const err = new Error(`document with _id ${id} does not exist`);
                err.errCode = -1;
                throw err;
              }
              return { data: JSON.parse(JSON.stringify(col.get(id))) };
            },
            async update({ data }) {
              writes++;
              if (hooks.onDocUpdate) {
                const override = await hooks.onDocUpdate(name, id, data);
                if (override !== undefined) return override;
              }
              if (!col.has(id)) {
                return { stats: { updated: 0 } };
              }
              const cur = col.get(id);
              for (const [k, v] of Object.entries(data)) applyPathUpdate(cur, k, v);
              return { stats: { updated: 1 } };
            },
          };
        },
      };
    },
  };

  return {
    db,
    command,
    getCounts: () => ({ reads, writes }),
    getColReads: (name) => colReads.get(name) || 0,
    getDoc: (col, id) => getCol(col).get(id),
    setDoc: (col, id, doc) => getCol(col).set(id, doc),
  };
}

test('P0-08: 手动改标用 _.set 整项替换清除 imp，豆瓣撤销不会误删手动修改的标记', async () => {
  const { db, command, getDoc, setDoc } = createCloudBaseMockDb();
  const openid = 'o_p08_user';
  setDoc('user_movie_marks', openid, { _id: openid, rev: 1, marks: {}, legacy: {}, migrated: true });

  // 豆瓣导入新增 2 部
  await unifiedMarks.importDoubanEntriesToUnified(db, command, openid, [
    { doubanId: '1292052', status: 'watched', markedAt: '2026-10-01T00:00:00.000Z' },
    { doubanId: '1291546', status: 'watched', markedAt: '2026-10-02T00:00:00.000Z' },
  ], 'imp_job_1');

  // 用户手动把 1292052 改成 wish
  await unifiedMarks.upsertUserMovieMarks(db, command, openid, [
    { doubanId: '1292052', status: 'wish' },
  ]);
  assert.equal(getDoc('user_movie_marks', openid).marks['1292052'].imp, undefined);

  // 撤销导入：1291546 被删，1292052 保留用户手动改成的 wish！
  const undoRes = await unifiedMarks.undoDoubanImportInUnified(db, command, openid, 'imp_job_1');
  assert.equal(undoRes.removed, 1);
  assert.equal(getDoc('user_movie_marks', openid).marks['1292052'].s, 'i');
  assert.equal('1291546' in getDoc('user_movie_marks', openid).marks, false);
});

test('P0-02/03/05: 并发迁移不互相覆盖，较新 unwatched 不复活，已迁移用户回滚到 0% 仍锁定统一表', async () => {
  const { db, setDoc } = createCloudBaseMockDb();
  const openid = 'o_concurrent';
  // 历史 Marks：同一部电影较旧 watched、较新 unwatched（应保持未标）
  setDoc('Marks', 'm1', { _id: 'm1', openid, movieId: 'movie_肖申克的救赎_', doubanId: '1292052', status: 'watched', marked_at: '2025-01-01T00:00:00.000Z' });
  setDoc('Marks', 'm2', { _id: 'm2', openid, movieId: 'movie_肖申克的救赎_', doubanId: '1292052', status: 'unwatched', marked_at: '2026-01-01T00:00:00.000Z' });
  setDoc('Marks', 'm3', { _id: 'm3', openid, movieId: 'oscar_35021438', status: 'watched', marked_at: '2026-02-01T00:00:00.000Z' });

  unifiedMarks._resetCacheForTest();
  const [r1, r2] = await Promise.all([
    unifiedMarks.ensureUserMigrated(db, openid),
    unifiedMarks.ensureUserMigrated(db, openid),
  ]);
  assert.equal(r1.migrated, true);
  assert.equal(r2.migrated, true);
  assert.equal('1292052' in r1.marks, false, '较新 unwatched 不应让旧 watched 复活');
  assert.equal(r1.marks['35021438'].s, 'w');

  // 开启过灰度后（unifiedMovieMarksActive: true）即使灰度降回 0%，已迁移用户仍固定读统一表（P0-05）
  setDoc('app_config', 'cfg1', {
    _id: 'cfg1',
    key: 'ad_config',
    unifiedMovieMarksActive: true,
    grayRollout: { unified_movie_marks: 0 },
    grayForceIn: {},
  });
  unifiedMarks._resetCacheForTest();
  const auth = await unifiedMarks.resolveUserAuthority(db, openid);
  assert.equal(auth.mode, 'unified');
});

test('P0-10 & P1-04 & P1-10: 个人进度汇总带 openid 正常计入，点号 legacy 键读写一致，非法状态被拒绝', async () => {
  const { db, command, getDoc, setDoc } = createCloudBaseMockDb();
  const openid = 'o_hub_user';
  setDoc('user_movie_marks', openid, { _id: openid, rev: 1, marks: {}, legacy: {}, migrated: true });

  // 点号 key 写入与读取（P1-04）
  await unifiedMarks.upsertUserMovieMarks(db, command, openid, [
    { doubanId: '1292052', status: 'watched' },
    { legacyMovieId: 'imdb.A.B', status: 'wish' },
  ]);
  const doc = getDoc('user_movie_marks', openid);
  const synth = unifiedMarks.synthesizeMarksForMovies(
    doc.marks,
    [{ _id: 'm_1', doubanId: '1292052' }, { _id: 'imdb.A.B' }],
    doc.legacy,
    openid
  );
  const summary = hubLogic.summarize({ id: 'imdb_movies', marksCollection: 'Marks' }, ['m_1', 'imdb.A.B'], synth);
  assert.equal(summary.done, 1);
  assert.equal(summary.wish, 1);

  // 非法状态抛出错误而不是静默删除（P1-10）
  await assert.rejects(
    () => unifiedMarks.upsertUserMovieMarks(db, command, openid, [{ doubanId: '1292052', status: 'watche' }]),
    /不支持的标记状态/
  );
  assert.equal(getDoc('user_movie_marks', openid).marks['1292052'].s, 'w');
});

test('R1: 无 wxContext.OPENID 或伪造 openid 时，batchUpdateMarks 拒绝，读函数零私密查询', async () => {
  const { db, getColReads, setDoc } = createCloudBaseMockDb();
  setDoc('app_config', 'cfg1', { _id: 'cfg1', key: 'ad_config', unifiedMovieMarksActive: true, grayRollout: { unified_movie_marks: 100 } });
  setDoc('user_movie_marks', 'victim', { _id: 'victim', rev: 1, migrated: true, marks: { '1292052': { s: 'w', t: 1 } } });

  // batchUpdateMarks: 无 OPENID 拒绝
  const batchCtx = {
    exports: {},
    console: { error() {}, warn() {} },
    require: p => p === './unifiedMarks' ? unifiedMarks : ({ init() {}, database: () => db, getWXContext: () => ({}) }),
  };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'cloudfunctions/batchUpdateMarks/index.js'), 'utf8'), batchCtx);
  const b1 = await batchCtx.exports.main({ openid: 'victim', movieIds: ['m1'], status: 'watched' });
  assert.equal(b1.success, false);
  assert.match(b1.error, /无权操作/);

  // getThemeMovies: 无 OPENID 不得读取 victim 的 user_movie_marks 或 Marks
  setDoc('generic_theme_movies', 'm1', { _id: 'm1', theme: 'test_t', doubanId: '1292052', title: '肖申克' });
  const gtmCtx = {
    exports: {},
    console: { error() {}, warn() {} },
    require: p => p === './unifiedMarks' ? unifiedMarks : ({ init() {}, database: () => db, getWXContext: () => ({}) }),
  };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'cloudfunctions/getThemeMovies/index.js'), 'utf8'), gtmCtx);
  const g1 = await gtmCtx.exports.main({ theme: 'test_t', openid: 'victim' });
  assert.equal(g1.success, true);
  assert.deepEqual(Array.from(g1.marks), []);
  assert.equal(getColReads('user_movie_marks'), 0);
  assert.equal(getColReads('Marks'), 0);
});

test('R2: 0% 灰度且未激活时 0 次读 user_movie_marks；非文档缺失的数据库异常必须抛错而非静默降级', async () => {
  const { db, getColReads, setDoc } = createCloudBaseMockDb();
  setDoc('app_config', 'cfg1', { _id: 'cfg1', key: 'ad_config', grayRollout: { unified_movie_marks: 0 }, grayForceIn: {} });
  unifiedMarks._resetCacheForTest();
  const auth = await unifiedMarks.resolveUserAuthority(db, 'o_normal_user');
  assert.equal(auth.mode, 'legacy');
  assert.equal(getColReads('user_movie_marks'), 0, '0% 灰度未激活时不应产生任何 user_movie_marks 读请求');

  // 模拟数据库网关返回 "database endpoint not found"（非文档不存在错误）
  const errMock = createCloudBaseMockDb({
    onDocGet: async (colName) => {
      if (colName === 'user_movie_marks') throw new Error('database endpoint not found');
    },
  });
  errMock.setDoc('app_config', 'cfg1', { _id: 'cfg1', key: 'ad_config', unifiedMovieMarksActive: true, grayRollout: { unified_movie_marks: 0 } });
  unifiedMarks._resetCacheForTest();
  await assert.rejects(
    () => unifiedMarks.resolveUserAuthority(errMock.db, 'o_any'),
    /database endpoint not found/
  );
});

test('R3: parseMarkAction 拒绝数组、对象、undefined、数字等非法 status', () => {
  assert.equal(unifiedMarks.parseMarkAction([]).valid, false);
  assert.equal(unifiedMarks.parseMarkAction(['wish']).valid, false);
  assert.equal(unifiedMarks.parseMarkAction({}).valid, false);
  assert.equal(unifiedMarks.parseMarkAction(undefined).valid, false);
  assert.equal(unifiedMarks.parseMarkAction(123).valid, false);
  assert.equal(unifiedMarks.parseMarkAction('watche').valid, false);
  assert.deepEqual(unifiedMarks.parseMarkAction('watched'), { valid: true, clearing: false, code: 'w', normalized: 'watched' });
  assert.deepEqual(unifiedMarks.parseMarkAction(''), { valid: true, clearing: true, code: '', normalized: '' });
  assert.deepEqual(unifiedMarks.parseMarkAction(null), { valid: true, clearing: true, code: '', normalized: '' });
});

test('R5: upsertUserMovieMarks 遇到 updated=0 且文档缺失时必须抛错，不得静默成功', async () => {
  const { db, command } = createCloudBaseMockDb();
  await assert.rejects(
    () => unifiedMarks.upsertUserMovieMarks(db, command, 'o_missing', [{ doubanId: '1292052', status: 'watched' }]),
    /用户标记文档不存在/
  );
});

test('R6: 豆瓣撤销期间并发手动改标触发 rev CAS 冲突重试，手动修改绝不被覆盖', async () => {
  let injectedRace = false;
  const mock = createCloudBaseMockDb({
    onWhereUpdate: async (name, cond, data, col) => {
      if (name === 'user_movie_marks' && !injectedRace) {
        injectedRace = true;
        // 模拟撤销读完 userDoc 后、CAS update 前，用户手动把 1292052 改为 wish（rev 自增、清除 imp）
        const cur = col.get('o_race');
        cur.marks['1292052'] = { s: 'i', t: Date.now() };
        cur.rev = (cur.rev || 0) + 1;
        // 继续让原始 where({ _id, rev: 旧rev }) 执行：匹配 0 行，触发 CONFLICT_REV 重试！
      }
      return undefined;
    },
  });
  const openid = 'o_race';
  mock.setDoc('user_movie_marks', openid, {
    _id: openid,
    rev: 1,
    migrated: true,
    marks: {
      '1292052': { s: 'w', t: 1000, imp: 'imp_1' },
      '1291546': { s: 'w', t: 1000, imp: 'imp_1' },
    },
    legacy: {},
  });

  const res = await unifiedMarks.undoDoubanImportInUnified(mock.db, mock.command, openid, 'imp_1');
  assert.equal(injectedRace, true);
  assert.equal(res.removed, 1, '重试后只应删除未被手动改动的 1291546');
  const finalDoc = mock.getDoc('user_movie_marks', openid);
  assert.equal(finalDoc.marks['1292052'].s, 'i', '并发手动修改的 wish 必须保留');
  assert.equal('1291546' in finalDoc.marks, false);
});

test('R7: 旧表手动改标后 importStatus 失配时，迁移不继承旧 imp；同时间戳多榜保留 ps/pt', () => {
  const { marksMap: marks } = unifiedMarks.mergeLegacyMarksIntoUnified([
    // 旧表：导入时为 watched，后被手动改成 wish（未清 importId），importStatus !== status
    { movieId: 'oscar_1292052', status: 'wish', marked_at: '2026-05-01T00:00:00.000Z', importId: 'imp_old', importStatus: 'watched' },
    // 旧表：同时间戳多榜行，第二行带 prevStatus
    { movieId: 'oscar_1291546', status: 'watched', marked_at: '2026-05-02T00:00:00.000Z', importId: 'imp_2', importStatus: 'watched' },
    { movieId: 'imdb_1291546', doubanId: '1291546', status: 'watched', marked_at: '2026-05-02T00:00:00.000Z', importId: 'imp_2', importStatus: 'watched', prevStatus: 'wish', prevMarkedAt: '2026-01-01T00:00:00.000Z' },
  ], {});
  assert.equal(marks['1292052'].s, 'i');
  assert.equal(marks['1292052'].imp, undefined, 'importStatus 与当前 status 失配，不得继承 imp');
  assert.equal(marks['1291546'].imp, 'imp_2');
  assert.equal(marks['1291546'].ps, 'i', '同时间戳兄弟行应补全 ps');
});

test('P1-01: dataLoader 单榜 marksScope=theme 隔离缓存，不污染跨榜标记', async () => {
  const prevWx = global.wx;
  const store = Object.create(null);
  let calls = 0;
  global.wx = {
    getStorageSync: k => (k in store ? store[k] : ''),
    setStorageSync: (k, v) => { store[k] = v; },
    removeStorageSync: k => { delete store[k]; },
    cloud: {
      callFunction: async ({ data }) => {
        calls++;
        if (data.theme === 'imdb') {
          return { result: { success: true, movies: [{ _id: 'tt1', doubanId: '1292052' }], marks: [{ movieId: 'tt1', doubanId: '1292052', status: 'watched' }], marksScope: 'theme', listVersion: null } };
        }
        return { result: { success: true, movies: [{ _id: 'db1', doubanId: '9999999' }], marks: [], marksScope: 'theme', listVersion: null } };
      },
    },
  };
  try {
    delete require.cache[require.resolve('../utils/dataLoader.js')];
    const DataLoader = require('../utils/dataLoader.js');
    const r1 = await DataLoader.loadMoviesData('imdb', 'o_u1', true);
    assert.equal(r1.marks.length, 1);
    const r2 = await DataLoader.loadMoviesData('douban', 'o_u1', true);
    assert.equal(r2.marks.length, 0);
    // 返回有条目缓存的 IMDb：命中 theme:imdb 独立缓存，不被 douban 的空结果覆盖！
    const r3 = await DataLoader.loadMoviesData('imdb', 'o_u1', false);
    assert.equal(r3.marks.length, 1);
    assert.equal(calls, 2);
  } finally {
    if (prevWx === undefined) delete global.wx;
    else global.wx = prevWx;
  }
});

test('R12: getThemeHub/legacyStats 在灰度开启后增量统计 user_movie_marks 新增用户，0% 时零查询', async () => {
  const legacyStats = require('../cloudfunctions/getThemeHub/legacyStats.js');
  const hubUnified = require('../cloudfunctions/getThemeHub/unifiedMarks.js');
  let aggCalls = 0;
  let capturedProject = null;
  const mockDb = {
    command: {
      gt: v => ({ $gt: v }),
      aggregate: {
        objectToArray: x => ({ $objectToArray: x }),
        ifNull: x => ({ $ifNull: x }),
        filter: x => ({ $filter: x }),
        in: x => ({ $in: x }),
        concatArrays: x => ({ $concatArrays: x }),
        size: x => ({ $size: x }),
        lt: x => ({ $lt: x }),
      },
    },
    collection(name) {
      if (name === 'app_config') {
        return {
          where() { return this; },
          limit() { return this; },
          async get() { return { data: [cfgDoc] }; },
        };
      }
      return {
        aggregate() {
          aggCalls++;
          const chain = {
            match() { return chain; },
            project(p) { if (!capturedProject) capturedProject = p; return chain; },
            count() { return chain; },
            async end() { return { list: [{ total: 17 }] }; },
          };
          return chain;
        },
      };
    },
  };

  // 0% 未激活：0 次聚合
  let cfgDoc = { key: 'ad_config', unifiedMovieMarksActive: false, grayRollout: { unified_movie_marks: 0 }, grayForceIn: {} };
  hubUnified._resetCacheForTest();
  const d0 = await legacyStats._countUnifiedDelta(mockDb, { id: 'douban_movies', collection: 'movies', marksCollection: 'Marks' }, ['m1'], [{ _id: 'm1', doubanId: '1292052' }]);
  assert.equal(d0, 0);
  assert.equal(aggCalls, 0);

  // 已激活：统计增量 17，非电影榜单跳过
  cfgDoc = { key: 'ad_config', unifiedMovieMarksActive: true, grayRollout: { unified_movie_marks: 10 }, grayForceIn: {} };
  hubUnified._resetCacheForTest();
  const d1 = await legacyStats._countUnifiedDelta(mockDb, { id: 'douban_movies', collection: 'movies', marksCollection: 'Marks' }, ['m1'], [{ _id: 'm1', doubanId: '1292052' }]);
  assert.equal(d1, 17);
  assert.equal(aggCalls, 1);

  const dBook = await legacyStats._countUnifiedDelta(mockDb, { id: 'douban_books', collection: 'douban_books', marksCollection: 'BookMarks' }, ['b1'], [{ _id: 'b1' }]);
  assert.equal(dBook, 0);
  assert.equal(aggCalls, 1);
});

test('P2-02: 8 个云函数中的 unifiedMarks.js 副本与源文件完全一致且均锁定 sax 1.8.1', () => {
  const canonical = fs.readFileSync(path.join(ROOT, 'tools/unified-marks/unifiedMarks.js'), 'utf8');
  const fns = ['getThemeMovies', 'getMoviesData', 'syncMarkAcrossThemes', 'batchUpdateMarks', 'importDoubanMarks', 'getThemeHub', 'moviePersona', 'customList'];
  for (const fn of fns) {
    const copy = fs.readFileSync(path.join(ROOT, 'cloudfunctions', fn, 'unifiedMarks.js'), 'utf8');
    assert.equal(copy, canonical, `${fn}/unifiedMarks.js 与源文件不一致`);
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'cloudfunctions', fn, 'package.json'), 'utf8'));
    assert.equal(pkg.dependencies && pkg.dependencies.sax, '1.8.1', `${fn}/package.json 未锁定 sax@1.8.1`);
  }
});
