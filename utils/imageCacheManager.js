// utils/imageCacheManager.js
// 会话级图片缓存管理器（模块单例，跨页面共享）
// 职责：
//   1. 将网络图片 URL 转换为缩略图 URL（列表用小图，海报用大图）
//   2. 将已 downloadFile 成功的 tempFilePath 存入内存 Map，供 canvasHelper 复用

// ── 内存缓存 Map：originalUrl → localTempPath ──
const _localPathCache = {};

// ── 外部 COS 封面失败记录与会话级熔断（P0-1 / P0-3 客户端秒级自愈）──
const EXTERNAL_FAIL_TTL_MS = 10 * 60 * 1000;
const CIRCUIT_BREAKER_THRESHOLD = 5;
const _failedExternalKeys = new Map(); // normalizedPath -> expireAt
let _circuitOpen = false;

/**
 * 解析微信云存储 fileID（cloud://<env>.<bucket>/<path>）。
 * 统一去除前导斜杠，与云端迁移脚本保持一致。
 * @returns {{ bucket: string, filePath: string } | null}
 */
function parseCloudFileId(url) {
    if (!url || typeof url !== 'string' || !url.startsWith('cloud://')) return null;
    const match = /^cloud:\/\/[^./]+\.([^/]+)\/(.+)$/.exec(url);
    if (!match) return null;
    return {
        bucket: match[1],
        filePath: match[2].split('?')[0].replace(/^\/+/, '')
    };
}

// 用户运行时实时写入微信云存储的封面目录 + 未纳入静态镜像的旧专属目录，
// 全部排除在外部 COS 切流之外，避免 404。
const DYNAMIC_COVER_PREFIXES = [
    'custom_list_covers/',
    'searched_movie_covers/',
    'searched_book_covers/',
    'douban_annual_covers/',
    'daily_boxoffice_covers/',
    'daily_covers/',
    'annual_covers/',
    'chinese_covers/',
    'award_covers/',
];

/**
 * 判断云存储路径是否属于已镜像到外部 COS 的静态封面目录：
 * 只分流静态榜单 `*_covers/` 与 `category_covers/`，排除所有用户实时上传与未镜像目录。
 */
function isStaticCoverPath(filePath) {
    if (!filePath || typeof filePath !== 'string') return false;
    const normalized = filePath.replace(/^\/+/, '');
    if (DYNAMIC_COVER_PREFIXES.some(prefix => normalized.startsWith(prefix))) return false;
    return /(^|\/)[^/]*_covers\//.test(normalized);
}

function getExternalCoverBase() {
    try {
        const adConfig = require('./adConfig');
        return adConfig && typeof adConfig.getExternalCoverBase === 'function'
            ? adConfig.getExternalCoverBase()
            : '';
    } catch (e) {
        return '';
    }
}

function encodePathSegments(filePath) {
    return filePath.split('/').map(seg => {
        // 避免对已包含 %XX 编码的路径做二次编码
        if (/%[0-9A-Fa-f]{2}/.test(seg)) return seg;
        return encodeURIComponent(seg);
    }).join('/');
}

function isExternalCoverUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const base = getExternalCoverBase();
    if (base && url.startsWith(base + '/')) return true;
    return /^https:\/\/[^/]+\.cos\.[^/]+\.myqcloud\.com\//.test(url);
}

function extractExternalKey(url) {
    if (!url || typeof url !== 'string') return '';
    const m = /^https?:\/\/[^/]+\/(.+)$/.exec(url);
    if (!m) return '';
    const rawPath = m[1].split('?')[0].replace(/^\/+/, '');
    try {
        return rawPath.split('/').map(decodeURIComponent).join('/');
    } catch (e) {
        return rawPath;
    }
}

function markExternalCoverFailed(urlOrKey) {
    if (!urlOrKey || typeof urlOrKey !== 'string') return;
    const key = urlOrKey.startsWith('http')
        ? extractExternalKey(urlOrKey)
        : (parseCloudFileId(urlOrKey) ? parseCloudFileId(urlOrKey).filePath : urlOrKey.replace(/^\/+/, ''));
    if (!key) return;
    _failedExternalKeys.set(key, Date.now() + EXTERNAL_FAIL_TTL_MS);
    if (_failedExternalKeys.size >= CIRCUIT_BREAKER_THRESHOLD) {
        _circuitOpen = true;
    }
}

function isExternalCoverFailed(filePath) {
    if (_circuitOpen) return true;
    const exp = _failedExternalKeys.get(filePath);
    if (!exp) return false;
    if (exp <= Date.now()) {
        _failedExternalKeys.delete(filePath);
        return false;
    }
    return true;
}

function isExternalCoverCircuitOpen() {
    return _circuitOpen;
}

function resetExternalCoverCircuit() {
    _failedExternalKeys.clear();
    _circuitOpen = false;
}

/**
 * 统一的列表项封面有限降级函数：
 * 降级顺序：外部 COS URL → 原始 cloud:// → bangumiCover → originalCover → placeholder。
 * 不修改原始 item.cover，仅返回下一个未尝试过的展示 URL（无可用候选返回 ''）。
 */
function nextFallbackUrl(item, currentUrl, placeholder) {
    if (!item) return '';
    const cur = currentUrl || item.thumbCover || item.cover || '';
    if (isExternalCoverUrl(cur)) {
        markExternalCoverFailed(cur);
        if (item.cover && item.cover.startsWith('cloud://') && item.cover !== cur) {
            return item.cover;
        }
    }
    if (item.bangumiCover && cur !== item.bangumiCover) {
        return item.bangumiCover;
    }
    if (!item.bangumiCover && item.originalCover && cur !== item.originalCover && cur !== placeholder) {
        return item.originalCover;
    }
    if (placeholder && cur !== placeholder) {
        return placeholder;
    }
    return '';
}

/**
 * 若已开启外部 COS 封面域名、未触发失败熔断且命中静态封面路径，返回外部 HTTPS URL（否则返回 ''）。
 * - usage === 'poster'：返回原图（Canvas 下载兼容）
 * - 其他（'list'）：附加数据万象 WebP 缩略图参数，节省 70%~80% 外网流量
 */
function resolveExternalCoverUrl(url, usage, width) {
    const base = getExternalCoverBase();
    if (!base || _circuitOpen) return '';
    const parsed = parseCloudFileId(url);
    if (!parsed || !isStaticCoverPath(parsed.filePath)) return '';
    if (isExternalCoverFailed(parsed.filePath)) return '';
    const encodedPath = encodePathSegments(parsed.filePath);
    const full = `${base}/${encodedPath}`;
    if (usage === 'poster') return full;
    const w = Number(width) > 0 ? Math.round(Number(width)) : 240;
    return `${full}?imageMogr2/thumbnail/${w}x/format/webp/quality/75`;
}

/**
 * 将微信云存储 fileID（cloud://<env>.<bucket>/<path>）转为公开读 HTTPS CDN 缩略图 URL。
 * 仅在云端开关 cloudImageThumb 打开（确认存储桶为所有用户可读）时使用；
 * 相比 <image src="cloud://..."> 加载原图，WebP + 240px 缩略图通常可减少 70%~80% 存储流量。
 */
function cloudFileIdToHttpsThumb(url, width) {
    const parsed = parseCloudFileId(url);
    if (!parsed) return url;
    const w = Number(width) > 0 ? Math.round(Number(width)) : 240;
    return `https://${parsed.bucket}.tcb.qcloud.la/${parsed.filePath}?imageMogr2/thumbnail/${w}x/format/webp/quality/75`;
}

function isCloudThumbEnabled() {
    try {
        const adConfig = require('./adConfig');
        return !!(adConfig && typeof adConfig.isCloudImageThumbEnabled === 'function' && adConfig.isCloudImageThumbEnabled());
    } catch (e) {
        return false;
    }
}

/**
 * 将图片 URL 转换为适合列表展示的缩略图 URL
 * @param {string} url  原始封面 URL
 * @param {string} usage  'list'（小图）| 'poster'（原图）
 * @returns {string}
 */
function getThumbnailUrl(url, usage) {
    if (!url || typeof url !== 'string') return url;

    // 云存储路径：优先切流外部 COS（若已配置 externalCoverBase），其次走云端缩略图开关
    if (url.startsWith('cloud://')) {
        const externalUrl = resolveExternalCoverUrl(url, usage, 240);
        if (externalUrl) return externalUrl;

        if (usage === 'poster') return url; // 海报页用原图

        // 云端开启 cloudImageThumb 后，统一转为 HTTPS CDN + WebP 缩略图（规避 cloud:// 拼 query 500 问题）
        if (isCloudThumbEnabled()) {
            return cloudFileIdToHttpsThumb(url, 240);
        }

        // 未开启开关时保持原逻辑：*_covers/ 目录跳过 cloud:// 拼 query，避免 500 错误
        if (url.includes('_covers/')) {
            return url;
        }

        // 列表页：压缩到宽度 200px，质量 75%
        return url + '?imageMogr2/thumbnail/200x/quality/75';
    }

    // 本地路径直接返回
    if (url.startsWith('wxfile://') || url.startsWith('/') || url.startsWith('data:')) {
        return url;
    }

    if (usage === 'poster') return url; // 海报页始终用原图

    // ── 豆瓣：l_ratio_poster → s_ratio_poster ──
    if (url.includes('doubanio.com')) {
        return url.replace('/l_ratio_poster/', '/s_ratio_poster/');
    }

    // ── IMDb：调整 URL 中内嵌的尺寸参数 ──
    // 原始格式示例：...._V1_UX182_CR0,0,182,268_AL_.jpg
    // 目标：缩至约 128px 宽
    if (url.includes('media-amazon.com')) {
        return url
            .replace(/UX\d+/g, 'UX128')
            .replace(/UY\d+/g, 'UY190')
            .replace(/_CR[\d,]+_/, '_CR0,0,128,190_');
    }

    // ── TVmaze（每日电影补季候选的季海报）：original_untouched → medium_portrait ──
    // 原图是 1000×1500 级别、2~3 MB，国内直连 20s 都拉不完；medium 210×295 约 20 KB、1s 内到。
    if (url.includes('static.tvmaze.com')) {
        return url.replace('/original_untouched/', '/medium_portrait/');
    }

    // 其他 URL 直接返回
    return url;
}

/**
 * 将已下载成功的本地临时路径存入内存缓存
 * @param {string} originalUrl  原始图片 URL（以此为 key）
 * @param {string} localTempPath  wx.downloadFile 返回的 tempFilePath
 */
function cacheLocalPath(originalUrl, localTempPath) {
    if (originalUrl && localTempPath) {
        _localPathCache[originalUrl] = localTempPath;
    }
}

/**
 * 查询某 URL 是否已有本地缓存路径
 * @param {string} url
 * @returns {string|null}  本地路径或 null
 */
function getLocalPath(url) {
    return _localPathCache[url] || null;
}

/**
 * 后台静默预下载图片到临时文件并缓存（不阻塞调用方）
 * 供列表页 onImageLoad 调用，提前为海报生成热身
 * @param {string} url  原始（全尺寸）图片 URL
 */
function prefetchToLocal(url) {
    if (!url || _localPathCache[url]) return; // 已缓存则跳过
    if (url.startsWith('cloud://') || url.startsWith('wxfile://') ||
        url.startsWith('/') || url.startsWith('data:')) return;
    // 豆瓣图片服务器拒绝小程序 downloadFile 请求，直接跳过
    if (url.includes('doubanio.com')) return;

    wx.downloadFile({
        url: url,
        success: function (res) {
            if (res.statusCode === 200) {
                cacheLocalPath(url, res.tempFilePath);
                console.debug('[ImageCache] 预缓存成功:', url.substring(url.lastIndexOf('/') + 1));
            }
        },
        fail: function () {
            // 静默失败，不影响任何功能
        }
    });
}

module.exports = {
    getThumbnailUrl,
    cloudFileIdToHttpsThumb,
    parseCloudFileId,
    isStaticCoverPath,
    isExternalCoverUrl,
    resolveExternalCoverUrl,
    markExternalCoverFailed,
    isExternalCoverFailed,
    isExternalCoverCircuitOpen,
    resetExternalCoverCircuit,
    nextFallbackUrl,
    cacheLocalPath,
    getLocalPath,
    prefetchToLocal
};
