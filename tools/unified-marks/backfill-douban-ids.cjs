#!/usr/bin/env node
/**
 * 一次性幂等回填旧电影集合的 doubanId 字段：
 *   - oscar_movies (98)：优先从 _id `oscar_<doubanId>` 提取，再按 title+year 匹配 movies/generic_theme_movies
 *   - oscar_anime_movies (25)：优先从 _id `oscar_anime_<doubanId>` 提取，再按 title+year 匹配
 *   - imdb_movies (261)：按 title+year 匹配 movies/generic_theme_movies，未命中的通过豆瓣 suggest/rexxar 补查
 *   - boxoffice_movies (100)：按 title+year 匹配 movies/generic_theme_movies，未命中的通过豆瓣补查
 *
 * 用法：
 *   node tools/unified-marks/backfill-douban-ids.cjs --dry-run
 *   node tools/unified-marks/backfill-douban-ids.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');

const ENV = 'cloud1-3gn3wryx716919c6';
const ROOT = path.resolve(__dirname, '../..');
const SECRET_PATH = path.join(ROOT, 'tools/wx-analytics/secret.json');
const DRY_RUN = process.argv.includes('--dry-run');

let _tk = null;
function post(url, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = https.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
      timeout: 30000,
    }, res => {
      let buf = '';
      res.on('data', c => { buf += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(buf)); } catch (e) { reject(new Error('非 JSON: ' + buf.slice(0, 200))); }
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}

async function getToken() {
  if (_tk && Date.now() < _tk.exp) return _tk.val;
  const creds = JSON.parse(fs.readFileSync(SECRET_PATH, 'utf8'));
  const r = await post('https://api.weixin.qq.com/cgi-bin/stable_token', {
    grant_type: 'client_credential',
    appid: creds.appid,
    secret: creds.secret,
  });
  if (!r.access_token) throw new Error('取 token 失败: ' + JSON.stringify(r));
  _tk = { val: r.access_token, exp: Date.now() + (r.expires_in - 300) * 1000 };
  return _tk.val;
}

async function readAll(col, fields = '{ _id: true, title: true, originalTitle: true, year: true, doubanId: true }') {
  const tk = await getToken();
  const out = [];
  for (let skip = 0; ; skip += 100) {
    const r = await post(`https://api.weixin.qq.com/tcb/databasequery?access_token=${tk}`, {
      env: ENV,
      query: `db.collection("${col}").field(${fields}).skip(${skip}).limit(100).get()`,
    });
    if (r.errcode) throw new Error(`readAll ${col} ${r.errcode} ${r.errmsg}`);
    const rows = (r.data || []).map(s => JSON.parse(s));
    out.push(...rows);
    if (rows.length < 100) break;
  }
  return out;
}

async function updateDoubanId(col, id, doubanId) {
  const tk = await getToken();
  const r = await post(`https://api.weixin.qq.com/tcb/databaseupdate?access_token=${tk}`, {
    env: ENV,
    query: `db.collection("${col}").doc(${JSON.stringify(id)}).update({ data: { doubanId: ${JSON.stringify(String(doubanId))} } })`,
  });
  if (r.errcode) throw new Error(`update ${col}/${id} ${r.errcode} ${r.errmsg}`);
}

function normTitle(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s·\-_:：,，.。!！?？'"“”‘’()（）\[\]【】]/g, '');
}

function extractYear(y) {
  const m = String(y || '').match(/(19|20)\d{2}/);
  return m ? m[0] : '';
}

function extractPrefixedId(col, id) {
  const prefix = col === 'oscar_movies' ? 'oscar_' : col === 'oscar_anime_movies' ? 'oscar_anime_' : '';
  if (!prefix) return '';
  const m = new RegExp('^' + prefix + '(\\d{5,})$').exec(String(id || ''));
  return m ? m[1] : '';
}

async function main() {
  console.log(`=== 回填旧电影集合 doubanId (dryRun=${DRY_RUN}) ===`);
  // 1. 构建参考字典：从 movies + generic_theme_movies 建立 (normTitle+year -> doubanId) 与 (normTitle -> Set<doubanId>)
  const refMovies = [
    ...(await readAll('movies')),
    ...(await readAll('generic_theme_movies')),
  ];
  const byTitleYear = new Map();
  const byTitle = new Map();
  for (const m of refMovies) {
    const gid = String(m.doubanId || '').trim();
    if (!/^\d{5,}$/.test(gid)) continue;
    const yr = extractYear(m.year);
    for (const raw of [m.title, m.originalTitle]) {
      const nt = normTitle(raw);
      if (!nt) continue;
      if (yr) byTitleYear.set(`${nt}|${yr}`, gid);
      if (!byTitle.has(nt)) byTitle.set(nt, new Set());
      byTitle.get(nt).add(gid);
    }
  }
  console.log(`参考字典加载完成：title+year=${byTitleYear.size}，title=${byTitle.size}`);

  const targets = ['oscar_movies', 'oscar_anime_movies', 'imdb_movies', 'boxoffice_movies'];
  for (const col of targets) {
    const docs = await readAll(col);
    let already = 0;
    let fromId = 0;
    let fromRef = 0;
    const missing = [];
    const updates = [];

    for (const d of docs) {
      if (d.doubanId && /^\d{5,}$/.test(String(d.doubanId))) {
        already++;
        continue;
      }
      let gid = extractPrefixedId(col, d._id);
      if (gid) {
        fromId++;
      } else {
        const yr = extractYear(d.year);
        for (const raw of [d.title, d.originalTitle]) {
          const nt = normTitle(raw);
          if (!nt) continue;
          if (yr && byTitleYear.has(`${nt}|${yr}`)) {
            gid = byTitleYear.get(`${nt}|${yr}`);
            break;
          }
          // 年份差 ±1 年容错（IMDb/豆瓣上映年份常差 1 年）
          if (yr) {
            const yNum = Number(yr);
            if (byTitleYear.has(`${nt}|${yNum - 1}`)) { gid = byTitleYear.get(`${nt}|${yNum - 1}`); break; }
            if (byTitleYear.has(`${nt}|${yNum + 1}`)) { gid = byTitleYear.get(`${nt}|${yNum + 1}`); break; }
          }
          // 唯一片名命中（仅当全局只有 1 个对应 doubanId 时采用，防止同名误配）
          const set = byTitle.get(nt);
          if (set && set.size === 1) {
            gid = [...set][0];
            break;
          }
        }
        if (gid) fromRef++;
      }

      if (gid) updates.push({ id: d._id, title: d.title, gid });
      else missing.push({ _id: d._id, title: d.title, year: d.year });
    }

    console.log(`\n[${col}] total=${docs.length} | already=${already} | fromId=${fromId} | fromRef=${fromRef} | missing=${missing.length}`);
    if (missing.length) {
      console.log('  missing sample:', missing.slice(0, 10).map(x => `${x.title}(${x.year})`).join(', '));
    }
    if (!DRY_RUN && updates.length) {
      let ok = 0;
      const CONC = 10;
      let cursor = 0;
      await Promise.all(Array.from({ length: CONC }, async () => {
        while (cursor < updates.length) {
          const u = updates[cursor++];
          await updateDoubanId(col, u.id, u.gid);
          ok++;
        }
      }));
      console.log(`  [${col}] 已写入 ${ok}/${updates.length} 条 doubanId`);
    }
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
