// 「记录」页顶部的每日推荐大海报：每天从电影榜单里挑一部评分 ≥ 8.5 的片子。
//
// 选片规则（同一天、所有人看到同一部，跨天自动换）：
//   1. 北京时间自然日序号 day → 当天先查哪个榜单（SOURCES 轮换），查不到再顺延下一个，最多试 MAX_TRIES 个
//   2. 在该榜单里数出 rating ≥ 8.5 的条数 total，按 day 散列出 skip，按 rank 排序后取第 skip 部
//   3. 结果按日期存本地（STORAGE_KEY），当天再进页面不再请求
// rating 字段历史上有存数字也有存字符串的，查询条件两种都认（见 ratingCond）。
// 纯逻辑 + 依赖注入（db / storage / now），tools/test-records-hero.cjs 测。

const STORAGE_KEY = 'recordsHeroV1';
const MIN_RATING = 8.5;
const MAX_TRIES = 4;
const CN_TZ_OFFSET_MS = 8 * 3600000;

// 只放电影类、评分口径明确的榜单。themeId 对应 themeCatalog 里的卡片，用来跳转和取榜单名
const SOURCES = [
  { themeId: 'douban_movies', collection: 'movies', top: true, label: '豆瓣电影 TOP250', ratingLabel: '豆瓣' },
  { themeId: 'imdb_movies', collection: 'imdb_movies', top: true, label: 'IMDb TOP250', ratingLabel: 'IMDb' },
  { themeId: 'palme_dor_movies', theme: 'palmeDor', label: '戛纳金棕榈', ratingLabel: '豆瓣' },
  { themeId: 'letterboxd500_movies', theme: 'letterboxd500', label: 'Letterboxd Top 500', ratingLabel: '豆瓣' },
  { themeId: 'sightsound_movies', theme: 'sightsound', label: '视与听影史佳片', ratingLabel: '豆瓣' },
  { themeId: 'oscar_foreign_movies', theme: 'oscarForeign', label: '奥斯卡最佳国际影片', ratingLabel: '豆瓣' },
  { themeId: 'arthouse_movies', theme: 'arthouse', label: '文艺片佳作', ratingLabel: '豆瓣' },
  { themeId: 'oscar_director_movies', theme: 'oscarDirector', label: '奥斯卡最佳导演', ratingLabel: '豆瓣' },
  { themeId: 'rt_animation_movies', theme: 'rtAnimation', label: '烂番茄动画佳片', ratingLabel: '豆瓣' },
  { themeId: 'oscar_screenplay_movies', theme: 'oscarScreenplay', label: '奥斯卡最佳原创剧本', ratingLabel: '豆瓣' },
  { themeId: 'rt_war_movies', theme: 'rtWar', label: '烂番茄战争佳片', ratingLabel: '豆瓣' }
];

// 字符串形式的 8.5 ~ 10 分（老数据里 rating 可能是 '9.1'）
const RATING_STRINGS = (() => {
  const list = [];
  for (let i = MIN_RATING * 10; i <= 100; i++) list.push((i / 10).toFixed(1));
  return list.concat(['9', '10']);
})();

function cnDayIndex(now) {
  return Math.floor(((now == null ? Date.now() : now) + CN_TZ_OFFSET_MS) / 86400000);
}
function cnToday(now) {
  return new Date((now == null ? Date.now() : now) + CN_TZ_OFFSET_MS).toISOString().slice(0, 10);
}

// 整数散列（同一天固定、相邻两天差得远），避免「第 n 天正好拿第 n 部」那种看得出规律的顺序
function mix(n) {
  let x = (Number(n) | 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return (x ^ (x >>> 16)) >>> 0;
}

/** 当天按什么顺序试榜单：从 day 散列出的起点开始，依次往后 */
function sourceOrder(day, sources) {
  const list = sources || SOURCES;
  const start = mix(day) % list.length;
  return list.map((_, i) => list[(start + i) % list.length]);
}

/** 当天在 total 部候选里取第几部 */
function pickOffset(day, total) {
  return total > 0 ? mix(day * 31 + 7) % total : 0;
}

function ratingCond(_) {
  return _.gte(MIN_RATING).or(_.in(RATING_STRINGS));
}

function whereOf(source, _) {
  const where = { rating: ratingCond(_) };
  if (source.theme) where.theme = source.theme;
  if (source.top) where.isTop250 = _.neq(false);
  return where;
}

function firstNames(v, n) {
  const list = Array.isArray(v) ? v : String(v || '').split(/[、/,，]/);
  return list.map(s => String((s && s.name) || s || '').trim()).filter(Boolean).slice(0, n).join(' / ');
}

function clip(text, max) {
  const chars = Array.from(String(text || '').trim());
  return chars.length <= max ? chars.join('') : chars.slice(0, max - 1).join('') + '…';
}

/** 'YYYY-MM-DD' → { month: 'NOV', day: '30', week: '周一', label: '11月30日 · 周一' } */
function dateParts(date) {
  const p = String(date || '').split('-').map(Number);
  if (p.length !== 3 || !p[1]) return { month: '', day: '', week: '', label: '' };
  const week = '周' + '日一二三四五六'[new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay()];
  const month = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][p[1] - 1];
  return { month, day: String(p[2]).padStart(2, '0'), week, label: `${p[1]}月${p[2]}日 · ${week}` };
}

/** 榜单文档 → 海报要用的字段。没片名或没封面的不要（大海报没图就没意义） */
function normalize(doc, source, date) {
  if (!doc) return null;
  const title = String(doc.title || doc.name || '').trim();
  const cover = doc.cover || doc.coverUrl || doc.originalCover || doc.poster || '';
  const rating = Number(doc.rating);
  if (!title || !cover || !(rating >= MIN_RATING)) return null;
  const desc = String(doc.quote || doc.description || '').trim();
  const quote = desc && desc !== 'No description available' && Array.from(desc).length <= 40 ? desc : '';
  const director = firstNames(doc.director || doc.directors, 1);
  const year = String(doc.year || '').slice(0, 4);
  return {
    id: String(doc._id || ''),
    title: clip(title, 24),
    cover,
    rating: rating.toFixed(1),
    ratingLabel: source.ratingLabel || '豆瓣',
    year,
    director,
    quote,
    meta: [year, director].filter(Boolean).join(' · '),
    themeId: source.themeId,
    sourceTitle: source.label,
    rank: Number(doc.rank) || 0,
    date
  };
}

async function pickFrom(db, source, seed, date) {
  const _ = db.command;
  const query = db.collection(source.collection || 'generic_theme_movies').where(whereOf(source, _));
  const { total } = await query.count();
  if (!total) return null;
  const skip = pickOffset(seed, total);
  const res = await query.orderBy('rank', 'asc').skip(skip).limit(1)
    .field({ title: true, name: true, cover: true, coverUrl: true, originalCover: true, rating: true, year: true, director: true, directors: true, description: true, quote: true, rank: true })
    .get();
  return normalize(res && res.data && res.data[0], source, date);
}

function readCache(storage, date) {
  try {
    const cached = storage.get(STORAGE_KEY);
    return cached && cached.date === date && cached.movie ? cached.movie : null;
  } catch (e) { return null; }
}

/**
 * 取今天的推荐片。deps: { db, storage: { get, set }, now, titleOf(themeId), force, seed, excludeId }
 * force=true 时跳过当天缓存，按 seed 换一部不同的 ≥8.5 分电影并回写当天缓存。
 */
async function load(deps) {
  const now = deps.now == null ? Date.now() : deps.now;
  const date = cnToday(now);
  const storage = deps.storage;
  const hit = !deps.force && storage ? readCache(storage, date) : null;
  if (hit) return { movie: hit, cached: true };
  const seed = deps.seed != null ? deps.seed : cnDayIndex(now);
  const order = sourceOrder(seed, deps.sources).slice(0, MAX_TRIES);
  let fallback = null;
  for (const source of order) {
    let movie = null;
    try { movie = await pickFrom(deps.db, source, seed, date); } catch (e) { movie = null; }
    if (!movie) continue;
    if (deps.titleOf) movie.sourceTitle = deps.titleOf(source.themeId) || movie.sourceTitle;
    if (deps.excludeId && movie.id === deps.excludeId) { if (!fallback) fallback = movie; continue; }
    if (storage) { try { storage.set(STORAGE_KEY, { date, movie }); } catch (e) { /* 存不上下次再查 */ } }
    return { movie, cached: false };
  }
  if (fallback) return { movie: fallback, cached: false };
  return { movie: null, cached: false };
}

/** 没网 / 还没取到时，先拿最近一次缓存顶上（哪怕不是今天的），避免头图空着 */
function readStale(storage) {
  try {
    const cached = storage.get(STORAGE_KEY);
    return cached && cached.movie ? cached.movie : null;
  } catch (e) { return null; }
}

module.exports = {
  STORAGE_KEY, MIN_RATING, SOURCES, RATING_STRINGS,
  cnDayIndex, cnToday, mix, sourceOrder, pickOffset, whereOf, normalize, dateParts, load, readStale
};
