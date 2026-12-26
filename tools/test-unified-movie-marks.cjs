const test = require('node:test');
const assert = require('node:assert/strict');
const unifiedMarks = require('./unified-marks/unifiedMarks.js');

function createMockDb() {
  const store = new Map();
  let reads = 0;
  let writes = 0;
  const REMOVE_TOKEN = Symbol('REMOVE');
  const command = { remove: () => REMOVE_TOKEN };

  const db = {
    command,
    collection(name) {
      if (!store.has(name)) store.set(name, new Map());
      const col = store.get(name);
      return {
        doc(id) {
          return {
            async get() {
              reads++;
              if (!col.has(id)) {
                const err = new Error('document with _id does not exist');
                err.errCode = -1;
                throw err;
              }
              return { data: JSON.parse(JSON.stringify(col.get(id))) };
            },
            async set({ data }) {
              writes++;
              col.set(id, JSON.parse(JSON.stringify({ _id: id, ...data })));
              return { stats: { updated: 1 } };
            },
            async update({ data }) {
              writes++;
              if (!col.has(id)) return { stats: { updated: 0 } };
              const cur = col.get(id);
              if (!cur.marks) cur.marks = {};
              for (const [k, v] of Object.entries(data)) {
                if (k.startsWith('marks.')) {
                  const gid = k.slice(6);
                  if (v === REMOVE_TOKEN) delete cur.marks[gid];
                  else cur.marks[gid] = v;
                } else {
                  cur[k] = v;
                }
              }
              return { stats: { updated: 1 } };
            },
          };
        },
      };
    },
  };

  return { db, command, getCounts: () => ({ reads, writes }), getDoc: (col, id) => store.get(col) && store.get(col).get(id) };
}

test('user_movie_marks: 单条写入、批量 50 条原子写入、取消删除均只需 1 次 DB 写', async () => {
  const { db, command, getCounts, getDoc } = createMockDb();
  const openid = 'o_test_user_1';

  // 1. 首次标记：创建文档
  await unifiedMarks.upsertUserMovieMarks(db, command, openid, [
    { doubanId: '1292052', status: 'watched', markedAt: '2026-12-20T00:00:00.000Z' },
  ]);
  let doc = getDoc('user_movie_marks', openid);
  assert.equal(doc.marks['1292052'].s, 'w');
  assert.equal(doc.migrated, false);

  // 2. 批量 50 部电影：仅 1 次 update 写入
  const beforeBatch = getCounts().writes;
  const batch = Array.from({ length: 50 }, (_, i) => ({
    doubanId: String(1300000 + i),
    status: i % 2 === 0 ? 'watched' : 'wish',
  }));
  const res = await unifiedMarks.upsertUserMovieMarks(db, command, openid, batch);
  assert.equal(res.written, 50);
  assert.equal(getCounts().writes - beforeBatch, 1);

  // 3. 取消标记：原子删除 key
  const beforeDel = getCounts().writes;
  await unifiedMarks.upsertUserMovieMarks(db, command, openid, [
    { doubanId: '1292052', status: '' },
  ]);
  assert.equal(getCounts().writes - beforeDel, 1);
  doc = getDoc('user_movie_marks', openid);
  assert.equal('1292052' in doc.marks, false);
  assert.equal(Object.keys(doc.marks).length, 50);
});

test('mergeLegacyMarksIntoUnified: 跨榜单重复行按 doubanId 去重取最新，并保留非电影标记', () => {
  const idMap = {
    'movie_肖申克的救赎_': '1292052',
    'letterboxd500_1': '1292052',
    'imdb_tt0111161': '1292052',
    'doubanMovieUs250_1': '1292052',
  };
  const legacyMarks = [
    { movieId: 'movie_肖申克的救赎_', status: 'wish', marked_at: '2025-01-01T00:00:00.000Z' },
    { movieId: 'letterboxd500_1', status: 'watched', marked_at: '2026-06-01T00:00:00.000Z' },
    { movieId: 'oscar_35021438', status: 'watched', marked_at: '2026-05-01T00:00:00.000Z' },
    { movieId: 'scenic5a_huangshan', status: 'watched', marked_at: '2026-07-01T00:00:00.000Z' },
    { movieId: 'tgaGoty_elden_ring', status: 'watched', marked_at: '2026-08-01T00:00:00.000Z' },
  ];
  const { marksMap, legacyMap, unmatchedLegacyMarks } = unifiedMarks.mergeLegacyMarksIntoUnified(legacyMarks, idMap, {});
  assert.equal(Object.keys(marksMap).length, 2);
  assert.equal(marksMap['1292052'].s, 'w');
  assert.equal(marksMap['35021438'].s, 'w');
  assert.equal(Object.keys(legacyMap).length, 0);
  assert.equal(unmatchedLegacyMarks.length, 2);
  assert.deepEqual(unmatchedLegacyMarks.map(x => x.movieId), ['scenic5a_huangshan', 'tgaGoty_elden_ring']);

  // 无 doubanId 的少数旧电影（如未匹配 IMDb/票房榜）保留在 legacyMap 中零丢数
  const { legacyMap: lMap } = unifiedMarks.mergeLegacyMarksIntoUnified([
    { movieId: 'tt0099999', status: 'watched', marked_at: '2026-09-01T00:00:00.000Z' },
  ], idMap, {});
  assert.equal(lMap['tt0099999'].s, 'w');
  const synth = unifiedMarks.synthesizeMarksForMovies({}, [{ _id: 'tt0099999', title: 'Rare Film' }], lMap);
  assert.equal(synth.length, 1);
  assert.equal(synth[0].movieId, 'tt0099999');
  assert.equal(synth[0].status, 'watched');
});

test('Douban 导入与撤销在 user_movie_marks 中仅需 1 次 DB 写，且升级条目撤销能还原原状态', async () => {
  const { db, command, getCounts, getDoc } = createMockDb();
  const openid = 'o_douban_user';

  // 先有一部「想看」
  await unifiedMarks.upsertUserMovieMarks(db, command, openid, [
    { doubanId: '1292052', status: 'wish', markedAt: '2025-01-01T00:00:00.000Z' },
  ]);

  const beforeImp = getCounts().writes;
  const impRes = await unifiedMarks.importDoubanEntriesToUnified(db, command, openid, [
    { doubanId: '1292052', status: 'watched', markedAt: '2026-10-01T00:00:00.000Z' }, // 升级 wish -> watched
    { doubanId: '1291546', status: 'watched', markedAt: '2026-10-02T00:00:00.000Z' }, // 新增
  ], 'imp_job_1');
  assert.equal(impRes.added, 1);
  assert.equal(impRes.upgraded, 1);
  assert.equal(getCounts().writes - beforeImp, 1);

  let doc = getDoc('user_movie_marks', openid);
  assert.equal(doc.marks['1292052'].s, 'w');
  assert.equal(doc.marks['1291546'].s, 'w');

  // 撤销导入：新增的删除、升级的恢复为 wish，仅 1 次 DB 写
  const beforeUndo = getCounts().writes;
  const undoRes = await unifiedMarks.undoDoubanImportInUnified(db, command, openid, 'imp_job_1');
  assert.equal(undoRes.removed, 1);
  assert.equal(undoRes.restored, 1);
  assert.equal(getCounts().writes - beforeUndo, 1);

  doc = getDoc('user_movie_marks', openid);
  assert.equal(doc.marks['1292052'].s, 'i');
  assert.equal('1291546' in doc.marks, false);
});

test('isUnifiedEnabledFor: 支持白名单灰度与百分比放量，默认关闭 0% 零影响', async () => {
  let configDoc = { key: 'ad_config', grayRollout: { unified_movie_marks: 0 }, grayForceIn: { unified_movie_marks: ['o_canary'] } };
  const mockDb = {
    collection: () => ({
      where: () => ({ limit: () => ({ get: async () => ({ data: [configDoc] }) }) }),
    }),
  };

  unifiedMarks._resetCacheForTest();
  assert.equal(await unifiedMarks.isUnifiedEnabledFor(mockDb, 'o_canary'), true);
  assert.equal(await unifiedMarks.isUnifiedEnabledFor(mockDb, 'o_regular'), false);

  unifiedMarks._resetCacheForTest();
  configDoc = { key: 'ad_config', grayRollout: { unified_movie_marks: 100 }, grayForceIn: {} };
  assert.equal(await unifiedMarks.isUnifiedEnabledFor(mockDb, 'o_regular'), true);
});

test('synthesizeMarksForMovies 与 dataLoader.processMarks: 新榜单自动同步历史标记，兼容新旧客户端', () => {
  const prevWx = global.wx;
  global.wx = { getStorageSync: () => '', setStorageSync: () => {}, removeStorageSync: () => {} };
  try {
    const DataLoader = require('../utils/dataLoader.js');
    const userMarksMap = {
      '1292052': { s: 'w', t: Date.parse('2026-12-25T12:00:00.000Z') },
      '1291546': { s: 'i', t: Date.parse('2026-12-24T12:00:00.000Z') },
    };
    const brandNewListMovies = [
      { _id: 'brandNewList_1', title: '肖申克的救赎', doubanId: '1292052' },
      { _id: 'brandNewList_2', title: '霸王别姬', doubanId: '1291546' },
      { _id: 'brandNewList_3', title: '阿甘正传', doubanId: '1292720' },
    ];

    // 老客户端路径：云端按当前榜单合成 movieId
    const synthesized = unifiedMarks.synthesizeMarksForMovies(userMarksMap, brandNewListMovies);
    const oldRes = DataLoader.processMarks(synthesized, brandNewListMovies);
    assert.equal(oldRes.stats.watched, 1);
    assert.equal(oldRes.stats.wish, 1);
    assert.equal(oldRes.stats.unwatched, 1);
    assert.equal(oldRes.markStatusMap['brandNewList_1'], 'watched');
    assert.equal(oldRes.markStatusMap['brandNewList_2'], 'wish');

    // 新客户端 marksOnly:true 路径：直接传 toFlatMarks，零榜单读、按 doubanId 自动匹配
    const flat = unifiedMarks.toFlatMarks(userMarksMap);
    const newRes = DataLoader.processMarks(flat, brandNewListMovies);
    assert.equal(newRes.stats.watched, 1);
    assert.equal(newRes.stats.wish, 1);
    assert.equal(newRes.markStatusMap['brandNewList_1'], 'watched');
    assert.equal(newRes.markStatusMap['brandNewList_2'], 'wish');
  } finally {
    if (prevWx === undefined) delete global.wx;
    else global.wx = prevWx;
  }
});
