#!/usr/bin/env node
/**
 * 2026-12 许愿表精选 6 榜单采集脚本（全部走 theme_registry 免发版上线）：
 *   1. doubanMovieCn250     — 豆瓣中国电影TOP250（德*康 许愿6次）
 *   2. doubanMovieUs250     — 豆瓣美国电影TOP250（德*康 许愿5次）
 *   3. doubanCrime250       — 豆瓣高分犯罪电影TOP250（德*康）
 *   4. doubanBookMystery200 — 豆瓣推理悬疑图书TOP200（心*水 许愿4次）
 *   5. miyazaki             — 宫崎骏动画电影全集（c*s）
 *   6. marvelMcu            — 漫威电影宇宙片单（缚*r）
 */
const fs = require('node:fs');
const path = require('node:path');
const axios = require('../../cloudfunctions/fetchOscarMovies/node_modules/axios');

const CACHE_DIR = path.join(__dirname, '.cache');
fs.mkdirSync(CACHE_DIR, { recursive: true });

const wait = ms => new Promise(r => setTimeout(r, ms));
const NOT_FILM = /真人秀|演唱会|音乐会|脱口秀|舞台剧|纪录片/;
const parts = x => String(x.card_subtitle || '').split(' / ');
const firstCountry = x => (parts(x)[1] || '').trim().split(/\s+/)[0];

async function pullRecommend(kind, tags, scoreRange, maxItems = 500) {
  const pool = new Map();
  const safeKey = `${kind}-${tags}-${scoreRange}`.replace(/[^\w\u4e00-\u9fa5,-]+/g, '_');
  const url = kind === 'book'
    ? 'https://m.douban.com/rexxar/api/v2/book/recommend'
    : 'https://m.douban.com/rexxar/api/v2/movie/recommend';
  const referer = kind === 'book' ? 'https://book.douban.com/explore' : 'https://movie.douban.com/explore';

  for (let start = 0; start < maxItems; start += 50) {
    const file = path.join(CACHE_DIR, `${safeKey}-${start}.json`);
    let data;
    if (fs.existsSync(file)) {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } else {
      ({ data } = await axios.get(url, {
        params: {
          refresh: 0,
          start,
          count: 50,
          selected_categories: '{}',
          uncollect: false,
          score_range: scoreRange,
          tags,
          sort: 'T',
        },
        timeout: 20000,
        headers: { Referer: referer, 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      }));
      if (!Array.isArray(data.items)) throw new Error(`Missing items for ${tags}`);
      fs.writeFileSync(file, JSON.stringify(data));
      await wait(300);
    }
    if (!data.items.length) break;
    for (const x of data.items) {
      if (x.card === 'chart' || !/^\d+$/.test(String(x.id))) continue;
      if (!pool.has(String(x.id))) pool.set(String(x.id), x);
    }
  }
  return [...pool.values()];
}

function pickMovies(all, { size, minRating, allowedCountries, allowDoc = false }) {
  const rows = [];
  const seenKey = new Set();
  const notFilmRe = allowDoc ? /真人秀|演唱会|音乐会|脱口秀|舞台剧/ : NOT_FILM;
  for (const x of all) {
    if (x.type !== 'movie') continue;
    if (!x.pic || !x.pic.large || !/^\d{4}$/.test(String(x.year))) continue;
    if (allowedCountries && !allowedCountries.includes(firstCountry(x))) continue;
    if (notFilmRe.test(parts(x)[2] || '')) continue;
    const rating = Number(x.rating && x.rating.value) || 0;
    if (rating < minRating) continue;
    const key = `${x.title}__${x.year}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    rows.push(x);
    if (rows.length >= size) break;
  }
  return rows.map((x, i) => ({
    rank: i + 1,
    title: x.title,
    originalTitle: x.title,
    year: Number(x.year),
    doubanId: String(x.id),
    rating: Number(x.rating.value),
    ratingCount: Number(x.rating.count) || 0,
    sourceRating: Number(x.rating.value),
    sourceRatingCount: Number(x.rating.count) || 0,
    sourceCoverUrl: x.pic.large,
  }));
}

function pickBooks(all, { size, minRating }) {
  const rows = [];
  const seenTitle = new Set();
  for (const x of all) {
    if (x.type !== 'book') continue;
    if (!x.pic || !x.pic.large) continue;
    const rating = Number(x.rating && x.rating.value) || 0;
    if (rating < minRating) continue;
    const key = String(x.title || '').trim();
    if (!key || seenTitle.has(key)) continue;
    seenTitle.add(key);
    const subParts = String(x.card_subtitle || '').split(' / ');
    const author = (subParts[0] || '').trim();
    const yearMatch = String(x.card_subtitle || '').match(/(19|20)\d{2}/);
    rows.push({
      rank: rows.length + 1,
      title: key,
      originalTitle: key,
      author,
      year: yearMatch ? Number(yearMatch[0]) : undefined,
      doubanId: String(x.id),
      rating,
      ratingCount: Number(x.rating.count) || 0,
      sourceCoverUrl: x.pic.large,
    });
    if (rows.length >= size) break;
  }
  return rows;
}

// 宫崎骏执导动画长片全集（12部，按上映时间倒序或经典顺序——这里按上映时间由新到旧，与年度/奖项一致）
const MIYAZAKI_LIST = [
  { year: 2023, title: '你想活出怎样的人生', doubanId: '27180759' },
  { year: 2013, title: '起风了', doubanId: '6791750' },
  { year: 2008, title: '悬崖上的金鱼姬', doubanId: '1959877' },
  { year: 2004, title: '哈尔的移动城堡', doubanId: '1308807' },
  { year: 2001, title: '千与千寻', doubanId: '1291561' },
  { year: 1997, title: '幽灵公主', doubanId: '1297359' },
  { year: 1992, title: '红猪', doubanId: '1291838' },
  { year: 1989, title: '魔女宅急便', doubanId: '1307811' },
  { year: 1988, title: '龙猫', doubanId: '1291560' },
  { year: 1986, title: '天空之城', doubanId: '1291583' },
  { year: 1984, title: '风之谷', doubanId: '1291585' },
  { year: 1979, title: '鲁邦三世：卡里奥斯特罗城', doubanId: '1297478' },
].map((x, i) => ({ rank: i + 1, ...x, originalTitle: x.title }));

// 漫威电影宇宙 MCU 院线电影全集（按上映时间正序，方便影迷按时间线一部部刷）
const MARVEL_MCU_LIST = [
  // Phase 1
  { year: 2008, edition: '第一阶段', title: '钢铁侠', doubanId: '1432146' },
  { year: 2008, edition: '第一阶段', title: '无敌浩克', doubanId: '1866475' },
  { year: 2010, edition: '第一阶段', title: '钢铁侠2', doubanId: '3066739' },
  { year: 2011, edition: '第一阶段', title: '雷神', doubanId: '1866471' },
  { year: 2011, edition: '第一阶段', title: '美国队长', doubanId: '2138838' },
  { year: 2012, edition: '第一阶段', title: '复仇者联盟', doubanId: '1866479' },
  // Phase 2
  { year: 2013, edition: '第二阶段', title: '钢铁侠3', doubanId: '3231742' },
  { year: 2013, edition: '第二阶段', title: '雷神2：黑暗世界', doubanId: '6560058' },
  { year: 2014, edition: '第二阶段', title: '美国队长2', doubanId: '6390823' },
  { year: 2014, edition: '第二阶段', title: '银河护卫队', doubanId: '7065154' },
  { year: 2015, edition: '第二阶段', title: '复仇者联盟2：奥创纪元', doubanId: '10741834' },
  { year: 2015, edition: '第二阶段', title: '蚁人', doubanId: '1866473' },
  // Phase 3
  { year: 2016, edition: '第三阶段', title: '美国队长3', doubanId: '25820460' },
  { year: 2016, edition: '第三阶段', title: '奇异博士', doubanId: '3025375' },
  { year: 2017, edition: '第三阶段', title: '银河护卫队2', doubanId: '25937854' },
  { year: 2017, edition: '第三阶段', title: '蜘蛛侠：英雄归来', doubanId: '24753477' },
  { year: 2017, edition: '第三阶段', title: '雷神3：诸神黄昏', doubanId: '25821634' },
  { year: 2018, edition: '第三阶段', title: '黑豹', doubanId: '6390825' },
  { year: 2018, edition: '第三阶段', title: '复仇者联盟3：无限战争', doubanId: '24773958' },
  { year: 2018, edition: '第三阶段', title: '蚁人2：黄蜂女现身', doubanId: '26636712' },
  { year: 2019, edition: '第三阶段', title: '惊奇队长', doubanId: '26213252' },
  { year: 2019, edition: '第三阶段', title: '复仇者联盟4：终局之战', doubanId: '26100958' },
  { year: 2019, edition: '第三阶段', title: '蜘蛛侠：英雄远征', doubanId: '26931786' },
  // Phase 4
  { year: 2021, edition: '第四阶段', title: '黑寡妇', doubanId: '25828589' },
  { year: 2021, edition: '第四阶段', title: '蜘蛛侠：英雄无归', doubanId: '26933210' },
  { year: 2022, edition: '第四阶段', title: '奇异博士2：疯狂多元宇宙', doubanId: '30304994' },
  { year: 2022, edition: '第四阶段', title: '雷神4：爱与雷霆', doubanId: '34477861' },
  { year: 2022, edition: '第四阶段', title: '黑豹2', doubanId: '30165311' },
  // Phase 5
  { year: 2023, edition: '第五阶段', title: '蚁人与黄蜂女：量子狂潮', doubanId: '34610636' },
  { year: 2023, edition: '第五阶段', title: '银河护卫队3', doubanId: '26258779' },
  { year: 2023, edition: '第五阶段', title: '惊奇队长2', doubanId: '34867851' },
  { year: 2024, edition: '第五阶段', title: '死侍与金刚狼', doubanId: '30203557' },
  { year: 2025, edition: '第五阶段', title: '美国队长4', doubanId: '35441577' },
  { year: 2025, edition: '第五阶段', title: '雷霆特攻队*', doubanId: '35927475' },
  // Phase 6
  { year: 2025, edition: '第六阶段', title: '神奇4侠：初露锋芒', doubanId: '34785754' },
].map((x, i) => ({ rank: i + 1, ...x, originalTitle: x.title }));

async function main() {
  const cnAll = await pullRecommend('movie', '电影,华语', '7,10', 500);
  const cnList = pickMovies(cnAll, {
    size: 250,
    minRating: 7.5,
    allowedCountries: ['中国大陆', '中国香港', '中国台湾'],
  });
  console.log(`[doubanMovieCn250] ${cnList.length}/250 top3=${cnList.slice(0, 3).map(x => x.title).join(',')}`);

  const usAll = await pullRecommend('movie', '电影,美国', '8,10', 500);
  const usList = pickMovies(usAll, {
    size: 250,
    minRating: 8.0,
    allowedCountries: ['美国'],
  });
  console.log(`[doubanMovieUs250] ${usList.length}/250 top3=${usList.slice(0, 3).map(x => x.title).join(',')}`);

  const crimeAll = await pullRecommend('movie', '电影,犯罪', '7,10', 500);
  const crimeList = pickMovies(crimeAll, {
    size: 250,
    minRating: 7.5,
  });
  console.log(`[doubanCrime250] ${crimeList.length}/250 top3=${crimeList.slice(0, 3).map(x => x.title).join(',')}`);

  const mysteryBookAll = await pullRecommend('book', '推理', '7,10', 500);
  const mysteryBookList = pickBooks(mysteryBookAll, { size: 200, minRating: 7.5 });
  console.log(`[doubanBookMystery200] ${mysteryBookList.length}/200 top3=${mysteryBookList.slice(0, 3).map(x => x.title).join(',')}`);

  console.log(`[miyazaki] ${MIYAZAKI_LIST.length}`);
  console.log(`[marvelMcu] ${MARVEL_MCU_LIST.length}`);

  const save = (name, data) => fs.writeFileSync(path.join(__dirname, name), JSON.stringify(data, null, 2) + '\n');
  save('doubanMovieCn250.json', cnList);
  save('doubanMovieUs250.json', usList);
  save('doubanCrime250.json', crimeList);
  save('doubanBookMystery200.json', mysteryBookList);
  save('miyazaki.json', MIYAZAKI_LIST);
  save('marvelMcu.json', MARVEL_MCU_LIST);

  const registryDocs = [
    {
      _id: 'doubanMovieCn250',
      theme: 'doubanMovieCn250',
      type: 'movie',
      enabled: true,
      order: 155,
      cardId: 'doubanMovieCn250',
      title: '豆瓣中国电影TOP250',
      description: '豆瓣选电影：华语（大陆/香港/台湾）高分电影综合排序前250部',
      keywords: ['中国', '中国电影', '华语', '华语电影', '港片', '国产电影'],
      aliases: ['豆瓣中国', '中国电影', '华语电影TOP250'],
      tag: '电影',
      category: 'movie',
      newBadge: true,
      wishFrom: '德*康',
      publishedAt: '2026-12-26',
      placeholderEmoji: '🏮',
      slogan: '标记你看过的华语经典，生成专属观影海报',
      brandPrimary: '#A93226',
      brandSoft: '#D98880',
      shadowRgb: '169, 50, 38',
      showEdition: false,
      firstDirectorOnly: true,
      orderDirection: 'asc',
      ratingLabel: '豆瓣',
    },
    {
      _id: 'doubanMovieUs250',
      theme: 'doubanMovieUs250',
      type: 'movie',
      enabled: true,
      order: 156,
      cardId: 'doubanMovieUs250',
      title: '豆瓣美国电影TOP250',
      description: '豆瓣选电影：美国高分电影、评分8.0以上，综合排序前250部',
      keywords: ['美国', '美国电影', '好莱坞', '美影'],
      aliases: ['豆瓣美国', '美国电影', '好莱坞电影TOP250'],
      tag: '电影',
      category: 'movie',
      newBadge: true,
      wishFrom: '德*康',
      publishedAt: '2026-12-26',
      placeholderEmoji: '🗽',
      slogan: '标记你看过的美国高分佳片，生成专属观影海报',
      brandPrimary: '#24527A',
      brandSoft: '#6C9AC4',
      shadowRgb: '36, 82, 122',
      showEdition: false,
      firstDirectorOnly: true,
      orderDirection: 'asc',
      ratingLabel: '豆瓣',
    },
    {
      _id: 'doubanCrime250',
      theme: 'doubanCrime250',
      type: 'movie',
      enabled: true,
      order: 157,
      cardId: 'doubanCrime250',
      title: '豆瓣高分犯罪电影TOP250',
      description: '豆瓣选电影：高分犯罪片综合排序前250部',
      keywords: ['犯罪', '犯罪电影', '黑帮', '警匪', '悬疑'],
      aliases: ['犯罪片', '犯罪电影排行榜'],
      tag: '电影',
      category: 'movie',
      newBadge: true,
      wishFrom: '德*康',
      publishedAt: '2026-12-26',
      placeholderEmoji: '🕵️',
      slogan: '标记你看过的硬核犯罪佳片，生成专属观影海报',
      brandPrimary: '#2C3E50',
      brandSoft: '#607D8B',
      shadowRgb: '44, 62, 80',
      showEdition: false,
      firstDirectorOnly: true,
      orderDirection: 'asc',
      ratingLabel: '豆瓣',
    },
    {
      _id: 'doubanBookMystery200',
      theme: 'doubanBookMystery200',
      type: 'book',
      enabled: true,
      order: 158,
      cardId: 'doubanBookMystery200',
      title: '豆瓣推理悬疑图书TOP200',
      description: '豆瓣读书高分推理悬疑作品综合排序前200本',
      keywords: ['推理', '悬疑', '侦探', '推理小说', '悬疑小说', '本格推理'],
      aliases: ['推理top200', '推理悬疑top200', '豆瓣推理作品top200'],
      tag: '读书',
      category: 'reading',
      newBadge: true,
      wishFrom: '心*水',
      publishedAt: '2026-12-26',
      placeholderEmoji: '🔍',
      slogan: '标记你读过的烧脑推理佳作，生成专属书单海报',
      brandPrimary: '#4A3B5C',
      brandSoft: '#8675A9',
      shadowRgb: '74, 59, 92',
      showEdition: false,
      showYear: true,
      orderDirection: 'asc',
      source: 'doubanBookMystery200',
      simplifyTitle: true,
    },
    {
      _id: 'miyazaki',
      theme: 'miyazaki',
      type: 'movie',
      enabled: true,
      order: 159,
      cardId: 'miyazaki',
      title: '宫崎骏动画电影全集',
      description: '宫崎骏执导的12部经典动画长片全收录',
      keywords: ['宫崎骏', '吉卜力', '动画', '日漫', '千与千寻', '龙猫'],
      aliases: ['宫崎骏电影榜', '宫崎骏作品集', '吉卜力'],
      tag: '动漫',
      category: 'anime',
      newBadge: true,
      wishFrom: 'c*s',
      publishedAt: '2026-12-26',
      placeholderEmoji: '🌿',
      slogan: '重温宫崎骏的奇幻世界，生成专属动画海报',
      brandPrimary: '#2E7D5B',
      brandSoft: '#6BB392',
      shadowRgb: '46, 125, 91',
      showEdition: false,
      firstDirectorOnly: true,
      orderDirection: 'asc',
      ratingLabel: '豆瓣',
      extraChips: ['year'],
    },
    {
      _id: 'marvelMcu',
      theme: 'marvelMcu',
      type: 'movie',
      enabled: true,
      order: 160,
      cardId: 'marvelMcu',
      title: '漫威电影宇宙片单',
      description: '漫威电影宇宙（MCU）第一至第六阶段院线电影按时间线全收录',
      keywords: ['漫威', 'MCU', '复仇者联盟', '超级英雄', '钢铁侠', '蜘蛛侠'],
      aliases: ['漫威片单', '漫威宇宙', '复联'],
      tag: '电影',
      category: 'movie',
      newBadge: true,
      wishFrom: '缚*r',
      publishedAt: '2026-12-26',
      placeholderEmoji: '🛡️',
      slogan: '按时间线标记你的漫威宇宙之旅，生成专属海报',
      brandPrimary: '#B71C1C',
      brandSoft: '#E57373',
      shadowRgb: '183, 28, 28',
      showEdition: true,
      editionField: 'edition',
      firstDirectorOnly: true,
      orderDirection: 'asc',
      ratingLabel: '豆瓣',
      extraChips: ['year'],
    },
  ];
  save('wishBatch.registry.json', registryDocs);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
