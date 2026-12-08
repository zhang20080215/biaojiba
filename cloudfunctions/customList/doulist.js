// 豆瓣豆列解析与分页计算（纯函数，无云函数依赖，便于单测）
//
// 数据来源：m.douban.com/rexxar/api/v2/doulist/{id} 与 /items?start=&count=
// 单个自定义影单最多导入前 200 部（MAX_ITEMS），前端按页循环调用避免单次超时。

const DOULIST_MAX_SCAN = 200;
const DOULIST_PAGE_SIZE = 25;

/**
 * 从用户粘贴的豆列链接、App 分享文案或纯数字 ID 中提取豆列 ID。
 * 支持：
 *   - https://www.douban.com/doulist/122613300/
 *   - https://m.douban.com/doulist/122613300/?start=25
 *   - douban://douban.com/doulist/122613300
 *   - 《片单名》 https://www.douban.com/doulist/122613300/ （来自豆瓣）
 *   - 122613300（5~15 位纯数字）
 */
function parseDoulistId(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    const urlMatch = s.match(/douban\.com\/doulist\/(\d{4,15})/i);
    if (urlMatch) return urlMatch[1];
    const pathMatch = s.match(/\/doulist\/(\d{4,15})/i);
    if (pathMatch) return pathMatch[1];
    if (/^\d{5,15}$/.test(s)) return s;
    return '';
}

/**
 * 解析 rexxar 豆列条目的 subtitle：
 *   典型格式："1941 / 美国 / 剧情 悬疑 / 奥逊·威尔斯 / 奥逊·威尔斯 约瑟夫·科顿"
 */
function parseSubtitle(subtitle) {
    const text = String(subtitle || '').trim();
    if (!text) return { year: '', country: '', director: '' };
    const parts = text.split('/').map(p => p.trim()).filter(Boolean);
    let year = '';
    let country = '';
    let director = '';
    if (parts.length && /^\d{4}$/.test(parts[0])) {
        year = parts[0];
        if (parts.length >= 2) country = parts[1];
        if (parts.length >= 4) director = parts[3];
    } else {
        const ym = text.match(/\b(18\d{2}|19\d{2}|20\d{2})\b/);
        if (ym) year = ym[1];
    }
    return { year, country, director };
}

/**
 * 把豆列单条 JSON 映射为自定义影单条目；非影视条目（图书/音乐/日记/网页等）返回 null。
 */
function mapDoulistItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const type = String(raw.type || '').toLowerCase();
    const url = String(raw.url || '');
    const uri = String(raw.uri || '');
    const isMovieLike = type === 'movie' || type === 'tv'
        || /movie\.douban\.com\/subject\/\d+/i.test(url)
        || /douban\.com\/(movie|tv)\/\d+/i.test(uri);
    if (!isMovieLike) return null;

    let doubanId = String(raw.target_id || '').replace(/\D/g, '');
    if (!doubanId) {
        const m = url.match(/subject\/(\d+)/i) || uri.match(/\/(movie|tv)\/(\d+)/i);
        if (m) doubanId = m[m.length - 1];
    }
    const title = String(raw.title || '').trim();
    if (!doubanId || !title) return null;

    const { year, country, director } = parseSubtitle(raw.subtitle);
    const ratingObj = raw.rating && typeof raw.rating === 'object' ? raw.rating : {};
    const ratingVal = Number(ratingObj.value);
    const ratingCount = Number(ratingObj.count);
    const cover = String(
        raw.cover_url
        || (raw.pic && (raw.pic.normal || raw.pic.large))
        || ''
    ).trim();

    return {
        title,
        year,
        country,
        director,
        cover,
        rating: Number.isFinite(ratingVal) && ratingVal > 0 && ratingVal <= 10 ? ratingVal : 0,
        ratingCount: Number.isFinite(ratingCount) && ratingCount > 0 ? Math.floor(ratingCount) : 0,
        doubanId,
        from: 'doulist'
    };
}

/**
 * 统一将豆瓣接口的非 200 / 错误码映射为用户可读的错误结构。
 */
function classifyDoubanError(status, json) {
    if (status === 0) return { code: 'NETWORK', error: '读取豆瓣超时，请稍后重试' };
    const msg = String((json && (json.msg || json.localized_message)) || '');
    const code = json && json.code;
    if (status === 404 || code === 1200 || /not_existed|not_found|不存在/i.test(msg)) {
        return { code: 'NOT_FOUND', error: '找不到这个豆列，请检查链接是否正确' };
    }
    if (/private|permission|隐私|私密|仅自己可见/i.test(msg)) {
        return { code: 'PRIVATE', error: '该豆列未公开，无法读取' };
    }
    if (status === 403 || status === 429 || status === 400 || !json) {
        return { code: 'BLOCKED', error: '豆瓣暂时访问受限，请稍后再试' };
    }
    return { code: 'DOUBAN_ERROR', error: '读取豆列失败，请稍后再试' };
}

/**
 * 计算下一页游标：
 *   - 清单已满 maxItems → 停止
 *   - 本页为空或少于请求条数 → 已到豆列末尾，停止
 *   - 下一游标 >= total 或 >= maxScan → 停止
 */
function planDoulistNextStart({ start, requestedCount, pageLen, total, listCount, maxItems, maxScan = DOULIST_MAX_SCAN }) {
    const cap = Math.min(maxScan, typeof total === 'number' && total > 0 ? total : maxScan);
    const scannedTo = Math.min(cap, start + pageLen);
    if (listCount >= maxItems) {
        return { nextStart: null, done: true, reachedLimit: true, scannedTo };
    }
    if (pageLen <= 0 || pageLen < requestedCount) {
        return { nextStart: null, done: true, reachedLimit: false, scannedTo };
    }
    const next = start + pageLen;
    if (next >= cap) {
        return { nextStart: null, done: true, reachedLimit: typeof total === 'number' && total > maxScan, scannedTo: cap };
    }
    return { nextStart: next, done: false, reachedLimit: false, scannedTo };
}

module.exports = {
    DOULIST_MAX_SCAN,
    DOULIST_PAGE_SIZE,
    parseDoulistId,
    parseSubtitle,
    mapDoulistItem,
    classifyDoubanError,
    planDoulistNextStart
};
