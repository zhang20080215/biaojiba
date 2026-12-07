const crypto = require('crypto');
const https = require('https');

const BATCH_SIZE = 8;
const MAX_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT = 6000;
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1';
const MIRROR_HOSTS = ['img9.doubanio.com', 'img2.doubanio.com', 'img1.doubanio.com', 'img3.doubanio.com'];

function doubanCoverUrl(value) {
    try {
        const url = new URL(value);
        if (url.protocol !== 'https:' || !/^img\d+\.doubanio\.com$/.test(url.hostname) ||
            url.username || url.password || url.port) return '';
        if (!/^\/(?:view\/(?:photo|subject)\/[a-z_]+\/public\/|f\/movie\/)[\w./-]+$/i.test(url.pathname)) return '';
        if (/^\/view\/photo\/[a-z_]+\//i.test(url.pathname)) {
            url.pathname = url.pathname.replace(/\/view\/photo\/[a-z_]+\//i, '/view/photo/s_ratio_poster/');
        }
        url.search = '';
        url.hash = '';
        return url.href;
    } catch (_) {
        return '';
    }
}

function allowedCoverUrl(value) {
    const douban = doubanCoverUrl(value);
    if (douban) return douban;
    try {
        const url = new URL(value);
        if (url.protocol !== 'https:' || url.username || url.password || url.port) return '';
        if (/^(?:[\w-]+\.)?(?:myqcloud\.com|weread\.qq\.com|qpic\.cn)$/i.test(url.hostname)) {
            return url.href;
        }
        return '';
    } catch (_) {
        return '';
    }
}

function candidateUrls(rawUrl) {
    const douban = doubanCoverUrl(rawUrl);
    if (!douban) {
        const external = allowedCoverUrl(rawUrl);
        return external ? [external] : [];
    }
    const primary = douban;
    const list = [primary];
    try {
        const orig = new URL(rawUrl);
        orig.search = '';
        orig.hash = '';
        if (orig.href !== primary && /^img\d+\.doubanio\.com$/.test(orig.hostname)) {
            list.push(orig.href);
        }
        const parsed = new URL(primary);
        for (const host of MIRROR_HOSTS) {
            if (host !== parsed.hostname) {
                const alt = new URL(primary);
                alt.hostname = host;
                list.push(alt.href);
                if (list.length >= 4) break;
            }
        }
    } catch (_) {}
    return list;
}

function download(url) {
    return new Promise((resolve, reject) => {
        const req = https.get(url, {
            headers: {
                'User-Agent': UA,
                'Referer': 'https://movie.douban.com/',
                'Accept': 'image/jpeg,image/png,image/webp,*/*;q=0.8'
            }
        }, response => {
            const type = String(response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
            const ext = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[type];
            if (response.statusCode !== 200 || !ext || Number(response.headers['content-length']) > MAX_BYTES) {
                response.resume();
                reject(new Error('Cover response unavailable: ' + response.statusCode));
                return;
            }
            const chunks = [];
            let size = 0;
            response.on('data', chunk => {
                size += chunk.length;
                if (size > MAX_BYTES) req.destroy(new Error('Cover exceeds size limit'));
                else chunks.push(chunk);
            });
            response.on('error', reject);
            response.on('end', () => size ? resolve({ buffer: Buffer.concat(chunks), ext }) : reject(new Error('Empty cover')));
        });
        const timeout = setTimeout(() => req.destroy(new Error('Cover download timed out')), REQUEST_TIMEOUT);
        req.on('error', reject);
        req.on('close', () => clearTimeout(timeout));
    });
}

function fetchJson(url, referer) {
    return new Promise(resolve => {
        const req = https.get(url, {
            headers: { 'User-Agent': UA, 'Referer': referer || 'https://movie.douban.com/', 'Accept': 'application/json' }
        }, res => {
            let buf = '';
            res.setEncoding('utf8');
            res.on('data', c => { buf += c; });
            res.on('end', () => {
                if (res.statusCode !== 200) return resolve(null);
                try { resolve(JSON.parse(buf)); } catch (_) { resolve(null); }
            });
        });
        const timeout = setTimeout(() => { req.destroy(); resolve(null); }, 4500);
        req.on('error', () => resolve(null));
        req.on('close', () => clearTimeout(timeout));
    });
}

async function lookupDoubanPoster(record) {
    if (!record || !record.doubanId) return '';
    const isBook = record.mediaType === 'book';
    const apiType = isBook ? 'book' : 'movie';
    const host = isBook ? 'book.douban.com' : 'movie.douban.com';
    const detail = await fetchJson(
        `https://m.douban.com/rexxar/api/v2/${apiType}/${encodeURIComponent(record.doubanId)}`,
        `https://m.douban.com/${apiType}/subject/${encodeURIComponent(record.doubanId)}/`
    );
    const pic = detail && (detail.pic || detail.images);
    const direct = [pic && pic.normal, pic && pic.large, detail && detail.cover_url].map(doubanCoverUrl).find(Boolean);
    if (direct) return direct;

    if (record.title) {
        const list = await fetchJson(
            `https://${host}/j/subject_suggest?q=${encodeURIComponent(record.title)}`,
            `https://${host}/`
        );
        if (Array.isArray(list)) {
            const exact = list.find(item => String(item.id) === String(record.doubanId)) || list[0];
            const found = exact && doubanCoverUrl(exact.img);
            if (found) return found;
        }
    }
    return '';
}

function coverId(url) {
    const parsed = new URL(url);
    return crypto.createHash('sha256').update('annual-cover:' + parsed.pathname).digest('hex').slice(0, 32);
}

function createAnnualCoverMirror({ db, collection, uploadFile, downloadCover = download, lookupPoster = lookupDoubanPoster }) {
    const customDownload = downloadCover !== download;
    async function downloadWithFallback(rawUrl) {
        const urls = candidateUrls(rawUrl);
        let lastErr;
        const list = customDownload ? urls.slice(0, 1) : urls;
        for (const u of list) {
            try {
                return await downloadCover(u);
            } catch (err) {
                lastErr = err;
            }
        }
        throw lastErr || new Error('No valid cover URL');
    }

    return async records => {
        const enriched = await Promise.all(records.map(async record => {
            const url = allowedCoverUrl(record.poster);
            if (url) return { id: record.doubanId, rawUrl: record.poster, url };
            if (customDownload || record.source === 'weread') return null;
            const lookedUp = await lookupPoster(record);
            return lookedUp ? { id: record.doubanId, rawUrl: lookedUp, url: lookedUp } : null;
        }));
        const requests = enriched.filter(Boolean);
        if (!requests.length) return {};

        const ids = [...new Set(requests.map(item => coverId(item.url)))];
        const store = db.collection(collection);
        const cached = await store.where({ _id: db.command.in(ids), kind: 'cover' }).limit(BATCH_SIZE).get();
        const fileIds = new Map((cached.data || []).map(row => [row._id, row.fileID]));
        const urlMap = new Map(requests.map(item => [coverId(item.url), item.rawUrl]));
        const entries = [...urlMap.entries()].filter(([id]) => !fileIds.get(id));

        for (let start = 0; start < entries.length; start += 4) {
            await Promise.all(entries.slice(start, start + 4).map(async ([id, rawUrl]) => {
                try {
                    const { buffer, ext } = await downloadWithFallback(rawUrl);
                    const uploaded = await uploadFile({ cloudPath: 'douban_annual_covers/' + id + '.' + ext, fileContent: buffer });
                    if (!uploaded || !uploaded.fileID) return;
                    fileIds.set(id, uploaded.fileID);
                    await store.doc(id).set({ data: { kind: 'cover', fileID: uploaded.fileID } });
                } catch (error) {
                    console.warn('[doubanAnnualReview] cover unavailable', error.errCode || error.message);
                }
            }));
        }
        return Object.fromEntries(requests.map(item => [item.id, fileIds.get(coverId(item.url))]).filter(([, fileID]) => fileID));
    };
}

module.exports = { BATCH_SIZE, createAnnualCoverMirror, doubanCoverUrl, candidateUrls };
