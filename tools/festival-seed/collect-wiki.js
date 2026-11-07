// tools/festival-seed/collect-wiki.js
// 从维基百科生成「历届柏林金熊奖 / 历届威尼斯金狮奖」的灌库名单。
//
//   node tools/festival-seed/collect-wiki.js            # 用 .cache 里的页面（没有就下载）
//   node tools/festival-seed/collect-wiki.js --refresh  # 重新下载四个页面
//
// 名单骨架取英文词条，中文片名取中文词条：英文词条分栏完整（1951–55 的金熊也在主表里）、
// 原名更可靠；中文词条有串行错误，比如 1983《富贵之家》的原文片名写成了 1985 的 Wetherby。
// 每个年份的片数两边自动对账，对不上直接报错退出，不写文件。
//
// 产物（goldenBear / goldenLion 各一份）：
//   *.source.json  带导演、国家的完整记录，给人工核对和 audit-theme-match.js 用
//   *.json         灌库名单：rank/edition/year/title/originalTitle/doubanId
//                  刻意不带 director/country：让豆瓣的大陆译名胜出，也避免维基的「中华民国」落进页面
//   doubanId 来自 manual-ids.json 和 .cache/resolved-*.json，由 resolve-douban.js 解析

const fs = require('fs');
const https = require('https');
const path = require('path');

const DIR = __dirname;
const CACHE = path.join(DIR, '.cache');
const REFRESH = process.argv.includes('--refresh');

const LISTS = {
  goldenBear: {
    zhPage: '金熊奖', enPage: 'Golden_Bear',
    edition: (y) => y - 1950, // 1951 第 1 届 … 2026 第 76 届
    // 中文词条主表从 1956 开始，1951–55 只在导航框里有片名
    zhExtra: {
      1951: ['四人吉普', '没有留下的地址', '海狸谷', '刑事法庭', '仙履奇缘'],
      1952: ['幸福的夏天'], 1953: ['恐惧的代价'], 1954: ['女大不中留'], 1955: ['鼠']
    }
  },
  goldenLion: {
    zhPage: '金狮奖', enPage: 'Golden_Lion',
    // 词条里的届数：1949=第10届、1968=第29届、1980=第37届、2026=第83届
    edition: (y) => (y <= 1972 ? y - 1939 : y - 1943),
    zhExtra: {}
  }
};

// 同年多片且中英文原名对不上时，按导演把英文行配到中文片名上
const ZH_BY_DIRECTOR = {
  'Leopold Lindtberg': '四人吉普', 'Jean-Paul Le Chanois': '没有留下的地址', 'James Algar': '海狸谷',
  'André Cayatte': '刑事法庭', 'Wilfred Jackson': '仙履奇缘',
  'Xie Fei': '香魂女', 'Ang Lee': '囍宴', 'Tsai Ming-liang': '爱情万岁'
};

// 英文词条的原名修正：带重音符、混入拉丁字母、或和豆瓣 original_title 写法不同
const ORIGINAL_FIX = {
  'Rani radovi / Рани радови': 'Rani radovi',
  'Teмa': 'Тема', // 英文词条这里混了拉丁字母
  'Ива́ново де́тство': 'Иваново детство',
  'У́рга – территория любви': 'Урга — территория любви',
  'はなび': 'HANA-BI',
  "Vaghe stelle dell'Orsa ...": "Vaghe stelle dell'Orsa..."
};

// 大陆常用片名：只用于搜索和灌库失败时的展示，匹配成功后会被豆瓣片名覆盖
const TITLE_FIX = { '囍宴': '喜宴', '短片集': '银色·性·男女' };

const ent = (s) => s.replace(/&#160;|&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'")
  .replace(/&quot;/g, '"').replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n));
const strip = (s) => ent(s.replace(/<sup[\s\S]*?<\/sup>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' '))
  .replace(/[‎‏]/g, '').replace(/\s+/g, ' ').trim();
const norm = (s) => String(s || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/[\s·・\-–—.,:;'’"“”!！?？()（）[\]&]/g, '');

function getJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'XiaoBiaojiSeed/1.0' } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { body += d; });
      res.on('end', () => (res.statusCode === 200 ? resolve(JSON.parse(body)) : reject(new Error(`HTTP ${res.statusCode}`))));
    }).on('error', reject);
  });
}

async function loadPage(lang, page) {
  const file = path.join(CACHE, `wiki-${lang}-${page}.html`);
  if (!REFRESH && fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
  const q = new URLSearchParams({ action: 'parse', page, prop: 'text', format: 'json', redirects: '1' });
  if (lang === 'zh') q.set('variant', 'zh-cn');
  const j = await getJson(`https://${lang}.wikipedia.org/w/api.php?${q}`);
  fs.mkdirSync(CACHE, { recursive: true });
  fs.writeFileSync(file, j.parse.text['*']);
  return j.parse.text['*'];
}

// 展开 rowspan，返回单元格文本矩阵
function tableRows(table) {
  const pending = {};
  return (table.match(/<tr[\s\S]*?<\/tr>/g) || []).map((tr) => {
    const raw = [...tr.matchAll(/<(td|th)([^>]*)>([\s\S]*?)<\/\1>/g)];
    const row = [];
    let col = 0;
    let i = 0;
    while (i < raw.length || pending[col]) {
      if (pending[col]) {
        row[col] = pending[col].v;
        if (--pending[col].n <= 0) delete pending[col];
        col++;
        continue;
      }
      const cell = raw[i++];
      const v = strip(cell[3]);
      const rs = /rowspan="?(\d+)/.exec(cell[2]);
      const cs = /colspan="?(\d+)/.exec(cell[2]);
      if (rs && +rs[1] > 1) pending[col] = { v, n: +rs[1] - 1 };
      row[col] = v;
      col += cs ? +cs[1] : 1;
    }
    return row;
  });
}

const wikitables = (html) => html.match(/<table class="wikitable[\s\S]*?<\/table>/g) || [];

function parseEn(html) {
  const out = [];
  wikitables(html).forEach((t) => {
    const rows = tableRows(t);
    const hasOriginal = (rows[0] || []).some((h) => /Original/i.test(h));
    rows.slice(1).forEach((r) => {
      const year = parseInt(r[0], 10);
      if (!year || /no award/i.test(r[1] || '')) return;
      const [title, original, director, country] = hasOriginal ? r.slice(1, 5) : [r[1], '', r[2], r[3]];
      out.push({
        year,
        en: title.replace(/ \((Drama|Comedy|Documentary|Thriller & Adventure|Music Film)\)$/, ''),
        original: original || '', enDirector: director, enCountry: country
      });
    });
  });
  return out;
}

function parseZh(html) {
  const out = [];
  wikitables(html).forEach((t) => {
    const rows = tableRows(t);
    if (!/电影/.test((rows[0] || [])[1] || '')) return; // 跳过终身成就奖表
    rows.slice(1).forEach((r) => {
      const year = parseInt(r[0], 10);
      if (!year || year < 1949 || r.length < 4) return; // 1946–48 是金狮的前身奖；未颁奖行只有两列
      const m = /《\s*(.+?)\s*(?:（\s*[^：]+：\s*(.+?)\s*）)?\s*》/.exec(r[1]);
      out.push({
        year, zh: m ? m[1] : r[1], link: m && m[2] ? m[2] : '', zhOriginal: r[2] || '',
        zhDirector: (r[3] || '').replace(/（.*?）/g, '').replace(/\s+/g, '、').trim()
      });
    });
  });
  return out;
}

function merge(key, cfg, en, zh) {
  const zhByYear = {};
  zh.forEach((z) => { (zhByYear[z.year] = zhByYear[z.year] || []).push(z); });
  Object.entries(cfg.zhExtra).forEach(([y, names]) => {
    zhByYear[y] = names.map((n) => ({ year: +y, zh: n }));
  });

  const enYears = [...new Set(en.map((e) => e.year))].sort((a, b) => a - b);
  const zhYears = Object.keys(zhByYear).map(Number).sort((a, b) => a - b);
  if (enYears.join() !== zhYears.join()) throw new Error(`${key} 中英文词条的获奖年份不一致:\n${enYears}\n${zhYears}`);

  return en.map((e) => {
    const pool = zhByYear[e.year];
    if (pool.length !== en.filter((x) => x.year === e.year).length) throw new Error(`${key} ${e.year} 中英文片数不一致`);
    const keys = [e.en, e.original].filter(Boolean).map(norm);
    const left = pool.filter((p) => !p.used);
    const z = (pool.length === 1 && pool[0])
      || left.find((p) => p.zh === ZH_BY_DIRECTOR[e.enDirector])
      || left.find((p) => [p.zhOriginal, p.link].some((k) => k && keys.includes(norm(k))))
      || (left.length === 1 && left[0]);
    if (!z) throw new Error(`${key} ${e.year} 配不上中文行: ${e.en} / ${e.original}`);
    z.used = true;
    const rawOriginal = e.original || e.en;
    return {
      year: e.year,
      title: TITLE_FIX[z.zh] || z.zh,
      originalTitle: ORIGINAL_FIX[rawOriginal] || rawOriginal,
      englishTitle: e.en,
      director: z.zhDirector || '',
      enDirector: e.enDirector,
      country: e.enCountry
    };
  });
}

function readIds(key) {
  const read = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {});
  const manual = read(path.join(DIR, 'manual-ids.json'))[key] || {};
  const resolved = read(path.join(CACHE, `resolved-${key}.json`));
  return (m) => {
    const k = `${m.year}|${m.originalTitle}`;
    if (manual[k]) return String(manual[k].doubanId || manual[k]);
    return resolved[k] && resolved[k].accepted ? resolved[k].id : undefined;
  };
}

const writeJson = (file, data) => fs.writeFileSync(path.join(DIR, file), JSON.stringify(data, null, 2) + '\n');

(async () => {
  for (const [key, cfg] of Object.entries(LISTS)) {
    const zhHtml = await loadPage('zh', cfg.zhPage);
    const enHtml = await loadPage('en', cfg.enPage);
    const rows = merge(key, cfg, parseEn(enHtml), parseZh(zhHtml));
    rows.sort((a, b) => b.year - a.year); // rank 新到旧连续编号，同年并列的保持词条顺序
    const idOf = readIds(key);
    const source = rows.map((m, i) => ({ rank: i + 1, edition: cfg.edition(m.year), ...m }));
    const seed = source.map((m) => {
      const out = { rank: m.rank, edition: m.edition, year: m.year, title: m.title, originalTitle: m.originalTitle };
      const id = idOf(m);
      if (id) out.doubanId = id;
      return out;
    });
    writeJson(`${key}.source.json`, source);
    writeJson(`${key}.json`, seed);
    writeJson(`${key}.params.json`, { theme: key, idStrategy: 'rank', forceRefresh: false, startFrom: 0, autoContinue: true, movieList: seed });
    console.log(`${key}: ${seed.length} 部（${rows[rows.length - 1].year}–${rows[0].year}），带 doubanId ${seed.filter((s) => s.doubanId).length} 部`);
    seed.filter((s) => !s.doubanId).forEach((s) => console.warn(`  ⚠ 缺 doubanId，灌库前补进 manual-ids.json：「${s.year}|${s.originalTitle}」${s.title}`));
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
