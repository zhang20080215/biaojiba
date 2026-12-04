const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const replacement = 'https://www.bjiff.com/da/dag_dsyjbjgjdyj/bjzy/zyypjs/dyws/202111/W020211105428910657576.png';
const broken = 'https://img31.mtime.cn/mt/2014/02/22/231009.69409770_o.jpg';
const touchOfSinReplacement = 'https://m.media-amazon.com/images/M/MV5BOTlmMTJjOWUtZmIxNS00ZTJkLWI3NzktODc0NWNmYjNmMzg4XkEyXkFqcGc@._V1_SX600.jpg';
const touchOfSinBroken = 'https://img31.mtime.cn/mt/2013/05/15/112936.46917035_o.jpg';
test('only confirmed broken Mtime posters are replaced', () => {
  const source = fs.readFileSync(path.join(root, 'cloudfunctions/searchMovieByTitle/index.js'), 'utf8');
  const context = { URL, normalizeForMatch: s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '') };
  vm.createContext(context);
  vm.runInContext(source.slice(source.indexOf('const MTIME_POSTER_FALLBACKS'), source.indexOf('async function searchViaMtime')), context);
  const movie = { movieId: 12717, year: 2003, nameEn: 'Spring, Summer, Fall, Winter... and Spring', img: broken };
  assert.equal(context.mtimePoster(movie), replacement);
  assert.equal(context.mtimePoster({ ...movie, img: 'https://img5.mtime.cn/new.jpg' }), 'https://img5.mtime.cn/new.jpg');
  assert.equal(context.mtimePoster({ ...movie, year: 2004 }), broken);
  assert.equal(context.mtimePoster({ ...movie, movieId: 12718 }), broken);

  const touchOfSin = { movieId: 197840, year: 2013, nameEn: 'A Touch Of Sin', img: touchOfSinBroken };
  assert.equal(context.mtimePoster(touchOfSin), touchOfSinReplacement);
  assert.equal(context.mtimePoster({ ...touchOfSin, img: 'https://img5.mtime.cn/new.jpg' }), 'https://img5.mtime.cn/new.jpg');
  assert.equal(context.mtimePoster({ ...touchOfSin, year: 2014 }), touchOfSinBroken);
  assert.equal(context.mtimePoster({ ...touchOfSin, movieId: 197841 }), touchOfSinBroken);
});
test('saving broken Mtime posters mirrors replacements into cloud storage', async () => {
  const source = fs.readFileSync(path.join(root, 'cloudfunctions/syncDailyLog/index.js'), 'utf8');
  const downloads = [];
  const context = {
    Buffer, console, Date, Math,
    axios: { get: async url => { downloads.push(url); return { data: Buffer.from('image') }; } },
    cloud: { uploadFile: async ({ cloudPath }) => ({ fileID: 'cloud://env/' + cloudPath }) },
    shrinkCover: async buffer => buffer
  };
  vm.createContext(context);
  vm.runInContext(source.slice(source.indexOf('const SPRING_POSTER'), source.indexOf('// 超大封面落库前压一档')), context);
  const springResult = await context.mirrorCover(broken, 'test-user');
  const touchResult = await context.mirrorCover(touchOfSinBroken, 'test-user');
  assert.deepEqual(downloads, [replacement, touchOfSinReplacement]);
  assert.match(springResult, /^cloud:\/\/env\/daily_boxoffice_covers\//);
  assert.match(touchResult, /^cloud:\/\/env\/daily_boxoffice_covers\//);
});
