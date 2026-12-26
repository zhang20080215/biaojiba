#!/usr/bin/env node
/**
 * 抓取 2015~2026 历年豆瓣官方年度电影 & 豆瓣官方年度书籍榜单：
 *   - 2023~2026：新版 neu 接口 https://{movie|book}.douban.com/j/neu/page/{movie|book}_{year}
 *   - 2015~2022：旧版 ithil_j 接口 https://{movie|book}.douban.com/ithil_j/activity/{movie|book}_annual{year}
 *
 * 产出：
 *   - doubanAnnualMovies.json / doubanAnnualMovies.params.json（每年华语 TOP10 + 外语 TOP10，按 2026→2015 排列）
 *   - doubanAnnualBooks.json  / doubanAnnualBooks.params.json （每年年度图书/高分图书 TOP10，按 2026→2015 排列）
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

function parseSubtitleYear(sub, fallbackYear) {
  const m = /\b(19\d{2}|20\d{2})\b/.exec(String(sub || ''));
  return m ? Number(m[1]) : fallbackYear;
}

function parseBookAuthor(sub) {
  const parts = String(sub || '').split('/').map(s => s.trim()).filter(Boolean);
  return parts[0] || '';
}

function isCnMovieSection(title) {
  return /华语电影/.test(title) && !/最受关注|冷门|院线/.test(title);
}

function isForeignMovieSection(title) {
  return /外语电影/.test(title) && !/最受关注|冷门|院线/.test(title);
}

function isAnnualBookSection(title) {
  return /年度(高分)?图书|高分图书|最受关注图书/.test(title) && !/虚构|非虚构|小说|文学|历史|社科|科幻|推理|漫画|绘本/.test(title);
}

async function collectMoviesNeu(year) {
  const j = await fetchJson(`https://movie.douban.com/j/neu/page/movie_${year}`, `https://movie.douban.com/annual/${year}/`);
  const cn = [];
  const foreign = [];
  for (const w of (j.widgets || [])) {
    const sc = w.source_data && w.source_data.subject_collection;
    const items = w.source_data && w.source_data.subject_collection_items;
    const title = (sc && sc.title) || w.title || '';
    if (!Array.isArray(items) || !items.length) continue;
    if (!cn.length && isCnMovieSection(title)) {
      items.forEach(it => cn.push({
        year: parseSubtitleYear(it.card_subtitle, year),
        annualYear: year,
        edition: `${year} 华语`,
        title: it.title,
        originalTitle: it.title,
        doubanId: String(it.id),
      }));
    } else if (!foreign.length && isForeignMovieSection(title)) {
      items.forEach(it => foreign.push({
        year: parseSubtitleYear(it.card_subtitle, year),
        annualYear: year,
        edition: `${year} 外语`,
        title: it.title,
        originalTitle: it.title,
        doubanId: String(it.id),
      }));
    }
  }
  return [...cn, ...foreign];
}

async function collectMoviesLegacy(year) {
  const base = `https://movie.douban.com/ithil_j/activity/movie_annual${year}`;
  const ref = `https://movie.douban.com/annual/${year}/`;
  const cn = [];
  const foreign = [];
  for (let idx = 1; idx <= 15; idx++) {
    if (cn.length && foreign.length) break;
    let w;
    try {
      w = await fetchJson(`${base}/widget/${idx}`, ref);
    } catch (e) { continue; }
    const title = (w.res && w.res.payload && w.res.payload.title) || '';
    const subjects = (w.res && w.res.subjects) || [];
    if (!subjects.length) continue;
    if (!cn.length && isCnMovieSection(title)) {
      subjects.forEach(s => cn.push({
        year: Number(s.year) || year,
        annualYear: year,
        edition: `${year} 华语`,
        title: s.title,
        originalTitle: s.title,
        doubanId: String(s.id),
      }));
    } else if (!foreign.length && isForeignMovieSection(title)) {
      subjects.forEach(s => foreign.push({
        year: Number(s.year) || year,
        annualYear: year,
        edition: `${year} 外语`,
        title: s.title,
        originalTitle: s.title,
        doubanId: String(s.id),
      }));
    }
  }
  return [...cn, ...foreign];
}

async function collectBooksNeu(year) {
  const j = await fetchJson(`https://book.douban.com/j/neu/page/book_${year}`, `https://book.douban.com/annual/${year}/`);
  for (const w of (j.widgets || [])) {
    const sc = w.source_data && w.source_data.subject_collection;
    const items = w.source_data && w.source_data.subject_collection_items;
    const title = (sc && sc.title) || w.title || '';
    if (!Array.isArray(items) || !items.length) continue;
    if (isAnnualBookSection(title)) {
      return items.map(it => ({
        year,
        annualYear: year,
        edition: `${year} 年度图书`,
        title: it.title,
        author: parseBookAuthor(it.card_subtitle),
        doubanId: String(it.id),
      }));
    }
  }
  return [];
}

async function collectBooksLegacy(year) {
  const base = `https://book.douban.com/ithil_j/activity/book_annual${year}`;
  const ref = `https://book.douban.com/annual/${year}/`;
  for (let idx = 1; idx <= 12; idx++) {
    let w;
    try {
      w = await fetchJson(`${base}/widget/${idx}`, ref);
    } catch (e) { continue; }
    const title = (w.res && w.res.payload && w.res.payload.title) || '';
    const subjects = (w.res && w.res.subjects) || [];
    if (!subjects.length) continue;
    if (isAnnualBookSection(title)) {
      return subjects.map(s => ({
        year,
        annualYear: year,
        edition: `${year} 年度图书`,
        title: s.title,
        author: Array.isArray(s.author) ? s.author.join(' / ') : (s.author || ''),
        doubanId: String(s.id),
      }));
    }
  }
  return [];
}

function dedupeAndRank(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item.doubanId || seen.has(item.doubanId)) continue;
    seen.add(item.doubanId);
    out.push({ rank: out.length + 1, ...item });
  }
  return out;
}

async function main() {
  const rawMovies = [];
  console.log('=== 抓取历年豆瓣年度电影 (2026→2015) ===');
  for (const y of YEARS_NEU) {
    const list = await collectMoviesNeu(y);
    console.log(`  movie ${y} (neu): ${list.length} 部`);
    rawMovies.push(...list);
  }
  for (const y of YEARS_LEGACY) {
    const list = await collectMoviesLegacy(y);
    console.log(`  movie ${y} (legacy): ${list.length} 部`);
    rawMovies.push(...list);
  }
  const movies = dedupeAndRank(rawMovies);
  console.log(`电影去重后合计: ${movies.length} 部`);

  const rawBooks = [];
  console.log('\n=== 抓取历年豆瓣年度书籍 (2026→2015) ===');
  for (const y of YEARS_NEU) {
    const list = await collectBooksNeu(y);
    console.log(`  book ${y} (neu): ${list.length} 本`);
    rawBooks.push(...list);
  }
  for (const y of YEARS_LEGACY) {
    const list = await collectBooksLegacy(y);
    console.log(`  book ${y} (legacy): ${list.length} 本`);
    rawBooks.push(...list);
  }
  const books = dedupeAndRank(rawBooks);
  console.log(`书籍去重后合计: ${books.length} 本`);

  fs.writeFileSync(path.join(DIR, 'doubanAnnualMovies.json'), JSON.stringify(movies, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(DIR, 'doubanAnnualMovies.params.json'), JSON.stringify({
    theme: 'doubanAnnualMovies',
    idStrategy: 'rank',
    forceRefresh: false,
    startFrom: 0,
    autoContinue: true,
    movieList: movies,
  }, null, 2) + '\n', 'utf8');

  fs.writeFileSync(path.join(DIR, 'doubanAnnualBooks.json'), JSON.stringify(books, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(DIR, 'doubanAnnualBooks.params.json'), JSON.stringify({
    theme: 'doubanAnnualBooks',
    idStrategy: 'rank',
    forceRefresh: false,
    startFrom: 0,
    autoContinue: true,
    bookList: books,
  }, null, 2) + '\n', 'utf8');
  console.log('\n已写入 tools/douban-annual-seed/ 全部 JSON 与 params 文件。');
}

main().catch(err => {
  console.error('抓取失败:', err);
  process.exit(1);
});
