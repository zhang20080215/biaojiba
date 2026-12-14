const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { AWARDS } = require('../utils/annualView.js');
const sync = require('../utils/annualListSync.js');

function fixture(t) {
  const original = global.wx;
  t.after(() => { global.wx = original; });
  const docs = new Map();
  const state = { user: 'a', files: new Map(), created: false };
  const db = {
    command: { set: value => value },
    async createCollection() { state.created = true; },
    collection(name) {
      assert.equal(name, 'personal_annual_lists');
      return {
        where({ _id, rev }) {
          return {
            limit() { return this; },
            async get() {
              if (!state.created) throw { errCode: -502005 };
              return { data: docs.has(_id) ? [structuredClone(docs.get(_id))] : [] };
            },
            async update({ data }) {
              if (docs.get(_id)?.rev !== rev) return { stats: { updated: 0 } };
              docs.set(_id, { ...docs.get(_id), ...structuredClone(data) });
              return { stats: { updated: 1 } };
            }
          };
        },
        async add({ data }) {
          if (docs.has(data._id)) throw Error('duplicate');
          docs.set(data._id, structuredClone(data));
        }
      };
    }
  };
  const sdk = { init() {}, database: () => db, getWXContext: () => ({ OPENID: state.user }) };
  const api = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('../cloudfunctions/syncAnnualList/index.js'), 'utf8'), {
    exports: api, require: name => name === 'wx-server-sdk' ? sdk : require(name), console
  });
  state.call = data => api.main(structuredClone(data));
  state.local = () => state.files.get(sync.STORAGE_KEY);
  global.wx = {
    getStorageSync: k => structuredClone(state.files.get(k)),
    setStorageSync: (k, v) => state.files.set(k, structuredClone(v)),
    removeStorageSync: k => state.files.delete(k),
    cloud: {
      async callFunction({ name, data }) {
        assert.equal(name, 'syncAnnualList');
        if (state.offline) throw Error('offline');
        const result = await state.call(data);
        if (state.lostReply) throw Error('timeout');
        return { result: structuredClone(result) };
      }
    }
  };
  return state;
}

function annual() {
  return {
    _id: 'local-annual-12345', personalAwardsInitialized: true, title: '我的年度影单', description: '一整年',
    awards: AWARDS.slice().reverse().map(a => a.id === 'award-1' ? { ...a, name: '偏爱' } : a),
    items: Array.from({ length: 11 }, (_, i) => ({
      _id: 'm' + i, doubanId: String(i + 1), title: '电影' + i, year: 2025,
      awardIds: i ? ['award-' + (i + 1)] : ['award-1', 'award-20'], noteRating: 4.5,
      noteReview: '好'.repeat(500), noteDescription: '选片理由', cover: i ? 'wxfile://tmp/a' : 'cloud://env/poster'
    }))
  };
}

test('首次迁移 11 部，回执丢失可重试，换设备恢复原顺序、多奖和长评，不复制本机路径', async t => {
  const f = fixture(t);
  f.lostReply = true;
  const pending = await sync.refresh(annual());
  assert.equal(sync.syncLabel(pending), '待同步');
  f.lostReply = false;
  const list = await sync.refresh(f.local());
  assert.equal(list.cloudRev, 1);
  assert.equal(sync.syncLabel(list), '已同步');
  f.files = new Map();
  const restored = await sync.refresh(null);
  assert.equal(restored.items.length, 11);
  assert.deepEqual(restored.awards, list.awards);
  assert.deepEqual(restored.items[0].awardIds, ['award-1', 'award-20']);
  assert.equal(restored.items[0].noteRating, 4.5);
  assert.equal(restored.items[0].noteReview, '好'.repeat(500));
  assert.equal(restored.items[0].cover, 'cloud://env/poster');
  assert.equal(restored.items[1].cover, '');
  f.user = 'b';
  assert.equal((await f.call({ action: 'load', openid: 'a' })).list, null);
  f.user = '';
  assert.equal((await f.call({ action: 'load' })).code, 'NO_USER');
});

test('断网编辑、两台设备版本冲突、主动采用云端、删除及旧副本防复活', async t => {
  const f = fixture(t);
  const original = await sync.create(annual());
  const latest = await sync.save({ ...original, title: '云端更新' });
  f.offline = true;
  const pending = await sync.save({ ...original, title: '手机更新' });
  assert.equal(sync.syncLabel(pending), '待同步');
  f.offline = false;
  const conflict = await sync.refresh(pending);
  assert.equal(sync.syncLabel(conflict), '版本冲突');
  assert.equal((await f.call({ action: 'load' })).list.title, '云端更新');
  await assert.rejects(sync.resolve(conflict, 'device', 1), /已变化/);
  await sync.resolve(conflict, 'cloud', latest.cloudRev);
  assert.equal(f.local().title, '云端更新');
  assert.equal(f.files.get('annual_list_before_conflict').title, '手机更新');
  await sync.remove(f.local());
  assert.equal(await sync.refresh(latest, true), null);
  assert.equal(sync.syncLabel(await sync.refresh(annual())), '版本冲突');
  assert.equal((await f.call({ action: 'load' })).list, null);
  assert.equal((await sync.create(annual())).cloudRev, 4);
});

test('并发首次创建和并发更新只接受一个版本，非法评分和重复奖项不能入库', async t => {
  const f = fixture(t);
  const save = (rev, suffix, list = annual()) => f.call({ action: 'save', rev, changeId: 'test-change-' + suffix, list });
  const invalid = annual();
  invalid.items[1].awardIds = ['award-1'];
  assert.equal((await save(0, 'invalid', invalid)).code, 'INVALID');
  invalid.items[1].awardIds = ['award-2'];
  invalid.items[1].noteRating = 6;
  assert.equal((await save(0, 'rating', invalid)).code, 'INVALID');
  for (const rev of [0, 1]) {
    const results = await Promise.all([save(rev, rev + 'a'), save(rev, rev + 'b')]);
    assert.equal(results.filter(r => r.success).length, 1);
    assert.equal(results.filter(r => r.code === 'CONFLICT').length, 1);
  }
});

test('首个设备只传了空影单时，备份空记录并迁移原手机，禁止自动覆盖任何已有电影', async t => {
  const f = fixture(t);
  const empty = { ...annual(), items: [], title: '空影单' };
  await sync.create(empty);
  f.files = new Map();
  const filled = await sync.refresh({ ...annual(), syncIssue: 'CONFLICT', pendingChange: 'old-conflict' });
  assert.equal(filled.cloudRev, 2);
  assert.equal(f.files.get('annual_empty_before_migration').title, '空影单');
  assert.equal((await f.call({ action: 'load' })).list.items.length, 11);
  assert.equal((await sync.refresh(empty)).items.length, 11);
  assert.equal((await sync.refresh({ ...annual(), title: '其它影单' })).syncIssue, 'CONFLICT');
  assert.equal((await f.call({ action: 'load' })).list.title, annual().title);
});

test('从手机原有记录启动，编辑后换机读取，普通账号不会触发迁移', async t => {
  const f = fixture(t);
  const file = require.resolve('../utils/localAnnualList.js');
  let allowed = false;
  const box = { module: {}, wx, require: key => key === './previewAccount.js'
    ? { awaitPreviewAccount: async () => allowed } : createRequire(file)(key) };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), box);
  const { callLocalAnnualList: call, syncExistingAnnualList } = box.module.exports;
  const original = annual();
  const listId = original._id;
  const notices = [];
  wx.showToast = ({ title }) => notices.push(title);
  f.files.set(sync.STORAGE_KEY, original);
  await syncExistingAnnualList();
  assert.equal(f.created, false);
  allowed = true;
  await syncExistingAnnualList();
  assert.deepEqual(notices, ['11 部电影已同步']);
  await Promise.all([
    call('renameAward', { listId, awardId: 'award-1', name: '年度最爱' }),
    call('moveAward', { listId, awardId: 'award-1', toIndex: 0 })
  ]);
  await call('updateItemNote', { listId, id: 'm0', awardIds: ['award-1', 'award-20'], noteRating: 5, noteReview: '新评语' });
  f.files = new Map();
  const summary = await call('mine');
  assert.equal(summary.count, 11);
  assert.equal(summary.syncLabel, '已同步');
  const { movies, list } = await call('get', { listId });
  assert.equal(list.awards[0].name, '年度最爱');
  assert.equal(movies[0].noteReview, '新评语');
  assert.equal(movies[0].noteRating, 5);
  assert.equal(movies[0].awardIds.length, 2);
});
