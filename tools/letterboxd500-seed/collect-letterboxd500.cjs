#!/usr/bin/env node
/**
 * 抓取最新 Letterboxd Official Top 500 榜单（5 页 × 100 部）：
 *   https://embed.letterboxd.com/official/list/letterboxds-top-500-films/page/1..5/
 *
 * 特性：
 *   - 自动继承已有 letterboxd500.json / fix2 / fix4 中手工校验过的 doubanId（按 originalTitle__year 匹配）
 *   - 输出与上一版快照的完整 Diff（新进榜 / 离榜 / 排名变动数）
 *   - 默认 dry-run；传入 --write 时更新 letterboxd500.json、letterboxd500.params.json 与 letterboxd500.diff.json
 */

const fs = require('node:fs');
const path = require('node:path');

const DIR = __dirname;
const BASE_URL = 'https://embed.letterboxd.com/official/list/letterboxds-top-500-films/';

function decodeEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

function parseFilmNameAndYear(raw) {
  const text = decodeEntities(raw).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  const m = /^(.+?)\s*\((\d{4})\)$/.exec(text);
  if (m) return { title: m[1].trim(), year: Number(m[2]) };
  return { title: text, year: 0 };
}

function parsePage(html) {
  const items = [];
  // 优先匹配 data-item-full-display-name 或 data-item-name（Letterboxd 2025/2026 embed 结构）
  const reFull = /data-item-full-display-name="([^"]+)"/g;
  let m;
  while ((m = reFull.exec(html)) !== null) {
    items.push(parseFilmNameAndYear(m[1]));
  }
  if (items.length > 0) return items;

  const reName = /data-item-name="([^"]+)"/g;
  while ((m = reName.exec(html)) !== null) {
    items.push(parseFilmNameAndYear(m[1]));
  }
  return items;
}

function loadKnownDoubanIds() {
  const map = new Map();
  const files = ['letterboxd500.json', 'letterboxd500.fix2.params.json', 'letterboxd500.fix4.params.json'];
  for (const name of files) {
    const p = path.join(DIR, name);
    if (!fs.existsSync(p)) continue;
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    const list = Array.isArray(raw) ? raw : (raw.movieList || []);
    for (const item of list) {
      if (item && item.doubanId && item.originalTitle && item.year) {
        map.set(`${item.originalTitle}__${item.year}`, String(item.doubanId));
      }
    }
  }
  return map;
}

async function fetchPage(pageNum) {
  const url = pageNum === 1 ? BASE_URL : `${BASE_URL}page/${pageNum}/`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml',
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

async function main() {
  const write = process.argv.includes('--write');
  const knownDoubanIds = loadKnownDoubanIds();
  const prevPath = path.join(DIR, 'letterboxd500.json');
  const prevList = fs.existsSync(prevPath) ? JSON.parse(fs.readFileSync(prevPath, 'utf8')) : [];
  const prevByKey = new Map(prevList.map(m => [`${m.originalTitle}__${m.year}`, m]));

  const all = [];
  for (let page = 1; page <= 5; page++) {
    const html = await fetchPage(page);
    const parsed = parsePage(html);
    console.log(`[letterboxd500] page ${page}: ${parsed.length} films`);
    all.push(...parsed);
  }

  if (all.length !== 500) {
    throw new Error(`预期抓取 500 部，实际抓取 ${all.length} 部，请检查页面结构`);
  }

  const nextList = all.map((item, idx) => {
    const row = {
      rank: idx + 1,
      year: item.year,
      title: item.title,
      originalTitle: item.title,
    };
    const key = `${row.originalTitle}__${row.year}`;
    if (knownDoubanIds.has(key)) {
      row.doubanId = knownDoubanIds.get(key);
    }
    return row;
  });

  const nextByKey = new Map(nextList.map(m => [`${m.originalTitle}__${m.year}`, m]));
  const added = nextList.filter(m => !prevByKey.has(`${m.originalTitle}__${m.year}`));
  const removed = prevList.filter(m => !nextByKey.has(`${m.originalTitle}__${m.year}`));
  let rankChanged = 0;
  for (const m of nextList) {
    const old = prevByKey.get(`${m.originalTitle}__${m.year}`);
    if (old && old.rank !== m.rank) rankChanged++;
  }

  console.log(`\n=== Letterboxd Top 500 变更汇总 ===`);
  console.log(`总数: ${nextList.length} | 新进榜: ${added.length} | 离榜: ${removed.length} | 排名变化: ${rankChanged}`);
  if (added.length) {
    console.log('\n新进榜电影:');
    added.forEach(m => console.log(`  +#${m.rank} ${m.title} (${m.year})`));
  }
  if (removed.length) {
    console.log('\n离榜电影:');
    removed.forEach(m => console.log(`  -#${m.rank} ${m.title} (${m.year})`));
  }

  if (write) {
    fs.writeFileSync(path.join(DIR, 'letterboxd500.json'), JSON.stringify(nextList, null, 2) + '\n', 'utf8');
    const params = {
      theme: 'letterboxd500',
      idStrategy: 'rank',
      forceRefresh: false,
      startFrom: 0,
      autoContinue: true,
      movieList: nextList,
    };
    fs.writeFileSync(path.join(DIR, 'letterboxd500.params.json'), JSON.stringify(params, null, 2) + '\n', 'utf8');
    const diff = {
      updatedAt: new Date().toISOString().slice(0, 10),
      total: nextList.length,
      addedCount: added.length,
      removedCount: removed.length,
      rankChangedCount: rankChanged,
      added,
      removed,
    };
    fs.writeFileSync(path.join(DIR, 'letterboxd500.diff.json'), JSON.stringify(diff, null, 2) + '\n', 'utf8');
    console.log('\n已写入 letterboxd500.json / letterboxd500.params.json / letterboxd500.diff.json');
  } else {
    console.log('\n（dry-run 模式，传入 --write 可写入文件）');
  }
}

main().catch(err => {
  console.error('[letterboxd500] 抓取失败:', err);
  process.exit(1);
});
