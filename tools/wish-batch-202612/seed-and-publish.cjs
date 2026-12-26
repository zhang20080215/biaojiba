#!/usr/bin/env node
/**
 * 并发幂等灌库 + 自动注册 theme_registry（免发版上线）：
 *   node tools/wish-batch-202612/seed-and-publish.cjs [theme|all] [--no-publish]
 */
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');

const ENV = 'cloud1-3gn3wryx716919c6';
const ROOT = path.resolve(__dirname, '../..');
const SECRET_PATH = path.join(ROOT, 'tools/wx-analytics/secret.json');
const REGISTRY_PATH = path.join(__dirname, 'wishBatch.registry.json');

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
  const r = await post(
    `https://api.weixin.qq.com/tcb/invokecloudfunction?access_token=${tk}&env=${ENV}&name=${encodeURIComponent(name)}`,
    event
  );
  if (r.errcode) throw new Error(`invoke ${name} ${r.errcode} ${r.errmsg}`);
  return JSON.parse(r.resp_data);
}

async function dbQuery(query) {
  const tk = await getToken();
  const r = await post(`https://api.weixin.qq.com/tcb/databasequery?access_token=${tk}`, { env: ENV, query });
  if (r.errcode) throw new Error(`databasequery ${r.errcode} ${r.errmsg}`);
  return (r.data || []).map(s => JSON.parse(s));
}

async function upsertRegistry(doc) {
  const tk = await getToken();
  const existing = await dbQuery(
    `db.collection("theme_registry").where({ theme: ${JSON.stringify(doc.theme)} }).limit(1).get()`
  );
  const payload = { ...doc };
  delete payload._id;
  if (existing.length > 0) {
    const id = existing[0]._id;
    const r = await post(`https://api.weixin.qq.com/tcb/databaseupdate?access_token=${tk}`, {
      env: ENV,
      query: `db.collection("theme_registry").doc(${JSON.stringify(id)}).update({ data: ${JSON.stringify(payload)} })`,
    });
    if (r.errcode) throw new Error(`databaseupdate ${r.errcode} ${r.errmsg}`);
    console.log(`  [REGISTRY UPDATE] ${doc.theme} (${doc.title})`);
  } else {
    const r = await post(`https://api.weixin.qq.com/tcb/databaseadd?access_token=${tk}`, {
      env: ENV,
      query: `db.collection("theme_registry").add({ data: ${JSON.stringify(payload)} })`,
    });
    if (r.errcode) throw new Error(`databaseadd ${r.errcode} ${r.errmsg}`);
    console.log(`  [REGISTRY ADD] ${doc.theme} (${doc.title})`);
  }
}

async function seedTheme(doc, { concurrency = 4, publish = true } = {}) {
  const isBook = doc.type === 'book';
  const fnName = isBook ? 'enrichThemeBooks' : 'enrichThemeMovies';
  const readFn = isBook ? 'getThemeBooks' : 'getThemeMovies';
  const listKey = isBook ? 'bookList' : 'movieList';
  const items = JSON.parse(fs.readFileSync(path.join(__dirname, `${doc.theme}.json`), 'utf8'));

  const existing = (await invoke(readFn, { theme: doc.theme })).movies || [];
  const existRanks = new Set(existing.map(x => x.rank));
  const pending = items.filter(x => !existRanks.has(x.rank));
  console.log(`\n=== [${doc.title} / ${doc.theme}] 云端已有 ${existing.length}/${items.length}，待灌入 ${pending.length} ===`);

  const unmatched = [];
  const errors = [];
  let done = 0;
  let cursor = 0;

  async function worker() {
    while (cursor < pending.length) {
      const idx = cursor++;
      const item = pending[idx];
      let lastErr = null;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const r = await invoke(fnName, {
            theme: doc.theme,
            idStrategy: isBook ? 'title-author' : 'title-year',
            autoContinue: false,
            [listKey]: [item],
          });
          if (r.unmatched && r.unmatched.length) unmatched.push(...r.unmatched);
          if (r.errors && r.errors.length) errors.push(...r.errors);
          lastErr = null;
          break;
        } catch (e) {
          lastErr = e;
          await new Promise(res => setTimeout(res, 800 * attempt));
        }
      }
      if (lastErr) errors.push(`#${item.rank} ${item.title}: ${lastErr.message}`);
      done++;
      if (done % 25 === 0 || done === pending.length) {
        console.log(`  [${doc.theme}] 进度 ${done}/${pending.length} | unmatched=${unmatched.length} errors=${errors.length}`);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, pending.length)) }, () => worker()));

  const finalList = (await invoke(readFn, { theme: doc.theme })).movies || [];
  const noCover = finalList.filter(m => !m.cover).length;
  console.log(`=== [${doc.title}] 终验: total=${finalList.length}/${items.length} | 缺封面=${noCover} | unmatched=${unmatched.length} | errors=${errors.length} ===`);
  if (unmatched.length) console.log('  unmatched sample:', unmatched.slice(0, 5));
  if (errors.length) console.log('  errors sample:', errors.slice(0, 5));

  if (publish && finalList.length >= Math.floor(items.length * 0.95) && noCover === 0) {
    await upsertRegistry(doc);
  } else if (publish) {
    console.log(`  [SKIP REGISTRY] ${doc.theme} 未达上架门槛 (${finalList.length}/${items.length}, noCover=${noCover})`);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const noPublish = args.includes('--no-publish');
  const target = args.find(a => !a.startsWith('--')) || 'all';
  const docs = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8'));
  const selected = target === 'all' ? docs : docs.filter(d => d.theme === target);
  if (!selected.length) throw new Error(`未找到主题: ${target}`);

  for (const doc of selected) {
    await seedTheme(doc, { concurrency: 4, publish: !noPublish });
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
