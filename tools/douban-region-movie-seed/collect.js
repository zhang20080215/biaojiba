// 豆瓣韩国电影 TOP200 / 日本电影 TOP250。来源：豆瓣选电影 movie/recommend，综合排序（sort=T）。
// 只有 tags 真正生效（selected_categories 服务端不看），单个组合最多取到 500 条。
// 规则说明见 README.md。
const fs = require('fs');
const path = require('path');
const axios = require('../../cloudfunctions/fetchOscarMovies/node_modules/axios');

const CONFIGS = [
  { theme: 'doubanMovieKorea200', region: '韩国', size: 200, score: '7,10', minRating: 7.5, order: 121, emoji: '🎬',
    title: '豆瓣韩国电影TOP200', primary: '#3D5A98', soft: '#8FA6D1', rgb: '61, 90, 152' },
  { theme: 'doubanMovieJapan250', region: '日本', size: 250, score: '8,10', minRating: 8, order: 122, emoji: '🌸',
    title: '豆瓣日本电影TOP250', primary: '#B23A48', soft: '#DC939C', rgb: '178, 58, 72' },
];
const NOT_FILM = /真人秀|演唱会|音乐会|脱口秀/;
const wait = ms => new Promise(r => setTimeout(r, ms));
const parts = x => String(x.card_subtitle || '').split(' / ');
const firstCountry = x => (parts(x)[1] || '').trim().split(/\s+/)[0];

async function pull(cfg) {
  const cache = path.join(__dirname, '.cache');
  fs.mkdirSync(cache, { recursive: true });
  const pool = new Map();
  for (let start = 0; start < 500; start += 50) {
    const file = path.join(cache, `${cfg.region}-${cfg.score}-${start}.json`);
    let data;
    if (fs.existsSync(file)) data = JSON.parse(fs.readFileSync(file, 'utf8'));
    else {
      ({ data } = await axios.get('https://m.douban.com/rexxar/api/v2/movie/recommend', {
        params: { refresh: 0, start, count: 50, selected_categories: '{}', uncollect: false, score_range: cfg.score, tags: `电影,${cfg.region}`, sort: 'T' },
        timeout: 20000,
        headers: { Referer: 'https://movie.douban.com/explore', 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      }));
      if (!Array.isArray(data.items)) throw Error('Missing items ' + cfg.region);
      fs.writeFileSync(file, JSON.stringify(data));
      await wait(350);
    }
    if (data.items.length === 0) break;
    for (const x of data.items) {
      if (x.card === 'chart' || !/^\d+$/.test(String(x.id))) continue;
      if (!pool.has(String(x.id))) pool.set(String(x.id), x);
    }
  }
  return [...pool.values()];
}

function pick(cfg, all) {
  const dropped = { coProduction: [], notFilm: [], lowRating: [] };
  const rows = [];
  const seen = new Set();
  for (const x of all) {
    if (x.type !== 'movie') throw Error('Unexpected type ' + x.type + ': ' + x.title);
    if (!x.pic || !x.pic.large || !/^\d{4}$/.test(String(x.year))) throw Error('Missing year/cover ' + x.title);
    if (firstCountry(x) !== cfg.region) { dropped.coProduction.push(`${x.title}[${parts(x)[1]}]`); continue; }
    if (NOT_FILM.test(parts(x)[2] || '')) { dropped.notFilm.push(x.title); continue; }
    if (Number(x.rating.value) < cfg.minRating) { dropped.lowRating.push(x.title); continue; }
    const key = `${x.title}__${x.year}`;   // title-year 是 _id 身份，撞了就会丢一条
    if (seen.has(key)) throw Error('title+year 重复 ' + key);
    seen.add(key);
    rows.push(x);
  }
  if (rows.length < cfg.size) throw Error(`${cfg.region} 只有 ${rows.length} 条，不足 ${cfg.size}`);
  return { rows: rows.slice(0, cfg.size), candidates: rows.length, dropped };
}

async function collect(cfg) {
  const all = await pull(cfg);
  const { rows, candidates, dropped } = pick(cfg, all);
  const timestamp = new Date().toISOString();
  const list = rows.map((x, i) => ({
    rank: i + 1, title: x.title, originalTitle: x.title, year: Number(x.year), doubanId: String(x.id),
    rating: Number(x.rating.value), ratingCount: Number(x.rating.count) || 0,
    sourceRating: Number(x.rating.value), sourceRatingCount: Number(x.rating.count) || 0,
    sourceCoverUrl: x.pic.large, sourceUrl: 'https://movie.douban.com/explore',
    sourceSubjectUrl: `https://movie.douban.com/subject/${x.id}/`, sourceUpdatedAt: timestamp,
    sourceRegion: cfg.region, sourceType: '电影', ratingSource: 'douban_recommend',
  }));
  const registry = {
    _id: cfg.theme, theme: cfg.theme, type: 'movie', enabled: true, order: cfg.order, cardId: cfg.theme,
    title: cfg.title, description: `豆瓣选电影：${cfg.region}电影、评分${cfg.minRating}以上，综合排序前${cfg.size}部`,
    keywords: [cfg.region, `${cfg.region}电影`, cfg.region === '韩国' ? '韩影' : '日影'],
    aliases: [`${cfg.region}电影`, `${cfg.region}电影榜`],
    tag: '电影', category: 'movie', newBadge: true, wishFrom: '', publishedAt: '2026-11-07', placeholderEmoji: cfg.emoji,
    slogan: '标记你看过的高分电影，生成专属观影海报',
    brandPrimary: cfg.primary, brandSoft: cfg.soft, shadowRgb: cfg.rgb,
    showEdition: false, firstDirectorOnly: true, orderDirection: 'asc', ratingLabel: '豆瓣',
  };
  const write = (suffix, obj, compact) => fs.writeFileSync(path.join(__dirname, cfg.theme + suffix + '.json'), JSON.stringify(obj, null, compact ? undefined : 2) + '\n');
  write('', list);
  write('.params', { theme: cfg.theme, idStrategy: 'title-year', autoContinue: true, movieList: list });
  write('.registry', registry);
  write('.registry.import', registry, true);
  write('.dropped.review', dropped);
  const r = list.map(x => x.rating), c = list.map(x => x.ratingCount);
  console.log(JSON.stringify({
    theme: cfg.theme, total: list.length, candidates, pool: all.length,
    dropped: { coProduction: dropped.coProduction.length, notFilm: dropped.notFilm.length, lowRating: dropped.lowRating.length },
    minRating: Math.min(...r), minVotes: Math.min(...c), below8: r.filter(v => v < 8).length,
    animation: rows.filter(x => /动画/.test(parts(x)[2] || '')).length,
    top5: list.slice(0, 5).map(x => x.title), tail3: list.slice(-3).map(x => `${x.title}${x.rating}`),
  }));
}
(async () => { for (const cfg of CONFIGS) await collect(cfg); })().catch(e => { console.error(e.response ? e.response.status : e.message); process.exitCode = 1; });
