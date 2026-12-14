// 主包与「每日电影」分包共用的观影记录转换。
const imageCache = require('../imageCacheManager.js');

function formatTime(ts) {
  if (!ts) return '';
  const d = new Date(Number(ts));
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function ratingText(rating) {
  const n = Number(rating);
  if (!Number.isFinite(n) || n <= 0) return '未评分';
  return `${n.toFixed(1)} 星`;
}

// 从 meta 归一化剧集观看进度，返回 { totalEpisodes, currentEpisode, epProgressPct, epProgressLabel }
// 仅电视剧有意义（meta.subtype==='tv'）。epProgressLabel：有分母→「看到 8/12 集」，只有当前集→「看到 8 集」，都没有→''
// 镜像每日读书 buildProgress（totalPages/currentPage）
function buildEpisodeProgress(meta) {
  const totalEpisodes = Number(meta && meta.totalEpisodes) || 0;
  const currentEpisode = Number(meta && meta.currentEpisode) || 0;
  const hasPct = totalEpisodes > 0 && currentEpisode > 0;
  let epProgressLabel = '';
  if (currentEpisode > 0) {
    epProgressLabel = totalEpisodes > 0
      ? `看到 ${currentEpisode}/${totalEpisodes} 集`
      : `看到 ${currentEpisode} 集`;
  }
  return {
    totalEpisodes,
    currentEpisode,
    epProgressPct: hasPct ? Math.min(100, Math.round(currentEpisode / totalEpisodes * 100)) : 0,
    epProgressLabel
  };
}

function normalizeMovieEntry(entry, date) {
  const meta = (entry && entry.meta) || {};
  const poster = meta.poster || meta.posterUrl || '';
  // 全平台评分快照（添加时写入 meta.platform，老记录无此字段则为空）
  const platform = meta.platform || {};
  const platformRatings = [];
  if (platform.douban) platformRatings.push({ label: '豆瓣', value: platform.douban });
  if (platform.imdb) platformRatings.push({ label: 'IMDb', value: platform.imdb });
  if (platform.rtCritic) platformRatings.push({ label: '新鲜度', value: platform.rtCritic });
  if (platform.rtAudience) platformRatings.push({ label: '爆米花', value: platform.rtAudience });
  return {
    ts: entry && entry.ts,
    value: entry && entry.value,
    date,
    doubanId: meta.doubanId || '',
    title: meta.title || '未命名电影',
    year: meta.year || '',
    poster,
    posterThumb: imageCache.getThumbnailUrl(poster, 'list'),
    director: meta.director || '',
    genres: Array.isArray(meta.genres) ? meta.genres : [],
    rating: Number(meta.rating) || 0,
    ratingText: ratingText(meta.rating),
    mood: meta.mood || '',
    moodEmoji: meta.moodEmoji || '',
    moodLabel: meta.moodLabel || '',
    platformRatings,
    // 剧集观看进度：仅电视剧写入 totalEpisodes/currentEpisode，非剧集时字段为 0、label 为空
    ...buildEpisodeProgress(meta),
    note: meta.note || '',
    timeText: formatTime(entry && entry.ts)
  };
}

function flattenMovies(days) {
  const list = [];
  (days || []).forEach(day => {
    (day.entries || []).forEach(entry => {
      list.push(normalizeMovieEntry(entry, day.date));
    });
  });
  return list;
}

// 同一部电影（doubanId）只保留一条：取最近一次观看（ts 最大）。
// 电影墙/统计按「部」去重用——一部剧多天多次记录只算/只展示一次。无 doubanId 的老记录按 ts 各自独立。
function dedupeMovies(list) {
  const byId = {};
  (list || []).forEach(m => {
    const key = m.doubanId || ('_ts_' + (m.ts || 0));
    const prev = byId[key];
    if (!prev || (m.ts || 0) > (prev.ts || 0)) byId[key] = m;
  });
  return Object.keys(byId).map(k => byId[k]);
}

module.exports = { ratingText, buildEpisodeProgress, normalizeMovieEntry, flattenMovies, dedupeMovies };
