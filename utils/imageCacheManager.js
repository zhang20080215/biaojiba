// utils/imageCacheManager.js
// 会话级图片缓存管理器（模块单例，跨页面共享）
// 职责：
//   1. 将网络图片 URL 转换为缩略图 URL（列表用小图，海报用大图）
//   2. 将已 downloadFile 成功的 tempFilePath 存入内存 Map，供 canvasHelper 复用

// ── 内存缓存 Map：originalUrl → localTempPath ──
const _localPathCache = {};

/**
 * 解析微信云存储 fileID（cloud://<env>.<bucket>/<path>）。
 * @returns {{ bucket: string, filePath: string } | null}
 */
function parseCloudFileId(url) {
    if (!url || typeof url !== 'string' || !url.startsWith('cloud://')) return null;
    const match = /^cloud:\/\/[^./]+\.([^/]+)\/(.+)$/.exec(url);
    if (!match) return null;
    return {
        bucket: match[1],
        filePath: match[2].split('?')[0]
    };
}

// 用户运行时实时写入微信云存储的封面目录（不会自动镜像到外部 COS），
// 必须排除在外部 COS 切流之外，避免用户新记录/自建影单/评分查询封面 404。
const DYNAMIC_COVER_PREFIXES = [
    'custom_list_covers/',
    'searched_movie_covers/',
    'searched_book_covers/',
    'douban_annual_covers/',
    'daily_boxoffice_covers/',
    'daily_covers/',
];

/**
 * 判断云存储路径是否属于已镜像到外部 COS 的静态封面目录：
 * 只分流静态榜单 `*_covers/` 与 `category_covers/`，排除所有用户实时上传目录。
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

/**
 * 若已开启外部 COS 封面域名且命中静态封面路径，返回外部 HTTPS URL（否则返回 ''）。
 * - usage === 'poster'：返回原图（Canvas 下载兼容）
 * - 其他（'list'）：附加数据万象 WebP 缩略图参数，节省 70%~80% 外网流量
 */
function resolveExternalCoverUrl(url, usage, width) {
    const base = getExternalCoverBase();
    if (!base) return '';
    const parsed = parseCloudFileId(url);
    if (!parsed || !isStaticCoverPath(parsed.filePath)) return '';
    const encodedPath = parsed.filePath.split('/').map(seg => encodeURIComponent(seg)).join('/');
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
    resolveExternalCoverUrl,
    cacheLocalPath,
    getLocalPath,
    prefetchToLocal
};
