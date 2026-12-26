// cloudfunctions/getMoviesData/index.js
// 聚合云函数：一次性加载电影/图书列表 + 用户标记，减少客户端 API 调用次数。
// 电影类主题统一读 user_movie_marks（1 人 1 文档，按 doubanId 自动跨榜同步，首次访问懒迁移）；
// 图书类主题（douban_books / weread_books）继续走 BookMarks。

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

async function loadUnifiedMovieMarks(openid, moviesForSynthesis, supportsUnifiedMarks, collectionName, whereCondition) {
    if (!openid) return [];
    const enabled = await unifiedMarks.isUnifiedEnabledFor(db, openid);
    if (!enabled) return readAll('Marks', db.collection('Marks').where({ openid }));
    const userDoc = await unifiedMarks.readUserMovieMarks(db, openid);
    if (userDoc.migrated) {
        if (supportsUnifiedMarks && !moviesForSynthesis) {
            return unifiedMarks.toFlatMarks(userDoc.marks, userDoc.legacy);
        }
        const targetMovies = moviesForSynthesis || await readCollectionIdDoubanPairs(collectionName, whereCondition);
        return unifiedMarks.synthesizeMarksForMovies(userDoc.marks, targetMovies, userDoc.legacy);
    }

    const [legacyMarks, idMap] = await Promise.all([
        readAll('Marks', db.collection('Marks').where({ openid })),
        unifiedMarks.getMovieIdToDoubanIdMap(db),
    ]);
    const { marksMap, legacyMap, unmatchedLegacyMarks } = unifiedMarks.mergeLegacyMarksIntoUnified(legacyMarks, idMap, userDoc.marks, userDoc.legacy);
    try {
        await unifiedMarks.completeUserMigration(db, openid, marksMap, legacyMap);
    } catch (err) {
        console.warn('[getMoviesData] 懒迁移写入 user_movie_marks 失败（不影响本次读取）:', (err && err.message) || err);
    }
    if (supportsUnifiedMarks && !moviesForSynthesis) {
        return unifiedMarks.toFlatMarks(marksMap, legacyMap).concat(unmatchedLegacyMarks);
    }
    const targetMovies = moviesForSynthesis || await readCollectionIdDoubanPairs(collectionName, whereCondition);
    return unifiedMarks.synthesizeMarksForMovies(marksMap, targetMovies, legacyMap).concat(unmatchedLegacyMarks);
}

exports.main = async (event, context) => {
    const { theme, openid, marksOnly, supportsUnifiedMarks } = event || {};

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
            const [marks, listVersion] = await Promise.all([
                !openid
                    ? Promise.resolve([])
                    : isBookTheme
                        ? readAll(marksCollectionName, db.collection(marksCollectionName).where(buildMarksWhere({ openid })))
                        : loadUnifiedMovieMarks(openid, null, !!supportsUnifiedMarks, collectionName, whereCondition),
                readListVersion(theme)
            ]);
            return { success: true, movies: [], marks, listVersion };
        }

        const moviesQuery = db
            .collection(collectionName)
            .where(whereCondition)
            .orderBy(orderByField, orderDirection);

        const [moviesRaw, listVersion] = await Promise.all([
            readAll(collectionName, moviesQuery),
            readListVersion(theme)
        ]);

        const marks = !openid
            ? []
            : isBookTheme
                ? await readAll(marksCollectionName, db.collection(marksCollectionName).where(buildMarksWhere({ openid })))
                : await loadUnifiedMovieMarks(openid, moviesRaw, !!supportsUnifiedMarks, collectionName, whereCondition);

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

        return { success: true, movies, marks, listVersion };
    } catch (err) {
        console.error('getMoviesData 失败:', err);
        return { success: false, error: err.message, movies: [], marks: [] };
    }
};
