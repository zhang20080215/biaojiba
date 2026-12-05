// 豆瓣高分英剧 / 美剧（优先 TOP200，不足 200 则自动缩至 TOP100）。
// 来源：豆瓣选剧集 m.douban.com/rexxar/api/v2/tv/recommend，综合排序（sort=T），评分 8~10。
// 用 tags=电视剧,<地区> 排除综艺/纪录片/动画，并用第一制片国过滤合拍串榜（如《权力的游戏》归美剧）。
const fs = require('fs');
const path = require('path');
const axios = require('../../cloudfunctions/fetchOscarMovies/node_modules/axios');

const CONFIGS = [
  {
    baseTheme: 'doubanTvUk',
    region: '英国',
    label: '英剧',
    order: 146,
    emoji: '🇬🇧',
    primary: '#3B5B8A',
    soft: '#8BA4C7',
    rgb: '59, 91, 138',
    keywords: ['英国', '英剧', '英国剧集', 'BBC', '迷你剧'],
    aliases: ['英剧', '高分英剧', '英国电视剧'],
  },
  {
    baseTheme: 'doubanTvUs',
    region: '美国',
    label: '美剧',
    order: 147,
    emoji: '🇺🇸',
    primary: '#4776C8',
    soft: '#93B2EB',
    rgb: '71, 118, 200',
    keywords: ['美国', '美剧', '美国剧集', 'HBO', 'Netflix'],
    aliases: ['美剧', '高分美剧', '美国电视剧'],
  },
];

const NOT_DRAMA = /纪录片|真人秀|脱口秀|综艺|演唱会|音乐会|动画/;
const PUBLISHED_AT = '2026-12-05';
const wait = ms => new Promise(r => setTimeout(r, ms));
const parts = x => String(x.card_subtitle || '').split(' / ');
const firstCountry = x => (parts(x)[1] || '').trim().split(/\s+/)[0];

async function pull(cfg) {
  const cache = path.join(__dirname, '.cache');
  fs.mkdirSync(cache, { recursive: true });
  const pool = new Map();
  for (let start = 0; start < 500; start += 50) {
    const file = path.join(cache, `电视剧-${cfg.region}-8,10-${start}.json`);
    let data;
    if (fs.existsSync(file)) {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } else {
      ({ data } = await axios.get('https://m.douban.com/rexxar/api/v2/tv/recommend', {
        params: {
          refresh: 0,
          start,
          count: 50,
          selected_categories: '{}',
          uncollect: false,
          score_range: '8,10',
          tags: `电视剧,${cfg.region}`,
          sort: 'T',
        },
        timeout: 20000,
        headers: {
          Referer: 'https://movie.douban.com/tv/',
          'User-Agent': 'Mozilla/5.0',
          Accept: 'application/json',
        },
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
  const dropped = { coProduction: [], notDrama: [], missingMeta: [], dupTitleYear: [] };
  const rows = [];
  const seen = new Set();
  for (const x of all) {
    if (x.type !== 'tv') {
      dropped.notDrama.push(`${x.title}[type=${x.type}]`);
      continue;
    }
    const rating = Number(x.rating && x.rating.value);
    if (!(rating >= 8 && rating <= 10) || !x.pic || !x.pic.large || !/^\d{4}$/.test(String(x.year))) {
      dropped.missingMeta.push(`${x.title}(${x.year},${rating})`);
      continue;
    }
    if (firstCountry(x) !== cfg.region) {
      dropped.coProduction.push(`${x.title}[${parts(x)[1]}]`);
      continue;
    }
    if (NOT_DRAMA.test(parts(x)[2] || '')) {
      dropped.notDrama.push(`${x.title}[${parts(x)[2]}]`);
      continue;
    }
    // title-year 是 _id 身份，撞了就会覆盖丢一条
    const key = `${x.title}__${x.year}`;
    if (seen.has(key)) {
      dropped.dupTitleYear.push(key);
      continue;
    }
    seen.add(key);
    rows.push(x);
  }
  const size = rows.length >= 200 ? 200 : rows.length >= 100 ? 100 : 0;
  if (!size) throw Error(`${cfg.region} 仅 ${rows.length} 条，不足 100`);
  return { rows: rows.slice(0, size), size, candidates: rows.length, dropped };
}

async function collect(cfg) {
  const all = await pull(cfg);
  const { rows, size, candidates, dropped } = pick(cfg, all);
  const theme = `${cfg.baseTheme}${size}`;
  const title = `豆瓣高分${cfg.label}TOP${size}`;
  const timestamp = new Date().toISOString();
  const list = rows.map((x, i) => {
    const cleanTitle = String(x.title || '').replace(/\s+/g, ' ').trim();
    return {
    rank: i + 1,
    title: cleanTitle,
    originalTitle: cleanTitle,
    year: Number(x.year),
    doubanId: String(x.id),
    rating: Number(x.rating.value),
    ratingCount: Number(x.rating.count) || 0,
    sourceRating: Number(x.rating.value),
    sourceRatingCount: Number(x.rating.count) || 0,
    sourceCoverUrl: x.pic.large,
    sourceUrl: 'https://movie.douban.com/tv/',
    sourceSubjectUrl: `https://movie.douban.com/subject/${x.id}/`,
    sourceUpdatedAt: timestamp,
    sourceRegion: cfg.region,
    sourceType: '电视剧',
    ratingSource: 'douban_recommend',
  };
  });
  const registry = {
    _id: theme,
    theme,
    type: 'movie',
    enabled: true,
    order: cfg.order,
    cardId: theme,
    title,
    description: `豆瓣选剧集：${cfg.region}电视剧、评分8～10，综合排序前${size}部`,
    keywords: cfg.keywords,
    aliases: cfg.aliases,
    tag: '剧集',
    category: 'tv',
    newBadge: true,
    publishedAt: PUBLISHED_AT,
    wishFrom: '',
    placeholderEmoji: cfg.emoji,
    slogan: '标记你看过的高分剧集，生成专属观剧海报',
    brandPrimary: cfg.primary,
    brandSoft: cfg.soft,
    shadowRgb: cfg.rgb,
    showEdition: false,
    firstDirectorOnly: true,
    orderDirection: 'asc',
    ratingLabel: '豆瓣',
  };
  const write = (suffix, obj, compact) =>
    fs.writeFileSync(
      path.join(__dirname, theme + suffix + '.json'),
      JSON.stringify(obj, null, compact ? undefined : 2) + '\n'
    );
  write('', list);
  write('.params', { theme, idStrategy: 'title-year', autoContinue: true, movieList: list });
  write('.registry', registry);
  write('.registry.import', registry, true);
  write('.dropped.review', dropped);

  const ratings = list.map(x => x.rating);
  console.log(
    JSON.stringify({
      theme,
      title,
      total: list.length,
      candidates,
      pool: all.length,
      minRating: Math.min(...ratings),
      maxRating: Math.max(...ratings),
      dropped: {
        coProduction: dropped.coProduction.length,
        notDrama: dropped.notDrama.length,
        missingMeta: dropped.missingMeta.length,
        dupTitleYear: dropped.dupTitleYear.length,
      },
      top5: list.slice(0, 5).map(x => `${x.title}(${x.year},${x.rating})`),
    })
  );
}

(async () => {
  for (const cfg of CONFIGS) await collect(cfg);
})().catch(e => {
  console.error(e.message);
  process.exitCode = 1;
});
