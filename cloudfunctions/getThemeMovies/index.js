// cloudfunctions/getThemeMovies/index.js
// 通用电影主题读取函数：按 theme 字段查询共享集合 generic_theme_movies，
// 电影标记统一读 user_movie_marks（1 人 1 文档，按 doubanId 全榜单自动同步，首次访问自动懒迁移）；
// 非电影主题（如游戏榜 tgaGoty / ignTop100）保持原 Marks 集合。
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const unifiedMarks = require('./unifiedMarks');
const MAX_LIMIT = 100;
const NON_MOVIE_THEMES = new Set(['tgaGoty', 'ignTop100']);

async function readAll(query) {
    const countRes = await query.count();
    const total = countRes.total;
    if (total === 0) return [];

    const batchTimes = Math.ceil(total / MAX_LIMIT);
    const tasks = [];
    for (let i = 0; i < batchTimes; i++) {
        tasks.push(query.skip(i * MAX_LIMIT).limit(MAX_LIMIT).get());
    }
    const results = await Promise.all(tasks);
    let data = [];
    results.forEach(r => { data = data.concat(r.data); });
    return data;
}

async function readThemeIdDoubanPairs(theme) {
    const out = [];
    const _ = db.command;
    let after = '';
    while (true) {
        const cond = after ? _.and([{ theme }, { _id: _.gt(after) }]) : { theme };
        const res = await db.collection('generic_theme_movies')
            .where(cond)
            .orderBy('_id', 'asc')
            .field({ _id: true, doubanId: true })
            .limit(1000)
            .get();
        const rows = (res && res.data) || [];
        out.push(...rows);
        if (rows.length < 1000) break;
        after = rows[rows.length - 1]._id;
    }
    return out;
}

async function loadUnifiedMovieMarks(openid, moviesForSynthesis, supportsUnifiedMarks, theme) {
    if (!openid) return [];
    const enabled = await unifiedMarks.isUnifiedEnabledFor(db, openid);
    if (!enabled) return readAll(db.collection('Marks').where({ openid }));
    const userDoc = await unifiedMarks.readUserMovieMarks(db, openid);
    if (userDoc.migrated) {
        if (supportsUnifiedMarks && !moviesForSynthesis) {
            return unifiedMarks.toFlatMarks(userDoc.marks, userDoc.legacy);
        }
        const targetMovies = moviesForSynthesis || await readThemeIdDoubanPairs(theme);
        return unifiedMarks.synthesizeMarksForMovies(userDoc.marks, targetMovies, userDoc.legacy);
    }

    // 首次访问懒迁移：读一次旧 Marks → 按 doubanId 去重合并（无 doubanId 电影记入 legacy 兜底）→ 写回 user_movie_marks(migrated:true)
    const [legacyMarks, idMap] = await Promise.all([
        readAll(db.collection('Marks').where({ openid })),
        unifiedMarks.getMovieIdToDoubanIdMap(db),
    ]);
    const { marksMap, legacyMap, unmatchedLegacyMarks } = unifiedMarks.mergeLegacyMarksIntoUnified(legacyMarks, idMap, userDoc.marks, userDoc.legacy);
    try {
        await unifiedMarks.completeUserMigration(db, openid, marksMap, legacyMap);
    } catch (err) {
        console.warn('[getThemeMovies] 懒迁移写入 user_movie_marks 失败（不影响本次读取）:', (err && err.message) || err);
    }
    if (supportsUnifiedMarks && !moviesForSynthesis) {
        return unifiedMarks.toFlatMarks(marksMap, legacyMap).concat(unmatchedLegacyMarks);
    }
    const targetMovies = moviesForSynthesis || await readThemeIdDoubanPairs(theme);
    return unifiedMarks.synthesizeMarksForMovies(marksMap, targetMovies, legacyMap).concat(unmatchedLegacyMarks);
}

exports.main = async (event, context) => {
    const {
        theme,
        openid,
        marksOnly,
        supportsUnifiedMarks,
        orderByField = 'rank',
        orderDirection = 'asc'
    } = event || {};

    if (!theme) {
        return { success: false, error: '缺少 theme 参数', movies: [], marks: [] };
    }

    const isNonMovie = NON_MOVIE_THEMES.has(theme);

    try {
        if (marksOnly) {
            const marks = !openid
                ? []
                : isNonMovie
                    ? await readAll(db.collection('Marks').where({ openid }))
                    : await loadUnifiedMovieMarks(openid, null, !!supportsUnifiedMarks, theme);
            return { success: true, movies: [], marks, listVersion: null };
        }

        const moviesQuery = db.collection('generic_theme_movies')
            .where({ theme })
            .orderBy(orderByField, orderDirection);

        if (event && event.audit) {
            const movies = await readAll(moviesQuery);
            const missingId = m => !m.doubanId;
            const missingRating = m => !(Number(m.rating) > 0);
            const coverOf = m => m.cover || m.coverUrl || m.originalCover || m.bangumiCover || '';
            const missingCover = m => !coverOf(m);
            const externalCover = m => /^https?:\/\//.test(coverOf(m));
            const missingAny = m => missingId(m) || missingRating(m) || missingCover(m);
            const summary = {
                total: movies.length,
                missingDoubanId: movies.filter(missingId).length,
                missingRating: movies.filter(missingRating).length,
                missingCover: movies.filter(missingCover).length,
                externalCover: movies.filter(externalCover).length,
                missingAny: movies.filter(missingAny).length
            };
            if (event.summaryOnly) return { success: true, summary };
            const filters = { missing: missingAny, missingId, missingRating, missingCover, externalCover, all: () => true };
            const filter = event.filter || 'missing';
            if (!filters[filter]) return { success: false, error: '未知 audit filter', summary };
            const matches = movies.filter(filters[filter]);
            const offset = Math.max(0, Math.floor(Number(event.offset) || 0));
            const limit = Math.min(50, Math.max(1, Math.floor(Number(event.limit) || 20)));
            const items = matches.slice(offset, offset + limit).map(m => ({
                id: m._id, rank: m.rank, title: m.title, bangumiId: m.bangumiId || '',
                doubanId: m.doubanId || '', rating: m.rating || 0,
                hasCover: !!coverOf(m), externalCover: externalCover(m)
            }));
            return { success: true, summary, filter, matched: matches.length, items,
                nextOffset: offset + items.length < matches.length ? offset + items.length : null };
        }

        const movies = await readAll(moviesQuery);
        const hasDoubanMovies = !isNonMovie && movies.some(m => unifiedMarks.isValidDoubanId(m.doubanId));
        const marks = !openid
            ? []
            : hasDoubanMovies
                ? await loadUnifiedMovieMarks(openid, movies, !!supportsUnifiedMarks, theme)
                : await readAll(db.collection('Marks').where({ openid }));

        return { success: true, movies, marks, listVersion: null };
    } catch (err) {
        console.error('getThemeMovies 失败:', err);
        return { success: false, error: err.message, movies: [], marks: [] };
    }
};
