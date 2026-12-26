// cloudfunctions/batchUpdateMarks/index.js
// 批量更新/新增标记：
//   - 电影类（能解析出有效 doubanId）：1 次原子写入 user_movie_marks.doc(openid)，全榜单自动同步！
//   - 非电影类（游戏/景区/博物馆/省市等）：保持原 Marks 集合分批写入。

const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const unifiedMarks = require('./unifiedMarks');

const WRITE_BATCH = 25;
const CHUNK = 50;
const QUERY_LIMIT = 500;
const TIME_BUDGET_MS = 15000;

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
    const { movieIds, status, openid, doubanIds } = event || {};

    if (!movieIds || !movieIds.length || !status || !openid) {
        return { success: false, error: '参数不完整' };
    }

    const now = new Date().toISOString();
    const succeededIds = [];
    const _ = db.command;
    const isClear = !status || status === 'unwatched' || status === 'unread';

    try {
        const unifiedEnabled = await unifiedMarks.isUnifiedEnabledFor(db, openid);
        // 1. 解析 movieId -> doubanId（仅当用户命中灰度开关时走 user_movie_marks）
        const explicitMap = (doubanIds && typeof doubanIds === 'object' && !Array.isArray(doubanIds)) ? doubanIds : null;
        const explicitArr = Array.isArray(doubanIds) ? doubanIds : null;

        let idMap = null;
        const unifiedChanges = [];
        const unifiedMovieIds = [];
        const legacyIds = [];

        for (let i = 0; i < movieIds.length; i++) {
            const mid = String(movieIds[i]);
            if (!unifiedEnabled || unifiedMarks.isNonMovieId(mid)) {
                legacyIds.push(mid);
                continue;
            }
            let gid = (explicitMap && unifiedMarks.isValidDoubanId(explicitMap[mid]) && String(explicitMap[mid]).trim())
                || (explicitArr && unifiedMarks.isValidDoubanId(explicitArr[i]) && String(explicitArr[i]).trim())
                || unifiedMarks.doubanIdFromLegacyMovieId(mid);
            if (!gid) {
                if (!idMap) idMap = await unifiedMarks.getMovieIdToDoubanIdMap(db);
                gid = (idMap && idMap[mid]) || '';
            }
            if (gid) {
                unifiedChanges.push({ doubanId: gid, status: isClear ? '' : status });
            } else {
                unifiedChanges.push({ legacyMovieId: mid, status: isClear ? '' : status });
            }
            unifiedMovieIds.push(mid);
        }

        let unifiedWritten = 0;
        if (unifiedChanges.length > 0) {
            const res = await unifiedMarks.upsertUserMovieMarks(db, _, openid, unifiedChanges);
            unifiedWritten = (res.written || 0) + (res.removed || 0);
            for (let i = 0; i < unifiedMovieIds.length; i++) succeededIds.push(unifiedMovieIds[i]);
        }

        // 2. 非电影条目（无 doubanId）走原 Marks 批量路径
        let updated = 0;
        let added = 0;
        let failed = 0;
        let pending = 0;
        let duplicates = 0;

        if (legacyIds.length > 0) {
            const existingMap = {};
            for (let i = 0; i < legacyIds.length; i += CHUNK) {
                const existingRes = await db.collection('Marks')
                    .where({ openid, movieId: _.in(legacyIds.slice(i, i + CHUNK)) })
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
            legacyIds.forEach(movieId => {
                const existing = existingMap[movieId];
                if (existing) {
                    if (existing.status === status) { succeededIds.push(movieId); return; }
                    updateTasks.push(() =>
                        db.collection('Marks').doc(existing._id).update({
                            data: { status, marked_at: now }
                        }).then(() => { succeededIds.push(movieId); return 1; }).catch(err => {
                            console.error(`更新 ${movieId} 失败`, (err && err.errMsg) || err);
                            return 0;
                        })
                    );
                } else if (!isClear) {
                    addTasks.push(() =>
                        db.collection('Marks').add({
                            data: { movieId, openid, status, marked_at: now }
                        }).then(() => { succeededIds.push(movieId); return 1; }).catch(err => {
                            console.error(`新增 ${movieId} 失败`, (err && err.errMsg) || err);
                            return 0;
                        })
                    );
                } else {
                    succeededIds.push(movieId);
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
            synced: 0,
            costMs: Date.now() - startedAt
        };
    } catch (err) {
        console.error('batchUpdateMarks 失败:', err);
        return { success: false, partial: true, succeededIds, error: err.message };
    }
};
