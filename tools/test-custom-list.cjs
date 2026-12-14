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

test('annual movie lists have a separate quota and legacy movie lists use the standard quota', async () => {
  const f = cloudFixture();
  const standard = await f.main({ action: 'create', type: 'movie' });
  delete f.docs.get(standard.listId).format;
  const annual = await f.main({ action: 'create', type: 'movie', format: 'annual' });
  assert.equal(annual.list.title, `${new Date().getFullYear()} 个人年度影单`);
  assert.equal((await f.main({ action: 'create', type: 'movie', format: 'annual' })).code, 'QUOTA');
  assert.equal((await f.main({ action: 'create', type: 'movie', format: 'standard' })).code, 'QUOTA');
  assert.equal((await f.main({ action: 'create', type: 'book', format: 'annual' })).success, false);
  const mine = await f.main({ action: 'mine' });
  assert.deepEqual(Array.from(mine.lists, list => list.format), ['standard', 'annual']);
  const cached = await f.main({ action: 'get', listId: annual.listId, marksOnly: true });
  assert.equal(cached.list.format, 'annual');
  assert.equal(cached.list.isOwner, true);
});

test('annual item notes preserve the original movie, validate ownership, and can be cleared', async () => {
  const f = cloudFixture({
    secCheck: ({ content }) => ({ result: { suggest: content.includes('违规') ? 'risky' : 'pass' } })
  });
  const standard = await f.main({ action: 'create', type: 'movie' });
  const { listId } = await f.main({ action: 'create', type: 'movie', format: 'annual' });
  const movie = { _id: 'm1', title: '霸王别姬', year: '1993', doubanId: '1291546' };
  await f.main({ action: 'addItems', listId, items: [movie, { _id: 'm2', title: '花样年华' }] });
  const note = {
    action: 'updateItemNote', listId, id: 'm1',
    noteTitle: ' 年度最喜爱电影 ', noteDescription: ' 值得重看'.repeat(130)
  };
  assert.equal((await f.main({ ...note, listId: standard.listId })).code, 'ANNUAL_ONLY');
  assert.equal((await f.main({ ...note, noteTitle: '违规' })).code, 'SEC_CHECK');
  assert.equal(f.docs.get(listId).items[0].noteTitle, undefined);
  assert.equal((await f.main(note)).success, true);
  const list = f.docs.get(listId);
  assert.equal(list.items[0].noteDescription.length, 500);
  const rev = list.rev;
  await f.main(note);
  assert.equal(list.rev, rev);

  await f.main({ action: 'moveItem', listId, id: 'm1', toIndex: 1 });
  const updated = (await f.main({ action: 'get', listId })).movies[1];
  assert.equal(updated.noteTitle, '年度最喜爱电影');
  assert.equal(updated.title, movie.title);
  assert.equal(updated.doubanId, movie.doubanId);
  assert.equal(updated.rank, 2);
  const allAwards = Array.from({ length: 20 }, (_, i) => 'award-' + (i + 1));
  assert.equal((await f.main({ ...note, awardIds: ['award-21'] })).code, 'INVALID_AWARD');
  assert.equal((await f.main({ ...note, awardIds: allAwards })).success, true);
  assert.equal((await f.main({ ...note, id: 'm2', awardIds: ['award-3'] })).code, 'AWARD_TAKEN');
  await f.main(note);
  assert.deepEqual(Array.from((await f.main({ action: 'get', listId })).movies[1].awardIds), allAwards);
  await f.main({ ...note, awardIds: [] });
  assert.equal((await f.main({ ...note, id: 'm2', awardIds: ['award-3'] })).success, true);
  list.openid = 'bob';
  assert.equal((await f.main(note)).code, 'FORBIDDEN');
  list.openid = 'alice';
  assert.equal((await f.main({ ...note, noteTitle: '', noteDescription: '' })).success, true);
  assert.equal(list.items[1].noteDescription, '');
  await f.main({ action: 'removeItems', listId, ids: ['m1'] });
  assert.equal((await f.main(note)).code, 'ITEM_NOT_FOUND');
  assert.equal(list.items.length, 1);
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

test('annual creation and item editing submit the right format and note fields', async () => {
  const f = infoPage(() => ({ success: true, listId: 'annual1' }));
  f.page.onLoad({ type: 'movie', format: 'annual' });
  await f.page.onSubmit();
  assert.equal(f.calls[0].format, 'annual');
  assert.match(f.calls[0].title, /^\d{4} 个人年度影单$/);

  const edit = infoPage(({ action }) => action === 'get' ? {
    success: true,
    list: { isOwner: true, format: 'annual' },
    movies: [{ _id: 'm1', title: '电影 A & B', noteTitle: '年度最喜爱电影', noteDescription: '看了三遍？' }]
  } : { success: true });
  await edit.page.onLoad({ listId: 'annual1', itemId: 'm1' });
  assert.equal(edit.page.data.movieTitle, '电影 A & B');
  assert.equal(edit.page.data.title, '年度最喜爱电影');
  assert.equal(edit.page.data.description, '看了三遍？');
  assert.equal(edit.page.data.descMax, 500);
  edit.page.onTitleInput({ detail: { value: '  年度最佳  ' } });
  edit.page.onDescInput({ detail: { value: '' } });
  await edit.page.onSubmit();
  assert.deepEqual({ ...edit.calls[1] }, {
    action: 'updateItemNote', listId: 'annual1', id: 'm1', noteTitle: '年度最佳', noteDescription: ''
  });
  assert.equal(edit.app.globalData.customListDirty.annual1, true);
  assert.ok(edit.nav.some(entry => entry.back));

  const local = infoPage(({ action }) => action === 'get' ? {
    success: true,
    list: { isOwner: true, format: 'annual', local: true },
    movies: [{ _id: 'm1', title: '电影 A & B', noteRating: 3.5, noteReview: '每日电影里的评语' }]
  } : { success: true });
  await local.page.onLoad({ listId: 'preview-fixture', itemId: 'm1' });
  assert.equal(local.page.data.descMax, 500);
  assert.equal(local.page.data.noteRating, 3.5);
  assert.equal(local.page.data.noteReview, '每日电影里的评语');
  local.page.onRatingChange({ detail: { value: '9' } });
  local.page.onReviewInput({ detail: { value: ' ' + '评'.repeat(505) } });
  local.page.onDescInput({ detail: { value: '好'.repeat(505) } });
  await local.page.onSubmit();
  assert.equal(local.calls[1].noteDescription.length, 500);
  assert.equal(local.calls[1].noteReview.length, 500);
  assert.equal(local.calls[1].noteRating, 4.5);

  const multi = infoPage(({ action, awardIds }) => action === 'get' ? {
    success: true, list: { isOwner: true, format: 'annual' },
    movies: [{ _id: 'm1', title: '电影 A', awardIds: ['award-1'] }, { _id: 'm2', awardIds: ['award-4'] }]
  } : { success: true, awardIds });
  await multi.page.onLoad({ listId: 'annual1', itemId: 'm1' });
  assert.equal(multi.page.data.awardOptions.length, 20);
  for (const id of ['award-2', 'award-3', 'award-4']) multi.page.onPickAward({ currentTarget: { dataset: { id } } });
  assert.equal(multi.page.data.chosenText, '年度最爱 · 最感动 · 最惊喜');
  await multi.page.onSubmit();
  assert.deepEqual(Array.from(multi.calls[1].awardIds), ['award-1', 'award-2', 'award-3']);

  const award = infoPage(({ action }) => action === 'get' ? {
    success: true,
    list: { isOwner: true, format: 'annual', local: true, awards: [{ id: 'award-1', name: '年度最佳电影' }] },
    movies: []
  } : { success: true });
  await award.page.onLoad({ listId: 'preview-fixture', awardId: 'award-1' });
  assert.equal(award.page.data.title, '年度最佳电影');
  award.page.onTitleInput({ detail: { value: ' 年度最惊喜 ' } });
  await award.page.onSubmit();
  assert.deepEqual({ ...award.calls[1] }, {
    action: 'renameAward', listId: 'preview-fixture', awardId: 'award-1', name: '年度最惊喜'
  });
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
    const source = page === 'genericList' ? 'createListPage.js' : 'list.js';
    const list = fs.readFileSync(path.join(root, `pages/${page}/list/${source}`), 'utf8');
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

test('cached custom lists get their format and permissions from the current cloud response', async () => {
  let response;
  const movies = [{ _id: 'm1', title: '霸王别姬', noteTitle: '年度最喜爱电影' }];
  const requests = [];
  const wx = {
    getStorageSync: () => ({ ts: Date.now(), data: movies, version: 'annual1:3' }),
    cloud: { callFunction: async ({ data }) => { requests.push(data); return { result: response }; } }
  };
  const box = {
    module: { exports: {} },
    require: id => id === './localAnnualList.js' ? require('../utils/localAnnualList.js') : { trackThemeOpen() {} },
    wx
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'utils/dataLoader.js'), 'utf8'), box);
  const loader = box.module.exports;
  const meta = { format: 'annual', isOwner: true, title: '本年度精选' };
  response = { success: true, movies: [], marks: [], listVersion: 'annual1:3', list: meta };
  const result = await loader.loadMoviesData('customMovie', 'alice', false, { listId: 'annual1' });
  assert.equal(result.movies, movies);
  assert.equal(result.meta, meta);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].marksOnly, true);

  response = { success: false, error: '仅创建者本人可见' };
  await assert.rejects(loader.loadMoviesData('customMovie', '', false, { listId: 'annual1' }), /仅创建者本人可见/);
  assert.equal(requests[2].marksOnly, undefined);
});

test('the hardcoded account can import daily movie notes into a local annual list alongside an old cloud list', async () => {
  const previousWx = global.wx;
  const previousGetApp = global.getApp;
  const storage = new Map();
  const calls = [];
  const navigation = [];
  const app = { globalData: { openid: 'ozCMC7vB3JQinqbeqyXzY_7TwSMo' } };
  global.getApp = () => app;
  global.wx = {
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    removeStorageSync: key => storage.delete(key),
    setNavigationBarTitle() {}, showLoading() {}, hideLoading() {}, showToast() {},
    navigateBack() { navigation.push('back'); },
    cloud: { callFunction: async ({ name, data }) => {
      if (name === 'syncAnnualList') {
        const local = storage.get('preview_annual_movie_list');
        return { result: { success: true, rev: data.action === 'load' ? local?.cloudRev || 0 : data.rev + 1, list: local } };
      }
      calls.push(data.action);
      if (name === 'syncDailyLog') {
        assert.deepEqual({ ...data }, { action: 'getAll', theme: 'movie' });
        return { result: { success: true, days: [
          { date: '2026-06-01', entries: [{ ts: 1, meta: { title: '片三', doubanId: '3', rating: 2, note: '旧评语' } }] },
          { date: '2026-12-01', entries: [
            { ts: 2, meta: { title: '片二', doubanId: '2', rating: 4 } },
            { ts: 3, meta: { title: '片三', doubanId: '3', rating: 4.5, note: '新的完整评语'.repeat(24), platform: { douban: '8.8' } } }
          ] }
        ] } };
      }
      if (data.action === 'mine') {
        return { result: { success: true, lists: [{ _id: 'standard', type: 'movie' }], quota: { movie: 1, book: 1 } } };
      }
      return { result: { success: false, code: 'QUOTA', error: '每人只能创建 1 份影单' } };
    } }
  };
  try {
    const { callList, buildCards } = require('../pages/customList/common.js');
    const loader = require('../utils/dataLoader.js');
    const annual = { type: 'movie', format: 'annual', title: '年度精选' };
    const { listId } = await callList('create', annual);
    await assert.rejects(callList('create', annual), /已有个人年度影单/);
    const empty = await callList('get', { listId });
    assert.equal(empty.list.awards.length, 20);
    assert.deepEqual(empty.list.awards.slice(0, 5).map(it => it.name), ['年度最爱', '最感动', '最惊喜', '最失望', '最遗憾']);
    assert.equal(new Set(empty.list.awards.map(it => it.name)).size, 20);
    assert.equal(empty.movies.length, 0);
    // 上一版预览已写入 personalAwards，旧奖、改名、同片多奖和单片文案一起初始化。
    const storeKey = 'preview_annual_movie_list';
    const old = {
      _id: listId, title: annual.title, description: '今年的电影', personalAwards: true,
      awards: [{ id: 'award-1', name: '年度最佳电影' }, { id: 'award-2', name: '我的自定义奖' }],
      items: [{ _id: 'old', awardIds: ['award-1', 'award-2'], title: '已有获奖电影', cover: 'old.jpg', noteReview: '旧评语' }],
    };
    storage.set(storeKey, old);
    const resetSummary = (await callList('mine')).lists[0];
    assert.equal(resetSummary._id, listId);
    assert.equal(resetSummary.count, 0);
    assert.deepEqual(resetSummary.covers, []);
    const reset = await callList('get', { listId });
    assert.deepEqual(reset.list.awards, empty.list.awards);
    assert.equal(reset.list.description, old.description);
    assert.equal(reset.list.title, old.title);
    assert.deepEqual(reset.movies, []);
    assert.deepEqual(storage.get(storeKey).items, []);
    await callList('addItems', { listId, items: [{ _id: 'movie-1', title: '片一' }, { doubanId: '2', title: '片二' }] });
    const note = { id: 'movie-1', noteTitle: '年度最喜爱电影', noteDescription: '值得重看'.repeat(128) };
    await callList('updateItemNote', { listId, ...note });
    await callList('moveItem', { listId, id: 'movie-1', to: 'down' });
    const result = await loader.loadMoviesData('customMovie', null, false, { listId }, { silent: true });
    assert.equal(result.meta.title, '年度精选');
    assert.deepEqual(result.movies.map(item => item.title), ['片二', '片一']);
    assert.equal(result.movies[1].noteTitle, note.noteTitle);
    assert.equal(result.movies[1].noteDescription, note.noteDescription.slice(0, 500));
    const mine = await callList('mine');
    assert.deepEqual(buildCards(mine.lists, mine.quota).map(card => card.list && card.list._id), ['standard', listId, null]);
    assert.deepEqual(calls, ['mine', 'mine']);

    let picker;
    const addDir = path.join(root, 'pages/customList/add');
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
    const subpackageDirs = manifest.subpackages.map(pkg => path.join(root, pkg.root) + path.sep);
    assert.ok(manifest.pages.includes('pages/customList/add/add'));
    vm.runInNewContext(fs.readFileSync(path.join(addDir, 'add.js'), 'utf8'), {
      Page: value => { picker = { ...value, setData(patch) { Object.assign(this.data, patch); } }; },
      require: request => {
        const dependency = path.resolve(addDir, request);
        assert.ok(!subpackageDirs.some(dir => dependency.startsWith(dir)), `Main-package add page cannot load ${request}`);
        return require(dependency);
      },
      wx: global.wx, setTimeout, clearTimeout
    });
    const awardId = empty.list.awards[2].id;
    await picker.onLoad({ listId, type: 'movie', mode: 'daily', awardId });
    assert.equal(picker.data.dailyItems.length, 2);
    assert.equal(picker.data.dailyItems[0].title, '片三');
    assert.match(picker.data.dailyItems[0].sub, /4\.5 星/);
    assert.equal(picker.data.dailyItems[1].added, false);
    assert.match(picker.data.dailyItems[1].awardHint, /可再选/);
    picker.onDailyFilter({ detail: { value: '片三' } });
    assert.equal(picker.data.dailyItems.length, 1);
    picker.onPickToggle({ currentTarget: { dataset: { id: 'cm_3' } } });
    await picker.onAddSelected();
    assert.deepEqual(navigation, ['back']);
    const imported = (await callList('get', { listId })).movies.at(-1);
    assert.equal(imported.awardId, awardId);
    assert.equal(imported.noteRating, 4.5);
    assert.equal(imported.rating, 8.8);
    assert.equal(imported.noteReview, '新的完整评语'.repeat(24));
    assert.equal(imported.noteDescription, '');
    await callList('renameAward', { listId, awardId, name: '年度最佳惊悚电影' });
    assert.equal((await callList('get', { listId })).movies.at(-1).noteTitle, '年度最佳惊悚电影');
    // 同一部电影可再领一个奖，按豆瓣 ID 跨来源匹配，保留导入的评语和评分。
    const other = empty.list.awards[3].id;
    const assign = (id, movie) => callList('assignAward', { listId, awardId: id, movie });
    await assign(other, { _id: 'rank-3', doubanId: '3', title: imported.title });
    await assign(other, imported);
    const dual = await callList('get', { listId });
    assert.equal(dual.list.count, 3);
    assert.deepEqual(dual.movies.at(-1).awardIds, [awardId, other]);
    assert.equal(dual.movies.at(-1).awardNames[1], empty.list.awards[3].name);
    assert.equal(dual.movies.at(-1).noteReview, imported.noteReview);
    assert.equal(dual.movies.at(-1).noteRating, 4.5);
    // 把同片的第二个奖拖到列表首位，首个奖仍可独立留在其他电影之后。
    const { annualEntries } = require('../utils/annualView.js');
    const { paginate } = require('../utils/annualMoviePoster.js');
    await callList('moveAward', { listId, awardId: other, toIndex: 0 });
    const reordered = await callList('get', { listId });
    const rows = annualEntries(reordered.movies);
    assert.equal(reordered.list.awards[0].id, other);
    assert.equal(reordered.movies.length, 3);
    assert.deepEqual(rows.map(row => row.awardId), [other, 'award-1', 'award-2', awardId]);
    assert.equal(new Set(rows.map(row => row.rowKey)).size, 4);
    assert.equal(rows[0]._id, rows[3]._id);
    assert.equal(rows[0].noteReview, imported.noteReview);
    assert.equal(rows[3].noteRating, 4.5);
    assert.deepEqual(paginate('影单', '', reordered.movies, 'cover')[0].map(row => row.noteTitle),
      rows.map(row => row.noteTitle));
    assert.equal(paginate('影单', '', reordered.movies, 'card').length, 3);
    await assert.rejects(callList('moveAward', { listId, awardId: other, toIndex: 20 }), /奖项顺序/);
    await assert.rejects(callList('moveAward', { listId, awardId: 'missing', toIndex: 1 }), /奖项顺序/);
    await callList('moveAward', { listId, awardId: other, toIndex: 3 });
    assert.deepEqual((await callList('get', { listId })).list.awards, dual.list.awards);
    const third = empty.list.awards[4].id;
    await assign(third, imported);
    assert.deepEqual((await callList('get', { listId })).movies.at(-1).awardIds, [awardId, other, third]);
    await assert.rejects(callList('updateItemNote', { listId, id: imported._id, awardIds: ['award-1'] }), /已被其他电影/);
    await callList('clearAward', { listId, awardId: third, id: imported._id });
    assert.equal((await callList('get', { listId })).movies.find(m => m._id === 'movie-1').noteTitle, note.noteTitle);
    await callList('renameAward', { listId, awardId: other, name: '第二个奖' });
    await picker.loadExisting();
    assert.equal(picker.pickerStatus('', '3').awardHint, '当前获奖电影');
    await callList('clearAward', { listId, awardId, id: imported._id });
    const promoted = (await callList('get', { listId })).movies.at(-1);
    assert.equal(promoted.awardId, other);
    assert.equal(promoted.noteTitle, '第二个奖');
    assert.equal(promoted.noteReview, imported.noteReview);
    await picker.loadExisting();
    picker.onTab({ currentTarget: { dataset: { tab: 'existing' } } });
    picker.onPickToggle({ currentTarget: { dataset: { id: 'cm_3' } } });
    await picker.onAddSelected();
    assert.deepEqual((await callList('get', { listId })).movies.at(-1).awardIds, [other, awardId]);
    const replaced = await callList('assignAward', {
      listId, awardId, movie: { _id: 'replacement', title: '新获奖电影', from: 'search' }
    });
    assert.equal(replaced.success, true);
    const withReplacement = await callList('get', { listId });
    assert.equal(withReplacement.movies.length, 4);
    assert.equal(withReplacement.movies[3].noteReview, imported.noteReview);
    assert.equal(withReplacement.movies[3].noteTitle, '第二个奖');
    await callList('clearAward', { listId, awardId: other, id: imported._id });
    assert.equal(withReplacement.movies[2].noteTitle, '年度最佳惊悚电影');
    assert.equal(withReplacement.movies[2].noteReview, '');
    await callList('removeItems', { listId, ids: ['replacement'] });
    assert.equal((await callList('get', { listId })).list.awards.length, 20);
    await callList('assignAward', { listId, awardId, movie: imported });
    await picker.loadExisting();

    assert.equal(picker.data.maxItems, 20);
    assert.equal(picker.data.room, 1, 'an awarded movie can be replaced');
    const moreMovies = Array.from({ length: 19 }, (_, i) => ({
      title: `补选电影 ${i + 1}`, doubanId: String(1000 + i), from: 'search',
    }));
    const filled = await picker.addItems(moreMovies);
    assert.equal(filled.added, 17);
    assert.equal(filled.overflow, 2);
    assert.equal(picker.data.count, 20);
    assert.equal(picker.data.room, 0);
    assert.equal(picker.isInList('', moreMovies.at(-1).doubanId), false);
    const previous = storage.get(storeKey);
    storage.set(storeKey, { ...previous, items: [...previous.items, { _id: 'legacy-extra', title: '旧片单中的电影' }] });
    const overCapacity = await callList('addItems', { listId, items: [{ _id: 'new-extra', title: '新电影' }] });
    assert.equal(overCapacity.added, 0);
    assert.equal(overCapacity.count, 21);
    assert.equal(storage.get(storeKey).items.at(-1)._id, 'legacy-extra');

    // 更早的无奖项版本直接从详情进入也会重置，之后的新选择、改名和文案应保留。
    const legacy = { _id: listId, title: old.title, description: old.description, items: old.items };
    storage.set(storeKey, legacy);
    const migrated = await loader.loadMoviesData('customMovie', null, false, { listId }, { silent: true });
    assert.deepEqual(migrated.meta.awards, empty.list.awards);
    assert.deepEqual(migrated.movies, []);
    await callList('assignAward', { listId, awardId, movie: imported });
    await callList('renameAward', { listId, awardId, name: '重新选奖' });
    assert.equal((await callList('mine')).lists[0].count, 1);
    const reopened = await callList('get', { listId });
    assert.equal(reopened.movies[0].noteTitle, '重新选奖');
    assert.equal(reopened.movies[0].noteReview, imported.noteReview);

    storage.set(storeKey, old);
    app.globalData.openid = 'another-user';
    await assert.rejects(callList('get', { listId }), /仅创建者/);
    await assert.rejects(loader.loadMoviesData('customMovie', null, false, { listId }, { silent: true }), /仅创建者/);
    assert.equal((await callList('mine')).lists.length, 1);
    await assert.rejects(callList('create', annual), { code: 'QUOTA' });
    assert.deepEqual(storage.get(storeKey), old);
    assert.deepEqual(calls, ['mine', 'mine', 'getAll', 'mine', 'mine', 'create']);
  } finally {
    global.wx = previousWx;
    global.getApp = previousGetApp;
  }
});

test('年度影单使用沉浸式入口，奖项可拖动，取消拖动不写入', async () => {
  const common = require('../pages/customList/common.js');
  assert.match(common.listUrl({ type: 'movie', format: 'annual', _id: 'local-annual-1' }),
    /^\/pages\/genericList\/annual\/annual\?theme=customMovie&listId=local-annual-1/);
  assert.match(common.listUrl({ type: 'movie', _id: 'regular' }), /^\/pages\/genericList\/list\/list\?/);
  const calls = [];
  let page;
  vm.runInNewContext(fs.readFileSync(path.join(root, 'pages/customList/edit/edit.js'), 'utf8'), {
    Page: def => { page = { ...def, setData(patch) { Object.assign(this.data, patch); } }; },
    require: name => name !== '../common.js' ? {} : {
      ...common, callList: async (action, data) => calls.push({ action, ...data }), markDirty() {}
    },
    wx: { pageScrollTo() {} }
  });
  const awards = [{ id: 'a', movie: { _id: 'film' } }, { id: 'b' }, { id: 'c', movie: { _id: 'film' } }];
  page.setData({ localList: true, listId: 'local-annual-1', awards });
  await page.onToggleAwardSort();
  const drag = () => {
    page.onDragStart({ currentTarget: { dataset: { index: 0 } }, touches: [{ clientY: 200 }] });
    page.onDragMove({ touches: [{ clientY: 362 }] });
  };
  drag();
  page.onDragCancel();
  assert.equal(calls.length, 0);
  assert.equal(page.data.dragging, false);
  drag();
  await page.onDragEnd();
  assert.deepEqual(calls, [{ action: 'moveAward', listId: 'local-annual-1', awardId: 'a', toIndex: 2 }]);
  assert.deepEqual(page.data.awards.map(a => a.id), ['b', 'c', 'a']);
  assert.deepEqual(page.data.emptyAwards.map(a => a.id), ['b']);
  await page.onToggleAwardSort();
  assert.equal(page.data.sortingAwards, false);
});

test('annual list titles and award actions keep custom names and confirm before removal', async () => {
  const { annualHeading } = require('../utils/annualView.js');
  assert.deepEqual(annualHeading('2026  我的年度影单'), { year: '2026', name: '我的年度影单' });
  assert.deepEqual(annualHeading('2046号放映厅'), { year: '', name: '2046号放映厅' });
  let page, sheet, modal, link, removed;
  const wx = {
    showActionSheet: options => { sheet = options; },
    showModal: options => { modal = options; },
    navigateTo: ({ url }) => { link = url; },
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'pages/customList/edit/edit.js'), 'utf8'), {
    Page: def => { page = def; }, wx, require: () => ({
      ...require('../utils/annualView.js'), TYPE_META: { movie: {} }, markDirty() {},
      callList: async (action, payload) => { removed = { action, ...payload }; }
    })
  });
  page.data.listId = 'mine';
  page.data.awards = [{ id: 'a1', movie: { _id: 'm1', title: '龙猫' } }];
  page.load = async () => {};
  page.onAwardMore({ currentTarget: { dataset: { awardId: 'a1' } } });
  sheet.success({ tapIndex: 0 });
  assert.match(link, /listId=mine&awardId=a1/);
  sheet.success({ tapIndex: 1 });
  assert.match(modal.content, /龙猫/);
  modal.success({ confirm: false });
  assert.equal(removed, undefined);
  await modal.success({ confirm: true });
  assert.deepEqual(removed, { action: 'clearAward', listId: 'mine', id: 'm1', awardId: 'a1' });
});

test('年度影单按影单记住评分和评语，两个开关互不影响', () => {
  const { readAnnualVisibility, toggleAnnualVisibility } = require('../utils/annualView.js');
  const map = new Map();
  const api = { getStorageSync: k => map.get(k), setStorageSync: (k, v) => map.set(k, v) };
  const initial = readAnnualVisibility(api, 'a');
  assert.deepEqual(initial, { rating: true, review: true });
  const next = toggleAnnualVisibility(api, 'a', initial, 'rating');
  assert.deepEqual(readAnnualVisibility(api, 'a'), { rating: false, review: true });
  toggleAnnualVisibility(api, 'a', next, 'review');
  assert.deepEqual(readAnnualVisibility(api, 'a'), { rating: false, review: false });
  assert.deepEqual(readAnnualVisibility(api, 'b'), initial);
});

test('annual poster pages include every selected movie and export their personal notes', async () => {
  const poster = require('../utils/annualMoviePoster.js');
  const { loadAnnualPosterCovers } = require('../utils/annualPosterCovers.js');
  const firstParagraph = '好'.repeat(242);
  const secondParagraph = '看'.repeat(257);
  const longDescription = firstParagraph + '\n' + secondParagraph;
  const longReview = '评'.repeat(500);
  const movies = Array.from({ length: 9 }, (_, i) => ({
    _id: `m${i}`, title: `电影 ${i + 1}`, year: '2026', noteTitle: '年度最喜爱电影',
    noteDescription: i === 8 ? longDescription : '选片推荐',
    noteReview: i === 8 ? longReview : '',
    noteRating: i === 8 ? 4.5 : 0,
    cover: `wxfile://movie-${i}.jpg`
  }));
  const meta = { format: 'annual', title: '我的年度影单', description: '这一年的好电影' };
  const DataLoader = {
    queryOptions: () => ({}),
    loadMoviesData: async () => ({ movies, marks: [], meta })
  };
  let def;
  const noop = () => {};
  let isPro = false;
  let onProChange;
  const preferences = new Map();
  const wx = {
    showLoading: noop, hideLoading: noop, showToast: noop,
    getStorageSync: key => preferences.get(key), setStorageSync: (key, value) => preferences.set(key, value)
  };
  const mocks = {
    'dataLoader.js': DataLoader,
    'annualView.js': require('../utils/annualView.js'),
    'annualMoviePoster.js': poster,
    'annualPosterCovers.js': { loadAnnualPosterCovers },
    'rewardedSaveGate.js': { syncHint: noop, ensureGrant: async page => page._requireRewardedSave === true },
    adConfig: {
      getAdUnitId: noop, isAdFree: () => isPro, onAdFreeChange: fn => { onProChange = fn; },
      offAdFreeChange: fn => { if (fn === onProChange) onProChange = null; }
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'pages/genericList/share/share.js'), 'utf8'), {
    Page: value => { def = value; }, require: value => mocks[path.basename(value)] || {}, wx
  });
  const page = {
    ...def,
    data: JSON.parse(JSON.stringify(def.data)),
    setData(values) {
      const { 'uiText.cardTitle': title, ...fields } = values;
      Object.assign(this.data, fields);
      if (title !== undefined) this.data.uiText.cardTitle = title;
    }
  };
  await page.loadData();
  assert.equal(page.data.shareType, 'annual');
  assert.equal(page.data.annualMode, 'cover');
  assert.equal(page.data.annualTheme.key, 'mist');
  assert.equal(page.data.annualPageCount, 1);
  assert.equal(page.data.annualMovies.length, movies.length);
  page.onAnnualModeTap({ currentTarget: { dataset: { mode: 'notes' } } });
  assert.equal(page.data.annualPageCount, 3);
  assert.equal(page.data.annualMovies.length, 3);
  page.onAnnualModeTap({ currentTarget: { dataset: { mode: 'review' } } });
  assert.equal(page.data.annualPageCount, 6);
  assert.equal(page.data.annualMovies.length, 3);
  page.onAnnualPageTap({ currentTarget: { dataset: { step: 3 } } });
  assert.equal(page.data.annualMovies[0]._id, movies.at(-1)._id);
  page.onBgThemeTap({ currentTarget: { dataset: { key: 'press' } } });
  assert.equal(page.data.annualTheme.key, 'press');

  const lines = [];
  const images = [];
  const frames = [];
  const notches = [];
  const dashes = [];
  const ctx = {
    save: noop, restore: noop, beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop,
    arcTo: noop, arc: (x, y) => notches.push([x, y]), setLineDash: pattern => dashes.push(pattern),
    clip: noop, fillRect: noop, stroke: noop, strokeRect: noop, rect: noop,
    translate: noop, scale: noop, rotate: noop, bezierCurveTo: noop, fill: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
    drawImage: (image, sx, sy, sw, sh, x, y, w, h) => {
      images.push(image.src);
      frames.push({ sx, sy, sw, sh, x, y, w, h });
    },
    measureText: text => ({ width: text.length * Number(ctx.font.match(/(\d+)px/)[1]) }),
    fillText: (text, x, y) => lines.push({ text, x, y, color: ctx.fillStyle, align: ctx.textAlign })
  };
  page.canvasHelper = { ctx, clearCache: noop, loadImage: async src => ({ src, width: 420, height: 630 }) };
  page.resizeCanvas = (width, height) => { page.data.canvasSize = { width, height }; };
  page.exportCanvasImage = async () => 'wxfile://cover.jpg';
  await page.startDrawing();
  for (let i = 4; i < page.data.annualPageCount; i++) {
    page.onAnnualPageTap({ currentTarget: { dataset: { step: 1 } } });
    await page._annualPreviewTask;
  }
  const texts = lines.map(line => line.text);
  assert.ok(texts.join('').includes(meta.title) && texts.includes(meta.description));
  assert.ok(texts.includes(movies.at(-1).title) && texts.includes('年度最喜爱电影'));
  assert.equal(texts.filter(text => /^好+$/.test(text)).join(''), firstParagraph);
  assert.equal(texts.filter(text => /^看+$/.test(text)).join(''), secondParagraph);
  assert.equal(texts.filter(text => /^评+$/.test(text)).join(''), longReview);
  assert.ok(texts.includes('2026 · 我的评分 4.5 星'));
  const watermark = '标记吧 · 小程序制作';
  const assertNoStats = () => assert.ok(!lines.some(l => /^\d+\s*(?:\/\s*\d+|部电影)$/.test(l.text)));
  assertNoStats();
  assert.equal(texts.filter(t => t === watermark).length, 3);
  assert.deepEqual(page.data.canvasSize, { width: 1080, height: 1440 });
  assert.ok(lines.every(({ y }) => y < 1440));

  const fullReviews = movies.map(movie => ({ ...movie, noteDescription: longDescription, noteReview: longReview }));
  const pages = poster.paginate(meta.title, meta.description, fullReviews);
  assert.ok(pages[0].length < poster.PAGE_SIZE, 'long descriptions move rows onto the next page');
  assert.deepEqual([...new Set(pages.flat().map(movie => movie._id))], movies.map(movie => movie._id));
  for (const entries of pages) {
    const model = poster.layout(ctx, meta.title, meta.description, entries);
    assert.equal(model.height, 1440);
    assert.ok(model.rows.every(row => row.y + row.height <= 1440 - 132));
  }

  lines.length = 0;
  images.length = 0;
  page.updateAnnualMode('cover');
  await page._annualPreviewTask;
  assert.equal(page.data.annualPreviewPath, 'wxfile://cover.jpg');
  assert.equal(page.data.annualRendering, false);
  assert.equal(page.data.canvasSize.height, poster.coverLayout(movies.length).height);
  assert.equal(page.data.annualMissingCovers, 0);
  assert.deepEqual(images, movies.map(movie => movie.cover));
  assertNoStats();
  assert.ok(lines.some(line => line.text === '电影 1'));
  assert.ok(lines.every(line => line.text !== '选片推荐'));

  const showFilmTitle = value => page.onFilmTitleChange({ detail: { value } });
  lines.length = 0;
  showFilmTitle(false);
  await page._annualPreviewTask;
  assert.ok(!lines.some(line => line.text === '电影 1'));
  assert.ok(lines.some(line => line.text === '年度最喜爱电影'));
  assert.ok(lines.map(line => line.text).join('').includes(meta.title));
  lines.length = 0;
  showFilmTitle(true);
  await page._annualPreviewTask;
  assert.ok(lines.some(line => line.text === '电影 1'));

  lines.length = images.length = frames.length = 0;
  page.updateAnnualMode('notes');
  await page._annualPreviewTask;
  assert.deepEqual(images, movies.slice(0, 3).map(movie => movie.cover));
  assert.deepEqual(frames.map(({ x, y, w, h }) => [x, y, w, h]), [
    [96, 282, 406, 242], [96, 636, 406, 242], [96, 990, 406, 242]
  ]);
  assert.deepEqual(lines.filter(line => line.text === '选片推荐').map(line => line.x), [558, 558, 558]);
  assertNoStats();
  page.toggleAnnualFraming();
  page.onAnnualFocusChange({ currentTarget: { dataset: { index: 1 } }, detail: { value: 0 } });
  await page._annualPreviewTask;
  assert.equal(page.data.annualFocus[1], 0);
  assert.equal(frames[4].sy, 0);
  assert.ok(frames[1].sy > 0 && frames[3].sy === frames[0].sy);
  page.onAnnualPageTap({ currentTarget: { dataset: { step: 2 } } });
  await page._annualPreviewTask;
  assert.equal(page.data.annualMovies.at(-1)._id, movies.at(-1)._id);
  assert.equal(page.data.annualPage, 2);
  assertNoStats();
  assert.ok(lines.some(line => /评…$/.test(line.text)));
  assert.equal(page.data.canvasSize.width, 1080);
  assert.equal(page.data.canvasSize.height, 1440);
  page.onAnnualFocusChange({ currentTarget: { dataset: { index: 1 } }, detail: { value: 80 } });
  assert.equal(page.data.annualFocus[1], 0, 'ignore events sent by an older page');
  page.updateAnnualMode('cover');
  await page._annualPreviewTask;
  assert.equal(page.data.annualFraming, false);

  page.requestSavePermission = async () => {};
  const saved = [];
  page.saveImageFile = async (file) => { saved.push(file); };
  await page.saveImage();
  assert.deepEqual(saved, ['wxfile://cover.jpg']);
  assert.equal(page.data.needRewardedAd, true);
  assert.equal(page.onZoomAnnualPreview, undefined);

  frames.length = lines.length = 0;
  page.onAnnualModeTap({ currentTarget: { dataset: { mode: 'card' } } });
  await page._annualPreviewTask;
  assert.equal(frames.length, 1, 'the award card has a single image');
  assert.equal(page.data.annualPageCount, movies.length);
  assert.deepEqual(page.data.annualMovies.map(movie => movie._id), [movies[0]._id]);
  assert.ok(lines.some(line => line.text === '选片推荐'), 'description fallback when there is no review');
  page.onAnnualPageTap({ currentTarget: { dataset: { step: 1 } } });
  await page._annualPreviewTask;
  assert.equal(frames.at(-1).sy, 0, 'the award card keeps the framing chosen in the handnote');
  page.onAnnualFocusChange({ currentTarget: { dataset: { index: 1 } }, detail: { value: 100 } });
  await page._annualPreviewTask;
  assert.equal(frames.length, 3, 'paging and reframing each draw just one image');
  assert.ok(frames.at(-1).sy > 0, 'framing moves the main image');
  lines.length = 0;
  page.onAnnualPageTap({ currentTarget: { dataset: { step: movies.length - 2 } } });
  await page._annualPreviewTask;
  assert.equal(page.data.annualMovies[0]._id, movies.at(-1)._id);
  assert.equal(page.data.annualMissingCovers, 0);
  assert.equal(page.data.canvasSize.width, 1080);
  assert.equal(page.data.canvasSize.height, 1440);
  assert.ok(lines.some(line => line.text === '年度最喜爱电影'));
  assert.equal(page.data.annualPage, 8);
  assertNoStats();
  assert.equal(lines.filter(line => /^评/.test(line.text)).length, 4);
  assert.ok(lines.some(line => /评…$/.test(line.text)));
  assert.ok(lines.every(line => !/好|看/.test(line.text)));

  const maxCoverMovies = Array.from({ length: 20 }, (_, i) => ({ _id: `cover-${i}`, title: `片 ${i + 1}` }));
  const legacy = [...maxCoverMovies, { _id: 'old-21st', title: '第 21 部' }];
  assert.deepEqual(poster.paginate(meta.title, '', maxCoverMovies, 'cover').map(entries => entries.length), [20]);
  const [first, second] = poster.paginate(meta.title, '', legacy, 'cover');
  assert.deepEqual(first.map(movie => movie._id), maxCoverMovies.map(movie => movie._id));
  assert.equal(second[0]._id, 'old-21st');
  for (let count = 1; count <= 20; count++) {
    const layout = poster.coverLayout(count);
    assert.equal(layout.width * 4, layout.height * 3);
    assert.equal(layout.slots.length, count);
    for (const [i, a] of layout.slots.entries()) {
      assert.ok(layout.slots.slice(i + 1).every(b => a.x + a.w < b.x || a.y + a.h < b.y), 'separate artwork frames');
    }
    assert.ok(layout.slots.every(slot => slot.x >= 0 && slot.x + slot.w <= layout.width && slot.y + slot.h < layout.height - 88));
    const sample = maxCoverMovies.slice(0, count).map(movie => ({
      ...movie, noteTitle: '年度最佳动画电影', noteRating: 3.5
    }));
    const covers = Object.fromEntries(sample.map(m => [m._id, { src: m._id, width: 300, height: 460 }]));
    for (const theme of poster.THEMES) {
      lines.length = images.length = 0;
      poster.drawCoverPoster(ctx, layout, meta.title, sample, covers, theme);
      assert.deepEqual(images, sample.map(m => m._id), theme.key);
      assertNoStats();
      const labels = lines.filter(item => item.text === '年度最佳动画电影');
      assert.equal(labels.length, count);
      labels.forEach((label, i) => {
        const slot = layout.slots[i];
        assert.equal(label.align, 'center');
        if (!layout.list) assert.ok(Math.abs(label.x - (slot.x + slot.w / 2)) < 0.01);
      });
      assert.ok(lines.every(item => Number.isFinite(item.y) && item.y < layout.height));
    }
  }
  lines.length = 0;
  poster.drawCoverPoster(ctx, poster.coverLayout(second.length), meta.title, second, {}, poster.THEMES[0]);
  assertNoStats();
  assert.ok(lines.some(line => line.text === '21'), 'missing cover retains its list number across pages');

  const citrus = poster.THEMES.find(theme => theme.key === 'citrus');
  const title = '2026 个人年度影单';
  lines.length = 0;
  const [card] = poster.paginate(title, '', [movies.at(-1)], 'card')[0];
  poster.drawCard(ctx, title, card, {}, citrus);
  assert.equal(lines.filter(line => /^评/.test(line.text)).length, 4);
  assertNoStats();
  assert.ok(lines.every(line => line.y > 0 && line.y < 1440));
  lines.length = 0;
  for (const entries of poster.paginate(title, meta.description, [card], 'review')) {
    const model = poster.layout(ctx, title, meta.description, entries);
    poster.draw(ctx, model, {}, citrus);
  }
  assert.ok(lines.map(line => line.text).join('').includes('个人年度影单'));
  assert.ok(lines.some(line => line.text === meta.description && line.y > 150));
  assert.equal(lines.filter(line => /^评+$/.test(line.text)).map(line => line.text).join(''), longReview);
  assert.ok(lines.every(line => line.y > 0 && line.y < 1440));

  const uneven = poster.paginate(title, '', movies.slice(0, 7), 'notes');
  assert.deepEqual(uneven.map(entries => entries.length), [3, 3, 1]);
  assert.deepEqual(uneven.flat().map(movie => movie._id), movies.slice(0, 7).map(movie => movie._id));
  lines.length = 0;
  poster.notes.draw(ctx, title, [
    { ...card, title: '很长的片名'.repeat(10), noteTitle: '奖项'.repeat(12) },
    { ...uneven[0][1], noteReview: '第一行\n第二行' },
    { ...uneven[0][2], noteTitle: '', noteDescription: '', posterYear: '' }
  ], {});
  assert.ok(lines.some(line => line.text === '01'), 'missing cover uses list index');
  assert.ok(lines.some(line => line.text === '第一行') && lines.some(line => line.text === '第二行'));
  assert.ok(lines.filter(line => line.text.startsWith('评')).length === 2);
  assert.ok(lines.every(line => Number.isFinite(line.x) && line.y > 0 && line.y < 1440));

  const dual = { ...card, noteTitle: '年度最爱', awardNames: ['年度最爱', '最感动'], noteReview: '简评', noteDescription: '' };
  for (const mode of ['notes', 'cover', 'card', 'review']) {
    page.updateAnnualMode(mode);
    await page._annualPreviewTask;
    lines.length = 0;
    showFilmTitle(false);
    await page._annualPreviewTask;
    assert.ok(lines.every(l => !l.text.startsWith('电影 ')), mode);
    assert.equal(page.data.annualMovies[0].title, movies[0].title, '取景控件仍保留片名');
    lines.length = 0;
    showFilmTitle(true);
    await page._annualPreviewTask;
    assert.ok(lines.some(l => l.text === movies[0].title), mode);
  }
  // 评语和片名共用文字列，首行引号不能挤动正文，长评续页也不能退回左侧封面列。
  const quoted = { ...dual, noteReview: '第一行\n第二行' };
  const artwork = { [quoted._id]: { src: quoted.cover, width: 420, height: 630 } };
  for (const render of [
    () => poster.notes.draw(ctx, title, [quoted], artwork),
    () => poster.drawCard(ctx, title, quoted, artwork, citrus),
    () => poster.draw(ctx, poster.layout(ctx, title, '', [quoted]), artwork, citrus),
  ]) {
    lines.length = 0;
    render();
    const titleX = lines.find(line => line.text === quoted.title).x;
    assert.ok(titleX > 96);
    assert.deepEqual(lines.filter(line => ['第一行', '第二行'].includes(line.text)).map(line => line.x), [titleX, titleX]);
  }
  for (const entries of poster.paginate(title, '', [{ ...quoted, noteReview: longReview }], 'review')) {
    const row = poster.layout(ctx, title, '', entries).rows[0];
    assert.ok(row.body.every(part => part.x === row.blocks[0].x));
  }
  const all = { ...dual, awardNames: require('../utils/annualView.js').AWARDS.map(award => award.name) };
  // 每日选片式票根，主图和文字分居齿孔两侧，虚化衬底与清晰封面共用一张素材。
  lines.length = frames.length = notches.length = dashes.length = 0;
  poster.drawCard(ctx, title, { ...dual, awardNames: ['年度最爱'] }, artwork, citrus);
  const [picture] = frames;
  const prize = lines.find(line => line.text === '年度最爱');
  assert.deepEqual(notches.map(([x]) => x), [990, 90]);
  assert.equal(notches[0][1], notches[1][1]);
  assert.equal(dashes.length, 1);
  assert.ok(picture.y + picture.h < notches[0][1] && notches[0][1] < prize.y);
  assert.ok(lines.some(line => line.text === '2026' && line.x < picture.x));
  assert.ok(lines.some(line => line.text === '个人年度影单' && line.x < picture.x));
  assert.ok(lines.filter(line => [dual.title, dual.noteReview].includes(line.text))
    .every(line => line.align === 'center' && line.x === 540));
  assert.equal(picture.x + picture.w / 2, 540);
  assert.ok(picture.h > picture.w);
  assert.equal(prize.x, 540);
  assert.ok(picture.y + picture.h < prize.y && prize.y < lines.find(line => line.text === dual.title).y);
  poster.drawCard(ctx, title, { ...dual, noteReview: '' }, artwork, citrus);
  assert.ok(frames.at(-1).h > picture.h);
  lines.length = 0;
  poster.drawCard(ctx, title, { ...all, title: '很长的片名'.repeat(10), noteReview: longReview }, artwork, citrus);
  const compact = frames.at(-1);
  assert.ok(compact.h < picture.h);
  assert.ok(compact.y + compact.h < lines.find(line => line.text === all.awardNames[0]).y);
  assert.ok(lines.every(line => line.y > 0 && line.y < 1440));
  images.length = 0;
  poster.drawCard(ctx, title, dual, artwork, citrus, 42, { blurred: { width: 48, height: 64, src: 'blur' } });
  assert.deepEqual(images, ['blur', 'blur', dual.cover]);
  assert.equal(await poster.prepareCardTint({ src: 'https://example.com/remote.jpg' }), null);
  lines.length = 0;
  poster.draw(ctx, poster.layout(ctx, title, '', [all]), {}, citrus);
  assert.ok(all.awardNames.every(name => lines.map(line => line.text).join('').includes(name)));
  lines.length = 0;
  const triple = { ...dual, awardNames: ['年度最爱', '最感动', '最惊喜'] };
  const [expanded] = poster.paginate(title, '', [triple], 'cover');
  assert.deepEqual(expanded.map(movie => movie.awardNames), triple.awardNames.map(name => [name]));
  assert.equal(poster.paginate(title, '', [triple], 'card').length, 1);
  assert.equal(poster.paginate(title, '', [triple], 'notes')[0].length, 1);
  assert.equal(poster.paginate(title, '', [triple], 'review')[0].length, 1);
  assert.equal(poster.paginate(title, '', [triple, triple], 'cover')[0].length, 3);
  poster.drawCoverPoster(ctx, poster.coverLayout(3), title, expanded, {}, citrus);
  assertNoStats();
  assert.equal(lines.filter(line => line.text === triple.title).length, 3);
  lines.length = 0;
  poster.drawCoverPoster(ctx, poster.coverLayout(3, { showFilmTitle: false }), title, expanded, {}, citrus);
  assert.ok(!lines.some(line => line.text === triple.title));
  assert.ok(triple.awardNames.every(name => lines.some(line => line.text === name)));
  lines.length = 0;
  poster.drawCoverPoster(ctx, poster.coverLayout(6), title, Array(6).fill(triple), {}, citrus);
  assert.ok(lines.some(line => line.text.includes('最惊喜')));
  const gallery = Array.from({ length: 20 }, (_, i) => ({ ...dual, _id: 'dual-' + i }));
  for (const render of [
    () => poster.notes.draw(ctx, title, [dual], {}),
    () => poster.drawCard(ctx, title, dual, {}, citrus),
    () => poster.drawCoverPoster(ctx, poster.coverLayout(20), title, gallery, {}, citrus),
    () => poster.draw(ctx, poster.layout(ctx, title, '', [dual]), {}, citrus),
  ]) {
    lines.length = 0;
    render();
    const output = lines.map(line => line.text).join('');
    assert.ok(output.includes(dual.noteTitle) && output.includes(dual.awardNames[1]));
    assert.ok(lines.every(line => line.y > 0 && line.y < 1440));
  }
  assert.deepEqual(poster.THEMES.map(t => t.name), ['清透', '暖杏', '映色', '纸白', '暮雾', '夜蓝', '松墨']);
  for (const theme of poster.THEMES) {
    for (const render of [
      () => poster.notes.draw(ctx, title, [dual], {}, {}, theme),
      () => poster.drawCard(ctx, title, dual, {}, theme),
      () => poster.drawCoverPoster(ctx, poster.coverLayout(1), title, [dual], {}, theme),
      () => poster.draw(ctx, poster.layout(ctx, title, '', [dual]), {}, theme),
    ]) {
      lines.length = 0;
      render();
      const ink = ['night', 'pine'].includes(theme.key) ? '#FAF8F1' : '#182732';
      assert.ok(lines.some(line => line.text === dual.title && line.color === ink), theme.key);
      assert.ok(lines.every(line => typeof line.color === 'string'), theme.key);
      assertNoStats();
      assert.deepEqual(lines.filter(l => l.text === watermark).map(l => [l.x, l.align]), [[540, 'center']]);
    }
  }
  // 隐藏只影响海报副本，切换时清掉旧图片，避免保存带着隐藏内容的预览。
  const toggle = async key => {
    lines.length = 0;
    page.onAnnualVisibilityTap({ currentTarget: { dataset: { key } } });
    assert.equal(page.data.annualPreviewPath, '');
    await page._annualPreviewTask;
  };
  page._annualFilms = [movies[0], { ...dual, noteDescription: '单独的选片理由' }];
  page.updateAnnualMode('card');
  page.onAnnualPageTap({ currentTarget: { dataset: { step: 1 } } });
  await page._annualPreviewTask;
  page.toggleAnnualFraming();
  await toggle('review');
  assert.equal(page.data.annualPage, 1);
  assert.equal(page.data.annualFraming, true);
  assert.ok(lines.some(line => line.text === '4.5'));
  assert.ok(!lines.some(line => ['简评', '单独的选片理由'].includes(line.text)));
  await toggle('rating');
  for (const mode of ['notes', 'cover', 'review', 'card']) {
    lines.length = 0;
    page.updateAnnualMode(mode);
    await page._annualPreviewTask;
    assert.ok(page._annualPages.flat().every(m => !m.noteReview && !m.noteRating), mode);
    assert.ok(!lines.some(line => /简评|4\.5/.test(line.text)));
    if (mode === 'review') assert.ok(lines.some(line => line.text === '单独的选片理由'));
  }
  await toggle('review');
  assert.equal(page._annualPages[1][0].noteReview, '简评');
  assert.equal(page._annualPages[1][0].noteRating, 0);
  await toggle('rating');
  assert.equal(page._annualPages[1][0].noteRating, 4.5);
  page._annualFilms = [{ ...dual, noteReview: longReview }];
  page.updateAnnualMode('review');
  page.onAnnualPageTap({ currentTarget: { dataset: { step: 1 } } });
  assert.equal(page.data.annualPage, 1);
  await toggle('review');
  assert.equal(page.data.annualPage, 0);
  assert.equal(page.data.annualPageCount, 1);
  await toggle('review');
  assert.ok(page.data.annualPageCount > 1);

  // 多奖展开后超过一页，片名开关不改变当前页，首尾页不越界。
  page._annualFilms = [triple, ...maxCoverMovies.slice(0, 17), { ...maxCoverMovies[17], cover: 'wxfile://last.jpg' }];
  page.updateAnnualMode('cover');
  assert.equal(page.data.annualPageCount, 2);
  const step = n => page.onAnnualPageTap({ currentTarget: { dataset: { step: String(n) } } });
  step(-1);
  assert.equal(page.data.annualPage, 0);
  step(1);
  step(1);
  showFilmTitle(false);
  assert.equal(page.data.annualPage, 1);
  assert.equal(page.data.annualMovies.length, 1);
  await page._annualPreviewTask;
  assert.equal(page.data.annualPageCount, 2);
  step(-1);
  await page._annualPreviewTask;
  assert.equal(page.data.annualPage, 0);
  assert.equal(page.data.annualMovies.length, 20);
  assert.equal(page.data.annualRendering, false);

  // 暮雾第一次导出失败时，固定色重绘不再读取封面像素；下一张仍正常取色。
  let samples = 0;
  let exports = 0;
  ctx.getImageData = () => {
    samples++;
    return { data: [255, 0, 0, 255] };
  };
  page.exportCanvasImage = async () => {
    if (++exports === 1) throw Error('canvas export failed');
    return 'wxfile://poster-' + exports + '.jpg';
  };
  page.onBgThemeTap({ currentTarget: { dataset: { key: 'ticket' } } });
  await page._annualPreviewTask;
  assert.equal(samples, 1);
  assert.equal(page.data.annualPreviewPath, 'wxfile://poster-2.jpg');
  assert.equal(page.data.annualPreviewError, '');
  assert.equal(page.data.annualTheme.key, 'ticket');
  step(1);
  await page._annualPreviewTask;
  assert.equal(samples, 2);
  assert.equal(page.data.annualPreviewPath, 'wxfile://poster-3.jpg');
  let proModals = 0;
  let navigatedUrl = '';
  wx.showModal = opts => { proModals++; if (opts.success) opts.success({ confirm: true }); };
  wx.navigateTo = opts => { navigatedUrl = opts.url; };
  page.onAnnualWatermarkTap();
  assert.equal(page.data.annualHideWatermark, false);
  assert.equal(proModals, 1);
  assert.equal(navigatedUrl, '/pages/vip/index?from=annual_watermark');
  isPro = true;
  onProChange();
  assert.equal(page.data.annualPro, true);
  lines.length = 0;
  page.onAnnualWatermarkTap();
  assert.equal(page.data.annualPreviewPath, '');
  await page._annualPreviewTask;
  assert.equal(page.data.annualPage, 1);
  assert.ok(!lines.some(l => l.text === watermark));
  for (const mode of ['notes', 'card', 'review']) {
    lines.length = 0;
    page.updateAnnualMode(mode);
    await page._annualPreviewTask;
    assert.ok(lines.length && !lines.some(l => l.text === watermark), mode);
  }
  isPro = false;
  onProChange();
  assert.equal(page.data.annualPreviewPath, '');
  await page._annualPreviewTask;
  assert.equal(page.data.annualHideWatermark, false);
  assert.ok(lines.some(l => l.text === watermark));
  isPro = true;
  page.onShow();
  await page._annualPreviewTask;
  assert.equal(page.data.annualHideWatermark, true);
  page.onUnload();
  assert.equal(onProChange, null);
});

test('annual paper colors follow the artwork, with fixed white and unreadable-image fallbacks', () => {
  const { THEMES, palette } = require('../utils/poster/annualArt.js');
  const swatch = (r, g, b) => ({
    drawImage() {},
    getImageData() { return { data: [r, g, b, 255] }; }
  });
  const { journal, press, ticket, citrus } = Object.fromEntries(THEMES.map(theme => [theme.key, theme]));
  const blue = swatch(12, 40, 240);
  const red = swatch(240, 20, 12);
  assert.notEqual(palette(blue, {}, journal).swatch, palette(red, {}, journal).swatch);
  assert.notEqual(palette(blue, {}, ticket).paper, palette(red, {}, ticket).paper);
  assert.equal(palette(blue, {}, press), press);
  assert.equal(palette(blue, {}, citrus), citrus);
  assert.equal(palette(red, {}, citrus), citrus);
  assert.equal(palette(swatch(80, 80, 80), {}, ticket), ticket);
  assert.equal(palette({ drawImage() {}, getImageData() { throw Error(); } }, {}, journal), journal);
});

test('暮雾和映色取色后可在仅支持十六进制及 rgba 的画布上绘制', () => {
  const { THEMES, stage } = require('../utils/poster/annualArt.js');
  const colors = [];
  function recordColor(color) {
    if (typeof color !== 'string') return;
    if (!/^(#[\da-f]{6}|rgba\(.+\))$/i.test(color)) throw Error('Unsupported color ' + color);
    colors.push(color);
  }
  const ctx = {
    drawImage() {},
    getImageData() { return { data: [255, 0, 0, 255] }; },
    set fillStyle(color) { recordColor(color); },
    save() {}, restore() {}, translate() {}, scale() {}, fillRect() {},
    createRadialGradient() { return { addColorStop(index, color) { recordColor(color); } }; }
  };
  const theme = key => THEMES.find(item => item.key === key);
  stage(ctx, 1440, theme('ticket'), {});
  assert.deepEqual(colors.slice(0, 2), ['#fbf4f4', '#f3d8d8']);
  colors.length = 0;
  stage(ctx, 1440, theme('journal'), {});
  assert.ok(colors.includes('#f3d3d3'));
});

test('annual posters decode cloud files and recover blocked Douban links via the existing movie detail cover', async () => {
  const { loadAnnualPosterCovers } = require('../utils/annualPosterCovers.js');
  const native = 'cloud://preview-test/c/native.jpg';
  const mirrored = 'cloud://preview-test/c/mirrored.jpg';
  const fallback = 'cloud://preview-test/c/signed.jpg';
  const downloads = [];
  const requests = [];
  const previousWx = global.wx;
  global.wx = { cloud: {
    async downloadFile({ fileID }) {
      downloads.push(fileID);
      if (fileID === fallback) throw new Error('cloud download unavailable');
      return { tempFilePath: 'wxfile://' + fileID.split('/').pop() };
    },
    async callFunction(request) {
      requests.push(request);
      return { result: { success: true, movie: { poster: mirrored } } };
    }
  } };
  try {
    const nodes = Object.create(null);
    const helper = {
      async loadImage(src) {
        if (src.includes('doubanio.com')) throw new Error('external image rejected');
        return { src, width: 300, height: 450 };
      },
      async getCloudTempUrl(id) {
        assert.equal(id, fallback);
        return 'https://storage.example/signed.jpg';
      }
    };
    await loadAnnualPosterCovers([
      { _id: '1', cover: native + '?thumbnail' },
      { _id: '1', cover: native + '?thumbnail' },
      { _id: '2', doubanId: '1234567', cover: 'https://img1.doubanio.com/view/photo/l_ratio_poster.jpg' },
      { _id: '3', cover: fallback }
    ], nodes, helper, () => false);
    assert.deepEqual(downloads.sort(), [native, mirrored, fallback].sort());
    assert.deepEqual(requests, [{ name: 'fetchMovieFullInfo', data: { doubanId: '1234567', skipUserQuery: true } }]);
    assert.equal(nodes['1'].src, 'wxfile://native.jpg');
    assert.equal(nodes['2'].src, 'wxfile://mirrored.jpg');
    assert.equal(nodes['3'].src, 'https://storage.example/signed.jpg');
  } finally {
    global.wx = previousWx;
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
    require: p => {
      if (p === '../common.js') return common;
      if (p.endsWith('/localAnnualList.js')) return require('../utils/localAnnualList.js');
      return { getThemeConfig: () => ({}), getThumbnailUrl: u => u, loadThemeItems: async () => [] };
    },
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
  assert.equal(bookPage.data.type, 'book');
  const searchPage = { ...def, data: JSON.parse(JSON.stringify(def.data)), setData(p) { Object.assign(this.data, p); } };
  await searchPage.onLoad({ listId: 'L1', type: 'movie', mode: 'search' });
  assert.equal(searchPage.data.tab, 'search');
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
