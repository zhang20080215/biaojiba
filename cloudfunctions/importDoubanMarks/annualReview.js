const crypto = require('crypto');
const https = require('https');
const { parseUid, doubanTimeToIso } = require('./logic');
const { BATCH_SIZE, createAnnualCoverMirror } = require('./annualCovers');

const YEAR = 2026;
const COLLECTION = 'douban_annual_reviews';
const RETRY_MS = 2 * 60 * 1000;
const HOUR_WINDOW_MS = 60 * 60 * 1000;
const MAX_STARTS_PER_HOUR = 3;
const DATE = /^2026-\d{2}-\d{2}(?=$|[ T])/;
const WEREAD_GATEWAY = 'https://i.weread.qq.com/api/agent/gateway';
const WEREAD_SKILL_VERSION = '1.0.5';
const WEREAD_YEAR_BASE = Math.floor(Date.parse(`${YEAR}-01-01T00:00:00+08:00`) / 1000);
const GENRES = new Set('剧情 喜剧 动作 爱情 科幻 动画 悬疑 惊悚 恐怖 纪录片 短片 音乐 歌舞 家庭 儿童 传记 历史 战争 犯罪 西部 奇幻 冒险 灾难 武侠 古装 运动 黑色电影 戏曲'.split(' '));

function hash(value) {
    return crypto.createHash('sha256').update(value).digest('hex').slice(0, 32);
}

function text(value, size) {
    return typeof value === 'string' ? value.trim().slice(0, size) : '';
}

function labels(value, size) {
    const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\/、,，]/) : [];
    return list.map(v => text(v && typeof v === 'object' ? v.name : v, 30)).filter(Boolean).slice(0, size);
}

function numeric(value, max) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 && n <= max ? n : 0;
}

function cover(value) {
    const url = text(value, 500);
    return /^cloud:\/\/[\w.-]+\//.test(url) || /^https:\/\/([\w-]+\.)?doubanio\.com\//i.test(url) ? url : '';
}

function annualEntry(interest) {
    const subject = interest && interest.subject;
    if (!subject || !/^\d+$/.test(String(subject.id || ''))) return null;
    const sourceDate = text(interest.create_time, 40);
    if (!DATE.test(sourceDate)) return null;
    const date = sourceDate.slice(0, 10);
    const localMidnight = Date.parse(date + 'T00:00:00+08:00');
    if (!Number.isFinite(localMidnight) || new Date(localMidnight + 8 * 3600000).toISOString().slice(0, 10) !== date) return null;
    const markedAt = doubanTimeToIso(sourceDate, new Date(localMidnight).toISOString());
    const subtitle = text(subject.card_subtitle, 300).split(/\s+\/\s+/);
    const year = String(subject.year || subtitle[0] || '').match(/(?:18|19|20)\d\d/);
    const genres = labels(subject.genres, 8);
    const subtitleGenres = labels(subtitle[2], 8).flatMap(s => s.split(/\s+/)).filter(g => GENRES.has(g));
    const regions = labels(subject.countries || subject.regions, 6);
    const subtitleRegions = /^\d{4}$/.test(subtitle[0]) && subtitleGenres.length && subtitle[1]
        ? labels(subtitle[1].split(/\s+/), 6) : [];
    const publicRating = subject.rating || {};
    const image = subject.pic || subject.images || {};
    return {
        doubanId: String(subject.id),
        title: text(subject.title, 120) || '未命名作品',
        date,
        markedAt,
        poster: [image.normal, image.large, subject.cover, subject.cover_url].map(cover).find(Boolean) || '',
        year: year ? Number(year[0]) : 0,
        genres: genres.length ? genres : subtitleGenres,
        countries: regions.length ? regions : subtitleRegions,
        ratingCount: numeric(publicRating.count, 1e9),
        doubanRating: numeric(publicRating.value || publicRating.average, 10),
        userRating: numeric(interest.rating && (interest.rating.value || interest.rating), 5)
    };
}

function annualBookEntry(interest) {
    const subject = interest && interest.subject;
    if (!subject || !/^\d+$/.test(String(subject.id || ''))) return null;
    const sourceDate = text(interest.create_time, 40);
    if (!DATE.test(sourceDate)) return null;
    const date = sourceDate.slice(0, 10);
    const localMidnight = Date.parse(date + 'T00:00:00+08:00');
    if (!Number.isFinite(localMidnight) || new Date(localMidnight + 8 * 3600000).toISOString().slice(0, 10) !== date) return null;
    const markedAt = doubanTimeToIso(sourceDate, new Date(localMidnight).toISOString());
    const subtitle = text(subject.card_subtitle, 300).split(/\s+\/\s+/);
    const pubText = Array.isArray(subject.pubdate) ? subject.pubdate.join(' ') : String(subject.pubdate || subject.year || subtitle.join(' '));
    const yearMatch = pubText.match(/(?:18|19|20)\d\d/);
    const authors = labels(subject.author, 4);
    const subtitleAuthor = !authors.length && subtitle[0] && !/^\d{4}/.test(subtitle[0]) ? labels(subtitle[0], 3) : [];
    const publishers = labels(subject.press || subject.publisher, 3);
    const subtitlePress = !publishers.length && subtitle[1] && !/^\d{4}/.test(subtitle[1]) ? labels(subtitle[1], 2) : [];
    const tags = labels(interest.tags || subject.tags || subject.genres, 8);
    const publicRating = subject.rating || {};
    const image = subject.pic || subject.images || {};
    return {
        doubanId: String(subject.id),
        mediaType: 'book',
        title: text(subject.title, 120) || '未命名书籍',
        date,
        markedAt,
        poster: [image.normal, image.large, subject.cover, subject.cover_url].map(cover).find(Boolean) || '',
        year: yearMatch ? Number(yearMatch[0]) : 0,
        author: (authors.length ? authors : subtitleAuthor).join(' / '),
        genres: tags,
        countries: publishers.length ? publishers : subtitlePress,
        ratingCount: numeric(publicRating.count, 1e9),
        doubanRating: numeric(publicRating.value || publicRating.average, 10),
        userRating: numeric(interest.rating && (interest.rating.value || interest.rating), 5)
    };
}

function callWereadGateway(apiKey, payload) {
    return new Promise((resolve, reject) => {
        const body = JSON.stringify({ ...payload, skill_version: WEREAD_SKILL_VERSION });
        const req = https.request(WEREAD_GATEWAY, {
            method: 'POST',
            headers: {
                'Authorization': 'Bearer ' + apiKey,
                'Content-Type': 'application/json; charset=utf-8',
                'Content-Length': Buffer.byteLength(body)
            },
            timeout: 12000
        }, res => {
            let buf = '';
            res.setEncoding('utf8');
            res.on('data', c => { buf += c; });
            res.on('end', () => {
                let json = null;
                try { json = JSON.parse(buf); } catch (_) {}
                if (res.statusCode !== 200 || !json) {
                    const detail = (json && (json.errmsg || json.message)) || `HTTP ${res.statusCode}`;
                    return reject(new Error(`微信读书接口异常（${detail}），请检查 API Key 是否有效`));
                }
                if (json.errcode && json.errcode !== 0) {
                    return reject(new Error(json.errmsg || `微信读书授权失败（errcode ${json.errcode}），请检查 API Key`));
                }
                const hasData = json.totalReadTime != null || json.readDays != null || Array.isArray(json.books) || Array.isArray(json.readLongest) || json.readTimes;
                if (json.upgrade_info && json.upgrade_info.message && !hasData) {
                    return reject(new Error(String(json.upgrade_info.message)));
                }
                resolve(json);
            });
        });
        req.on('timeout', () => req.destroy(new Error('连接微信读书超时，请重试')));
        req.on('error', err => reject(err));
        req.write(body);
        req.end();
    });
}

function unixToCstDate(sec) {
    const n = Number(sec);
    if (!Number.isFinite(n) || n <= 0) return '';
    return new Date(n * 1000 + 8 * 3600000).toISOString().slice(0, 10);
}

function buildWereadSnapshot(readdata, shelf) {
    const booksMap = new Map();
    const readLongest = Array.isArray(readdata && readdata.readLongest) ? readdata.readLongest : [];
    readLongest.forEach((item, idx) => {
        const b = item.book || item.albumInfo || {};
        const id = String(b.bookId || b.albumId || ('wr_' + idx));
        const title = text(b.title || b.name, 120);
        if (!title) return;
        booksMap.set(id, {
            doubanId: id,
            mediaType: 'book',
            source: 'weread',
            title,
            author: text(b.author || b.authorName, 80),
            poster: text(b.cover, 500),
            date: `${YEAR}-12-01`,
            markedAt: `${YEAR}-12-01T12:00:00.000Z`,
            readTimeSec: numeric(item.readTime, 1e9),
            tags: Array.isArray(item.tags) ? item.tags.map(t => text(t, 20)).filter(Boolean) : [],
            genres: b.category ? [text(b.category, 30)] : [],
            countries: [],
            year: 0,
            userRating: 0,
            doubanRating: 0,
            ratingCount: 0,
            finishReading: false
        });
    });

    const shelfBooks = Array.isArray(shelf && shelf.books) ? shelf.books : [];
    shelfBooks.forEach(b => {
        const id = String(b.bookId || '');
        const date = unixToCstDate(b.readUpdateTime || b.updateTime);
        if (!id || !date.startsWith(YEAR + '-')) return;
        const prev = booksMap.get(id);
        const title = text(b.title, 120) || (prev && prev.title) || '未命名书籍';
        booksMap.set(id, {
            doubanId: id,
            mediaType: 'book',
            source: 'weread',
            title,
            author: text(b.author, 80) || (prev && prev.author) || '',
            poster: text(b.cover, 500) || (prev && prev.poster) || '',
            date,
            markedAt: new Date((Number(b.readUpdateTime || b.updateTime) || 0) * 1000).toISOString(),
            readTimeSec: (prev && prev.readTimeSec) || 0,
            tags: (prev && prev.tags) || [],
            genres: b.category ? [text(b.category, 30)] : ((prev && prev.genres) || []),
            countries: [],
            year: 0,
            userRating: 0,
            doubanRating: 0,
            ratingCount: 0,
            finishReading: b.finishReading === 1
        });
    });

    const albums = Array.isArray(shelf && shelf.albums) ? shelf.albums : [];
    albums.forEach(a => {
        const info = (a && a.albumInfo) || {};
        const extra = (a && a.albumInfoExtra) || {};
        const id = String(info.albumId || '');
        const date = unixToCstDate(extra.lectureReadUpdateTime || info.updateTime);
        if (!id || !date.startsWith(YEAR + '-')) return;
        if (booksMap.has(id)) return;
        booksMap.set(id, {
            doubanId: id,
            mediaType: 'book',
            source: 'weread',
            title: text(info.name, 120) || '有声专辑',
            author: text(info.authorName, 80),
            poster: text(info.cover, 500),
            date,
            markedAt: new Date((Number(extra.lectureReadUpdateTime || info.updateTime) || 0) * 1000).toISOString(),
            readTimeSec: 0,
            tags: ['有声书'],
            genres: ['有声书'],
            countries: [],
            year: 0,
            userRating: 0,
            doubanRating: 0,
            ratingCount: 0,
            finishReading: info.finish === 1
        });
    });

    // Monthly reading seconds (1..12) from readdata.readTimes
    const monthlySeconds = Array(12).fill(0);
    const rt = (readdata && readdata.readTimes) || {};
    for (const [tsKey, secs] of Object.entries(rt)) {
        const d = unixToCstDate(Number(tsKey));
        if (d.startsWith(YEAR + '-')) {
            const m = Number(d.slice(5, 7));
            if (m >= 1 && m <= 12) monthlySeconds[m - 1] += numeric(secs, 1e9);
        }
    }

    const categories = (Array.isArray(readdata && readdata.preferCategory) ? readdata.preferCategory : [])
        .filter(c => c && c.categoryTitle && (c.readingTime > 0 || c.readingCount > 0))
        .slice(0, 6)
        .map(c => ({
            label: text(c.categoryTitle, 30),
            count: numeric(c.readingCount, 1e6),
            readingTimeSec: numeric(c.readingTime, 1e9)
        }));

    const authors = (Array.isArray(readdata && readdata.preferAuthor) ? readdata.preferAuthor : [])
        .filter(a => a && a.name)
        .slice(0, 6)
        .map(a => ({
            name: text(a.name, 40),
            count: numeric(a.count, 1e5),
            readTimeText: text(a.readTime, 30)
        }));

    const readStat = (Array.isArray(readdata && readdata.readStat) ? readdata.readStat : [])
        .filter(s => s && s.stat && s.counts)
        .map(s => ({ stat: text(s.stat, 20), counts: text(s.counts, 30) }));

    return {
        year: YEAR,
        savedAt: Date.now(),
        totalReadTimeSec: numeric(readdata && readdata.totalReadTime, 1e9),
        readDays: numeric(readdata && readdata.readDays, 366),
        dayAverageReadTimeSec: numeric(readdata && readdata.dayAverageReadTime, 1e7),
        preferTimeWord: text(readdata && readdata.preferTimeWord, 40),
        readStat,
        monthlySeconds,
        categories,
        authors,
        shelfTotal: shelfBooks.length + albums.length + (shelf && shelf.mp ? 1 : 0),
        records: [...booksMap.values()]
    };
}

function enrich(entries, facts) {
    return entries.map(entry => {
        const fact = facts[entry.doubanId];
        if (!fact) return entry;
        const year = String(fact.year || '').match(/(?:18|19|20)\d\d/);
        const factCovers = [fact.cover, fact.poster, fact.originalCover].map(cover);
        return {
            ...entry,
            year: entry.year || (year ? Number(year[0]) : 0),
            genres: entry.genres.length ? entry.genres : labels(fact.genres, 8),
            countries: entry.countries.length ? entry.countries : labels(fact.countries || fact.country, 6),
            poster: factCovers.find(url => url.startsWith('cloud://')) || cover(entry.poster) || factCovers.find(Boolean) || '',
            ratingCount: entry.ratingCount || numeric(fact.ratingCount, 1e9),
            doubanRating: entry.doubanRating || numeric(fact.rating || fact.doubanRating, 10)
        };
    });
}

function failure(code, error) {
    return { success: false, code, error };
}

function missing(err) {
    return /not exist|not found|DATABASE_COLLECTION_NOT_EXIST|DOCUMENT_NOT_EXIST/i.test(String(err && (err.errMsg || err.message) || ''));
}

async function read(ref) {
    try {
        const { data } = await ref.get();
        return (Array.isArray(data) ? data[0] : data) || null;
    } catch (err) {
        if (missing(err) || (err && err.errCode === -502005)) return null;
        throw err;
    }
}

function createAnnualReview({ db, fetchInterests, circuitOpen, tripCircuit, PAGE_SIZE, MAX_ACTIVE, countRegularActive, uploadFile, downloadCover, callWeread = callWereadGateway }) {
    const _ = db.command;
    const replaceField = value => (typeof _.set === 'function' ? _.set(value) : value);
    const mirrorCovers = createAnnualCoverMirror({ db, collection: COLLECTION, uploadFile, downloadCover });
    const ref = id => db.collection(COLLECTION).doc(id);
    const itemId = (owner, version, index) => hash([owner, version, index].join(':'));
    const paused = () => failure('PAUSED', '豆瓣暂时访问受限，进度已保留，请稍后继续');
    const unavailable = () => failure('NOT_OPEN', '2026 豆瓣观影回顾暂未开放');
    const stale = () => failure('STALE', '导入进度已更新，请重新打开回顾');

    async function countActive() {
        try {
            const result = await db.collection(COLLECTION).where({
                kind: 'review', 'draft.updatedAt': _.gt(Date.now() - RETRY_MS)
            }).count();
            return result.total;
        } catch (err) {
            if (missing(err) || (err && err.errCode === -502005)) return 0;
            throw err;
        }
    }

    async function enabled() {
        const result = await db.collection('app_config').where({ key: 'ad_config' }).limit(1).get();
        return !!(result.data && result.data[0] && result.data[0].showDoubanAnnualReview2026 === true);
    }

    function progress(draft) {
        return { version: draft.version, nextStart: draft.cursor, scanned: draft.scanned, total: draft.total };
    }

    function completed(meta, version) {
        return meta && meta.lastRun && meta.lastRun.version === version
            ? { success: true, finished: true, empty: meta.lastRun.empty } : stale();
    }

    async function start(event, owner, openid, current) {
        const uid = parseUid(event.uid);
        if (!uid) return failure('BAD_UID', '请输入自己的豆瓣主页链接或 ID');
        if (await circuitOpen()) return paused();
        const uidHash = hash(uid);
        const resuming = current && current.draft && current.draft.uidHash === uidHash;
        if (!resuming || current.draft.updatedAt <= Date.now() - RETRY_MS) {
            const [annualCount, standardCount] = await Promise.all([countActive(), countRegularActive()]);
            if (annualCount + standardCount >= MAX_ACTIVE) return failure('BUSY', '现在导入的人有点多，请稍后再试');
        }
        const version = crypto.randomBytes(12).toString('hex');
        const draft = await db.runTransaction(async tx => {
            const meta = tx.collection(COLLECTION).doc(owner);
            const latest = await read(meta);
            const now = Date.now();
            if (latest && latest.draft && latest.draft.uidHash === uidHash) {
                const updated = { ...latest.draft, updatedAt: now };
                await meta.update({ data: { draft: replaceField(updated) } });
                return { value: updated };
            }
            const recent = (Array.isArray(latest && latest.recentStarts) ? latest.recentStarts : [])
                .filter(ts => Number.isFinite(ts) && ts > now - HOUR_WINDOW_MS);
            if (recent.length >= MAX_STARTS_PER_HOUR) {
                return { limited: true };
            }
            const nextStarts = [...recent, now];
            const value = { version, uidHash, cursor: 0, pages: 0, scanned: 0, total: 0, updatedAt: now };
            if (latest) {
                await meta.update({ data: { kind: 'review', openid, year: YEAR, draft: replaceField(value), recentStarts: replaceField(nextStarts) } });
            } else {
                await meta.set({ data: { kind: 'review', openid, year: YEAR, draft: value, recentStarts: nextStarts } });
            }
            return { value, abandoned: latest && latest.draft && latest.draft.version };
        });
        if (draft.limited) {
            return failure('RATE_LIMIT', '每小时最多重新导入 3 次，请稍后再试');
        }
        await cleanup(owner, draft.abandoned);
        return { success: true, ...progress(draft.value) };
    }

    async function cleanup(owner, version) {
        if (!version) return;
        try {
            await db.collection(COLLECTION).where({ kind: 'page', owner, version }).remove();
        } catch (err) {
            console.warn('[doubanAnnualReview] cleanup', err.errCode || err.message);
        }
    }

    async function fetchFacts(entries) {
        if (!entries.length) return {};
        try {
            const ids = [...new Set(entries.map(entry => entry.doubanId))];
            const result = await db.collection('movie_facts').where({ _id: _.in(ids) })
                .field({ _id: true, year: true, genres: true, countries: true, country: true, poster: true,
                    cover: true, originalCover: true, ratingCount: true, rating: true, doubanRating: true })
                .limit(PAGE_SIZE).get();
            return Object.fromEntries((result.data || []).map(fact => [fact._id, fact]));
        } catch (err) {
            console.warn('[doubanAnnualReview] movie metadata unavailable', err.errCode || err.message);
            return {};
        }
    }

    async function reuseCatalogCovers(entries, mediaType = 'movie') {
        const ids = [...new Set(entries.filter(entry => !(entry.poster || '').startsWith('cloud://')).map(entry => entry.doubanId))];
        if (!ids.length) return {};
        if (mediaType === 'book') {
            const lookups = [
                db.collection('douban_books').where({ doubanId: _.in(ids) }).field({ doubanId: true, cover: true }).limit(PAGE_SIZE).get(),
                db.collection('generic_theme_books').where({ doubanId: _.in(ids) }).field({ doubanId: true, cover: true }).limit(PAGE_SIZE).get(),
                db.collection('weread_books').where({ bookId: _.in(ids) }).field({ bookId: true, cover: true }).limit(PAGE_SIZE).get()
            ];
            const [doubanB, themedB, wereadB] = await Promise.allSettled(lookups);
            const covers = {};
            for (const row of (wereadB.value && wereadB.value.data) || []) {
                const p = cover(row.cover);
                if (p.startsWith('cloud://')) covers[String(row.bookId)] = p;
            }
            for (const row of (themedB.value && themedB.value.data) || []) {
                const p = cover(row.cover);
                if (p.startsWith('cloud://')) covers[String(row.doubanId)] = p;
            }
            for (const row of (doubanB.value && doubanB.value.data) || []) {
                const p = cover(row.cover);
                if (p.startsWith('cloud://')) covers[String(row.doubanId)] = p;
            }
            return covers;
        }
        const lookups = [
            db.collection('movies').where({ doubanId: _.in(ids) }).field({ doubanId: true, cover: true }).limit(PAGE_SIZE).get(),
            db.collection('generic_theme_movies').where({ doubanId: _.in(ids) }).field({ doubanId: true, cover: true }).limit(PAGE_SIZE).get(),
            db.collection('searched_movies').where({ _id: _.in(ids.map(id => 'movie_search_' + id)) })
                .field({ _id: true, poster: true }).limit(PAGE_SIZE).get()
        ];
        const [ranked, themed, searched] = await Promise.allSettled(lookups);
        const covers = {};
        for (const movie of (searched.value && searched.value.data) || []) {
            const poster = cover(movie.poster);
            if (poster.startsWith('cloud://')) covers[movie._id.slice('movie_search_'.length)] = poster;
        }
        for (const movie of (themed.value && themed.value.data) || []) {
            const poster = cover(movie.cover);
            if (poster.startsWith('cloud://')) covers[movie.doubanId] = poster;
        }
        for (const movie of (ranked.value && ranked.value.data) || []) {
            const poster = cover(movie.cover);
            if (poster.startsWith('cloud://')) covers[movie.doubanId] = poster;
        }
        return covers;
    }

    async function page(event, owner, current, mediaType = 'movie') {
        const uid = parseUid(event.uid);
        if (!uid) return failure('BAD_UID', '请输入自己的豆瓣主页链接或 ID');
        const draft = current && current.draft;
        if (!draft || draft.version !== event.version || draft.uidHash !== hash(uid)) {
            return completed(current, event.version);
        }
        if (event.start !== draft.cursor) return { success: true, ...progress(draft) };
        if (await circuitOpen()) return paused();
        let hasTargetOrNewer = false;
        let hasOlderYear = false;
        const mapper = mediaType === 'book' ? annualBookEntry : annualEntry;
        const fetched = await fetchInterests(uid, 'done', draft.cursor, interest => {
            const rawDate = text(interest && interest.create_time, 40);
            const yearMatch = rawDate.match(/^(\d{4})-/);
            if (yearMatch) {
                const y = Number(yearMatch[1]);
                if (y >= YEAR) hasTargetOrNewer = true;
                else hasOlderYear = true;
            }
            return mapper(interest);
        }, mediaType);
        if (!fetched.ok) {
            if (fetched.blocked) {
                await tripCircuit(fetched.detail);
                return paused();
            }
            return failure(fetched.error, fetched.error === 'USER_NOT_FOUND' ? '找不到这个豆瓣用户，请核对主页 ID' : '读取豆瓣失败，可以从当前进度重试');
        }
        const records = mediaType === 'book' ? fetched.entries : enrich(fetched.entries, await fetchFacts(fetched.entries));
        const cursor = draft.cursor + PAGE_SIZE;
        const passedTargetYear = hasOlderYear && !hasTargetOrNewer;
        const finished = passedTargetYear || (fetched.total > 0 ? cursor >= fetched.total : fetched.pageLen === 0);
        const committed = await db.runTransaction(async tx => {
            const coll = tx.collection(COLLECTION);
            const meta = coll.doc(owner);
            const latest = await read(meta);
            const pending = latest && latest.draft;
            if (!pending || pending.version !== draft.version) {
                return { response: completed(latest, draft.version) };
            }
            if (pending.cursor !== draft.cursor) return { response: { success: true, ...progress(pending) } };
            const pages = pending.pages + (records.length > 0 ? 1 : 0);
            if (records.length) {
                await coll.doc(itemId(owner, draft.version, pending.pages)).set({
                    data: { kind: 'page', owner, year: YEAR, version: draft.version, records }
                });
            }
            const scanned = pending.scanned + fetched.pageLen;
            if (finished) {
                const lastRun = { version: draft.version, empty: !pages };
                if (!pages && latest.report && latest.report.pages) {
                    await meta.update({ data: { draft: null, lastRun: replaceField(lastRun) } });
                    return { response: { success: true, finished: true, empty: true } };
                }
                const report = { version: draft.version, pages, savedAt: Date.now() };
                await meta.update({ data: { draft: null, report: replaceField(report), lastRun: replaceField(lastRun) } });
                return { response: { success: true, finished: true, empty: !pages }, previous: latest.report && latest.report.version };
            }
            const value = { ...pending, cursor, scanned, pages, total: fetched.total, updatedAt: Date.now() };
            await meta.update({ data: { draft: replaceField(value) } });
            return { response: { success: true, ...progress(value) } };
        });
        await cleanup(owner, committed.previous);
        return committed.response;
    }

    async function handleWeread(event, openid) {
        const owner = hash('weread-annual:' + YEAR + ':' + openid);
        const current = await read(ref(owner));
        if (event.action === 'wereadStatus') {
            return { success: true, weread: (current && current.weread) || null };
        }
        if (event.action === 'wereadSync') {
            const apiKey = text(event.apiKey, 200);
            if (!apiKey || !apiKey.startsWith('wrk-')) {
                return failure('BAD_KEY', '请输入有效的微信读书 API Key（以 wrk- 开头）');
            }
            let readdata;
            let shelf = {};
            try {
                const [rdRes, shelfRes] = await Promise.allSettled([
                    callWeread(apiKey, { api_name: '/readdata/detail', mode: 'annually', baseTime: WEREAD_YEAR_BASE }),
                    callWeread(apiKey, { api_name: '/shelf/sync' })
                ]);
                if (rdRes.status !== 'fulfilled') {
                    throw rdRes.reason || new Error('微信读书阅读数据读取失败');
                }
                readdata = rdRes.value;
                if (shelfRes.status === 'fulfilled' && shelfRes.value) {
                    shelf = shelfRes.value;
                } else if (shelfRes.status === 'rejected') {
                    console.warn('[wereadSync] shelf/sync failed (non-fatal):', shelfRes.reason && shelfRes.reason.message);
                }
            } catch (err) {
                console.warn('[wereadSync] gateway error:', err && err.message);
                return failure('WEREAD_ERROR', (err && err.message) || '微信读书同步失败，请检查 API Key 后重试');
            }
            const snapshot = buildWereadSnapshot(readdata, shelf);
            // Mirror top 12 book covers into cloud storage so Canvas 2D can draw them reliably (non-fatal)
            try {
                const topForCovers = snapshot.records.slice(0, 12);
                const reused = await reuseCatalogCovers(topForCovers, 'book');
                const mirrored = await mirrorCovers(topForCovers.filter(r => !reused[r.doubanId]));
                const coverMap = { ...reused, ...mirrored };
                snapshot.records = snapshot.records.map(r => coverMap[r.doubanId] ? { ...r, poster: coverMap[r.doubanId] } : r);
            } catch (err) {
                console.warn('[wereadSync] cover mirror skipped:', err && err.message);
            }
            const docData = { kind: 'weread', openid, year: YEAR, weread: snapshot };
            if (current) await ref(owner).update({ data: { weread: replaceField(snapshot) } });
            else await ref(owner).set({ data: docData });
            return { success: true, weread: snapshot };
        }
        return failure('BAD_ACTION', '未知操作');
    }

    async function handle(event, openid) {
        if (!(await enabled())) return unavailable();
        if (typeof event.action === 'string' && event.action.startsWith('weread')) {
            return handleWeread(event, openid);
        }
        const mediaType = event.mediaType === 'book' ? 'book' : 'movie';
        const ownerPrefix = mediaType === 'book' ? 'douban-book-annual:' : 'douban-annual:';
        const owner = hash(ownerPrefix + YEAR + ':' + openid);
        const current = await read(ref(owner));
        if (event.action === 'annualStatus') {
            return { success: true, report: current && current.report || null, pending: !!(current && current.draft) };
        }
        if (event.action === 'annualStart') return start(event, owner, openid, current);
        if (event.action === 'annualPage') return page(event, owner, current, mediaType);
        if (event.action === 'annualRecords' || event.action === 'annualCovers') {
            const report = current && current.report;
            if (!report || report.version !== event.version) return stale();
            if (!Number.isInteger(event.index) || event.index < 0 || event.index >= report.pages) {
                return failure('BAD_PAGE', '无效的记录页');
            }
            const result = await read(ref(itemId(owner, report.version, event.index)));
            if (!result) return stale();
            if (event.action === 'annualRecords') return { success: true, records: result.records };
            if (!Array.isArray(event.ids) || event.ids.length < 1 || event.ids.length > BATCH_SIZE) {
                return failure('BAD_COVERS', '无效的封面请求');
            }
            const selected = result.records.filter(record => event.ids.includes(record.doubanId));
            const records = mediaType === 'book'
                ? selected.map(r => ({ ...r, mediaType: 'book' }))
                : enrich(selected, await fetchFacts(selected));
            const covers = Object.fromEntries(records.filter(record => (record.poster || '').startsWith('cloud://'))
                .map(record => [record.doubanId, record.poster]));
            Object.assign(covers, await reuseCatalogCovers(records, mediaType));
            Object.assign(covers, await mirrorCovers(records.filter(record => !covers[record.doubanId])));
            return { success: true, covers };
        }
        return failure('BAD_ACTION', '未知操作');
    }

    return { handle, countActive };
}

module.exports = { createAnnualReview, annualEntry, annualBookEntry, buildWereadSnapshot };
