const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function fixture(t) {
  const previous = global.wx;
  t.after(() => { global.wx = previous; });
  const files = new Set();
  const calls = [];
  const storage = new Map();
  const fileSystem = {
    accessSync(path) { if (!files.has(path)) throw Error('missing'); },
    copyFileSync(from, to) { calls.push(['copy', from]); files.add(to); },
    unlinkSync(path) { files.delete(path); }
  };
  global.wx = {
    env: { USER_DATA_PATH: 'wxfile://usr' }, getFileSystemManager: () => fileSystem,
    getStorageSync: k => structuredClone(storage.get(k)), setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
    removeStorageSync: k => storage.delete(k),
    getImageInfo({ src, success }) { success({ path: src, width: 400, height: 600 }); },
    cloud: {
      database: () => ({
        command: { in: values => values },
        collection: name => ({
          where(query) { this.values = Object.values(query)[0]; return this; },
          field() { return this; }, skip() { return this; }, limit() { return this; },
          async get() {
            calls.push([name, this.values]);
            if (this.values.includes('404')) throw Error('offline');
            return { data: name === 'movies' && this.values.includes('123')
              ? [{ doubanId: '123', cover: 'cloud://fixture/library?thumb' }] : [] };
          }
        })
      }),
      async callFunction({ name, data }) {
        if (name === 'syncAnnualList') return { result: { success: true, rev: data.action === 'load' ? 0 : data.rev + 1 } };
        calls.push([name, data.ids]);
        return { result: { success: true, movie: { poster: 'cloud://fixture/new' } } };
      },
      async downloadFile({ fileID }) { calls.push(['download', fileID]); return { tempFilePath: 'wxfile://tmp/test' }; }
    }
  };
  const file = require.resolve('../utils/localAnnualList.js');
  const box = { module: { exports: {} }, wx, require: name => name === './previewAccount.js'
    ? { awaitPreviewAccount: async () => true } : createRequire(file)(name) };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), box);
  return { files, calls, call: box.module.exports.callLocalAnnualList };
}

test('本机影单选片先缓存，跨榜单多奖和重新打开海报都不重复下载，最后一项移除才清理', async t => {
  const { files, calls, call } = fixture(t);
  const { listId } = await call('create', { type: 'movie', format: 'annual' });
  const movie = { _id: 'daily-123', title: '一部电影', doubanId: '123', cover: 'https://img1.doubanio.com/test.jpg' };
  await call('assignAward', { listId, movie, awardId: 'award-1' });
  assert.equal(files.size, 1);
  await call('assignAward', { listId, movie: { ...movie, _id: 'ranking-123' }, awardId: 'award-2' });
  const { loadAnnualPosterCovers } = require('../utils/annualPosterCovers.js');
  for (let i = 0; i < 2; i++) {
    const { movies } = await call('get', { listId });
    assert.equal(movies.length, 1);
    assert.ok(files.has(movies[0].cover));
    const nodes = {};
    await loadAnnualPosterCovers([movies[0], movies[0]], nodes, {
      async loadImage(path) { return { path }; }
    }, () => false, true);
    assert.equal(nodes[movie._id].path, movies[0].cover);
  }
  assert.deepEqual(calls, [
    ['searched_movies', ['movie_search_123']], ['movies', ['123']], ['generic_theme_movies', ['123']],
    ['movie_facts', ['123']], ['download', 'cloud://fixture/library'], ['copy', 'wxfile://tmp/test']
  ]);
  await call('clearAward', { listId, id: movie._id, awardId: 'award-1' });
  assert.equal(files.size, 1);
  await call('clearAward', { listId, id: movie._id, awardId: 'award-2' });
  assert.equal(files.size, 0);
});

test('旧片单补图与预览复用同一任务，查询失败不重新抓取，缺图不阻塞海报', async t => {
  const { files, calls } = fixture(t);
  const { prepareAnnualCovers, discardUnusedCovers } = require('../utils/annualCoverFiles.js');
  const { loadAnnualPosterCovers } = require('../utils/annualPosterCovers.js');
  const movies = [{ _id: 'a', cover: 'cloud://test/native?small' }, { _id: 'b', doubanId: '404' }];
  const nodes = {};
  await Promise.all([
    prepareAnnualCovers(movies), prepareAnnualCovers(movies),
    loadAnnualPosterCovers(movies, nodes, { async loadImage(path) { return { path }; } }, () => false, true)
  ]);
  assert.ok(files.has(nodes.a.path));
  assert.equal(nodes.b, null);
  assert.equal(calls.filter(([name]) => name === 'searched_movies').length, 1);
  assert.equal(calls.some(([name]) => name === 'fetchMovieFullInfo'), false);
  assert.deepEqual(calls.slice(-2), [['download', 'cloud://test/native'], ['copy', 'wxfile://tmp/test']]);
  discardUnusedCovers(movies, []);
  assert.equal(files.size, 0);
});

test('复用已有的本机原图，不下载、不复制，也不删除其它页面的文件', async t => {
  const { calls, files } = fixture(t);
  const { prepareAnnualCovers, readyCover, discardUnusedCovers } = require('../utils/annualCoverFiles.js');
  const imageCache = require('../utils/imageCacheManager.js');
  const movie = { _id: 'saved', doubanId: '9876', cover: 'cloud://test/existing' };
  const existing = 'wxfile://usr/other-list.jpg';
  imageCache.cacheLocalPath(movie.cover, existing);
  files.add(existing);
  await prepareAnnualCovers([movie]);
  assert.equal(await readyCover(movie), existing);
  assert.deepEqual(calls, []);
  discardUnusedCovers([movie], []);
  assert.ok(files.has(existing));
});

test('片库确认无图才补详情，移除后不会因延迟下载重新写入文件', async t => {
  const { calls, files } = fixture(t);
  const { prepareAnnualCovers, discardUnusedCovers } = require('../utils/annualCoverFiles.js');
  const movie = { _id: 'missing', doubanId: '9876543', cover: 'https://img1.doubanio.com/test.jpg' };
  await prepareAnnualCovers([movie]);
  assert.equal(calls.filter(([name]) => name === 'fetchMovieFullInfo').length, 1);
  assert.ok(calls.some(([name, ref]) => name === 'download' && ref === 'cloud://fixture/new'));
  discardUnusedCovers([movie], []);
  let finish;
  const download = new Promise(resolve => { finish = resolve; });
  const removing = [{ _id: 'late', cover: 'cloud://test/later' }];
  let started;
  const active = new Promise(resolve => { started = resolve; });
  wx.cloud.downloadFile = () => { started(); return download; };
  const preparing = prepareAnnualCovers(removing);
  await active;
  discardUnusedCovers(removing, []);
  finish({ tempFilePath: 'wxfile://tmp/late' });
  await preparing;
  assert.equal(files.size, 0);
});
