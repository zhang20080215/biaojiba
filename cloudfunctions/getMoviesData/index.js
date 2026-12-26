// cloudfunctions/getMoviesData/index.js
// 聚合云函数（含 P0-02/05/06、P1-01/05 加固）：
// - 强制使用 wxContext.OPENID 校验私有读取身份（P0-06）
// - 电影类按当前榜单投影返回 marks + marksScope='theme'（防 1MB 超包与跨榜缓存污染）
// - 图书类（douban_books / weread_books）保持 BookMarks 不变

const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const unifiedMarks = require('./unifiedMarks');
const MAX_LIMIT = 100;

const THEME_VERSION_DOC = {
    douban: 'top250_douban_version'
};

async function readListVersion(theme) {
    const docId = THEME_VERSION_DOC[theme];
    if (!docId) return null;
    try {
        const res = await db.collection('metaInfo').doc(docId).get();
        return res && res.data && res.data.version != null ? res.data.version : null;
    } catch (e) {
        return null;
    }
}

async function readAll(collectionName, query) {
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

function resolveCollectionConfig(theme, _) {
    let collectionName = 'movies';
    let orderByField = 'rank';
    let orderDirection = 'asc';
    let whereCondition = {};

    if (theme === 'imdb') {
        collectionName = 'imdb_movies';
    } else if (theme === 'oscar') {
        collectionName = 'oscar_movies';
        orderDirection = 'desc';
    } else if (theme === 'oscarAnime') {
        collectionName = 'oscar_anime_movies';
        orderDirection = 'desc';
    } else if (theme === 'boxoffice') {
        collectionName = 'boxoffice_movies';
    } else if (theme === 'chinese') {
        collectionName = 'chinese_movies';
    } else if (theme === 'annual') {
        collectionName = 'annual_movies';
        orderByField = 'updateTime';
        orderDirection = 'desc';
    } else if (theme === 'chinese_awards') {
        collectionName = 'chinese_award_movies';
        orderByField = 'awardYear';
        orderDirection = 'desc';
    } else if (theme === 'douban_books') {
        collectionName = 'douban_books';
    } else if (theme === 'weread_books') {
        collectionName = 'weread_books';
    }

    const topListCollections = new Set(['movies', 'imdb_movies', 'boxoffice_movies', 'chinese_movies', 'douban_books', 'weread_books']);
    if (topListCollections.has(collectionName)) {
        whereCondition = { isTop250: _.neq(false) };
    }
    return { collectionName, orderByField, orderDirection, whereCondition };
}

async function readCollectionIdDoubanPairs(collectionName, whereCondition) {
    const out = [];
    const _ = db.command;
    let after = '';
    while (true) {
        const cond = after
            ? (Object.keys(whereCondition).length ? _.and([whereCondition, { _id: _.gt(after) }]) : { _id: _.gt(after) })
            : whereCondition;
        const res = await db.collection(collectionName)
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
    // 严格绑定调用者身份（修复 R1）：缺上下文身份或与请求不一致时只返回公开条目，不查私有数据、不迁移
    if (!callerOpenid || reqOpenid !== callerOpenid) return '';
    return callerOpenid;
}

async function loadUnifiedMovieMarks(openid, moviesForSynthesis, collectionName, whereCondition) {
    if (!openid) return { marks: [], marksScope: 'all' };
    const { mode, userDoc } = await unifiedMarks.resolveUserAuthority(db, openid);
    if (mode !== 'unified') {
        return { marks: await readAll('Marks', db.collection('Marks').where({ openid })), marksScope: 'all' };
    }
    const migratedDoc = await unifiedMarks.ensureUserMigrated(db, openid, userDoc);
    const targetMovies = moviesForSynthesis || await readCollectionIdDoubanPairs(collectionName, whereCondition);
    return {
        marks: unifiedMarks.synthesizeMarksForMovies(migratedDoc.marks, targetMovies, migratedDoc.legacy),
        marksScope: 'theme',
    };
}

exports.main = async (event, context) => {
    const { theme, openid: reqOpenid, marksOnly } = event || {};
    const openid = resolvePrivateOpenid(reqOpenid);

    const isBookTheme = theme === 'douban_books' || theme === 'weread_books';
    const marksCollectionName = isBookTheme ? 'BookMarks' : 'Marks';

    const _ = db.command;
    const buildMarksWhere = (baseWhere) => {
        if (theme === 'weread_books') {
            return { ...baseWhere, source: 'weread' };
        }
        if (theme === 'douban_books') {
            return { ...baseWhere, source: _.or([_.eq('douban'), _.exists(false)]) };
        }
        return baseWhere;
    };

    const { collectionName, orderByField, orderDirection, whereCondition } = resolveCollectionConfig(theme, _);

    try {
        if (marksOnly) {
            if (!openid) {
                return { success: true, movies: [], marks: [], marksScope: 'theme', listVersion: await readListVersion(theme) };
            }
            if (isBookTheme) {
                const [marks, listVersion] = await Promise.all([
                    readAll(marksCollectionName, db.collection(marksCollectionName).where(buildMarksWhere({ openid }))),
                    readListVersion(theme)
                ]);
                // 书榜按 source 过滤，必须标记 marksScope='theme'，防豆瓣读书与微信读书串缓存（修复 R9）
                return { success: true, movies: [], marks, marksScope: 'theme', listVersion };
            }
            const [resMarks, listVersion] = await Promise.all([
                loadUnifiedMovieMarks(openid, null, collectionName, whereCondition),
                readListVersion(theme)
            ]);
            return { success: true, movies: [], marks: resMarks.marks, marksScope: resMarks.marksScope, listVersion };
        }

        const moviesQuery = db
            .collection(collectionName)
            .where(whereCondition)
            .orderBy(orderByField, orderDirection);

        const [moviesRaw, listVersion] = await Promise.all([
            readAll(collectionName, moviesQuery),
            readListVersion(theme)
        ]);

        let marks = [];
        let marksScope = 'theme';
        if (openid) {
            if (isBookTheme) {
                marks = await readAll(marksCollectionName, db.collection(marksCollectionName).where(buildMarksWhere({ openid })));
                marksScope = 'theme';
            } else {
                const resMarks = await loadUnifiedMovieMarks(openid, moviesRaw, collectionName, whereCondition);
                marks = resMarks.marks;
                marksScope = resMarks.marksScope;
            }
        }

        let movies = moviesRaw;
        if (theme === 'annual') {
            movies = [...moviesRaw].sort((a, b) => {
                const dateA = a.releaseDate ? String(a.releaseDate).slice(0, 10).replace(/\./g, '-').replace(/\//g, '-') : '';
                const dateB = b.releaseDate ? String(b.releaseDate).slice(0, 10).replace(/\./g, '-').replace(/\//g, '-') : '';
                if (dateA && dateB && dateA !== dateB) return dateA.localeCompare(dateB);
                if (dateA && !dateB) return -1;
                if (!dateA && dateB) return 1;
                return String(a.title || '').localeCompare(String(b.title || ''));
            });
        } else if (theme === 'chinese_awards') {
            const awardOrder = {
                jinma: 0,
                jinxiang: 1,
                jinji: 2,
                baihua: 3
            };

            movies = [...moviesRaw].sort((a, b) => {
                const yearDiff = Number(b.awardYear || 0) - Number(a.awardYear || 0);
                if (yearDiff !== 0) return yearDiff;

                const ceremonyA = Number(String(a.awardCeremony || '').replace(/\D/g, '')) || 0;
                const ceremonyB = Number(String(b.awardCeremony || '').replace(/\D/g, '')) || 0;
                if (ceremonyB !== ceremonyA) return ceremonyB - ceremonyA;

                const awardDiff = (awardOrder[String(a.awardKey || '').toLowerCase()] ?? 99) - (awardOrder[String(b.awardKey || '').toLowerCase()] ?? 99);
                if (awardDiff !== 0) return awardDiff;

                return String(a.title || '').localeCompare(String(b.title || ''));
            });
        }

        return { success: true, movies, marks, marksScope, listVersion };
    } catch (err) {
        console.error('getMoviesData 失败:', err);
        return { success: false, error: err.message, movies: [], marks: [] };
    }
};
