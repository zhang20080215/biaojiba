// 统一电影标记（方案 A：user_movie_marks，1 人 1 文档，_id = openid）
// 文档结构：
//   {
//     _id: "<openid>",
//     rev: 1,                  // 递增版本号，所有写入口均 _.inc(1)，导入/撤销用 CAS 条件更新防并发覆盖（R6）
//     marks:  { "<doubanId>": { s: "w"|"i", t: 1735171200000, imp?: "<importId>", ps?: "i", pt?: 1700000000000 } },
//     legacy: { "<b64url(movieId)>": { s: "w"|"i", t: 1735171200000 } },
//     migrated: true,
//     migratedAt: 1735171200000,
//     updatedAt: 1735171200000
//   }
// 灰度开关（复用 app_config key='ad_config'）：
//   - grayForceIn.unified_movie_marks: ["<openid>", ...]  白名单
//   - grayRollout.unified_movie_marks: 0~100              分桶放量（默认 0）
//   - unifiedMovieMarksActive: boolean                    是否已有用户曾迁移（默认 false；全 0 且 false 时 0 次访问新集合，修复 R2）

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

/**
 * 严格校验标记状态（修复 R3）：
 * 只允许显式 null 或合法字符串枚举；拒绝数组、对象、数字、undefined 及拼错字符串。
 */
function parseMarkAction(status) {
  if (status === null) {
    return { valid: true, clearing: true, code: '', normalized: '' };
  }
  if (typeof status !== 'string') {
    return { valid: false, clearing: false, code: '', normalized: '' };
  }
  if (Object.prototype.hasOwnProperty.call(WRITE_STATUSES, status)) {
    return { valid: true, clearing: false, code: WRITE_STATUSES[status], normalized: status };
  }
  if (CLEAR_STATUSES.has(status)) {
    return { valid: true, clearing: true, code: '', normalized: '' };
  }
  return { valid: false, clearing: false, code: '', normalized: '' };
}

function encodeStatus(status) {
  return typeof status === 'string' ? (WRITE_STATUSES[status] || '') : '';
}

function decodeStatus(code) {
  if (code === 'w' || code === 'watched') return 'watched';
  if (code === 'i' || code === 'wish') return 'wish';
  return '';
}

function isValidDoubanId(id) {
  return typeof id === 'string' || typeof id === 'number'
    ? /^\d{5,}$/.test(String(id).trim())
    : false;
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

/**
 * 严格识别「目标文档不存在」错误（修复 R2）：
 * 移除宽泛的 `not found` / `not exist`，仅匹配 CloudBase 明确的文档缺失文案。
 */
function isDocNotFoundErr(err) {
  if (!err) return false;
  const msg = String(err.errMsg || err.message || '');
  return /document with _id .* does not exist|doc\.get:fail.*does not exist|^missing$/i.test(msg);
}

function isDuplicateKeyErr(err) {
  if (!err) return false;
  const msg = String(err.errMsg || err.message || '');
  return err.errCode === -502001 || /E11000|duplicate key/i.test(msg);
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
  const m = /^(?:oscar_|oscar_anime_|cm_|douban:)(\d{5,})$/.exec(s);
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
        const active = doc.unifiedMovieMarksActive === true || pct > 0 || forceIn.length > 0;
        _rolloutCache = { forceIn: new Set(forceIn), pct, active, at: Date.now() };
        return _rolloutCache;
      })().finally(() => { _rolloutFlight = null; });
    }
    return _rolloutFlight;
  }
  return _rolloutCache;
}

async function isUnifiedEnabledFor(db, openid, existingUserDoc) {
  if (!openid) return false;
  if (existingUserDoc && existingUserDoc.migrated === true) return true;
  const cfg = await readRolloutConfig(db);
  if (cfg.forceIn.has(String(openid))) return true;
  if (cfg.pct >= 100) return true;
  if (cfg.pct <= 0) return false;
  return hashBucket(openid) < cfg.pct;
}

async function readUserMovieMarks(db, openid) {
  if (!openid) return { exists: false, migrated: false, rev: 0, marks: {}, legacy: {} };
  try {
    const res = await db.collection(COLLECTION).doc(openid).get();
    const data = res && res.data;
    if (!data) return { exists: false, migrated: false, rev: 0, marks: {}, legacy: {} };
    return {
      exists: true,
      migrated: data.migrated === true,
      rev: Number(data.rev) || 0,
      marks: (data.marks && typeof data.marks === 'object') ? data.marks : {},
      legacy: (data.legacy && typeof data.legacy === 'object') ? data.legacy : {},
    };
  } catch (err) {
    if (isDocNotFoundErr(err)) return { exists: false, migrated: false, rev: 0, marks: {}, legacy: {} };
    throw err;
  }
}

/**
 * 判断该用户的权威数据源（修复 R2 & P0-05）：
 *   1. 先读缓存的灰度配置：当 0% 且白名单为空且 unifiedMovieMarksActive=false 时，
 *      直接返回 legacy（0 次查询 user_movie_marks，完全隔离未开启阶段！）。
 *   2. 一旦开启过（active=true）：先查 user_movie_marks.doc(openid)；
 *      已迁移（migrated===true）永久锁定 unified；否则按灰度决定。
 */
async function resolveUserAuthority(db, openid) {
  const emptyDoc = { exists: false, migrated: false, rev: 0, marks: {}, legacy: {} };
  if (!openid) return { mode: 'legacy', userDoc: emptyDoc };
  let cfg;
  try {
    cfg = await readRolloutConfig(db);
  } catch (err) {
    // 配置读取失败：无法确认归属，向上抛出允许调用方重试，绝不猜测写回旧表（R2）
    throw err;
  }
  if (!cfg.active) {
    return { mode: 'legacy', userDoc: emptyDoc };
  }
  const userDoc = await readUserMovieMarks(db, openid);
  if (userDoc.migrated) return { mode: 'unified', userDoc };
  const inRollout = cfg.forceIn.has(String(openid)) || cfg.pct >= 100 || (cfg.pct > 0 && hashBucket(openid) < cfg.pct);
  return { mode: inRollout ? 'unified' : 'legacy', userDoc };
}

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
 * 把历史 Marks 数组合并到 marksMap + legacyMap：
 *   - 同 movieId 先取最新（含 unwatched 取消态，修复 P0-03 & R5）
 *   - 仅当 row.importId 存在且 row.status === row.importStatus（未被用户手动改过）时才继承 imp，
 *     并在同 doubanId 多个别名行中保留任意一行带有的 prevStatus/prevMarkedAt（修复 R7）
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

  const latestByDouban = new Map();
  const unmatchedLegacyMarks = [];
  for (const [mid, { row, ts }] of latestByMovieId.entries()) {
    const gid = (isValidDoubanId(row.doubanId) && String(row.doubanId).trim())
      || (idMap && idMap[mid])
      || doubanIdFromLegacyMovieId(mid);
    const code = encodeStatus(row.status);
    if (gid) {
      const prev = latestByDouban.get(gid);
      // 保留同批次中任意别名携带的前值（ps/pt），防止跨榜遍历顺序丢失前值（修复 R7 场景二）
      const rowUnmodifiedImp = (row.importId && (!row.importStatus || row.status === row.importStatus))
        ? String(row.importId) : '';
      const rowPrevStatus = (rowUnmodifiedImp && row.prevStatus && encodeStatus(row.prevStatus))
        ? encodeStatus(row.prevStatus) : '';
      const rowPrevTs = rowPrevStatus ? parseTs(row.prevMarkedAt) : 0;

      if (!prev || ts > prev.ts) {
        latestByDouban.set(gid, { code, ts, imp: rowUnmodifiedImp, ps: rowPrevStatus, pt: rowPrevTs });
      } else if (ts === prev.ts) {
        // 同时间戳：若任意一条已被用户手动修改（无 unmodified imp），不再归属导入批次；
        // 若同属该导入批次，合并保留 ps/pt
        const mergedImp = (prev.imp && rowUnmodifiedImp && prev.imp === rowUnmodifiedImp) ? prev.imp : '';
        const mergedPs = mergedImp ? (prev.ps || rowPrevStatus) : '';
        const mergedPt = mergedImp ? (prev.ps ? prev.pt : rowPrevTs) : 0;
        latestByDouban.set(gid, { code: code || prev.code, ts, imp: mergedImp, ps: mergedPs, pt: mergedPt });
      }
    } else if (isNonMovieId(mid)) {
      if (code) unmatchedLegacyMarks.push(row);
    } else {
      const safeKey = encodeLegacyKey(mid);
      const prev = legacyMap[safeKey];
      if (!code) {
        // 较新的无 ID 取消态同样清除已有 legacy 键（修复 R5）
        if (prev && ts >= prev.t) delete legacyMap[safeKey];
      } else if (!prev || ts >= prev.t) {
        legacyMap[safeKey] = { s: code, t: ts };
      }
    }
  }

  for (const [gid, info] of latestByDouban.entries()) {
    if (!info.code) {
      if (marksMap[gid] && info.ts >= marksMap[gid].t) delete marksMap[gid];
      continue;
    }
    const prev = marksMap[gid];
    if (!prev || info.ts >= prev.t) {
      const entry = { s: info.code, t: info.ts };
      if (info.imp) {
        entry.imp = info.imp;
        if (info.ps) {
          entry.ps = info.ps;
          entry.pt = info.pt || 0;
        }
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
      .field({ _id: true, movieId: true, doubanId: true, status: true, marked_at: true, importId: true, importStatus: true, prevStatus: true, prevMarkedAt: true })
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
 * 并发安全的统一懒迁移入口（修复 P0-02 & R5）：
 * 最终必须确认返回文档 exists===true && migrated===true，否则抛错，绝不静默返回未迁移文档。
 */
async function ensureUserMigrated(db, openid, preReadDoc) {
  if (!openid) throw new Error('缺少用户身份，无法迁移');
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
          rev: 1,
          marks: marksMap,
          legacy: legacyMap,
          migrated: true,
          migratedAt: now,
          updatedAt: now,
        },
      });
      return { exists: true, migrated: true, rev: 1, marks: marksMap, legacy: legacyMap };
    } catch (err) {
      if (isDuplicateKeyErr(err)) {
        const latest = await readUserMovieMarks(db, openid);
        if (latest.migrated) return latest;
      } else {
        throw err;
      }
    }
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    const latest = await readUserMovieMarks(db, openid);
    if (latest.migrated) return latest;
    if (!latest.exists) throw new Error('迁移目标文档不存在');
    const { marksMap, legacyMap } = mergeLegacyMarksIntoUnified(legacyMarks, idMap, latest.marks, latest.legacy);
    const _ = db.command;
    await db.collection(COLLECTION).where({ _id: openid, migrated: _.neq(true) }).update({
      data: {
        rev: _.inc(1),
        marks: _.set(marksMap),
        legacy: _.set(legacyMap),
        migrated: true,
        migratedAt: now,
        updatedAt: now,
      },
    });
    const verified = await readUserMovieMarks(db, openid);
    if (verified.exists && verified.migrated) return verified;
  }
  throw new Error('用户电影标记迁移未完成，请重试');
}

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
 * 原子写入/删除单个或多个电影标记（1 次 DB 写）：
 *   - 递增 rev（_.inc(1)），与导入/撤销的 CAS 互斥（R6）
 *   - _.set(val) 整项替换清旧 imp/ps/pt（P0-08）
 *   - 若 stats.updated === 0，重读核验目标字段是否已达预期，未达预期则抛错（修复 R5）
 */
async function upsertUserMovieMarks(db, _, openid, changes, opts) {
  if (!openid || !Array.isArray(changes) || !changes.length) {
    return { written: 0, removed: 0 };
  }
  const now = Date.now();
  const updateData = { updatedAt: now, rev: _.inc(1) };
  const expectedMarks = {};
  const expectedLegacy = {};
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
        expectedMarks[gid] = parsed.code;
        if (lmid) {
          const safeKey = encodeLegacyKey(lmid);
          updateData['legacy.' + safeKey] = _.remove();
          expectedLegacy[safeKey] = '';
        }
      } else {
        const safeKey = encodeLegacyKey(lmid);
        updateData['legacy.' + safeKey] = setOp(val);
        expectedLegacy[safeKey] = parsed.code;
      }
      written++;
    } else {
      if (gid) {
        updateData['marks.' + gid] = _.remove();
        expectedMarks[gid] = '';
        if (lmid) {
          const safeKey = encodeLegacyKey(lmid);
          updateData['legacy.' + safeKey] = _.remove();
          expectedLegacy[safeKey] = '';
        }
      } else {
        const safeKey = encodeLegacyKey(lmid);
        updateData['legacy.' + safeKey] = _.remove();
        expectedLegacy[safeKey] = '';
      }
      removed++;
    }
  }

  if (written === 0 && removed === 0) return { written: 0, removed: 0 };

  let res;
  if (opts && typeof opts.expectedRev === 'number') {
    res = await db.collection(COLLECTION)
      .where({ _id: openid, rev: opts.expectedRev })
      .update({ data: updateData });
    const updated = res && res.stats && res.stats.updated;
    if (updated === 0) {
      const conflictErr = new Error('CONFLICT_REV');
      conflictErr.code = 'CONFLICT_REV';
      throw conflictErr;
    }
    return { written, removed };
  }

  res = await db.collection(COLLECTION).doc(openid).update({ data: updateData });
  const updated = res && res.stats && res.stats.updated;
  if (updated === 0) {
    // 核验最终状态是否已达预期（防止目标文档缺失被静默当成功，修复 R5）
    const check = await readUserMovieMarks(db, openid);
    if (!check.exists) throw new Error('更新失败：用户标记文档不存在');
    for (const [gid, exp] of Object.entries(expectedMarks)) {
      const actual = check.marks[gid] ? encodeStatus(decodeStatus(check.marks[gid].s)) : '';
      if (actual !== exp) throw new Error('更新未生效，请重试');
    }
    for (const [lk, exp] of Object.entries(expectedLegacy)) {
      const actual = check.legacy[lk] ? encodeStatus(decodeStatus(check.legacy[lk].s)) : '';
      if (actual !== exp) throw new Error('更新未生效，请重试');
    }
  }

  return { written, removed };
}

/**
 * 豆瓣导入一页电影直接写入 user_movie_marks（CAS 乐观锁，并发冲突自动重读重试，修复 R6）。
 */
async function importDoubanEntriesToUnified(db, _, openid, entries, importId) {
  if (!openid || !Array.isArray(entries) || !entries.length) return { added: 0, upgraded: 0, skipped: 0 };
  await ensureUserMigrated(db, openid);

  for (let attempt = 0; attempt < 4; attempt++) {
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

    if (changes.length === 0) return { added: 0, upgraded: 0, skipped };
    try {
      await upsertUserMovieMarks(db, _, openid, changes, { expectedRev: userDoc.rev });
      return { added, upgraded, skipped };
    } catch (err) {
      if (err && err.code === 'CONFLICT_REV' && attempt < 3) continue;
      throw err;
    }
  }
  throw new Error('并发冲突过多，请重试导入');
}

/**
 * 撤销某次豆瓣导入在 user_movie_marks 中的写入（CAS 乐观锁，并发冲突自动重读重试，修复 R6）。
 */
async function undoDoubanImportInUnified(db, _, openid, importId) {
  if (!openid || !importId) return { removed: 0, restored: 0, kept: 0 };

  for (let attempt = 0; attempt < 4; attempt++) {
    const userDoc = await readUserMovieMarks(db, openid);
    if (!userDoc.exists) return { removed: 0, restored: 0, kept: 0 };
    const marks = userDoc.marks || {};
    const keys = Object.keys(marks);
    const changes = [];
    let removed = 0;
    let restored = 0;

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

    if (changes.length === 0) return { removed: 0, restored: 0, kept: 0 };
    try {
      await upsertUserMovieMarks(db, _, openid, changes, { expectedRev: userDoc.rev });
      return { removed, restored, kept: 0 };
    } catch (err) {
      if (err && err.code === 'CONFLICT_REV' && attempt < 3) continue;
      throw err;
    }
  }
  throw new Error('并发冲突过多，请重试撤销');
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
  readRolloutConfig,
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
