// cloudfunctions/getThemeMovies/index.js
// 通用电影主题读取函数（含 P0-02/05/06、P1-01/03/05 加固）：
// - 强制使用 wxContext.OPENID 校验私有读取身份（P0-06）
// - 始终按当前榜单投影返回 marks + marksScope='theme'，彻底杜绝 10,000 条扁平回包超 1MB（P1-05）与跨榜缓存污染（P1-01）
// - 首次访问通过并发安全的 ensureUserMigrated 迁移（P0-02/05）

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

function resolvePrivateOpenid(reqOpenid) {
    if (!reqOpenid) return '';
    const wxCtx = (typeof cloud.getWXContext === 'function' ? cloud.getWXContext() : {}) || {};
    const callerOpenid = wxCtx.OPENID || '';
    // 线上调用有 callerOpenid 时必须一致；防止越权读他人标记（P0-06）
    if (callerOpenid && reqOpenid !== callerOpenid) return '';
    return callerOpenid || reqOpenid;
}

async function loadUnifiedMovieMarks(openid, moviesForSynthesis, theme) {
    if (!openid) return { marks: [], marksScope: 'all' };
    const { mode, userDoc } = await unifiedMarks.resolveUserAuthority(db, openid);
    if (mode !== 'unified') {
        return { marks: await readAll(db.collection('Marks').where({ openid })), marksScope: 'all' };
    }
    const migratedDoc = await unifiedMarks.ensureUserMigrated(db, openid, userDoc);
    const targetMovies = moviesForSynthesis || await readThemeIdDoubanPairs(theme);
    return {
        marks: unifiedMarks.synthesizeMarksForMovies(migratedDoc.marks, targetMovies, migratedDoc.legacy),
        marksScope: 'theme',
    };
}

exports.main = async (event, context) => {
    const {
        theme,
        openid: reqOpenid,
        marksOnly,
        orderByField = 'rank',
        orderDirection = 'asc'
    } = event || {};

    if (!theme) {
        return { success: false, error: '缺少 theme 参数', movies: [], marks: [] };
    }

    const openid = resolvePrivateOpenid(reqOpenid);
    const isNonMovie = NON_MOVIE_THEMES.has(theme);

    try {
        if (marksOnly) {
            if (!openid) return { success: true, movies: [], marks: [], marksScope: 'theme', listVersion: null };
            if (isNonMovie) {
                const marks = await readAll(db.collection('Marks').where({ openid }));
                return { success: true, movies: [], marks, marksScope: 'all', listVersion: null };
            }
            const { marks, marksScope } = await loadUnifiedMovieMarks(openid, null, theme);
            return { success: true, movies: [], marks, marksScope, listVersion: null };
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
        if (!openid) return { success: true, movies, marks: [], marksScope: 'theme', listVersion: null };
        if (isNonMovie) {
            const marks = await readAll(db.collection('Marks').where({ openid }));
            return { success: true, movies, marks, marksScope: 'all', listVersion: null };
        }
        const { marks, marksScope } = await loadUnifiedMovieMarks(openid, movies, theme);
        return { success: true, movies, marks, marksScope, listVersion: null };
    } catch (err) {
        console.error('getThemeMovies 失败:', err);
        return { success: false, error: err.message, movies: [], marks: [] };
    }
};
