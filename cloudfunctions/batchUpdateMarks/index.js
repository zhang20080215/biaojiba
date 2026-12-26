// cloudfunctions/batchUpdateMarks/index.js
// 批量更新/新增标记（含 P0-01/02/03/05/06/08 与 P1-10 全部加固）：
// - 强制使用 wxContext.OPENID（P0-06）
// - 严格校验 status 枚举（P1-10）
// - 入组/已迁移用户：先 ensureUserMigrated，再 1 次原子写 user_movie_marks
// - 未入组用户：完整保留 movie_alias 跨榜扩散路径（P0-01）

const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const unifiedMarks = require('./unifiedMarks');

const ALIAS_COLLECTION = 'movie_alias';
const MAX_TOTAL_IDS = 600;
const WRITE_BATCH = 25;
const CHUNK = 50;
const QUERY_LIMIT = 500;
const TIME_BUDGET_MS = 15000;

async function expandWithAliases(movieIds) {
    const _ = db.command;
    const result = movieIds.slice();
    const seen = {};
    for (let i = 0; i < movieIds.length; i++) seen[movieIds[i]] = true;

    try {
        for (let i = 0; i < movieIds.length; i += CHUNK) {
            const chunk = movieIds.slice(i, i + CHUNK);
            const res = await db.collection(ALIAS_COLLECTION)
                .where({ _id: _.in(chunk) })
                .field({ _id: true, siblings: true })
                .limit(CHUNK)
                .get();
            const rows = (res && res.data) || [];
            for (let j = 0; j < rows.length; j++) {
                const sibs = rows[j].siblings || [];
                for (let k = 0; k < sibs.length; k++) {
                    if (seen[sibs[k]]) continue;
                    if (result.length >= MAX_TOTAL_IDS) return { ids: result, capped: true };
                    seen[sibs[k]] = true;
                    result.push(sibs[k]);
                }
            }
        }
    } catch (err) {
        console.warn('[batchUpdateMarks] 读取 movie_alias 失败，跳过跨榜单同步:', (err && err.errMsg) || err);
        return { ids: movieIds, failed: true };
    }
    return { ids: result, capped: false };
}

async function runInBatches(tasks, startedAt) {
    let ok = 0;
    let ran = 0;
    for (let i = 0; i < tasks.length; i += WRITE_BATCH) {
        if (Date.now() - startedAt > TIME_BUDGET_MS) break;
        const slice = tasks.slice(i, i + WRITE_BATCH);
        const res = await Promise.all(slice.map((fn) => fn()));
        for (let j = 0; j < res.length; j++) ok += res[j];
        ran += slice.length;
    }
    return { ok, ran, stopped: ran < tasks.length };
}

exports.main = async (event, context) => {
    const startedAt = Date.now();
    const { movieIds, status, openid: reqOpenid, syncAcrossThemes, doubanIds } = event || {};
    const wxCtx = (typeof cloud.getWXContext === 'function' ? cloud.getWXContext() : {}) || {};
    const callerOpenid = wxCtx.OPENID || '';
    // 严格绑定调用者身份（修复 R1）：无上下文身份或与请求不一致直接拒绝，禁止回退信任请求入参
    if (!callerOpenid || (reqOpenid && reqOpenid !== callerOpenid)) {
        return { success: false, error: '无权操作他人标记' };
    }
    const openid = callerOpenid;

    if (!Array.isArray(movieIds) || !movieIds.length || !movieIds.every(id => typeof id === 'string' && id.trim() !== '')) {
        return { success: false, error: '参数不完整' };
    }
    const hasStatus = event && Object.prototype.hasOwnProperty.call(event, 'status');
    const parsed = hasStatus ? unifiedMarks.parseMarkAction(status) : { valid: false };
    if (!parsed.valid) {
        return { success: false, error: '不支持的标记状态' };
    }
    const normalizedStatus = parsed.clearing ? 'unwatched' : parsed.normalized;

    const now = new Date().toISOString();
    const succeededIds = [];
    const requestedIds = new Set(movieIds.map(String));
    const _ = db.command;

    try {
        const hasMovieCandidates = movieIds.some(mid => !unifiedMarks.isNonMovieId(mid));
        const authority = hasMovieCandidates
            ? await unifiedMarks.resolveUserAuthority(db, openid)
            : { mode: 'legacy', userDoc: null };

        const explicitMap = (doubanIds && typeof doubanIds === 'object' && !Array.isArray(doubanIds)) ? doubanIds : null;
        const explicitArr = Array.isArray(doubanIds) ? doubanIds : null;

        let idMap = null;
        const unifiedChanges = [];
        const unifiedMovieIds = [];
        const legacyInputIds = [];

        if (authority.mode === 'unified') {
            await unifiedMarks.ensureUserMigrated(db, openid, authority.userDoc);
            for (let i = 0; i < movieIds.length; i++) {
                const mid = String(movieIds[i]);
                if (unifiedMarks.isNonMovieId(mid)) {
                    legacyInputIds.push(mid);
                    continue;
                }
                let gid = (explicitMap && unifiedMarks.isValidDoubanId(explicitMap[mid]) && String(explicitMap[mid]).trim())
                    || (explicitArr && unifiedMarks.isValidDoubanId(explicitArr[i]) && String(explicitArr[i]).trim())
                    || unifiedMarks.doubanIdFromLegacyMovieId(mid);
                if (!gid) {
                    if (!idMap) idMap = await unifiedMarks.getMovieIdToDoubanIdMap(db);
                    gid = (idMap && idMap[mid]) || '';
                }
                unifiedChanges.push(gid
                    ? { doubanId: gid, legacyMovieId: mid, status: parsed.normalized }
                    : { legacyMovieId: mid, status: parsed.normalized });
                unifiedMovieIds.push(mid);
            }
        } else {
            for (let i = 0; i < movieIds.length; i++) legacyInputIds.push(String(movieIds[i]));
        }

        let unifiedWritten = 0;
        if (unifiedChanges.length > 0) {
            const res = await unifiedMarks.upsertUserMovieMarks(db, _, openid, unifiedChanges);
            unifiedWritten = (res.written || 0) + (res.removed || 0);
            for (let i = 0; i < unifiedMovieIds.length; i++) succeededIds.push(unifiedMovieIds[i]);
        }

        // 未入组用户与非电影条目：完整保留原 movie_alias 扩散与 Marks 批量路径（P0-01）
        let updated = 0;
        let added = 0;
        let failed = 0;
        let pending = 0;
        let duplicates = 0;
        let expanded = { ids: legacyInputIds, capped: false, failed: false };

        if (legacyInputIds.length > 0) {
            const shouldExpand = syncAcrossThemes !== false && legacyInputIds.some(id => !unifiedMarks.isNonMovieId(id));
            expanded = shouldExpand ? await expandWithAliases(legacyInputIds) : { ids: legacyInputIds, capped: false, failed: false };
            const allIds = expanded.ids;

            const existingMap = {};
            for (let i = 0; i < allIds.length; i += CHUNK) {
                const existingRes = await db.collection('Marks')
                    .where({ openid, movieId: _.in(allIds.slice(i, i + CHUNK)) })
                    .limit(QUERY_LIMIT)
                    .get();
                (existingRes.data || []).forEach(m => {
                    const prev = existingMap[m.movieId];
                    if (!prev) { existingMap[m.movieId] = m; return; }
                    duplicates++;
                    if (new Date(m.marked_at) > new Date(prev.marked_at)) existingMap[m.movieId] = m;
                });
            }

            const updateTasks = [];
            const addTasks = [];
            const clearImp = typeof _.remove === 'function'
                ? { importId: _.remove(), importStatus: _.remove(), prevStatus: _.remove(), prevMarkedAt: _.remove() }
                : {};
            allIds.forEach(movieId => {
                const existing = existingMap[movieId];
                if (existing) {
                    if (existing.status === normalizedStatus) return;
                    updateTasks.push(() =>
                        db.collection('Marks').doc(existing._id).update({
                            data: { status: normalizedStatus, marked_at: now, ...clearImp }
                        }).then(() => { if (requestedIds.has(movieId)) succeededIds.push(movieId); return 1; }).catch(err => {
                            console.error(`更新 ${movieId} 失败`, (err && err.errMsg) || err);
                            return 0;
                        })
                    );
                } else {
                    addTasks.push(() =>
                        db.collection('Marks').add({
                            data: { movieId, openid, status: normalizedStatus, marked_at: now }
                        }).then(() => { if (requestedIds.has(movieId)) succeededIds.push(movieId); return 1; }).catch(err => {
                            console.error(`新增 ${movieId} 失败`, (err && err.errMsg) || err);
                            return 0;
                        })
                    );
                }
            });

            const upRes = await runInBatches(updateTasks, startedAt);
            const addRes = await runInBatches(addTasks, startedAt);
            const attempted = upRes.ran + addRes.ran;
            updated = upRes.ok;
            added = addRes.ok;
            pending = (updateTasks.length + addTasks.length) - attempted;
            failed = attempted - (upRes.ok + addRes.ok);
        }

        const clean = failed === 0 && pending === 0;
        return {
            success: clean,
            succeededIds,
            partial: !clean,
            unified: unifiedChanges.length > 0,
            unifiedWritten,
            updated: updated + unifiedWritten,
            added,
            failed,
            pending,
            timedOut: pending > 0,
            duplicates,
            requested: movieIds.length,
            synced: Math.max(0, expanded.ids.length - legacyInputIds.length),
            aliasCapped: !!expanded.capped,
            aliasFailed: !!expanded.failed,
            costMs: Date.now() - startedAt
        };
    } catch (err) {
        console.error('batchUpdateMarks 失败:', err);
        return { success: false, partial: true, succeededIds, error: err.message };
    }
};
