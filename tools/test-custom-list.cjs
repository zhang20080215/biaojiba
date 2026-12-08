// 自建影单/书单：云函数 customList 的名称/说明语读写 + 表单页 info 的创建/修改流程（离线，内存假库）
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');
const root = path.resolve(__dirname, '..');

function cloudFixture({ openid = 'alice', secCheck, axiosGet, movieFacts = {}, uploadFile } = {}) {
  const docs = new Map(); let seq = 0; const checked = []; const uploaded = [];
  const matches = (doc, q) => Object.entries(q).every(([k, v]) => {
    if (v && typeof v === 'object' && Array.isArray(v.__in)) return v.__in.includes(doc[k]);
    return doc[k] === v;
  });
  const makeQuery = (collDocs, q) => ({
    count: async () => ({ total: collDocs().filter(d => matches(d, q)).length }),
    field: () => makeQuery(collDocs, q),
    limit: n => ({ get: async () => ({ data: collDocs().filter(d => matches(d, q)).slice(0, n) }) }),
    skip: () => ({ limit: () => ({ get: async () => ({ data: collDocs().filter(d => matches(d, q)) }) }) }),
    get: async () => ({ data: collDocs().filter(d => matches(d, q)) }),
    update: async ({ data }) => {
      const hit = collDocs().filter(d => matches(d, q));
      hit.forEach(d => Object.assign(d, data));
      return { stats: { updated: hit.length } };
    }
  });
  const factsList = () => Object.entries(movieFacts).map(([id, v]) => ({ _id: id, ...v }));
  const db = {
    command: { in: arr => ({ __in: arr }) },
    createCollection: async () => {},
    collection: name => {
      if (name === 'movie_facts') {
        return {
          where: q => makeQuery(factsList, q),
          doc: id => ({ get: async () => { if (!movieFacts[id]) throw new Error('not found'); return { data: { _id: id, ...movieFacts[id] } }; } })
        };
      }
      return {
        where: q => makeQuery(() => [...docs.values()], q),
        add: async ({ data }) => { const _id = 'list' + (++seq); docs.set(_id, { _id, ...data }); return { _id }; },
        doc: id => ({ get: async () => { if (!docs.has(id)) throw new Error('not found'); return { data: { ...docs.get(id) } }; } })
      };
    }
  };
  const sdk = {
    init() {}, DYNAMIC_CURRENT_ENV: 'env', database: () => db, getWXContext: () => ({ OPENID: openid }),
    uploadFile: async opts => {
      uploaded.push(opts);
      if (uploadFile) return uploadFile(opts);
      return { fileID: 'cloud://test/' + opts.cloudPath };
    },
    openapi: { security: { msgSecCheck: async args => { checked.push(args); if (secCheck) return secCheck(args); return { result: { suggest: 'pass' } }; } } }
  };
  const axiosMock = { get: axiosGet || (async () => ({ status: 500, data: null })) };
  const fnDir = path.join(root, 'cloudfunctions/customList');
  const box = {
    module: { exports: {} },
    require: p => {
      if (p === 'wx-server-sdk') return sdk;
      if (p === 'axios') return axiosMock;
      if (p.startsWith('./') || p.startsWith('../')) return require(path.join(fnDir, p));
      return require(p);
    },
    console: { log() {}, warn() {}, error() {} },
    Buffer,
    Date
  };
  box.exports = box.module.exports;
  vm.runInNewContext(fs.readFileSync(path.join(fnDir, 'index.js'), 'utf8'), box);
  return { main: box.module.exports.main, docs, checked, uploaded };
}

test('create stores a clipped description and returns it in mine and get', async () => {
  const f = cloudFixture();
  const created = await f.main({ action: 'create', type: 'movie', title: '  周末片单  ', description: '  ' + '好'.repeat(50) + '  ' });
  assert.equal(created.success, true);
  assert.equal(created.list.title, '周末片单');
  assert.equal(created.list.description, '好'.repeat(40));
  assert.equal(f.checked[0].content, '周末片单\n' + '好'.repeat(40));
  assert.equal(f.checked[0].openid, 'alice');
  const mine = await f.main({ action: 'mine' });
  assert.equal(mine.lists[0].description, '好'.repeat(40));
  const got = await f.main({ action: 'get', listId: created.listId });
  assert.equal(got.list.description, '好'.repeat(40));
  // 没写说明语也能建，存空串
  const book = await f.main({ action: 'create', type: 'book', title: '' });
  assert.equal(book.list.title, '我的书单');
  assert.equal(book.list.description, '');
  assert.equal(f.docs.get(book.listId).description, '');
  assert.equal((await f.main({ action: 'create', type: 'movie', title: '第二份' })).code, 'QUOTA');
});

test('rename updates description only when sent and can clear it', async () => {
  const f = cloudFixture();
  const { listId } = await f.main({ action: 'create', type: 'movie', title: '片单', description: '旧说明' });
  await f.main({ action: 'rename', listId, title: '新片单' });
  assert.equal(f.docs.get(listId).title, '新片单');
  assert.equal(f.docs.get(listId).description, '旧说明', 'legacy rename without description keeps it');
  const res = await f.main({ action: 'rename', listId, title: '新片单', description: '  新说明  ' });
  assert.deepEqual({ ...res }, { success: true, title: '新片单', description: '新说明' });
  assert.equal(f.docs.get(listId).description, '新说明');
  const rev = f.docs.get(listId).rev;
  await f.main({ action: 'rename', listId, title: '新片单', description: '新说明' });
  assert.equal(f.docs.get(listId).rev, rev, 'unchanged info does not bump rev');
  await f.main({ action: 'rename', listId, title: '新片单', description: '' });
  assert.equal(f.docs.get(listId).description, '');
  assert.equal((await f.main({ action: 'rename', listId, title: '  ', description: 'x' })).success, false);
});

test('risky text is rejected while a failing content-security call does not block users', async () => {
  const risky = cloudFixture({ secCheck: args => ({ result: { suggest: args.content.includes('违规') ? 'risky' : 'pass' } }) });
  const blocked = await risky.main({ action: 'create', type: 'movie', title: '片单', description: '违规内容' });
  assert.equal(blocked.success, false);
  assert.equal(blocked.code, 'SEC_CHECK');
  assert.equal(risky.docs.size, 0);
  const { listId } = await risky.main({ action: 'create', type: 'movie', title: '片单' });
  assert.equal((await risky.main({ action: 'rename', listId, title: '片单', description: '违规' })).code, 'SEC_CHECK');
  assert.equal(risky.docs.get(listId).description, '');
  const down = cloudFixture({ secCheck: () => { throw Object.assign(new Error('no permission'), { errCode: -604101 }); } });
  assert.equal((await down.main({ action: 'create', type: 'book', title: '书单', description: '说明' })).success, true);
  // 别人的清单改不了
  const other = cloudFixture();
  const made = await other.main({ action: 'create', type: 'movie', title: '片单' });
  other.docs.get(made.listId).openid = 'bob';
  assert.equal((await other.main({ action: 'rename', listId: made.listId, title: '抢', description: '' })).code, 'FORBIDDEN');
});

function infoPage(callResult) {
  let def; const calls = [], nav = [], toasts = [], app = { globalData: {} };
  const wx = {
    cloud: { callFunction: async req => { calls.push(req.data); return { result: callResult(req.data) }; } },
    setNavigationBarTitle: a => nav.push({ title: a.title }), redirectTo: a => nav.push({ redirect: a.url }),
    navigateBack: () => nav.push({ back: true }), showToast: a => toasts.push(a.title)
  };
  const loadCommon = () => { const box = { module: { exports: {} }, require: p => require(path.join(root, 'pages/customList', p)), wx, getApp: () => app }; vm.runInNewContext(fs.readFileSync(path.join(root, 'pages/customList/common.js'), 'utf8'), box); return box.module.exports; };
  const common = loadCommon();
  vm.runInNewContext(fs.readFileSync(path.join(root, 'pages/customList/info/info.js'), 'utf8'), { Page: d => { def = d; }, require: () => common, wx });
  const page = { ...def, data: JSON.parse(JSON.stringify(def.data)), setData(p) { Object.assign(this.data, p); } };
  return { page, calls, nav, toasts, app, common };
}

test('info form creates with name and description, then edits and returns', async () => {
  const c = infoPage(() => ({ success: true, listId: 'L9' }));
  c.page.onLoad({ type: 'book' });
  assert.equal(c.page.data.mode, 'create');
  assert.equal(c.nav[0].title, '创建书单');
  c.page.onTitleInput({ detail: { value: ' 东野圭吾 ' } });
  c.page.onDescInput({ detail: { value: ' 一本本读完 ' } });
  await c.page.onSubmit();
  assert.deepEqual({ ...c.calls[0] }, { action: 'create', type: 'book', title: '东野圭吾', description: '一本本读完' });
  assert.equal(c.nav[1].redirect, '/pages/customList/edit/edit?listId=L9&fresh=1');
  // 名称留空 → 用默认名
  const d = infoPage(() => ({ success: true, listId: 'L1' }));
  d.page.onLoad({ type: 'movie' }); await d.page.onSubmit();
  assert.equal(d.calls[0].title, '我的影单');

  const url = c.common.infoUrl({ _id: 'L9', type: 'book', title: '东野 & 圭吾', description: '说明?' });
  const e = infoPage(() => ({ success: true }));
  // 小程序 onLoad 拿到的 query 值仍是编码态，页面自己 decode
  e.page.onLoad(Object.fromEntries(url.split('?')[1].split('&').map(kv => kv.split('='))));
  assert.equal(e.page.data.mode, 'edit');
  assert.equal(e.page.data.title, '东野 & 圭吾');
  assert.equal(e.page.data.description, '说明?');
  e.page.onTitleInput({ detail: { value: '  ' } });
  await e.page.onSubmit();
  assert.equal(e.calls.length, 0, 'edit mode refuses an empty name');
  assert.equal(e.toasts[0], '书单名称不能为空');
  e.page.onTitleInput({ detail: { value: '新名字' } });
  e.page.onDescInput({ detail: { value: '' } });
  await e.page.onSubmit();
  assert.deepEqual({ ...e.calls[0] }, { action: 'rename', listId: 'L9', title: '新名字', description: '' });
  assert.ok(e.nav.some(n => n.back));
  assert.equal(e.app.globalData.customListDirty.L9, true);
});

test('a failed save shows the error and lets the user retry', async () => {
  const f = infoPage(() => ({ success: false, error: '名称或说明语含有不适宜的内容，请修改后再试' }));
  f.page.onLoad({ type: 'movie' });
  await f.page.onSubmit();
  assert.equal(f.page.data.saving, false);
  assert.equal(f.toasts[0], '名称或说明语含有不适宜的内容，请修改后再试');
  assert.ok(!f.nav.some(n => n.redirect));
});

test('a custom list is readable only by its creator', async () => {
  const f = cloudFixture({ openid: 'alice' });
  const { listId } = await f.main({ action: 'create', type: 'movie', title: '私人片单', description: '只给自己看' });
  f.docs.get(listId).items = [{ _id: 'douban_1', title: '霸王别姬', year: '1993' }];
  const mine = await f.main({ action: 'get', listId, openid: 'alice' });
  assert.equal(mine.success, true);
  assert.equal(mine.movies.length, 1);
  assert.equal(mine.list.isOwner, true);
  // 别人拿着 listId：不给条目、不给元信息，提示与「不存在」同一条
  f.docs.get(listId).openid = 'bob';
  for (const event of [{ action: 'get', listId, openid: 'alice' }, { listId }, { action: 'get', listId, marksOnly: true }]) {
    const res = await f.main(event);
    assert.equal(res.success, false);
    assert.equal(res.code, 'PRIVATE');
    assert.deepEqual([...res.movies], []); assert.deepEqual([...res.marks], []);
    assert.equal(res.list, undefined);
    assert.ok(!JSON.stringify(res).includes('霸王别姬') && !JSON.stringify(res).includes('私人片单'));
  }
  // 没有身份（OPENID 为空）同样读不到
  const anon = cloudFixture({ openid: '' });
  const made = await f.main({ action: 'create', type: 'book', title: '书单' });
  anon.docs.set(made.listId, { ...f.docs.get(made.listId) });
  assert.equal((await anon.main({ action: 'get', listId: made.listId })).code, 'PRIVATE');
  assert.equal((await f.main({ action: 'get', listId: 'nope' })).code, 'NOT_FOUND');

  // 开启只读分享后，非创建者可以只读查看（isOwner: false）
  const pub = await f.main({ action: 'setPublic', listId: made.listId, isPublic: true });
  assert.equal(pub.success, true);
  assert.equal(pub.isPublic, true);
  anon.docs.set(made.listId, { ...f.docs.get(made.listId) });
  const shared = await anon.main({ action: 'get', listId: made.listId });
  assert.equal(shared.success, true);
  assert.equal(shared.list.isOwner, false);
  assert.equal(shared.list.isPublic, true);
});

test('list pages gate custom list sharing by isPublic and poster pages stay private', () => {
  for (const page of ['genericList', 'genericBookList']) {
    const list = fs.readFileSync(path.join(root, `pages/${page}/list/list.js`), 'utf8');
    assert.match(list, /if \(cfg\.custom && wx\.hideShareMenu\) wx\.hideShareMenu/);
    assert.match(list, /if \(this\.data\.cfg\.custom && !this\.data\.isPublic\) return \{ title: '标记吧', path: '\/pages\/category\/category' \}/);
    assert.match(list, /if \(this\.data\.cfg\.custom && !this\.data\.isPublic\) return \{ title: '标记吧', query: '' \}/);
    const share = fs.readFileSync(path.join(root, `pages/${page}/share/share.js`), 'utf8');
    assert.match(share, /if \(listId && wx\.hideShareMenu\) wx\.hideShareMenu/);
    assert.match(share, /path: this\._listId \? '\/pages\/category\/category'/);
    // 只看转发函数本身；返回列表页的 reLaunch 是本人站内跳转，带 listId 是对的
    const shareFn = share.slice(share.indexOf('onShareAppMessage()'), share.indexOf('onUnload()'));
    assert.ok(shareFn.length > 0 && !shareFn.includes('listId='), page + ' poster share never carries listId');
  }
});

test('doulist helper parses URLs, subtitles, items, errors and pagination', () => {
  const dl = require(path.join(root, 'cloudfunctions/customList/doulist.js'));
  assert.equal(dl.parseDoulistId('https://www.douban.com/doulist/122613300/'), '122613300');
  assert.equal(dl.parseDoulistId('https://m.douban.com/doulist/122613300/?start=25&sort=seq'), '122613300');
  assert.equal(dl.parseDoulistId('douban://douban.com/doulist/4567890'), '4567890');
  assert.equal(dl.parseDoulistId('分享豆列《影史必看》 https://www.douban.com/doulist/98765432/ （来自豆瓣）'), '98765432');
  assert.equal(dl.parseDoulistId('122613300'), '122613300');
  assert.equal(dl.parseDoulistId('https://movie.douban.com/subject/1292052/'), '');
  assert.equal(dl.parseDoulistId('abc'), '');

  assert.deepEqual(
    dl.parseSubtitle('1941 / 美国 / 剧情 悬疑 / 奥逊·威尔斯 / 奥逊·威尔斯 约瑟夫·科顿'),
    { year: '1941', country: '美国', director: '奥逊·威尔斯' }
  );
  assert.deepEqual(dl.parseSubtitle('2020 / 日本 / 动画'), { year: '2020', country: '日本', director: '' });

  const movie = dl.mapDoulistItem({
    type: 'movie',
    target_id: '1292288',
    title: '公民凯恩',
    subtitle: '1941 / 美国 / 剧情 悬疑 / 奥逊·威尔斯 / 演员',
    cover_url: 'https://img9.doubanio.com/view/photo/large/public/p1474928139.jpg',
    rating: { value: 8.8, count: 137713 },
    url: 'https://movie.douban.com/subject/1292288/'
  });
  assert.equal(movie.doubanId, '1292288');
  assert.equal(movie.title, '公民凯恩');
  assert.equal(movie.year, '1941');
  assert.equal(movie.country, '美国');
  assert.equal(movie.director, '奥逊·威尔斯');
  assert.equal(movie.rating, 8.8);
  assert.equal(movie.ratingCount, 137713);
  assert.equal(movie.from, 'doulist');

  assert.ok(dl.mapDoulistItem({ type: 'tv', target_id: '25845392', title: '黑镜', url: 'https://movie.douban.com/subject/25845392/' }));
  assert.equal(dl.mapDoulistItem({ type: 'book', target_id: '1007305', title: '红楼梦', url: 'https://book.douban.com/subject/1007305/' }), null);
  assert.equal(dl.mapDoulistItem({ type: 'note', target_id: '111', title: '日记' }), null);

  assert.equal(dl.classifyDoubanError(400, { code: 1200, msg: 'doulist_not_existed' }).code, 'NOT_FOUND');
  assert.equal(dl.classifyDoubanError(403, { msg: 'need_permission' }).code, 'PRIVATE');
  assert.equal(dl.classifyDoubanError(0, null).code, 'NETWORK');

  assert.deepEqual(
    dl.planDoulistNextStart({ start: 0, requestedCount: 25, pageLen: 25, total: 500, listCount: 25, maxItems: 200 }),
    { nextStart: 25, done: false, reachedLimit: false, scannedTo: 25 }
  );
  assert.deepEqual(
    dl.planDoulistNextStart({ start: 175, requestedCount: 25, pageLen: 25, total: 500, listCount: 180, maxItems: 200 }),
    { nextStart: null, done: true, reachedLimit: true, scannedTo: 200 }
  );
  assert.deepEqual(
    dl.planDoulistNextStart({ start: 50, requestedCount: 25, pageLen: 25, total: 500, listCount: 200, maxItems: 200 }),
    { nextStart: null, done: true, reachedLimit: true, scannedTo: 75 }
  );
});

test('previewDoulist and importDoulistPage handle metadata, dedupe, movie_facts reuse, and 200 cap', async () => {
  const axiosGet = async (url) => {
    if (url.includes('/doulist/122613300/items')) {
      const m = url.match(/start=(\d+)&count=(\d+)/);
      const start = Number(m[1]);
      const count = Number(m[2]);
      if (start === 0) {
        return {
          status: 200,
          data: {
            start: 0,
            count,
            total: 350,
            items: [
              { type: 'movie', target_id: '1292288', title: '公民凯恩', subtitle: '1941 / 美国 / 剧情 / 奥逊·威尔斯 / 演员', cover_url: 'https://img9.doubanio.com/p1.jpg', rating: { value: 8.8, count: 10000 } },
              { type: 'movie', target_id: '1297294', title: '迷魂记', subtitle: '1958 / 美国 / 悬疑 / 希区柯克 / 演员', cover_url: 'https://img9.doubanio.com/p2.webp', rating: { value: 8.7, count: 20000 } },
              { type: 'book', target_id: '1007305', title: '红楼梦', url: 'https://book.douban.com/subject/1007305/' },
              { type: 'movie', target_id: '1292288', title: '公民凯恩', subtitle: '1941 / 美国 / 剧情 / 奥逊·威尔斯 / 演员' }
            ]
          }
        };
      }
      return { status: 200, data: { start, count, total: 350, items: [] } };
    }
    if (url.endsWith('/doulist/122613300')) {
      return {
        status: 200,
        data: { id: '122613300', title: '影史佳片', desc: '精选说明', category: 'movie', items_count: 350, is_private: false, owner: { name: '影迷甲' } }
      };
    }
    if (url.endsWith('/doulist/222222')) {
      return { status: 200, data: { id: '222222', title: '私密', is_private: true, items_count: 10 } };
    }
    if (url.endsWith('/doulist/999999')) {
      return { status: 400, data: { code: 1200, msg: 'doulist_not_existed' } };
    }
    if (url.includes('doubanio.com')) {
      return { status: 200, data: Buffer.from('jpgbytes') };
    }
    return { status: 404, data: null };
  };

  const f = cloudFixture({
    axiosGet,
    movieFacts: {
      '1292288': { movieIds: ['douban_1292288'], cover: 'cloud://env/covers/1292288.jpg' }
    }
  });

  // preview
  const prev = await f.main({ action: 'previewDoulist', url: 'https://www.douban.com/doulist/122613300/' });
  assert.equal(prev.success, true);
  assert.equal(prev.doulist.title, '影史佳片');
  assert.equal(prev.doulist.owner, '影迷甲');
  assert.equal(prev.doulist.itemsCount, 350);
  assert.equal(prev.doulist.maxImport, 200);
  assert.equal(prev.doulist.truncated, true);

  assert.equal((await f.main({ action: 'previewDoulist', url: 'not-a-url' })).code, 'BAD_URL');
  assert.equal((await f.main({ action: 'previewDoulist', url: '222222' })).code, 'PRIVATE');
  assert.equal((await f.main({ action: 'previewDoulist', url: '999999' })).code, 'NOT_FOUND');

  // 书单不允许导入豆列
  const book = await f.main({ action: 'create', type: 'book', title: '书单' });
  assert.equal((await f.main({ action: 'importDoulistPage', listId: book.listId, doulistId: '122613300', start: 0 })).code, 'MOVIE_ONLY');

  // 影单导入：复用 movie_facts 的 _id 和云封面、转存非库内封面、跳过书和重复
  const movie = await f.main({ action: 'create', type: 'movie', title: '我的影单' });
  const page0 = await f.main({ action: 'importDoulistPage', listId: movie.listId, doulistId: '122613300', start: 0 });
  assert.equal(page0.success, true);
  assert.equal(page0.added, 2);
  assert.equal(page0.skipped, 1);
  assert.equal(page0.nonMovieSkipped, 1);
  assert.equal(page0.count, 2);
  const stored = f.docs.get(movie.listId).items;
  assert.equal(stored[0]._id, 'douban_1292288');
  assert.equal(stored[0].cover, 'cloud://env/covers/1292288.jpg');
  assert.equal(stored[1]._id, 'cm_1297294');
  assert.equal(stored[1].cover, 'cloud://test/custom_list_covers/movie_1297294.jpg');
  assert.equal(f.uploaded.length, 1, 'only non-cloud cover is mirrored');

  // 已满 200 部时直接停止，不再请求豆瓣
  f.docs.get(movie.listId).items = Array.from({ length: 200 }, (_, i) => ({ _id: `m_${i}`, doubanId: String(10000 + i), title: `片${i}` }));
  const full = await f.main({ action: 'importDoulistPage', listId: movie.listId, doulistId: '122613300', start: 0 });
  assert.equal(full.success, true);
  assert.equal(full.added, 0);
  assert.equal(full.done, true);
  assert.equal(full.reachedLimit, true);
});

test('add page doulist flow previews and imports pages with progress and dirty flag', async () => {
  let def; const calls = []; const app = { globalData: {} };
  const wx = {
    cloud: {
      callFunction: async req => {
        calls.push(req.data);
        if (req.data.action === 'get') return { result: { success: true, movies: [], list: { _id: 'L1', type: 'movie', title: '影单' } } };
        if (req.data.action === 'previewDoulist') {
          return { result: { success: true, doulist: { id: '122613300', title: '影史佳片', owner: '甲', itemsCount: 50, maxImport: 50, truncated: false } } };
        }
        if (req.data.action === 'importDoulistPage') {
          if (req.data.start === 0) {
            return { result: { success: true, added: 25, skipped: 0, nonMovieSkipped: 0, overflow: 0, count: 25, addedIds: ['a'], addedDoubanIds: ['1'], scannedTo: 25, nextStart: 25, done: false, reachedLimit: false } };
          }
          return { result: { success: true, added: 20, skipped: 3, nonMovieSkipped: 2, overflow: 0, count: 45, addedIds: ['b'], addedDoubanIds: ['2'], scannedTo: 50, nextStart: null, done: true, reachedLimit: false } };
        }
        return { result: { success: true } };
      }
    },
    setNavigationBarTitle() {}, showToast() {}, navigateBack() {}
  };
  const commonBox = { module: { exports: {} }, require: p => require(path.join(root, 'pages/customList', p)), wx, getApp: () => app };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'pages/customList/common.js'), 'utf8'), commonBox);
  const common = commonBox.module.exports;
  vm.runInNewContext(fs.readFileSync(path.join(root, 'pages/customList/add/add.js'), 'utf8'), {
    Page: d => { def = d; },
    require: p => (p === '../common.js' ? common : { getThemeConfig: () => ({}), getThumbnailUrl: u => u, loadThemeItems: async () => [] }),
    wx,
    setTimeout: fn => { fn(); return 0; },
    clearTimeout() {}
  });
  const page = { ...def, data: JSON.parse(JSON.stringify(def.data)), setData(p) { Object.assign(this.data, p); } };
  await page.onLoad({ listId: 'L1', type: 'movie', mode: 'doulist' });
  assert.equal(page.data.tab, 'doulist');
  page.onDoulistUrlInput({ detail: { value: 'https://www.douban.com/doulist/122613300/' } });
  await page.onPreviewDoulist();
  assert.equal(page.data.doulistPreview.id, '122613300');
  assert.equal(page.data.doulistImportCap, 50);
  await page.onStartDoulistImport();
  assert.equal(page.data.doulistImporting, false);
  assert.equal(page.data.doulistDone, true);
  assert.equal(page.data.count, 45);
  assert.equal(page.data.room, 155);
  assert.equal(page.data.doulistSummary.added, 45);
  assert.equal(page.data.doulistSummary.skipped, 3);
  assert.equal(page.data.doulistSummary.nonMovieSkipped, 2);
  assert.equal(app.globalData.customListDirty.L1, true);

  // 书单模式不会打开 doulist tab
  const bookPage = { ...def, data: JSON.parse(JSON.stringify(def.data)), setData(p) { Object.assign(this.data, p); } };
  await bookPage.onLoad({ listId: 'L2', type: 'book', mode: 'doulist' });
  assert.equal(bookPage.data.tab, 'rank');
});

test('moveItem supports arbitrary toIndex for drag-to-reorder', async () => {
  const f = cloudFixture({ openid: 'u1' });
  const created = await f.main({ action: 'create', type: 'movie', title: '排序测试' });
  f.docs.get(created.listId).items = [
    { _id: 'm1', title: 'A' },
    { _id: 'm2', title: 'B' },
    { _id: 'm3', title: 'C' },
    { _id: 'm4', title: 'D' },
  ];
  const r1 = await f.main({ action: 'moveItem', listId: created.listId, id: 'm1', toIndex: 2 });
  assert.equal(r1.success, true);
  assert.deepEqual(f.docs.get(created.listId).items.map(i => i._id), ['m2', 'm3', 'm1', 'm4']);

  // 越界目标索引会被安全钳制到两端
  await f.main({ action: 'moveItem', listId: created.listId, id: 'm4', toIndex: -5 });
  assert.deepEqual(f.docs.get(created.listId).items.map(i => i._id), ['m4', 'm2', 'm3', 'm1']);
});

test('edit page supports drag-to-reorder and select-all batch removal', async () => {
  let def; const calls = []; const app = { globalData: {} };
  const wx = {
    cloud: {
      callFunction: async req => {
        calls.push(req.data);
        if (req.data.action === 'get') {
          return {
            result: {
              success: true,
              list: { _id: 'L1', type: 'movie', title: '我的影单', isOwner: true },
              movies: [
                { _id: 'm1', title: '片一', cover: '' },
                { _id: 'm2', title: '片二', cover: '' },
                { _id: 'm3', title: '片三', cover: '' },
              ],
            },
          };
        }
        if (req.data.action === 'removeItems') return { result: { success: true, count: 0 } };
        return { result: { success: true } };
      },
    },
    getWindowInfo: () => ({ windowHeight: 800 }),
    createSelectorQuery: () => {
      const q = {
        select: () => ({ boundingClientRect: () => q }),
        selectViewport: () => ({ scrollOffset: () => q }),
        exec: cb => cb([{ height: 80 }, { scrollTop: 0 }, { height: 1000 }]),
      };
      return q;
    },
    setNavigationBarTitle() {}, showToast() {}, showLoading() {}, hideLoading() {}, vibrateShort() {},
  };
  const commonBox = { module: { exports: {} }, require: p => require(path.join(root, 'pages/customList', p)), wx, getApp: () => app };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'pages/customList/common.js'), 'utf8'), commonBox);
  const common = commonBox.module.exports;
  vm.runInNewContext(fs.readFileSync(path.join(root, 'pages/customList/edit/edit.js'), 'utf8'), {
    Page: d => { def = d; },
    require: p => (p === '../common.js' ? common : { getThumbnailUrl: u => u }),
    wx,
    setInterval, clearInterval, setTimeout, clearTimeout,
  });
  const page = { ...def, data: JSON.parse(JSON.stringify(def.data)), setData(p) { Object.assign(this.data, p); } };
  page.onLoad({ listId: 'L1' });
  await page.load();
  assert.deepEqual(page.data.items.map(i => i._id), ['m1', 'm2', 'm3']);

  // 拖拽第 0 项往下移 2 行（160px）到末尾
  page.onDragStart({ currentTarget: { dataset: { index: 0 } }, touches: [{ clientY: 200 }] });
  assert.equal(page.data.dragging, true);
  assert.equal(page.data.dragRowH, 80);
  page.onDragMove({ touches: [{ clientY: 360 }] });
  assert.equal(page.data.dragIdx, 2);
  page.onDragEnd();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(page.data.dragging, false);
  assert.deepEqual(page.data.items.map(i => i._id), ['m2', 'm3', 'm1']);
  assert.deepEqual({ ...calls.find(c => c.action === 'moveItem') }, { action: 'moveItem', listId: 'L1', id: 'm1', toIndex: 2 });
  assert.equal(app.globalData.customListDirty.L1, true);

  // 批量移除：全选、取消单选、再次全选、取消全选、移除全部
  page.onToggleSelecting();
  assert.equal(page.data.selecting, true);
  assert.equal(page.data.allSelected, false);
  page.onToggleSelectAll();
  assert.equal(page.data.allSelected, true);
  assert.equal(page.data.selectedCount, 3);
  page.onToggleItem({ currentTarget: { dataset: { id: 'm2' } } });
  assert.equal(page.data.allSelected, false);
  assert.equal(page.data.selectedCount, 2);
  page.onToggleSelectAll();
  assert.equal(page.data.allSelected, true);
  assert.equal(page.data.selectedCount, 3);
  page.onToggleSelectAll();
  assert.equal(page.data.allSelected, false);
  assert.equal(page.data.selectedCount, 0);
  page.onToggleSelectAll();
  await page.remove(Object.keys(page.data.selectedMap));
  assert.equal(page.data.items.length, 0);
  assert.equal(page.data.selecting, false);
  assert.equal(page.data.allSelected, false);
});
