// 统一电影标记（方案 A：user_movie_marks，1 人 1 文档，_id = openid）
// 文档结构：
//   {
//     _id: "<openid>",
//     marks:  { "<doubanId>": { s: "w"|"i", t: 1735171200000, imp?: "<importId>", ps?: "i", pt?: 1700000000000 } },
//     legacy: { "<movieId>":  { s: "w"|"i", t: 1735171200000 } },   // 极少数无 doubanId 的电影兜底（零丢数）
//     migrated: true,
//     migratedAt: 1735171200000,
//     updatedAt: 1735171200000
//   }
// 灰度开关（复用 app_config key='ad_config'）：
//   - grayForceIn.unified_movie_marks: ["<openid>", ...]  白名单优先放行
//   - grayRollout.unified_movie_marks: 0~100              按 openid 稳定分桶放量（默认 0）

const COLLECTION = 'user_movie_marks';
const GRAY_KEY = 'unified_movie_marks';
const MOVIE_COLLECTIONS = [
  'movies',
  'imdb_movies',
  'oscar_movies',
  'oscar_anime_movies',
  'boxoffice_movies',
  'generic_theme_movies',
];

let _idMapCache = null;
let _idMapFlight = null;
const ID_MAP_TTL_MS = 10 * 60 * 1000;

let _rolloutCache = null;
let _rolloutFlight = null;
const ROLLOUT_TTL_MS = 3 * 60 * 1000;

function encodeStatus(status) {
  if (status === 'watched') return 'w';
  if (status === 'wish') return 'i';
  return '';
}

function decodeStatus(code) {
  if (code === 'w' || code === 'watched') return 'watched';
  if (code === 'i' || code === 'wish') return 'wish';
  return '';
}

function isValidDoubanId(id) {
  return /^\d{5,}$/.test(String(id || '').trim());
}

function isNonMovieId(movieId) {
  return /^(scenic5a_|museum_|province_|city_|tgaGoty_|ignTop100_)/.test(String(movieId || ''));
}

function isNotFoundErr(err) {
  if (!err) return false;
  const msg = String(err.errMsg || err.message || '');
  return err.errCode === -1 || /not exist|does not exist|document with _id/i.test(msg);
}

function parseTs(val) {
  if (!val) return 0;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (val instanceof Date) return val.getTime() || 0;
  const parsed = Date.parse(val);
  return Number.isFinite(parsed) ? parsed : 0;
}

function doubanIdFromLegacyMovieId(movieId) {
  const s = String(movieId || '');
  let m = /^oscar_(\d{5,})$/.exec(s);
  if (m) return m[1];
  m = /^oscar_anime_(\d{5,})$/.exec(s);
  if (m) return m[1];
  m = /^douban:(\d{5,})$/.exec(s);
  if (m) return m[1];
  return '';
}

function hashBucket(openid) {
  const s = String(openid || '');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 100;
}

/**
 * 灰度开关：检查 openid 是否命中 unified_movie_marks 灰度。
 * 配置读 app_config(key='ad_config')，容器内缓存 3 分钟；读取失败保守返回 false。
 */
async function isUnifiedEnabledFor(db, openid) {
  if (!openid) return false;
  if (!_rolloutCache || Date.now() - _rolloutCache.at >= ROLLOUT_TTL_MS) {
    if (!_rolloutFlight) {
      _rolloutFlight = (async () => {
        try {
          const res = await db.collection('app_config').where({ key: 'ad_config' }).limit(1).get();
          const doc = (res && res.data && res.data[0]) || {};
          const forceIn = (doc.grayForceIn && Array.isArray(doc.grayForceIn[GRAY_KEY]))
            ? doc.grayForceIn[GRAY_KEY].map(String)
            : [];
          const pct = Number(doc.grayRollout && doc.grayRollout[GRAY_KEY]) || 0;
          _rolloutCache = { forceIn: new Set(forceIn), pct, at: Date.now() };
        } catch (err) {
          console.warn('[unifiedMarks] 读取灰度配置失败，回退旧表:', (err && err.message) || err);
          _rolloutCache = { forceIn: new Set(), pct: 0, at: Date.now() - ROLLOUT_TTL_MS + 30000 };
        }
        return _rolloutCache;
      })().finally(() => { _rolloutFlight = null; });
    }
    await _rolloutFlight;
  }
  if (_rolloutCache.forceIn.has(String(openid))) return true;
  if (_rolloutCache.pct >= 100) return true;
  if (_rolloutCache.pct <= 0) return false;
  return hashBucket(openid) < _rolloutCache.pct;
}

/**
 * 读取单个用户的全部电影标记（1 次 DB 读）。
 * 返回 { exists, migrated, marks, legacy }。
 */
async function readUserMovieMarks(db, openid) {
  if (!openid) return { exists: false, migrated: false, marks: {}, legacy: {} };
  try {
    const res = await db.collection(COLLECTION).doc(openid).get();
    const data = res && res.data;
    if (!data) return { exists: false, migrated: false, marks: {}, legacy: {} };
    return {
      exists: true,
      migrated: data.migrated === true,
      marks: (data.marks && typeof data.marks === 'object') ? data.marks : {},
      legacy: (data.legacy && typeof data.legacy === 'object') ? data.legacy : {},
    };
  } catch (err) {
    if (isNotFoundErr(err)) return { exists: false, migrated: false, marks: {}, legacy: {} };
    throw err;
  }
}

/**
 * 容器内缓存 10 分钟的 movieId -> doubanId 映射表。
 */
async function getMovieIdToDoubanIdMap(db, force = false) {
  if (!force && _idMapCache && Date.now() - _idMapCache.at < ID_MAP_TTL_MS) {
    return _idMapCache.map;
  }
  if (_idMapFlight) return _idMapFlight;
  _idMapFlight = (async () => {
    const map = Object.create(null);
    const _ = db.command;
    for (let c = 0; c < MOVIE_COLLECTIONS.length; c++) {
      const col = MOVIE_COLLECTIONS[c];
      let after = '';
      try {
        while (true) {
          const cond = after ? { _id: _.gt(after) } : {};
          const res = await db.collection(col)
            .where(cond)
            .orderBy('_id', 'asc')
            .field({ _id: true, doubanId: true })
            .limit(1000)
            .get();
          const rows = (res && res.data) || [];
          for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            const gid = isValidDoubanId(r.doubanId) ? String(r.doubanId).trim() : doubanIdFromLegacyMovieId(r._id);
            if (gid) map[String(r._id)] = gid;
          }
          if (rows.length < 1000) break;
          after = rows[rows.length - 1]._id;
        }
      } catch (err) {
        console.warn('[unifiedMarks] 读取集合映射失败', col, (err && err.message) || err);
      }
    }
    _idMapCache = { map, at: Date.now() };
    return map;
  })().finally(() => { _idMapFlight = null; });
  return _idMapFlight;
}

/**
 * 把历史 Marks 数组按 doubanId 去重合并到 marksMap，极少数无 doubanId 的电影记入 legacyMap（零丢数）。
 * 非电影（景区/博物馆/省市/游戏）保留在 unmatchedLegacyMarks，不迁入 user_movie_marks。
 */
function mergeLegacyMarksIntoUnified(legacyMarks, idMap, existingUnifiedMarks, existingLegacyMap) {
  const marksMap = {};
  if (existingUnifiedMarks && typeof existingUnifiedMarks === 'object') {
    const keys = Object.keys(existingUnifiedMarks);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = existingUnifiedMarks[k];
      if (v && decodeStatus(v.s)) {
        marksMap[k] = { ...v, s: encodeStatus(decodeStatus(v.s)), t: parseTs(v.t) };
      }
    }
  }
  const legacyMap = {};
  if (existingLegacyMap && typeof existingLegacyMap === 'object') {
    const keys = Object.keys(existingLegacyMap);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = existingLegacyMap[k];
      if (v && decodeStatus(v.s)) {
        legacyMap[k] = { s: encodeStatus(decodeStatus(v.s)), t: parseTs(v.t) };
      }
    }
  }

  const unmatchedLegacyMarks = [];
  const list = Array.isArray(legacyMarks) ? legacyMarks : [];
  for (let i = 0; i < list.length; i++) {
    const row = list[i];
    if (!row) continue;
    const code = encodeStatus(row.status);
    if (!code) continue;
    const mid = String(row.movieId || '');
    if (!mid) continue;
    const gid = (isValidDoubanId(row.doubanId) && String(row.doubanId).trim())
      || (idMap && idMap[mid])
      || doubanIdFromLegacyMovieId(mid);
    const ts = parseTs(row.marked_at);
    if (gid) {
      const prev = marksMap[gid];
      if (!prev || ts >= prev.t) {
        marksMap[gid] = { s: code, t: ts };
      }
    } else if (isNonMovieId(mid)) {
      unmatchedLegacyMarks.push(row);
    } else {
      // 无 doubanId 的历史电影条目（如少数未匹配的 IMDb / 票房榜电影）：写入 legacyMap 防止丢失
      const prev = legacyMap[mid];
      if (!prev || ts >= prev.t) {
        legacyMap[mid] = { s: code, t: ts };
      }
      unmatchedLegacyMarks.push(row);
    }
  }
  return { marksMap, legacyMap, unmatchedLegacyMarks };
}

async function completeUserMigration(db, openid, mergedMarksMap, mergedLegacyMap) {
  if (!openid) return;
  const now = Date.now();
  await db.collection(COLLECTION).doc(openid).set({
    data: {
      marks: mergedMarksMap || {},
      legacy: mergedLegacyMap || {},
      migrated: true,
      migratedAt: now,
      updatedAt: now,
    },
  });
}

/**
 * 把 user_movie_marks (marks + legacy) 按当前榜单电影映射为兼容旧版的 marks 数组。
 */
function synthesizeMarksForMovies(userMarksMap, movies, userLegacyMap) {
  if (!Array.isArray(movies)) return [];
  const mMap = (userMarksMap && typeof userMarksMap === 'object') ? userMarksMap : {};
  const lMap = (userLegacyMap && typeof userLegacyMap === 'object') ? userLegacyMap : {};
  const out = [];
  for (let i = 0; i < movies.length; i++) {
    const m = movies[i];
    if (!m) continue;
    const mid = String(m._id);
    const gid = isValidDoubanId(m.doubanId) ? String(m.doubanId).trim() : doubanIdFromLegacyMovieId(mid);
    let entry = gid ? mMap[gid] : null;
    if (!entry && lMap[mid]) entry = lMap[mid];
    if (!entry) continue;
    const status = decodeStatus(entry.s);
    if (!status) continue;
    const ts = parseTs(entry.t);
    out.push({
      _id: gid ? ('umm_' + gid) : ('uml_' + mid),
      movieId: mid,
      ...(gid ? { doubanId: gid } : {}),
      status,
      marked_at: ts ? new Date(ts).toISOString() : '',
    });
  }
  return out;
}

/**
 * 把 user_movie_marks (marks + legacy) 直接转为扁平数组（供新客户端 marksOnly:true 零榜单读匹配）。
 */
function toFlatMarks(userMarksMap, userLegacyMap) {
  const out = [];
  if (userMarksMap && typeof userMarksMap === 'object') {
    const keys = Object.keys(userMarksMap);
    for (let i = 0; i < keys.length; i++) {
      const gid = keys[i];
      const entry = userMarksMap[gid];
      if (!entry) continue;
      const status = decodeStatus(entry.s);
      if (!status) continue;
      const ts = parseTs(entry.t);
      out.push({
        _id: 'umm_' + gid,
        movieId: 'douban:' + gid,
        doubanId: gid,
        status,
        marked_at: ts ? new Date(ts).toISOString() : '',
      });
    }
  }
  if (userLegacyMap && typeof userLegacyMap === 'object') {
    const keys = Object.keys(userLegacyMap);
    for (let i = 0; i < keys.length; i++) {
      const mid = keys[i];
      const entry = userLegacyMap[mid];
      if (!entry) continue;
      const status = decodeStatus(entry.s);
      if (!status) continue;
      const ts = parseTs(entry.t);
      out.push({
        _id: 'uml_' + mid,
        movieId: mid,
        status,
        marked_at: ts ? new Date(ts).toISOString() : '',
      });
    }
  }
  return out;
}

/**
 * 原子写入/删除单个或多个电影标记（1 次 DB 写）。
 * changes: Array<{ doubanId?: string, legacyMovieId?: string, status: string, markedAt?: number|string, extra?: object }>
 */
async function upsertUserMovieMarks(db, _, openid, changes) {
  if (!openid || !Array.isArray(changes) || !changes.length) {
    return { written: 0, removed: 0 };
  }
  const now = Date.now();
  const updateData = { updatedAt: now };
  const initialMarks = {};
  const initialLegacy = {};
  let written = 0;
  let removed = 0;

  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    if (!c) continue;
    const gid = isValidDoubanId(c.doubanId) ? String(c.doubanId).trim() : '';
    const lmid = !gid && c.legacyMovieId ? String(c.legacyMovieId).trim() : '';
    if (!gid && !lmid) continue;
    const code = encodeStatus(c.status);
    if (code) {
      const ts = c.markedAt ? (parseTs(c.markedAt) || now) : now;
      const val = c.extra ? { s: code, t: ts, ...c.extra } : { s: code, t: ts };
      if (gid) {
        updateData['marks.' + gid] = val;
        initialMarks[gid] = val;
      } else {
        updateData['legacy.' + lmid] = val;
        initialLegacy[lmid] = val;
      }
      written++;
    } else {
      if (gid) {
        updateData['marks.' + gid] = _.remove();
        delete initialMarks[gid];
      } else {
        updateData['legacy.' + lmid] = _.remove();
        delete initialLegacy[lmid];
      }
      removed++;
    }
  }

  if (written === 0 && removed === 0) return { written: 0, removed: 0 };

  const createInitial = async () => {
    if (Object.keys(initialMarks).length > 0 || Object.keys(initialLegacy).length > 0) {
      await db.collection(COLLECTION).doc(openid).set({
        data: { marks: initialMarks, legacy: initialLegacy, migrated: false, updatedAt: now },
      });
    }
  };

  try {
    const res = await db.collection(COLLECTION).doc(openid).update({ data: updateData });
    const updated = res && res.stats && res.stats.updated;
    if (updated === 0) await createInitial();
  } catch (err) {
    if (isNotFoundErr(err)) await createInitial();
    else throw err;
  }

  return { written, removed };
}

/**
 * 豆瓣导入一页电影直接写入 user_movie_marks（1 次 DB 写），记录 imp/ps/pt 支持撤销。
 * entries: Array<{ doubanId, status: 'watched'|'wish', markedAt }>
 */
async function importDoubanEntriesToUnified(db, _, openid, entries, importId) {
  if (!openid || !Array.isArray(entries) || !entries.length) return { added: 0, upgraded: 0, skipped: 0 };
  const userDoc = await readUserMovieMarks(db, openid);
  const existing = userDoc.marks || {};
  const changes = [];
  let added = 0;
  let upgraded = 0;
  let skipped = 0;

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const gid = isValidDoubanId(e && e.doubanId) ? String(e.doubanId).trim() : '';
    const code = encodeStatus(e && e.status);
    if (!gid || !code) continue;
    const prev = existing[gid];
    if (!prev || !decodeStatus(prev.s)) {
      changes.push({ doubanId: gid, status: e.status, markedAt: e.markedAt, extra: { imp: importId } });
      added++;
    } else if (prev.s === 'i' && code === 'w') {
      changes.push({ doubanId: gid, status: 'watched', markedAt: e.markedAt, extra: { imp: importId, ps: 'i', pt: prev.t || 0 } });
      upgraded++;
    } else {
      skipped++;
    }
  }

  if (changes.length > 0) {
    await upsertUserMovieMarks(db, _, openid, changes);
  }
  return { added, upgraded, skipped };
}

/**
 * 撤销某次豆瓣导入在 user_movie_marks 中的写入（1 次 DB 写）。
 */
async function undoDoubanImportInUnified(db, _, openid, importId) {
  if (!openid || !importId) return { removed: 0, restored: 0, kept: 0 };
  const userDoc = await readUserMovieMarks(db, openid);
  const marks = userDoc.marks || {};
  const keys = Object.keys(marks);
  const changes = [];
  let removed = 0;
  let restored = 0;
  let kept = 0;

  for (let i = 0; i < keys.length; i++) {
    const gid = keys[i];
    const entry = marks[gid];
    if (!entry || entry.imp !== importId) continue;
    if (entry.ps) {
      // 当初是「想看」升级成「已看」：恢复原状态
      changes.push({ doubanId: gid, status: decodeStatus(entry.ps), markedAt: entry.pt || entry.t });
      restored++;
    } else {
      changes.push({ doubanId: gid, status: '' });
      removed++;
    }
  }

  if (changes.length > 0) {
    await upsertUserMovieMarks(db, _, openid, changes);
  }
  return { removed, restored, kept };
}

function _resetCacheForTest() {
  _idMapCache = null;
  _idMapFlight = null;
  _rolloutCache = null;
  _rolloutFlight = null;
}

module.exports = {
  COLLECTION,
  GRAY_KEY,
  MOVIE_COLLECTIONS,
  encodeStatus,
  decodeStatus,
  isValidDoubanId,
  isNonMovieId,
  doubanIdFromLegacyMovieId,
  isUnifiedEnabledFor,
  readUserMovieMarks,
  getMovieIdToDoubanIdMap,
  mergeLegacyMarksIntoUnified,
  completeUserMigration,
  synthesizeMarksForMovies,
  toFlatMarks,
  upsertUserMovieMarks,
  importDoubanEntriesToUnified,
  undoDoubanImportInUnified,
  _resetCacheForTest,
};
