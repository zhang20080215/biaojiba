// 云函数：customList —— 用户自建影单 / 书单（单一入口，action 分发，同 syncDailyLog 的写法）
//
// 集合 custom_lists，一份清单一个文档（_id 由数据库生成，不含 openid，分享链接里带 listId 不泄露身份）：
//   { openid, type: 'movie'|'book', format: 'standard'|'annual', title, description, items: [Item], count, rev, createdAt, updatedAt }
//   description 是用户写的说明语（≤ DESC_MAX 字，可空），列表页顶部替代主题 slogan 显示。
//   Item = { _id, title, year, cover, rating, ratingCount, director|author, country, doubanId, from, markSource, addedAt }
//   年度影单条目可以另外保存 noteTitle、noteDescription 和 awardIds（个人奖项编号）。
//   items 数组顺序即展示顺序（新加的排在后面），读出时按下标补 rank。
//
// 条目 _id 是标记能否「跨榜单互通」的关键：
//   - 从已有榜单加入：沿用该榜单条目原 _id —— Marks/BookMarks 里已有的标记直接显示，
//     在自建清单里标记也就是标记了那个榜单条目（movie_alias 还会继续扩散到其它榜单）。
//   - 搜索加入的电影：先查 movie_facts（_id=doubanId，buildMovieFacts 产出）里有没有这部片，
//     有就借用它在某个榜单里的 _id；没有才用 `cm_<doubanId>`。
//   - 搜索加入的书：先查 douban_books（_id 就是豆瓣 id），在榜就沿用；没有才用 `cb_<doubanId>`。
//
// 配额：每人每种类型 QUOTA 份（默认各 1 份），每份上限 MAX_ITEMS 条。
// 写入一律「读-改-写 + rev 乐观锁」：where({_id, rev}) 命中 0 条说明被并发改过，重读重试。
//
// action（openid 一律取 wxContext，不接受前端传参）：
//   mine                          —— 我的清单概要，供入口页
//   create   { type, format, title, description }
//   rename   { listId, title, description }  —— description 不传则不改；名称/说明语都过 msgSecCheck
//   updateItemNote { listId, id, noteTitle, noteDescription, awardIds? } —— 年度影单的单片文字与个人奖项
//   addItems { listId, items }    —— 去重 + 截到剩余容量；返回 added / skipped / overflow
//   removeItems { listId, ids }
//   moveItem { listId, id, to: 'top'|'up'|'down', toIndex?: number }
//   remove   { listId }           —— 删除整份清单（不动标记记录）
//   get（缺省）{ listId, openid, marksOnly } —— 列表页读路径，形状对齐 getThemeMovies
//                                  （{ success, movies, marks, listVersion }）+ list 元信息。
//                                  默认仅创建者可读，开启 isPublic 后允许好友只读查看。
//                                  marks 只含本清单条目的标记（按 id 精确查），不走 processMarks 的片名兜底
//
// 去重：_id / doubanId / 标准化标题+年份（书用作者），见 dedupeKeys。
// 搜索加入的书若在豆瓣读书 TOP250 里，沿用其 _id（= 豆瓣 subject id）与 source=douban。
const cloud = require('wx-server-sdk');
const unifiedMarks = require('./unifiedMarks');
const axios = require('axios');
const {
    DOULIST_MAX_SCAN,
    DOULIST_PAGE_SIZE,
    parseDoulistId,
    mapDoulistItem,
    classifyDoubanError,
    planDoulistNextStart
} = require('./doulist');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const _ = db.command;

const COLLECTION = 'custom_lists';
const QUOTA = { movie: 1, annual: 1, book: 1 };
const MAX_ITEMS = 200;
const TITLE_MAX = 20;
const DESC_MAX = 40;
const NOTE_TITLE_MAX = 24;
const NOTE_DESC_MAX = 500;
const MAX_LIMIT = 100;
const COVER_DIR = 'custom_list_covers';
const TYPES = ['movie', 'book'];
const DEFAULT_TITLE = { movie: '我的影单', book: '我的书单' };
const DOUBAN_MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 13_2_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.0.3 Mobile/15E148 Safari/604.1';
const DOULIST_COVER_CONCURRENCY = 6;
const DOULIST_COVER_BUDGET_MS = 10000;

const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
const listFormat = doc => doc.type === 'movie' && doc.format === 'annual' ? 'annual' : 'standard';

// 名称和说明语会随分享链接给别人看，属于用户发布内容，提交前过一遍微信内容安全。
// 只拦明确判 risky 的；接口本身出错（未开权限 / 用户 2 小时内未访问等）不挡用户，只记日志。
async function checkText(openid, text) {
    if (!text) return true;
    try {
        const res = await cloud.openapi.security.msgSecCheck({ openid, scene: 1, version: 2, content: text });
        return !(res && res.result && res.result.suggest === 'risky');
    } catch (err) {
        console.warn('[customList] msgSecCheck failed', err && (err.errCode || err.message));
        return true;
    }
}
const TEXT_REJECTED = { success: false, code: 'SEC_CHECK', error: '名称或说明语含有不适宜的内容，请修改后再试' };

async function readAll(query) {
    const countRes = await query.count();
    const total = countRes.total;
    if (total === 0) return [];
    const tasks = [];
    for (let i = 0; i < Math.ceil(total / MAX_LIMIT); i++) {
        tasks.push(query.skip(i * MAX_LIMIT).limit(MAX_LIMIT).get());
    }
    const results = await Promise.all(tasks);
    return results.reduce((acc, r) => acc.concat(r.data), []);
}

async function ensureCollection() {
    try { await db.createCollection(COLLECTION); } catch (e) { /* 已存在 */ }
}

async function getDoc(listId) {
    if (!listId) return null;
    try {
        const res = await db.collection(COLLECTION).doc(String(listId)).get();
        return res && res.data;
    } catch (e) {
        return null;
    }
}

async function getOwnDoc(listId, openid) {
    const doc = await getDoc(listId);
    if (!doc) throw codeErr('NOT_FOUND', '清单不存在');
    if (doc.openid !== openid) throw codeErr('FORBIDDEN', '只能修改自己的清单');
    return doc;
}

function codeErr(code, message) {
    const e = new Error(message);
    e.code = code;
    return e;
}

// 乐观锁写：mutate(doc) 返回要 set 的字段（或抛错）；冲突时重读重试
async function mutateList(listId, openid, mutate) {
    for (let attempt = 0; attempt < 4; attempt++) {
        const doc = await getOwnDoc(listId, openid);
        const rev = doc.rev || 0;
        const patch = await mutate(doc);
        if (!patch) return { doc, changed: false };
        const res = await db.collection(COLLECTION)
            .where({ _id: doc._id, rev })
            .update({ data: { ...patch, rev: rev + 1, updatedAt: new Date() } });
        if (res.stats && res.stats.updated === 1) return { doc: { ...doc, ...patch, rev: rev + 1 }, changed: true };
    }
    throw codeErr('CONFLICT', '操作太频繁，请稍后再试');
}

// 豆瓣图床有防盗链，小程序 <image> / 海报 canvas 都加载不了直链：搜索/豆列加入的封面转存云存储。
// 失败原样返回，不阻塞加入。榜单加入的封面本来就是榜单页能显示的值，不转存。
async function mirrorCover(url, doubanId, type, timeoutMs = 8000) {
    if (!url || typeof url !== 'string' || !/^https?:\/\/[^/]*\bdoubanio\.com/i.test(url)) return url;
    try {
        // webp 在 iOS <image> 空白：豆瓣同路径换 .jpg 即可拿到 jpg
        const resp = await axios.get(url.replace(/\.webp(\?.*)?$/i, '.jpg'), {
            responseType: 'arraybuffer',
            timeout: timeoutMs,
            headers: {
                'User-Agent': DOUBAN_MOBILE_UA,
                'Referer': type === 'book' ? 'https://book.douban.com/' : 'https://movie.douban.com/'
            }
        });
        const up = await cloud.uploadFile({
            cloudPath: `${COVER_DIR}/${type}_${doubanId || Date.now()}.jpg`,
            fileContent: Buffer.from(resp.data)
        });
        return (up && up.fileID) || url;
    } catch (e) {
        console.warn('[customList] 封面转存失败，保留原值:', e && e.message);
        return url;
    }
}

async function fetchDoubanJson(url, referer) {
    try {
        const resp = await axios.get(url, {
            timeout: 10000,
            validateStatus: () => true,
            headers: {
                'User-Agent': DOUBAN_MOBILE_UA,
                'Accept': 'application/json, text/plain, */*',
                'Accept-Language': 'zh-CN,zh;q=0.9',
                'Referer': referer
            }
        });
        let json = null;
        if (resp.data && typeof resp.data === 'object') {
            json = resp.data;
        } else if (typeof resp.data === 'string') {
            try { json = JSON.parse(resp.data); } catch (e) { /* 非 JSON 当作拦截 */ }
        }
        return { status: resp.status || 0, json };
    } catch (e) {
        console.warn('[customList] 请求豆瓣失败:', e && e.message);
        return { status: 0, json: null };
    }
}

// 豆列批量导入的条目解析：一次 _.in 查 movie_facts 复用榜单 _id 与云端封面，
// 其余封面按并发上限 + 时间预算转存，避免单页调用撞 20s 超时。
async function resolveDoulistMovies(items, startedAt) {
    if (!items.length) return items;
    const ids = [...new Set(items.map(i => i.doubanId).filter(Boolean))];
    const factsMap = {};
    if (ids.length) {
        try {
            const res = await db.collection('movie_facts')
                .where({ _id: _.in(ids) })
                .field({ _id: true, movieIds: true, cover: true })
                .limit(ids.length)
                .get();
            (res.data || []).forEach(f => { factsMap[String(f._id)] = f; });
        } catch (e) {
            console.warn('[customList] 批量查 movie_facts 失败:', e && e.message);
        }
    }
    const needMirror = [];
    items.forEach(item => {
        const facts = item.doubanId ? factsMap[item.doubanId] : null;
        if (facts && Array.isArray(facts.movieIds) && facts.movieIds.length) {
            item._id = String(facts.movieIds[0]);
        }
        if (!item._id) item._id = `cm_${item.doubanId}`;
        if (facts && facts.cover && /^cloud:\/\//.test(facts.cover)) {
            item.cover = facts.cover;
        } else if (item.cover && /^https?:\/\/[^/]*\bdoubanio\.com/i.test(item.cover)) {
            needMirror.push(item);
        }
    });
    for (let i = 0; i < needMirror.length; i += DOULIST_COVER_CONCURRENCY) {
        if (Date.now() - startedAt > DOULIST_COVER_BUDGET_MS) break;
        const batch = needMirror.slice(i, i + DOULIST_COVER_CONCURRENCY);
        await Promise.all(batch.map(async item => {
            item.cover = await mirrorCover(item.cover, item.doubanId, 'movie', 4500);
        }));
    }
    return items;
}

function sanitizeItem(raw, type) {
    const doubanId = clip(raw.doubanId, 20).replace(/\D/g, '');
    const item = {
        _id: clip(raw._id || raw.id, 120),
        title: clip(raw.title, 80),
        year: clip(raw.year, 10),
        cover: clip(raw.cover, 400),
        rating: num(raw.rating) > 0 && num(raw.rating) <= 10 ? num(raw.rating) : 0,
        ratingCount: Math.max(0, Math.floor(num(raw.ratingCount))),
        doubanId,
        from: clip(raw.from, 40) || 'search',
        addedAt: Date.now()
    };
    if (type === 'book') {
        item.author = clip(raw.author, 60);
        item.publisher = clip(raw.publisher, 60);
        // 书的标记按 source 区分来源（豆瓣读书老页面只认 source=douban），沿用原榜单的 source
        item.markSource = clip(raw.markSource, 40) || 'custom';
    } else {
        item.director = clip(raw.director, 60);
        item.country = clip(raw.country, 40);
    }
    return item;
}

// 搜索加入的条目补 _id / 封面
async function resolveSearchItem(item, type) {
    if (type === 'movie') {
        if (item.doubanId) {
            try {
                const res = await db.collection('movie_facts').doc(item.doubanId).get();
                const facts = res && res.data;
                if (facts && Array.isArray(facts.movieIds) && facts.movieIds.length) item._id = String(facts.movieIds[0]);
                if (facts && facts.cover && /^cloud:\/\//.test(facts.cover)) item.cover = facts.cover;
            } catch (e) { /* 片库里没有这部：正常 */ }
        }
        if (!item._id) item._id = `cm_${item.doubanId}`;
    } else {
        // 豆瓣读书 TOP250 的 _id 就是豆瓣 subject id：在榜就沿用它，标记和那个榜单互通
        if (item.doubanId) {
            try {
                const res = await db.collection('douban_books').doc(item.doubanId).get();
                const book = res && res.data;
                if (book && book.isTop250 !== false) {
                    item._id = String(book._id);
                    item.markSource = 'douban';
                    if (book.cover && /^cloud:\/\//.test(book.cover)) item.cover = book.cover;
                }
            } catch (e) { /* 不在豆瓣读书 TOP250：正常 */ }
        }
        if (!item._id) item._id = `cb_${item.doubanId}`;
    }
    item.cover = await mirrorCover(item.cover, item.doubanId, type);
    return item;
}

// 去重键：_id、doubanId，再加「标准化标题 + 年份（书用作者）」——
// IMDb 榜等条目没有 doubanId，同一部片从不同榜单加进来只能靠标题对上
const normTitle = s => String(s || '').toLowerCase().replace(/[\s·・:：,，.。!！?？'"“”‘’\-—_()（）《》\[\]【】]/g, '');
function dedupeKeys(item, type) {
    const keys = [];
    if (item._id) keys.push(`id:${item._id}`);
    if (item.doubanId) keys.push(`db:${item.doubanId}`);
    const t = normTitle(item.title);
    const second = type === 'book'
        ? normTitle(String(item.author || '').split(/[、,，/]/)[0])
        : String(item.year || '').slice(0, 4);
    if (t && second) keys.push(`t:${t}|${second}`);
    return keys;
}
function keySetOf(items, type) {
    const set = new Set();
    items.forEach(i => dedupeKeys(i, type).forEach(k => set.add(k)));
    return set;
}
const hasAnyKey = (set, item, type) => dedupeKeys(item, type).some(k => set.has(k));
const addKeys = (set, item, type) => dedupeKeys(item, type).forEach(k => set.add(k));

const isCollectionMissing = err => {
    const msg = String((err && (err.errMsg || err.message)) || '');
    return (err && err.errCode === -502005) || /not exist|DATABASE_COLLECTION_NOT_EXIST/i.test(msg);
};

// 只读本清单条目对应的标记（_.in 分片，每片 100 个 id），不把用户全部标记拉回来
async function readMarksFor(collection, idField, openid, ids) {
    const out = [];
    for (let i = 0; i < ids.length; i += MAX_LIMIT) {
        const chunk = ids.slice(i, i + MAX_LIMIT);
        out.push(...await readAll(db.collection(collection).where({ openid, [idField]: _.in(chunk) })));
    }
    return out;
}

function summarize(doc) {
    const items = doc.items || [];
    return {
        _id: doc._id,
        type: doc.type,
        format: listFormat(doc),
        title: doc.title,
        description: doc.description || '',
        count: items.length,
        max: MAX_ITEMS,
        covers: items.slice(0, 4).map(i => i.cover).filter(Boolean),
        isPublic: !!doc.isPublic,
        updatedAt: doc.updatedAt
    };
}

const actions = {
    async mine({ openid }) {
        let docs = [];
        try {
            docs = await readAll(db.collection(COLLECTION).where({ openid }));
        } catch (err) {
            // 新环境里还没人创建过清单：集合不存在，等同于「没有清单」
            if (!isCollectionMissing(err)) throw err;
        }
        const lists = docs
            .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
            .map(summarize);
        return { success: true, lists, quota: QUOTA, maxItems: MAX_ITEMS };
    },

    async create({ openid, event }) {
        const type = event.type;
        if (!TYPES.includes(type)) return { success: false, error: '未知清单类型' };
        const format = event.format === undefined ? 'standard' : event.format;
        if (!['standard', 'annual'].includes(format) || (format === 'annual' && type !== 'movie')) {
            return { success: false, error: '未知清单格式' };
        }
        const quotaKey = format === 'annual' ? 'annual' : type;
        const noun = { movie: '标准影单', annual: '个人年度影单', book: '书单' }[quotaKey];
        await ensureCollection();
        const docs = await readAll(db.collection(COLLECTION).where({ openid, type }).field({ type: true, format: true }));
        if (docs.filter(doc => listFormat(doc) === format).length >= QUOTA[quotaKey]) {
            return { success: false, code: 'QUOTA', error: `每人只能创建 ${QUOTA[quotaKey]} 份${noun}` };
        }
        const defaultTitle = format === 'annual' ? `${new Date().getFullYear()} 个人年度影单` : DEFAULT_TITLE[type];
        const title = clip(event.title, TITLE_MAX) || defaultTitle;
        const description = clip(event.description, DESC_MAX);
        if (!(await checkText(openid, [title, description].filter(Boolean).join('\n')))) return TEXT_REJECTED;
        const now = new Date();
        const res = await db.collection(COLLECTION).add({
            data: { openid, type, format, title, description, items: [], count: 0, rev: 0, createdAt: now, updatedAt: now }
        });
        return { success: true, listId: res._id, list: { _id: res._id, type, format, title, description, count: 0, max: MAX_ITEMS, covers: [] } };
    },

    async rename({ openid, event }) {
        const title = clip(event.title, TITLE_MAX);
        if (!title) return { success: false, error: '标题不能为空' };
        const hasDesc = typeof event.description === 'string';
        const description = hasDesc ? clip(event.description, DESC_MAX) : undefined;
        if (!(await checkText(openid, [title, description].filter(Boolean).join('\n')))) return TEXT_REJECTED;
        await mutateList(event.listId, openid, doc => {
            const patch = {};
            if (doc.title !== title) patch.title = title;
            if (hasDesc && (doc.description || '') !== description) patch.description = description;
            return Object.keys(patch).length ? patch : null;
        });
        return hasDesc ? { success: true, title, description } : { success: true, title };
    },

    async addItems({ openid, event }) {
        const incoming = Array.isArray(event.items) ? event.items.slice(0, MAX_ITEMS) : [];
        if (!incoming.length) return { success: false, error: '没有要加入的条目' };
        const doc0 = await getOwnDoc(event.listId, openid);
        const type = doc0.type;
        let prepared = incoming.map(raw => sanitizeItem(raw || {}, type)).filter(i => i.title && (i._id || i.doubanId));
        // 只为「放得下且不重复」的搜索条目做慢操作（查片库 / 转存封面）
        const seen = keySetOf(doc0.items || [], type);
        const room = MAX_ITEMS - (doc0.items || []).length;
        const fresh = [];
        prepared.forEach(i => {
            if (hasAnyKey(seen, i, type)) return;
            addKeys(seen, i, type);
            fresh.push(i);
        });
        const accepted = fresh.slice(0, Math.max(0, room));
        await Promise.all(accepted.map(i => (i.from === 'search' ? resolveSearchItem(i, type) : i)));

        let added = 0;
        const out = await mutateList(event.listId, openid, doc => {
            const items = (doc.items || []).slice();
            // 锁内再查一次：搜索条目解析后 _id 可能变成已在清单里的榜单 id，并发写入也可能刚加过
            const keys = keySetOf(items, type);
            added = 0;
            accepted.forEach(i => {
                if (items.length >= MAX_ITEMS) return;
                if (hasAnyKey(keys, i, type)) return;
                items.push(i);
                addKeys(keys, i, type);
                added++;
            });
            if (!added) return null;
            return { items, count: items.length };
        });
        const finalCount = (out.doc.items || []).length;
        return {
            success: true,
            added: out.changed ? added : 0,
            skipped: prepared.length - fresh.length,
            overflow: Math.max(0, fresh.length - accepted.length),
            count: finalCount,
            max: MAX_ITEMS,
            addedIds: accepted.map(i => i._id)
        };
    },

    async updateItemNote({ openid, event }) {
        const id = String(event.id || '');
        if (!id || typeof event.noteTitle !== 'string' || typeof event.noteDescription !== 'string') {
            return { success: false, error: '请填写有效的电影标题和描述' };
        }
        const doc = await getOwnDoc(event.listId, openid);
        if (listFormat(doc) !== 'annual') return { success: false, code: 'ANNUAL_ONLY', error: '仅个人年度影单支持编辑单片标题和描述' };
        const noteTitle = clip(event.noteTitle, NOTE_TITLE_MAX);
        const noteDescription = clip(event.noteDescription, NOTE_DESC_MAX);
        // 老客户端只更新文字时保留奖项。名称由客户端预设，云端只接受 20 个固定编号。
        let awardIds;
        if (event.awardIds !== undefined) {
            if (!Array.isArray(event.awardIds) || event.awardIds.length > 20 ||
                event.awardIds.some(id => typeof id !== 'string' || !/^award-([1-9]|1\d|20)$/.test(id))) {
                return { success: false, code: 'INVALID_AWARD', error: '请选择有效的个人奖项' };
            }
            awardIds = [...new Set(event.awardIds)];
        }
        if (!(await checkText(openid, [noteTitle, noteDescription].filter(Boolean).join('\n')))) {
            return { success: false, code: 'SEC_CHECK', error: '标题或描述含有不适宜的内容，请修改后再试' };
        }
        await mutateList(event.listId, openid, current => {
            const items = (current.items || []).slice();
            const index = items.findIndex(item => String(item._id) === id);
            if (index < 0) throw codeErr('ITEM_NOT_FOUND', '这部电影已不在影单中');
            const item = items[index];
            if (awardIds && items.some((other, i) => i !== index &&
                (other.awardIds || []).some(award => awardIds.includes(award)))) {
                throw codeErr('AWARD_TAKEN', '奖项已被其他电影选用，请重新选择');
            }
            const sameAwards = !awardIds || (item.awardIds || []).join(',') === awardIds.join(',');
            if (sameAwards && (item.noteTitle || '') === noteTitle && (item.noteDescription || '') === noteDescription) return null;
            items[index] = { ...item, noteTitle, noteDescription, ...(awardIds ? { awardIds } : {}) };
            return { items };
        });
        return { success: true, noteTitle, noteDescription, ...(awardIds ? { awardIds } : {}) };
    },

    async removeItems({ openid, event }) {
        const ids = new Set((Array.isArray(event.ids) ? event.ids : []).map(String));
        if (!ids.size) return { success: false, error: '没有要移除的条目' };
        const out = await mutateList(event.listId, openid, doc => {
            const items = (doc.items || []).filter(i => !ids.has(String(i._id)));
            return items.length === (doc.items || []).length ? null : { items, count: items.length };
        });
        return { success: true, count: (out.doc.items || []).length };
    },

    async moveItem({ openid, event }) {
        const id = String(event.id || '');
        await mutateList(event.listId, openid, doc => {
            const items = (doc.items || []).slice();
            const idx = items.findIndex(i => String(i._id) === id);
            if (idx < 0) return null;
            let to;
            if (Number.isInteger(event.toIndex)) {
                to = Math.max(0, Math.min(items.length - 1, event.toIndex));
            } else if (Number.isInteger(event.to)) {
                to = Math.max(0, Math.min(items.length - 1, event.to));
            } else {
                to = event.to === 'top' ? 0 : event.to === 'up' ? idx - 1 : idx + 1;
            }
            if (to < 0 || to >= items.length || to === idx) return null;
            const [it] = items.splice(idx, 1);
            items.splice(to, 0, it);
            return { items };
        });
        return { success: true };
    },

    async setPublic({ openid, event }) {
        const isPublic = !!event.isPublic;
        const doc0 = await getOwnDoc(event.listId, openid);
        if (isPublic) {
            const text = [doc0.title, doc0.description].filter(Boolean).join('\n');
            if (!(await checkText(openid, text))) return TEXT_REJECTED;
        }
        await mutateList(event.listId, openid, doc => {
            if (!!doc.isPublic === isPublic) return null;
            return { isPublic };
        });
        return { success: true, isPublic };
    },

    async remove({ openid, event }) {
        const doc = await getOwnDoc(event.listId, openid);
        await db.collection(COLLECTION).doc(doc._id).remove();
        return { success: true };
    },

    async previewDoulist({ event }) {
        const doulistId = parseDoulistId(event.url || event.doulistId);
        if (!doulistId) return { success: false, code: 'BAD_URL', error: '没认出豆列地址，请粘贴豆瓣豆列链接或豆列 ID' };
        const r = await fetchDoubanJson(
            `https://m.douban.com/rexxar/api/v2/doulist/${doulistId}`,
            `https://m.douban.com/doulist/${doulistId}/`
        );
        if (r.status !== 200 || !r.json || r.json.code) {
            return { success: false, ...classifyDoubanError(r.status, r.json) };
        }
        const j = r.json;
        if (j.is_private || j.is_sys_private) {
            return { success: false, code: 'PRIVATE', error: '该豆列未公开，无法读取' };
        }
        const itemsCount = Math.max(0, Math.floor(num(j.items_count)));
        return {
            success: true,
            doulist: {
                id: String(j.id || doulistId),
                title: clip(j.title, 80) || `豆列 ${doulistId}`,
                desc: clip(j.desc, 120),
                owner: clip(j.owner && j.owner.name, 40),
                category: clip(j.category, 20),
                itemsCount,
                maxImport: Math.min(itemsCount, DOULIST_MAX_SCAN),
                truncated: itemsCount > DOULIST_MAX_SCAN
            }
        };
    },

    async importDoulistPage({ openid, event }) {
        const startedAt = Date.now();
        const doc0 = await getOwnDoc(event.listId, openid);
        if (doc0.type !== 'movie') {
            return { success: false, code: 'MOVIE_ONLY', error: '豆列导入仅支持自定义影单' };
        }
        const doulistId = parseDoulistId(event.doulistId || event.url);
        if (!doulistId) return { success: false, code: 'BAD_URL', error: '没认出豆列地址，请粘贴豆瓣豆列链接或豆列 ID' };

        const start = Math.max(0, Math.floor(num(event.start)));
        const currentCount = (doc0.items || []).length;
        if (start >= DOULIST_MAX_SCAN || currentCount >= MAX_ITEMS) {
            return {
                success: true,
                added: 0,
                skipped: 0,
                nonMovieSkipped: 0,
                overflow: 0,
                count: currentCount,
                max: MAX_ITEMS,
                addedIds: [],
                addedDoubanIds: [],
                total: 0,
                scannedTo: Math.min(start, DOULIST_MAX_SCAN),
                nextStart: null,
                done: true,
                reachedLimit: true
            };
        }

        const requestedCount = Math.min(DOULIST_PAGE_SIZE, DOULIST_MAX_SCAN - start);
        const r = await fetchDoubanJson(
            `https://m.douban.com/rexxar/api/v2/doulist/${doulistId}/items?start=${start}&count=${requestedCount}`,
            `https://m.douban.com/doulist/${doulistId}/`
        );
        if (r.status !== 200 || !r.json || r.json.code) {
            return { success: false, ...classifyDoubanError(r.status, r.json) };
        }

        const rawItems = Array.isArray(r.json.items) ? r.json.items : [];
        const total = typeof r.json.total === 'number' ? r.json.total : rawItems.length;
        let nonMovieSkipped = 0;
        const prepared = [];
        rawItems.forEach(raw => {
            const mapped = mapDoulistItem(raw);
            if (!mapped) {
                nonMovieSkipped++;
                return;
            }
            const clean = sanitizeItem(mapped, 'movie');
            if (clean.title && (clean._id || clean.doubanId)) prepared.push(clean);
        });

        const seen = keySetOf(doc0.items || [], 'movie');
        const room = MAX_ITEMS - currentCount;
        const fresh = [];
        prepared.forEach(i => {
            if (hasAnyKey(seen, i, 'movie')) return;
            addKeys(seen, i, 'movie');
            fresh.push(i);
        });
        const accepted = fresh.slice(0, Math.max(0, room));
        await resolveDoulistMovies(accepted, startedAt);

        let addedList = [];
        const out = await mutateList(event.listId, openid, doc => {
            const items = (doc.items || []).slice();
            const keys = keySetOf(items, 'movie');
            addedList = [];
            accepted.forEach(i => {
                if (items.length >= MAX_ITEMS) return;
                if (hasAnyKey(keys, i, 'movie')) return;
                items.push(i);
                addKeys(keys, i, 'movie');
                addedList.push(i);
            });
            if (!addedList.length) return null;
            return { items, count: items.length };
        });

        const finalCount = (out.doc.items || []).length;
        const plan = planDoulistNextStart({
            start,
            requestedCount,
            pageLen: rawItems.length,
            total,
            listCount: finalCount,
            maxItems: MAX_ITEMS,
            maxScan: DOULIST_MAX_SCAN
        });
        const actuallyAdded = out.changed ? addedList : [];
        return {
            success: true,
            added: actuallyAdded.length,
            skipped: prepared.length - fresh.length,
            nonMovieSkipped,
            overflow: Math.max(0, fresh.length - accepted.length),
            count: finalCount,
            max: MAX_ITEMS,
            addedIds: actuallyAdded.map(i => i._id),
            addedDoubanIds: actuallyAdded.map(i => i.doubanId).filter(Boolean),
            total,
            scannedTo: plan.scannedTo,
            nextStart: plan.nextStart,
            done: plan.done,
            reachedLimit: plan.reachedLimit
        };
    },

    async get({ openid: callerOpenid, event }) {
        const doc = await getDoc(event.listId);
        if (!doc) return { success: false, code: 'NOT_FOUND', error: '清单不存在或已删除', movies: [], marks: [] };
        const isOwner = !!callerOpenid && doc.openid === callerOpenid;
        if (!isOwner && !doc.isPublic) {
            return { success: false, code: 'PRIVATE', error: '清单不存在，或仅创建者本人可见', movies: [], marks: [] };
        }
        const isBook = doc.type === 'book';
        // 标记只读调用者自己的（列表页传的 openid 必须等于真实身份，防止读别人的标记）
        const openid = event.openid && event.openid === callerOpenid ? callerOpenid : '';
        const items = doc.items || [];
        const itemIds = items.map(i => String(i._id));
        let marks = [];
        if (openid && itemIds.length) {
            if (!isBook) {
                const { mode, userDoc } = await unifiedMarks.resolveUserAuthority(db, openid);
                if (mode === 'unified') {
                    const migratedDoc = await unifiedMarks.ensureUserMigrated(db, openid, userDoc);
                    marks = unifiedMarks.synthesizeMarksForMovies(migratedDoc.marks, items, migratedDoc.legacy);
                } else {
                    marks = await readMarksFor('Marks', 'movieId', openid, itemIds);
                }
            } else {
                marks = await readMarksFor('BookMarks', 'bookId', openid, itemIds);
            }
        }
        const listVersion = `${doc._id}:${doc.rev || 0}`;
        const movies = event.marksOnly ? [] : items.map((it, i) => ({ ...it, rank: i + 1 }));
        return {
            success: true,
            movies,
            marks,
            listVersion,
            list: { _id: doc._id, type: doc.type, format: listFormat(doc), title: doc.title, description: doc.description || '', count: items.length, max: MAX_ITEMS, isOwner, isPublic: !!doc.isPublic }
        };
    }
};

exports.main = async (event = {}) => {
    const { OPENID } = cloud.getWXContext();
    const action = event.action || 'get';
    const fn = actions[action];
    if (!fn) return { success: false, error: `未知 action: ${action}` };
    if (action !== 'get' && !OPENID) return { success: false, error: '未获取到用户身份' };
    try {
        return await fn({ openid: OPENID, event });
    } catch (err) {
        console.error(`[customList] ${action} 失败:`, err);
        return { success: false, code: err.code || 'ERROR', error: err.message, movies: [], marks: [] };
    }
};
