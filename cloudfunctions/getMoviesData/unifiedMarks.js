// 统一电影标记（方案 A：user_movie_marks，1 人 1 文档，_id = openid）
// 文档结构：
//   {
//     _id: "<openid>",
//     marks:  { "<doubanId>": { s: "w"|"i", t: 1735171200000, imp?: "<importId>", ps?: "i", pt?: 1700000000000 } },
//     legacy: { "<b64url(movieId)>": { s: "w"|"i", t: 1735171200000 } },
//     migrated: true,
//     migratedAt: 1735171200000,
//     updatedAt: 1735171200000
//   }
// 关键不变量（针对 Review P0/P1 全部加固）：
//   1. 灰度开关只控制「新用户是否进入迁移」；一旦用户已有 migrated:true，读写永久锁定 user_movie_marks，
//      避免回滚或配置抖动把同一用户撕裂到两张表（P0-05）。
//   2. 写入口（单条/批量/导入）对入组用户先 ensureUserMigrated，再在统一表原子写入，杜绝未迁移先写/取消复活（P0-02/03/07）。
//   3. 单片更新一律用 _.set(val) 整项替换，确保手动改标后彻底清除旧 imp/ps/pt（P0-08）。
//   4. 严格校验 status 枚举，未知状态抛错拒绝，绝不当作删除（P1-10）。
//   5. legacy 键统一使用 `b64_` + Base64URL 编码，彻底避免 `.` / `$` 嵌套路径不对称（P1-04）。
//   6. 仅在完整拉取全部 6 个电影集合成功时才缓存 idMap；残图绝不缓存、绝不提交 migrated:true（P1-04）。
//   7. 只识别明确「文档不存在」的错误，绝不用通用 errCode=-1 或 updated=0 盲目覆盖整文档（P0-02）。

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

const WRITE_STATUSES = { watched: 'w', wish: 'i' };
const CLEAR_STATUSES = new Set(['', 'unwatched', 'unread']);

function parseMarkAction(status) {
  if (status === null || status === undefined) {
    return { valid: true, clearing: true, code: '' };
  }
  const s = String(status);
  if (Object.prototype.hasOwnProperty.call(WRITE_STATUSES, s)) {
    return { valid: true, clearing: false, code: WRITE_STATUSES[s] };
  }
  if (CLEAR_STATUSES.has(s)) {
    return { valid: true, clearing: true, code: '' };
  }
  return { valid: false, clearing: false, code: '' };
}

function encodeStatus(status) {
  return WRITE_STATUSES[status] || '';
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

function encodeLegacyKey(movieId) {
  return 'b64_' + Buffer.from(String(movieId || ''), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function decodeLegacyKey(key) {
  const s = String(key || '');
  if (!s.startsWith('b64_')) return s;
  const b64 = s.slice(4).replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(b64, 'base64').toString('utf8');
}

function isDocNotFoundErr(err) {
  if (!err) return false;
  const msg = String(err.errMsg || err.message || '');
  // 严格匹配文档不存在文案，不再用宽泛的 errCode === -1（P0-02）
  return /document with _id .* does not exist|doc.*does not exist|not exist|not found|^missing$/i.test(msg);
}

function isDuplicateKeyErr(err) {
  if (!err) return false;
  const msg = String(err.errMsg || err.message || '');
  return err.errCode === -502001 || /E11000|duplicate key|already exists/i.test(msg);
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
  let m = /^(?:oscar_|oscar_anime_|cm_|douban:)(\d{5,})$/.exec(s);
  return m ? m[1] : '';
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

async function readRolloutConfig(db) {
  if (!_rolloutCache || Date.now() - _rolloutCache.at >= ROLLOUT_TTL_MS) {
    if (!_rolloutFlight) {
      _rolloutFlight = (async () => {
        const res = await db.collection('app_config').where({ key: 'ad_config' }).limit(1).get();
        const doc = (res && res.data && res.data[0]) || {};
        const forceIn = (doc.grayForceIn && Array.isArray(doc.grayForceIn[GRAY_KEY]))
          ? doc.grayForceIn[GRAY_KEY].map(String)
          : [];
        const pct = Number(doc.grayRollout && doc.grayRollout[GRAY_KEY]) || 0;
        _rolloutCache = { forceIn: new Set(forceIn), pct, at: Date.now() };
        return _rolloutCache;
      })().finally(() => { _rolloutFlight = null; });
    }
    return _rolloutFlight;
  }
  return _rolloutCache;
}

/**
 * 灰度开关（严格语义，修复 P0-05）：
 *   1. 若用户已有 user_movie_marks 且 migrated===true，永久返回 true（不因回滚或配置抖动切回旧表）。
 *   2. 否则按 app_config 灰度判断该用户是否应进入迁移流程；配置读取失败时抛错或保守返回 false（由调用方决定）。
 */
async function isUnifiedEnabledFor(db, openid, existingUserDoc) {
  if (!openid) return false;
  if (existingUserDoc && existingUserDoc.migrated === true) return true;
  try {
    const cfg = await readRolloutConfig(db);
    if (cfg.forceIn.has(String(openid))) return true;
    if (cfg.pct >= 100) return true;
    if (cfg.pct <= 0) return false;
    return hashBucket(openid) < cfg.pct;
  } catch (err) {
    console.warn('[unifiedMarks] 读取灰度配置失败:', (err && err.message) || err);
    return false;
  }
}

async function readUserMovieMarks(db, openid) {
  if (!openid) return { exists: false, migrated: false, marks: {}, legacy: {} };
  try {
    const col = db.collection(COLLECTION);
    if (!col || typeof col.doc !== 'function') return { exists: false, migrated: false, marks: {}, legacy: {} };
    const ref = col.doc(openid);
    if (!ref || typeof ref.get !== 'function') return { exists: false, migrated: false, marks: {}, legacy: {} };
    const res = await ref.get();
    const data = res && res.data;
    if (!data) return { exists: false, migrated: false, marks: {}, legacy: {} };
    return {
      exists: true,
      migrated: data.migrated === true,
      marks: (data.marks && typeof data.marks === 'object') ? data.marks : {},
      legacy: (data.legacy && typeof data.legacy === 'object') ? data.legacy : {},
    };
  } catch (err) {
    if (isDocNotFoundErr(err)) return { exists: false, migrated: false, marks: {}, legacy: {} };
    throw err;
  }
}

/**
 * 判断该用户的权威数据源（P0-05）：
 *   先查 user_movie_marks.doc(openid)：
 *   - 已迁移（migrated===true）→ 直接 authoritative='unified'（0 次 app_config 查表，回滚不分裂）。
 *   - 未迁移 → 查灰度开关；命中则 authoritative='unified'（需先迁移），未命中则 authoritative='legacy'。
 */
async function resolveUserAuthority(db, openid) {
  if (!openid) return { mode: 'legacy', userDoc: { exists: false, migrated: false, marks: {}, legacy: {} } };
  const userDoc = await readUserMovieMarks(db, openid);
  if (userDoc.migrated) return { mode: 'unified', userDoc };
  const enabled = await isUnifiedEnabledFor(db, openid, userDoc);
  return { mode: enabled ? 'unified' : 'legacy', userDoc };
}

/**
 * 容器内缓存 10 分钟的 movieId -> doubanId 映射表。
 * 严格完整性（P1-04）：任一核心电影集合读取失败直接抛错，不缓存残图。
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
    }
    _idMapCache = { map, at: Date.now() };
    return map;
  })().finally(() => { _idMapFlight = null; });
  return _idMapFlight;
}

/**
 * 把历史 Marks 数组按 movieId 先选最新状态（含 unwatched 取消态，修复 P0-03），
 * 再按 doubanId 去重合并到 marksMap，极少数无 doubanId 的电影以 Base64URL 键记入 legacyMap（P1-04）。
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

  // 第一步：同 movieId 先选 marked_at 最新的一条（保留 unwatched 态，避免旧 watched 复活）
  const latestByMovieId = new Map();
  const list = Array.isArray(legacyMarks) ? legacyMarks : [];
  for (let i = 0; i < list.length; i++) {
    const row = list[i];
    if (!row || !row.movieId) continue;
    const mid = String(row.movieId);
    const ts = parseTs(row.marked_at);
    const prev = latestByMovieId.get(mid);
    if (!prev || ts >= prev.ts) {
      latestByMovieId.set(mid, { row, ts });
    }
  }

  // 第二步：按 doubanId 归并（同一 doubanId 多个榜单条目取最新）
  const latestByDouban = new Map();
  const unmatchedLegacyMarks = [];
  for (const [mid, { row, ts }] of latestByMovieId.entries()) {
    const gid = (isValidDoubanId(row.doubanId) && String(row.doubanId).trim())
      || (idMap && idMap[mid])
      || doubanIdFromLegacyMovieId(mid);
    const code = encodeStatus(row.status);
    if (gid) {
      const prev = latestByDouban.get(gid);
      if (!prev || ts >= prev.ts) {
        latestByDouban.set(gid, { code, ts, row });
      }
    } else if (isNonMovieId(mid)) {
      if (code) unmatchedLegacyMarks.push(row);
    } else if (code) {
      const safeKey = encodeLegacyKey(mid);
      const prev = legacyMap[safeKey];
      if (!prev || ts >= prev.t) {
        legacyMap[safeKey] = { s: code, t: ts };
      }
    }
  }

  for (const [gid, { code, ts, row }] of latestByDouban.entries()) {
    if (!code) {
      // 最新状态是取消（unwatched）：只有当 existingUnifiedMarks 没有更新记录时才移除
      if (marksMap[gid] && ts >= marksMap[gid].t) delete marksMap[gid];
      continue;
    }
    const prev = marksMap[gid];
    if (!prev || ts >= prev.t) {
      const entry = { s: code, t: ts };
      // 保留旧表豆瓣导入归属，支持跨灰度撤销（P0-09）
      if (row.importId) entry.imp = String(row.importId);
      if (row.prevStatus && encodeStatus(row.prevStatus)) {
        entry.ps = encodeStatus(row.prevStatus);
        entry.pt = parseTs(row.prevMarkedAt);
      }
      marksMap[gid] = entry;
    }
  }

  return { marksMap, legacyMap, unmatchedLegacyMarks };
}

async function readAllLegacyMarks(db, openid) {
  const out = [];
  const _ = db.command;
  let after = '';
  while (true) {
    const cond = after ? _.and([{ openid }, { _id: _.gt(after) }]) : { openid };
    const res = await db.collection('Marks')
      .where(cond)
      .orderBy('_id', 'asc')
      .field({ _id: true, movieId: true, doubanId: true, status: true, marked_at: true, importId: true, prevStatus: true, prevMarkedAt: true })
      .limit(1000)
      .get();
    const rows = (res && res.data) || [];
    out.push(...rows);
    if (rows.length < 1000) break;
    after = rows[rows.length - 1]._id;
  }
  return out;
}

/**
 * 并发安全的统一懒迁移入口（修复 P0-02/03/07）：
 *   1. 若已 migrated:true 直接返回最新文档。
 *   2. 读旧 Marks + 完整 idMap，合并后通过唯一 _id `add()` 原子首建；
 *      若并发首建命中 DuplicateKey，直接重读最新文档，绝不用旧快照 `set()` 覆盖已确认的并发写入！
 */
async function ensureUserMigrated(db, openid, preReadDoc) {
  if (!openid) return { exists: false, migrated: false, marks: {}, legacy: {} };
  const current = preReadDoc || await readUserMovieMarks(db, openid);
  if (current.migrated) return current;

  const [legacyMarks, idMap] = await Promise.all([
    readAllLegacyMarks(db, openid),
    getMovieIdToDoubanIdMap(db),
  ]);

  const now = Date.now();
  if (!current.exists) {
    const { marksMap, legacyMap } = mergeLegacyMarksIntoUnified(legacyMarks, idMap, {}, {});
    try {
      await db.collection(COLLECTION).add({
        data: {
          _id: openid,
          marks: marksMap,
          legacy: legacyMap,
          migrated: true,
          migratedAt: now,
          updatedAt: now,
        },
      });
      return { exists: true, migrated: true, marks: marksMap, legacy: legacyMap };
    } catch (err) {
      if (isDuplicateKeyErr(err)) {
        // 并发请求已抢先建档：重读最新文档返回，绝不覆盖
        const latest = await readUserMovieMarks(db, openid);
        if (latest.migrated) return latest;
      } else {
        throw err;
      }
    }
  }

  // 文档已存在但 migrated=false（如极罕见过渡态）：重读最新再条件更新，仅更新 migrated:false 的文档
  const latest = await readUserMovieMarks(db, openid);
  if (latest.migrated) return latest;
  const { marksMap, legacyMap } = mergeLegacyMarksIntoUnified(legacyMarks, idMap, latest.marks, latest.legacy);
  const _ = db.command;
  await db.collection(COLLECTION).where({ _id: openid, migrated: _.neq(true) }).update({
    data: {
      marks: _.set(marksMap),
      legacy: _.set(legacyMap),
      migrated: true,
      migratedAt: now,
      updatedAt: now,
    },
  });
  return readUserMovieMarks(db, openid);
}

/**
 * 把 user_movie_marks (marks + legacy) 按当前榜单电影映射为兼容旧版的 marks 数组。
 * 可选传 openid 供 getThemeHub/logic.summarize 的 validMark 校验（修复 P0-10）。
 */
function synthesizeMarksForMovies(userMarksMap, movies, userLegacyMap, openidForSummary) {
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
    if (!entry) {
      const safeKey = encodeLegacyKey(mid);
      entry = lMap[safeKey] || lMap[mid] || null;
    }
    if (!entry) continue;
    const status = decodeStatus(entry.s);
    if (!status) continue;
    const ts = parseTs(entry.t);
    const row = {
      _id: gid ? ('umm_' + gid) : ('uml_' + mid),
      movieId: mid,
      ...(gid ? { doubanId: gid } : {}),
      status,
      marked_at: ts ? new Date(ts).toISOString() : '',
    };
    if (openidForSummary) row.openid = openidForSummary;
    out.push(row);
  }
  return out;
}

/**
 * 原子写入/删除单个或多个电影标记（1 次 DB 写）。
 * - 严格校验 status 枚举（修复 P1-10）
 * - 使用 _.set(val) 整项替换，彻底清掉旧 imp/ps/pt（修复 P0-08）
 * - 写入/删除带 doubanId 时若同时传了 legacyMovieId，一并清理旧 legacy 键（修复 P1-03）
 */
async function upsertUserMovieMarks(db, _, openid, changes) {
  if (!openid || !Array.isArray(changes) || !changes.length) {
    return { written: 0, removed: 0 };
  }
  const now = Date.now();
  const updateData = { updatedAt: now };
  let written = 0;
  let removed = 0;
  const setOp = (val) => (typeof _.set === 'function' ? _.set(val) : val);

  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    if (!c) continue;
    const parsed = parseMarkAction(c.status);
    if (!parsed.valid) {
      throw new Error('不支持的标记状态: ' + String(c.status));
    }
    const gid = isValidDoubanId(c.doubanId) ? String(c.doubanId).trim() : '';
    const lmid = c.legacyMovieId ? String(c.legacyMovieId).trim() : '';
    if (!gid && !lmid) continue;

    if (!parsed.clearing) {
      const ts = c.markedAt ? (parseTs(c.markedAt) || now) : now;
      const val = c.extra ? { s: parsed.code, t: ts, ...c.extra } : { s: parsed.code, t: ts };
      if (gid) {
        updateData['marks.' + gid] = setOp(val);
        if (lmid) updateData['legacy.' + encodeLegacyKey(lmid)] = _.remove();
      } else {
        updateData['legacy.' + encodeLegacyKey(lmid)] = setOp(val);
      }
      written++;
    } else {
      if (gid) {
        updateData['marks.' + gid] = _.remove();
        if (lmid) updateData['legacy.' + encodeLegacyKey(lmid)] = _.remove();
      } else {
        updateData['legacy.' + encodeLegacyKey(lmid)] = _.remove();
      }
      removed++;
    }
  }

  if (written === 0 && removed === 0) return { written: 0, removed: 0 };

  await db.collection(COLLECTION).doc(openid).update({ data: updateData });
  return { written, removed };
}

/**
 * 豆瓣导入一页电影直接写入 user_movie_marks（1 次 DB 写），先确保用户已迁移（修复 P0-07）。
 */
async function importDoubanEntriesToUnified(db, _, openid, entries, importId) {
  if (!openid || !Array.isArray(entries) || !entries.length) return { added: 0, upgraded: 0, skipped: 0 };
  const userDoc = await ensureUserMigrated(db, openid);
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
 * 手动改标已通过 _.set() 清除 imp，故只有未被手动修改的导入记录会被撤销（修复 P0-08）。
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
  parseMarkAction,
  encodeStatus,
  decodeStatus,
  isValidDoubanId,
  isNonMovieId,
  encodeLegacyKey,
  decodeLegacyKey,
  doubanIdFromLegacyMovieId,
  isUnifiedEnabledFor,
  resolveUserAuthority,
  readUserMovieMarks,
  getMovieIdToDoubanIdMap,
  mergeLegacyMarksIntoUnified,
  ensureUserMigrated,
  synthesizeMarksForMovies,
  upsertUserMovieMarks,
  importDoubanEntriesToUnified,
  undoDoubanImportInUnified,
  _resetCacheForTest,
};
