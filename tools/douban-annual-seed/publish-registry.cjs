// 发版完成后执行：把 doubanAnnual.registry.json 注册到云数据库 theme_registry 集合（幂等 upsert）
// 用法：node tools/douban-annual-seed/publish-registry.cjs
// 注意：务必等包含 proListGate / hub-pro-badge 的客户端版本审核发布后再运行！
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');

const ENV = 'cloud1-3gn3wryx716919c6';
const ROOT = path.resolve(__dirname, '../..');
const SECRET_PATH = path.join(ROOT, 'tools/wx-analytics/secret.json');
const REGISTRY_FILE = path.join(__dirname, 'doubanAnnual.registry.json');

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
    req.on('timeout', () => req.destroy(new Error('HTTP timeout')));
    req.end(data);
  });
}

async function getToken() {
  const creds = JSON.parse(fs.readFileSync(SECRET_PATH, 'utf8'));
  const r = await post('https://api.weixin.qq.com/cgi-bin/stable_token', {
    grant_type: 'client_credential',
    appid: creds.appid,
    secret: creds.secret,
  });
  if (!r.access_token) throw new Error('取 token 失败: ' + JSON.stringify(r));
  return r.access_token;
}

async function dbQuery(token, query) {
  const r = await post(`https://api.weixin.qq.com/tcb/databasequery?access_token=${token}`, { env: ENV, query });
  if (r.errcode) throw new Error(`databasequery ${r.errcode} ${r.errmsg}`);
  return (r.data || []).map(s => JSON.parse(s));
}

async function upsertDoc(token, doc) {
  const existing = await dbQuery(
    token,
    `db.collection("theme_registry").where({ theme: ${JSON.stringify(doc.theme)} }).limit(1).get()`
  );
  if (existing.length > 0) {
    const id = existing[0]._id;
    const payload = { ...doc };
    delete payload._id;
    const r = await post(`https://api.weixin.qq.com/tcb/databaseupdate?access_token=${token}`, {
      env: ENV,
      query: `db.collection("theme_registry").doc(${JSON.stringify(id)}).update({ data: ${JSON.stringify(payload)} })`,
    });
    if (r.errcode) throw new Error(`databaseupdate ${r.errcode} ${r.errmsg}`);
    console.log(`[UPDATE] ${doc.theme} (${doc.title}) -> _id=${id}`);
  } else {
    const r = await post(`https://api.weixin.qq.com/tcb/databaseadd?access_token=${token}`, {
      env: ENV,
      query: `db.collection("theme_registry").add({ data: ${JSON.stringify(doc)} })`,
    });
    if (r.errcode) throw new Error(`databaseadd ${r.errcode} ${r.errmsg}`);
    console.log(`[ADD] ${doc.theme} (${doc.title}) ->`, r.id_list || r);
  }
}

async function main() {
  const docs = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8'));
  const token = await getToken();
  for (const doc of docs) {
    await upsertDoc(token, doc);
  }
  console.log('完成！客户端重启或下拉刷新分类页即可看到新 Pro 榜单。');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
