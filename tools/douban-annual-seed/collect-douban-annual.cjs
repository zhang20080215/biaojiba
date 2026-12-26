#!/usr/bin/env node
/**
 * 抓取 2015~2026 历年豆瓣官方年度电影 & 豆瓣官方年度书籍完整分榜：
 *   - 2023~2026：新版 neu 接口 https://{movie|book}.douban.com/j/neu/page/{movie|book}_{year}
 *     （同时解析 kind=1 主榜与 kind=3 地区&类型/副榜嵌套子集合）
 *   - 2015~2022：旧版 ithil_j 接口 https://{movie|book}.douban.com/ithil_j/activity/{movie|book}_annual{year}
 *     （同时解析顶层 widget 与 payload.widgets 嵌套子榜）
 *
 * 产出：
 *   - doubanAnnualMovies.json / doubanAnnualMovies.params.json
 *   - doubanAnnualBooks.json  / doubanAnnualBooks.params.json
 */

const fs = require('node:fs');
const path = require('node:path');

const DIR = __dirname;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const YEARS_NEU = [2026, 2025, 2024, 2023];
const YEARS_LEGACY = [2022, 2021, 2020, 2019, 2018, 2017, 2016, 2015];

async function fetchJson(url, referer) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Referer: referer || 'https://www.douban.com/' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.json();
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let idx = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const i = idx++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

function parseSubtitleYear(sub, fallbackYear) {
  const m = /\b(19\d{2}|20\d{2})\b/.exec(String(sub || ''));
  return m ? Number(m[1]) : fallbackYear;
}

function parseBookAuthor(sub) {
  const parts = String(sub || '').split('/').map(s => s.trim()).filter(Boolean);
  return parts[0] || '';
}

// ── 电影分榜归类（排除剧集/综艺/期待/周年/原声/人物/最受关注/每月热门/错过） ──
const MOVIE_CAT_ORDER = ['华语', '外语', '冷门佳片', '日本', '韩国', '欧洲', '喜剧', '爱情', '科幻动作', '恐怖悬疑', '动画', '纪录片', 'LGBT'];
function classifyMovieSection(rawTitle) {
  const t = String(rawTitle || '').trim();
  if (!t) return '';
  if (/剧集|英美剧|日剧|韩剧|大陆剧|综艺|短剧|期待|周年|离开|演员|导演|原声|每月|错过|最受关注|独立佳作|角色|话题|热搜|致敬|逝者/.test(t)) return '';
  if (/华语电影/.test(t)) return '华语';
  if (/外语电影/.test(t)) return '外语';
  if (/冷门佳片/.test(t)) return '冷门佳片';
  if (/日本电影/.test(t)) return '日本';
  if (/韩国电影/.test(t)) return '韩国';
  if (/欧洲电影/.test(t)) return '欧洲';
  if (/喜剧片/.test(t)) return '喜剧';
  if (/爱情片/.test(t)) return '爱情';
  if (/科幻|动作/.test(t)) return '科幻动作';
  if (/恐怖|惊悚|悬疑/.test(t)) return '恐怖悬疑';
  if (/动画片/.test(t)) return '动画';
  if (/纪录片/.test(t)) return '纪录片';
  if (/LGBT/i.test(t)) return 'LGBT';
  return '';
}

// ── 图书分榜归类（排除周年/致敬/逝者/每月热门/最受关注/再版/作者） ──
const BOOK_CAT_ORDER = ['年度图书', '中国文学', '外国文学', '历史文化', '社会纪实', '科学新知', '科幻奇幻', '推理悬疑', '绘本漫画', '艺术设计', '影视戏剧', '商业经管', '诗歌', '传记人物'];
function classifyBookSection(rawTitle) {
  const t = String(rawTitle || '').trim();
  if (!t) return '';
  if (/周年|致敬|逝者|离开|热门图书|最受关注|再版|作家|作者|书店|编辑|出版|温暖|治愈/.test(t)) return '';
  if (/中国文学/.test(t)) return '中国文学';
  if (/外国文学/.test(t)) return '外国文学';
  if (/历史/.test(t)) return '历史文化';
  if (/社[会科].*纪实|纪实/.test(t)) return '社会纪实';
  if (/科学.*新知/.test(t)) return '科学新知';
  if (/科幻.*奇幻/.test(t)) return '科幻奇幻';
  if (/推理.*悬疑|悬疑.*推理/.test(t)) return '推理悬疑';
  if (/绘本.*漫画|漫画/.test(t)) return '绘本漫画';
  if (/艺术.*设计/.test(t)) return '艺术设计';
  if (/影视.*戏剧/.test(t)) return '影视戏剧';
  if (/商业.*经管/.test(t)) return '商业经管';
  if (/诗歌/.test(t)) return '诗歌';
  if (/传记/.test(t)) return '传记人物';
  if (/年度(高分)?图书|高分图书/.test(t)) return '年度图书';
  return '';
}

function collectNeuSections(widgets, classifyFn) {
  const sections = [];
  for (const w of (widgets || [])) {
    if (Array.isArray(w.source_data)) {
      for (const sd of w.source_data) {
        const sc = sd && sd.subject_collection;
        const items = sd && sd.subject_collection_items;
        const title = (sc && sc.title) || '';
        const cat = classifyFn(title);
        if (cat && Array.isArray(items) && items.length) sections.push({ cat, items });
      }
    } else if (w.source_data && Array.isArray(w.source_data.subject_collection_items)) {
      const sc = w.source_data.subject_collection;
      const title = (sc && sc.title) || w.title || '';
      const cat = classifyFn(title);
      if (cat && w.source_data.subject_collection_items.length) {
        sections.push({ cat, items: w.source_data.subject_collection_items });
      }
    }
  }
  return sections;
}

async function collectMoviesNeu(year) {
  const j = await fetchJson(`https://movie.douban.com/j/neu/page/movie_${year}`, `https://movie.douban.com/annual/${year}/`);
  const sections = collectNeuSections(j.widgets, classifyMovieSection);
  const out = [];
  for (const { cat, items } of sections) {
    items.forEach(it => out.push({
      year: parseSubtitleYear(it.card_subtitle, year),
      annualYear: year,
      edition: `${year} ${cat}`,
      category: cat,
      title: it.title,
      originalTitle: it.title,
      doubanId: String(it.id),
    }));
  }
  return out;
}

async function collectLegacyRawWidgets(kind, year) {
  const base = `https://${kind}.douban.com/ithil_j/activity/${kind}_annual${year}`;
  const ref = `https://${kind}.douban.com/annual/${year}/`;
  const meta = await fetchJson(base, ref);
  const total = (meta.res && meta.res.widget_infos || []).length;
  const indices = Array.from({ length: total }, (_, i) => i + 1);
  const fetched = await mapLimit(indices, 6, async idx => {
    try { return await fetchJson(`${base}/widget/${idx}`, ref); }
    catch { return null; }
  });
  const flat = [];
  for (const w of fetched) {
    const res = w && w.res;
    if (!res) continue;
    if (Array.isArray(res.subjects) && res.subjects.length) {
      flat.push({ title: (res.payload && res.payload.title) || '', subjects: res.subjects });
    }
    if (res.payload && Array.isArray(res.payload.widgets)) {
      for (const sw of res.payload.widgets) {
        if (Array.isArray(sw.subjects) && sw.subjects.length) {
          flat.push({ title: (sw.payload && sw.payload.title) || sw.title || '', subjects: sw.subjects });
        }
      }
    }
  }
  return flat;
}

async function collectMoviesLegacy(year) {
  const flat = await collectLegacyRawWidgets('movie', year);
  const out = [];
  for (const { title, subjects } of flat) {
    const cat = classifyMovieSection(title);
    if (!cat) continue;
    subjects.forEach(s => out.push({
      year: Number(s.year) || year,
      annualYear: year,
      edition: `${year} ${cat}`,
      category: cat,
      title: s.title,
      originalTitle: s.title,
      doubanId: String(s.id),
    }));
  }
  return out;
}

async function collectBooksNeu(year) {
  const j = await fetchJson(`https://book.douban.com/j/neu/page/book_${year}`, `https://book.douban.com/annual/${year}/`);
  const sections = collectNeuSections(j.widgets, classifyBookSection);
  const out = [];
  for (const { cat, items } of sections) {
    items.forEach(it => out.push({
      year,
      annualYear: year,
      edition: `${year} ${cat}`,
      category: cat,
      title: it.title,
      author: parseBookAuthor(it.card_subtitle),
      doubanId: String(it.id),
    }));
  }
  return out;
}

async function collectBooksLegacy(year) {
  const flat = await collectLegacyRawWidgets('book', year);
  const out = [];
  for (const { title, subjects } of flat) {
    const cat = classifyBookSection(title);
    if (!cat) continue;
    subjects.forEach(s => out.push({
      year,
      annualYear: year,
      edition: `${year} ${cat}`,
      category: cat,
      title: s.title,
      author: Array.isArray(s.author) ? s.author.join(' / ') : (s.author || ''),
      doubanId: String(s.id),
    }));
  }
  return out;
}

function finalizeList(raw, catOrder) {
  const orderMap = new Map(catOrder.map((c, i) => [c, i]));
  // 按年份倒序、分榜优先级升序稳定排序，再按 doubanId 去重（保留首次出现的最高优先级分榜）
  const sorted = raw.slice().sort((a, b) => {
    if (b.annualYear !== a.annualYear) return b.annualYear - a.annualYear;
    const oa = orderMap.has(a.category) ? orderMap.get(a.category) : 999;
    const ob = orderMap.has(b.category) ? orderMap.get(b.category) : 999;
    return oa - ob;
  });
  const seen = new Set();
  const out = [];
  for (const it of sorted) {
    if (!it.doubanId || seen.has(it.doubanId)) continue;
    seen.add(it.doubanId);
    const { category, ...rest } = it;
    out.push({ rank: out.length + 1, ...rest });
  }
  return out;
}

function summarize(label, list) {
  const byYear = {};
  const byCat = {};
  for (const it of list) {
    byYear[it.annualYear] = (byYear[it.annualYear] || 0) + 1;
    const cat = String(it.edition || '').replace(/^\d{4}\s*/, '');
    byCat[cat] = (byCat[cat] || 0) + 1;
  }
  console.log(`\n=== ${label} 总计: ${list.length} ===`);
  console.log('按年份:', byYear);
  console.log('按类型:', byCat);
}

async function main() {
  const allMovies = [];
  const allBooks = [];
  const years = [...YEARS_NEU, ...YEARS_LEGACY];

  for (const y of years) {
    const isNeu = YEARS_NEU.includes(y);
    try {
      const ms = isNeu ? await collectMoviesNeu(y) : await collectMoviesLegacy(y);
      allMovies.push(...ms);
      const bs = isNeu ? await collectBooksNeu(y) : await collectBooksLegacy(y);
      allBooks.push(...bs);
      console.log(`[${y}] movies=${ms.length}, books=${bs.length}`);
    } catch (e) {
      console.warn(`[${y}] 失败:`, e.message);
    }
  }

  const movies = finalizeList(allMovies, MOVIE_CAT_ORDER);
  const books = finalizeList(allBooks, BOOK_CAT_ORDER);

  summarize('豆瓣年度电影', movies);
  summarize('豆瓣年度书籍', books);

  fs.writeFileSync(path.join(DIR, 'doubanAnnualMovies.json'), JSON.stringify(movies, null, 2));
  fs.writeFileSync(path.join(DIR, 'doubanAnnualMovies.params.json'), JSON.stringify({
    theme: 'doubanAnnualMovies',
    idStrategy: 'rank',
    forceRefresh: false,
    skipValidation: true,
    movies,
  }, null, 2));

  fs.writeFileSync(path.join(DIR, 'doubanAnnualBooks.json'), JSON.stringify(books, null, 2));
  fs.writeFileSync(path.join(DIR, 'doubanAnnualBooks.params.json'), JSON.stringify({
    theme: 'doubanAnnualBooks',
    idStrategy: 'rank',
    forceRefresh: false,
    skipValidation: true,
    books,
  }, null, 2));
  console.log('\n已写入本地 JSON！');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
