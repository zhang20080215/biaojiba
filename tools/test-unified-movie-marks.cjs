const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const unifiedMarks = require('./unified-marks/unifiedMarks.js');
const hubLogic = require('../cloudfunctions/getThemeHub/logic.js');

const ROOT = path.resolve(__dirname, '..');

function createCloudBaseMockDb() {
  const store = new Map();
  let reads = 0;
  let writes = 0;
  const REMOVE_TOKEN = Symbol('REMOVE');
  const SET_TAG = Symbol('SET');
  const command = {
    remove: () => REMOVE_TOKEN,
    set: (val) => ({ [SET_TAG]: true, value: val }),
    gt: (v) => ({ $gt: v }),
    neq: (v) => ({ $neq: v }),
    and: (arr) => ({ $and: arr }),
  };

  function getCol(name) {
    if (!store.has(name)) store.set(name, new Map());
    return store.get(name);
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
        where() {
          return {
            orderBy() { return this; },
            field() { return this; },
            limit() { return this; },
            async get() {
              reads++;
              return { data: Array.from(col.values()).map(v => JSON.parse(JSON.stringify(v))) };
            },
            async update({ data }) {
              writes++;
              for (const cur of col.values()) {
                for (const [k, v] of Object.entries(data)) applyPathUpdate(cur, k, v);
              }
              return { stats: { updated: col.size } };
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
              reads++;
              if (!col.has(id)) {
                const err = new Error(`document with _id ${id} does not exist`);
                err.errCode = -1;
                throw err;
              }
              return { data: JSON.parse(JSON.stringify(col.get(id))) };
            },
            async update({ data }) {
              writes++;
              if (!col.has(id)) {
                const err = new Error(`document with _id ${id} does not exist`);
                err.errCode = -1;
                throw err;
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

  return { db, command, getCounts: () => ({ reads, writes }), getDoc: (col, id) => getCol(col).get(id), setDoc: (col, id, doc) => getCol(col).set(id, doc) };
}

test('P0-08: 手动改标用 _.set 整项替换清除 imp，豆瓣撤销不会误删手动修改的标记', async () => {
  const { db, command, getDoc, setDoc } = createCloudBaseMockDb();
  const openid = 'o_p08_user';
  setDoc('user_movie_marks', openid, { _id: openid, marks: {}, legacy: {}, migrated: true });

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

  // 即使灰度降回 0%，已迁移用户仍固定读统一表（P0-05）
  setDoc('app_config', 'cfg1', { _id: 'cfg1', key: 'ad_config', grayRollout: { unified_movie_marks: 0 }, grayForceIn: {} });
  unifiedMarks._resetCacheForTest();
  const auth = await unifiedMarks.resolveUserAuthority(db, openid);
  assert.equal(auth.mode, 'unified');
});

test('P0-10 & P1-04 & P1-10: 个人进度汇总带 openid 正常计入，点号 legacy 键读写一致，非法状态被拒绝', async () => {
  const { db, command, getDoc, setDoc } = createCloudBaseMockDb();
  const openid = 'o_hub_user';
  setDoc('user_movie_marks', openid, { _id: openid, marks: {}, legacy: {}, migrated: true });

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
