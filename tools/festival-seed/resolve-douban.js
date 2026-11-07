// tools/festival-seed/resolve-douban.js
// 给金熊 / 金狮名单逐条解析豆瓣条目 id，结果写 .cache/resolved-*.json，并生成人工复核清单 review.md。
// 跑完再执行 collect-wiki.js，把通过的 doubanId 写回灌库名单。
//
//   node tools/festival-seed/resolve-douban.js                  # 断点续跑
//   node tools/festival-seed/resolve-douban.js --via-cloud      # 本机被限流时用：搜索走线上 searchMovieByTitle（只读），
//                                                               # 判定用它返回的片名/原名/年份，不请求详情，所以没有导演和别名
//   node tools/festival-seed/resolve-douban.js --report-only    # 不发请求，只重新生成 review.md
//
// 这两份名单片名短而泛用（《夜》《鼠》《蜜》《大卫》《主题》），云函数搜索只校验「年份差 ≤1」，
// 同年同名片会误配，而且灌库时不报警。所以本地先解析，名单带 doubanId 时云函数直接取详情。
// 搜索接口对本机 IP 有额度，连跑几十条会被 403 限流：换个时间重跑就接着解析，
// 没解析出来的条目不影响灌库，只是退回云函数搜索。
//
// 判定：片名（原名、英文名、中文名）精确命中豆瓣原名/片名/别名，且年份差 ≤2。
// 条目是短片/纪录片时不排除，名单里本来就有（1951《海狸谷》、1978《电梯》）。

const https = require('https');
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const CACHE = path.join(DIR, '.cache');
const REPORT_ONLY = process.argv.includes('--report-only');
const VIA_CLOUD = process.argv.includes('--via-cloud');
const KEYS = ['goldenLion', 'goldenBear'];
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 13_2_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.0.3 Mobile/15E148 Safari/604.1',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  Referer: 'https://m.douban.com/'
};
const MAX_CANDIDATES = 4;
const DELAY = 1200;
const MAX_TRIES = 3;
const ABORT_AFTER = 8; // 连续这么多条一个候选都没有，基本就是被限流了

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getJson(url, tries = MAX_TRIES) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: HEADERS }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(getJson(new URL(res.headers.location, url).href, tries));
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { body += d; });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode} ${body.slice(0, 100)}`));
        try { resolve(JSON.parse(body)); } catch (e) { reject(new Error('非 JSON 响应')); }
      });
    });
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('timeout')));
  }).catch(async (err) => {
    if (tries > 1) { await sleep((MAX_TRIES - tries + 1) * 5000); return getJson(url, tries - 1); }
    throw err;
  });
}

async function cached(key, loader) {
  const dir = path.join(CACHE, 'douban');
  const file = path.join(dir, key.replace(/[^a-zA-Z0-9_.-]/g, (c) => c.codePointAt(0).toString(16)).slice(0, 150) + '.json');
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const data = await loader();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
  await sleep(DELAY + Math.floor(Math.random() * 500));
  return data;
}

function post(url, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = https.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }, timeout: 40000 }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => { try { resolve(JSON.parse(buf)); } catch (e) { reject(new Error('非 JSON 返回')); } });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.end(data);
  });
}

let wxToken = null;
async function searchViaCloud(keyword) {
  if (!wxToken) {
    const { appid, secret } = JSON.parse(fs.readFileSync(path.join(DIR, '..', 'wx-analytics', 'secret.json'), 'utf8'));
    const t = await post('https://api.weixin.qq.com/cgi-bin/stable_token', { grant_type: 'client_credential', appid, secret });
    if (!t.access_token) throw new Error(`取 access_token 失败 ${t.errcode}`);
    wxToken = t.access_token;
  }
  const r = await post(`https://api.weixin.qq.com/tcb/invokecloudfunction?access_token=${wxToken}&env=cloud1-3gn3wryx716919c6&name=searchMovieByTitle`, { keyword });
  if (r.errcode) throw new Error(`searchMovieByTitle ${r.errcode}`);
  const j = JSON.parse(r.resp_data);
  if (!j.success) throw new Error(j.error || 'searchMovieByTitle 失败');
  return { items: (j.candidates || []).filter((c) => c.doubanId).map((c) => ({ target: { id: c.doubanId, candidate: c } })) };
}

const search = (q) => (VIA_CLOUD
  ? cached(`cand_${q}`, () => searchViaCloud(q))
  : cached(`search_${q}`, () => getJson(`https://m.douban.com/rexxar/api/v2/search/movie?q=${encodeURIComponent(q)}&start=0&count=8`)));
const detail = (id) => cached(`detail_${id}`, () =>
  getJson(`https://m.douban.com/rexxar/api/v2/movie/${id}`));

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[\s·・\-–—.,:;'’"“”!！?？()（）[\]&，：]/g, '');

function scoreDetail(d, row) {
  if (!d || !d.id) return null;
  const dYear = parseInt(d.year, 10);
  const names = [d.title, d.original_title, ...(d.aka || [])].filter(Boolean).map(norm);
  const wanted = [row.originalTitle, row.englishTitle, row.title].filter(Boolean).map(norm);
  const exact = wanted.some((w) => names.includes(w));
  const yearDiff = Number.isFinite(dYear) ? Math.abs(dYear - row.year) : 99;
  let score = exact ? 100 : 0;
  if (yearDiff === 0) score += 45;
  else if (yearDiff === 1) score += 40;
  else if (yearDiff === 2) score += 5;
  else score -= 50;
  if (d.subtype && d.subtype !== 'movie') score -= 25;
  return {
    score, exact, yearDiff, id: String(d.id), title: d.title, year: dYear || null,
    originalTitle: d.original_title || '',
    directors: (d.directors || []).map((x) => x.name).filter(Boolean).join('、'),
    countries: (d.countries || []).filter(Boolean).join('、'),
    durations: (d.durations || []).slice(0, 1).join(''),
    subtype: d.subtype || '',
    rating: (d.rating && d.rating.value) || 0,
    ratingCount: (d.rating && d.rating.count) || 0
  };
}

async function resolveRow(row) {
  const queries = [...new Set([`${row.title} ${row.year}`, row.originalTitle, row.englishTitle, row.title].filter(Boolean))];
  const tried = new Set();
  let best = null;
  let throttled = 0;
  for (const q of queries) {
    let res;
    try { res = await search(q); } catch (e) { console.warn(`  ! 搜索失败 [${q}]: ${e.message}`); throttled++; continue; }
    const items = (res.items || []).map((i) => i.target).filter((t) => t && t.id);
    for (const t of VIA_CLOUD ? items : items.slice(0, MAX_CANDIDATES)) {
      if (tried.has(String(t.id))) continue;
      tried.add(String(t.id));
      let d;
      if (VIA_CLOUD) {
        const c = t.candidate;
        d = { id: c.doubanId, title: c.title, original_title: c.originalTitle, year: c.year, subtype: c.subtype, rating: { value: c.rating, count: c.ratingCount } };
      } else {
        try { d = await detail(t.id); } catch (e) { console.warn(`  ! 详情失败 [${t.id}]: ${e.message}`); continue; }
      }
      const s = scoreDetail(d, row);
      if (s && (!best || s.score > best.score)) best = s;
      if (best && best.exact && best.yearDiff <= 1) return { best, throttled };
    }
  }
  return { best, throttled };
}

function writeReview(all) {
  const lines = ['# 金熊 / 金狮豆瓣匹配复核清单', '', '由 resolve-douban.js 生成。人工裁定写进 manual-ids.json（键为「年份|原名」），重跑 collect-wiki.js 生效。', ''];
  for (const key of KEYS) {
    const { rows, resolved } = all[key];
    const pending = rows.filter((r) => !(resolved[`${r.year}|${r.originalTitle}`] || {}).accepted);
    lines.push(`## ${key}：${rows.length - pending.length}/${rows.length} 已通过`, '');
    lines.push('| 年份 | 名单片名 | 原名 | 导演 | 豆瓣 | 豆瓣导演 | 状态 |', '|---|---|---|---|---|---|---|');
    rows.forEach((r) => {
      const v = resolved[`${r.year}|${r.originalTitle}`] || {};
      const dv = v.id ? `[${v.title} ${v.year}](https://movie.douban.com/subject/${v.id}/) ${v.rating}分/${v.ratingCount}人` : '—';
      lines.push(`| ${r.year} | ${r.title} | ${r.originalTitle} | ${r.director || r.enDirector} | ${dv} | ${v.directors || ''} | ${v.accepted ? '通过' : '待核'} |`);
    });
    lines.push('');
  }
  fs.writeFileSync(path.join(DIR, 'review.md'), lines.join('\n'));
}

(async () => {
  const all = {};
  let stop = false;
  for (const key of KEYS) {
    const rows = JSON.parse(fs.readFileSync(path.join(DIR, `${key}.source.json`), 'utf8'));
    const file = path.join(CACHE, `resolved-${key}.json`);
    const resolved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    all[key] = { rows, resolved };
    let missStreak = 0;
    for (const row of REPORT_ONLY || stop ? [] : rows) {
      const k = `${row.year}|${row.originalTitle}`;
      if (resolved[k] && resolved[k].accepted) continue; // 没通过的都重试，那多半是当时被限流
      const { best } = await resolveRow(row);
      const accepted = !!best && best.exact && best.yearDiff <= 2;
      resolved[k] = best ? { ...best, accepted } : { accepted: false, miss: true };
      fs.mkdirSync(CACHE, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(resolved, null, 1));
      console.log(`${key} ${row.year} ${row.title} → ${best ? `${accepted ? '✓' : '?'} ${best.id} ${best.title} (${best.year}) ${best.directors}` : '× 无候选'}`);
      missStreak = best ? 0 : missStreak + 1;
      if (missStreak >= ABORT_AFTER) {
        console.warn(`连续 ${missStreak} 条没有候选，判定被限流，先停下。过一阵子重跑即可接着解析。`);
        stop = true;
        break;
      }
    }
  }
  writeReview(all);
  KEYS.forEach((k) => {
    const n = Object.values(all[k].resolved).filter((v) => v.accepted).length;
    console.log(`${k}: 通过 ${n}/${all[k].rows.length}`);
  });
})().catch((e) => { console.error(e); process.exit(1); });
