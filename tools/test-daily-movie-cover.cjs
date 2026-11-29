const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const replacement = 'https://www.bjiff.com/da/dag_dsyjbjgjdyj/bjzy/zyypjs/dyws/202111/W020211105428910657576.png';
const broken = 'https://img31.mtime.cn/mt/2014/02/22/231009.69409770_o.jpg';
test('only the confirmed broken Spring poster is replaced', () => {
  const source = fs.readFileSync(path.join(root, 'cloudfunctions/searchMovieByTitle/index.js'), 'utf8');
  const context = { URL, normalizeForMatch: s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '') };
  vm.createContext(context);
  vm.runInContext(source.slice(source.indexOf('const MTIME_POSTER_FALLBACKS'), source.indexOf('async function searchViaMtime')), context);
  const movie = { movieId: 12717, year: 2003, nameEn: 'Spring, Summer, Fall, Winter... and Spring', img: broken };
  assert.equal(context.mtimePoster(movie), replacement);
  assert.equal(context.mtimePoster({ ...movie, img: 'https://img5.mtime.cn/new.jpg' }), 'https://img5.mtime.cn/new.jpg');
  assert.equal(context.mtimePoster({ ...movie, year: 2004 }), broken);
  assert.equal(context.mtimePoster({ ...movie, movieId: 12718 }), broken);
});
test('saving the old poster mirrors the replacement into cloud storage', async () => {
  const source = fs.readFileSync(path.join(root, 'cloudfunctions/syncDailyLog/index.js'), 'utf8');
  const downloads = [];
  const context = {
    Buffer, console, Date, Math,
    axios: { get: async url => { downloads.push(url); return { data: Buffer.from('image') }; } },
    cloud: { uploadFile: async ({ cloudPath }) => ({ fileID: 'cloud://env/' + cloudPath }) },
    shrinkCover: async buffer => buffer
  };
  vm.createContext(context);
  vm.runInContext(source.slice(source.indexOf('const BROKEN_MTIME_POSTER'), source.indexOf('// 超大封面落库前压一档')), context);
  const result = await context.mirrorCover(broken, 'test-user');
  assert.deepEqual(downloads, [replacement]);
  assert.match(result, /^cloud:\/\/env\/daily_boxoffice_covers\//);
});
