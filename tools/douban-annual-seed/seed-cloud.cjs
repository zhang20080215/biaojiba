#!/usr/bin/env node
/**
 * 幂等灌库脚本：将 2015~2026 豆瓣年度电影 (238 部) 和豆瓣年度书籍 (120 本)
 * 通过微信官方 invokecloudfunction 分批灌入 generic_theme_movies / generic_theme_books。
 */

const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');

const ENV = 'cloud1-3gn3wryx716919c6';
const ROOT = path.resolve(__dirname, '../..');
const SECRET_PATH = path.join(ROOT, 'tools/wx-analytics/secret.json');
const MOVIES_PATH = path.join(__dirname, 'doubanAnnualMovies.json');
const BOOKS_PATH = path.join(__dirname, 'doubanAnnualBooks.json');

let _tk = null;
function post(url, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = https.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
      timeout: 60000,
    }, res => {
      let buf = '';
      res.on('data', c => { buf += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(buf)); } catch (e) { reject(new Error('非 JSON: ' + buf.slice(0, 200))); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('HTTP timeout')));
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

async function invoke(name, event) {
  const tk = await getToken();
  const r = await post(`https://api.weixin.qq.com/tcb/invokecloudfunction?access_token=${tk}&env=${ENV}&name=${encodeURIComponent(name)}`, event);
  if (r.errcode) throw new Error(`invoke ${name} ${r.errcode} ${r.errmsg}`);
  return JSON.parse(r.resp_data);
}

async function seedKind({ label, theme, fnName, readFn, listKey, items, batchSize = 5 }) {
  const existing = (await invoke(readFn, { theme })).movies || [];
  const existRanks = new Set(existing.map(x => x.rank));
  const pending = items.filter(x => !existRanks.has(x.rank));
  console.log(`\n=== [${label}] 云端已有 ${existing.length}/${items.length}，待灌入 ${pending.length} ===`);

  const unmatched = [];
  const errors = [];
  for (let i = 0; i < pending.length; i += batchSize) {
    const chunk = pending.slice(i, i + batchSize);
    try {
      const payload = {
        theme,
        idStrategy: 'rank',
        forceRefresh: false,
        skipValidation: true,
        autoContinue: false,
        [listKey]: chunk,
      };
      const r = await invoke(fnName, payload);
      if (r.unmatchedMovies && r.unmatchedMovies.length) unmatched.push(...r.unmatchedMovies);
      if (r.unmatchedBooks && r.unmatchedBooks.length) unmatched.push(...r.unmatchedBooks);
      const done = Math.min(i + chunk.length, pending.length);
      if (done % 25 === 0 || done === pending.length || (r.unmatchedMovies && r.unmatchedMovies.length) || (r.unmatchedBooks && r.unmatchedBooks.length)) {
        console.log(`  [${label}] ${done}/${pending.length} | added=${r.added || 0} updated=${r.updated || 0} unmatched=${unmatched.length}`);
      }
    } catch (err) {
      // 超时或单批失败时拆成单条重试
      console.warn(`  [${label}] 批 ${i} 失败(${err.message})，改单条重试...`);
      for (const one of chunk) {
        try {
          const r = await invoke(fnName, {
            theme,
            idStrategy: 'rank',
            forceRefresh: false,
            skipValidation: true,
            autoContinue: false,
            [listKey]: [one],
          });
          if (r.unmatchedMovies && r.unmatchedMovies.length) unmatched.push(...r.unmatchedMovies);
          if (r.unmatchedBooks && r.unmatchedBooks.length) unmatched.push(...r.unmatchedBooks);
        } catch (e2) {
          errors.push({ rank: one.rank, title: one.title, doubanId: one.doubanId, error: e2.message });
        }
      }
    }
  }

  const finalList = (await invoke(readFn, { theme })).movies || [];
  const noCover = finalList.filter(x => !x.cover || !x.cover.startsWith('cloud://')).length;
  console.log(`=== [${label}] 终验: total=${finalList.length}/${items.length} | 缺封面=${noCover} | unmatched=${unmatched.length} | errors=${errors.length} ===`);
  if (unmatched.length) console.log('  unmatched:', unmatched);
  if (errors.length) console.log('  errors:', errors);
}

async function main() {
  const only = process.argv[2] || 'all';
  if (only === 'all' || only === 'movies') {
    await seedKind({
      label: '豆瓣年度电影',
      theme: 'doubanAnnualMovies',
      fnName: 'enrichThemeMovies',
      readFn: 'getThemeMovies',
      listKey: 'movieList',
      items: JSON.parse(fs.readFileSync(MOVIES_PATH, 'utf8')),
      batchSize: 5,
    });
  }
  if (only === 'all' || only === 'books') {
    await seedKind({
      label: '豆瓣年度书籍',
      theme: 'doubanAnnualBooks',
      fnName: 'enrichThemeBooks',
      readFn: 'getThemeBooks',
      listKey: 'bookList',
      items: JSON.parse(fs.readFileSync(BOOKS_PATH, 'utf8')),
      batchSize: 5,
    });
  }
}

main().catch(err => {
  console.error('灌库失败:', err);
  process.exit(1);
});
