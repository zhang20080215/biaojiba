const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const cos = require('../cloudfunctions/syncCoversToCos/cos');

const key = 'doubanDocumentary250_covers/doubanDocumentary250_差馆_2010_1793678409566.jpg';

test('COS signs the original key and encodes only the HTTP path', () => {
  // Reference signatures from cos-nodejs-sdk-v5 3.0.0 getAuth with KeyTime 1699999940;1700000600.
  for (const [name, signature] of [
    ['test/abc.jpg', '42851011038570dc1a8864c81520f256b69deda6'],
    [key, 'adb6eb3a2df381449fa8a905c13bda5e59b5baeb'],
    ['test/100% +特殊!.jpg', '22d4db3a868c95b795cfff3417012f8929992fb6'],
  ]) {
    const req = cos.putRequest({ key: name, host: 'example-123.cos.ap-guangzhou.myqcloud.com',
      secretId: 'AKID_TEST', secretKey: 'SECRET_TEST', nowSec: 1700000000 });
    assert.equal(req.path, '/' + name.split('/').map(encodeURIComponent).join('/'));
    assert.ok(req.headers.Authorization.endsWith('q-signature=' + signature));
    assert.equal(req.headers['x-cos-forbid-overwrite'], 'true');
  }
});

function fixture(status, failScan = false) {
  const calls = [];
  const https = {
    Agent: class {},
    request(options, callback) {
      calls.push(options);
      const req = new EventEmitter();
      req.end = () => {
        const res = new EventEmitter();
        res.statusCode = options.method === 'HEAD' ? status : 200;
        res.resume = () => {};
        callback(res);
        res.emit('end');
      };
      return req;
    },
  };
  const cloud = {
    init() {}, getWXContext: () => ({}),
    database: () => ({
      command: { exists: () => true },
      collection(name) {
        return {
          where() { return this; }, orderBy() { return this; }, limit() { return this; }, field() { return this; },
          async get() {
            if (failScan) throw new Error('offline');
            return { data: name === 'movies' ? [{ cover: 'cloud://env.bucket/' + key }] : [] };
          },
        };
      },
    }),
    downloadFile: async () => ({ fileContent: Buffer.from('cover') }),
  };
  const box = { exports: {}, console: { log() {} }, Buffer,
    process: { env: { COS_SECRET_ID: 'AKID_TEST', COS_SECRET_KEY: 'SECRET_TEST' } },
    require: name => ({ 'wx-server-sdk': cloud, https, './cos': cos })[name] };
  vm.runInNewContext(fs.readFileSync(require.resolve('../cloudfunctions/syncCoversToCos'), 'utf8'), box);
  return { main: box.exports.main, calls };
}

test('targeted backfill writes only a confirmed missing object', async () => {
  for (const status of [404, 200, 403, 503]) {
    const { main, calls } = fixture(status);
    const result = await main({ onlyKey: key });
    assert.equal(result.uploaded, Number(status === 404));
    assert.equal(result.skipped, Number(status === 200));
    assert.equal(result.failed, Number(status === 403 || status === 503));
    assert.deepEqual(calls.map(c => c.method), status === 404 ? ['HEAD', 'PUT'] : ['HEAD']);
    assert.ok(calls.every(c => c.path === cos.cosEncodePath(key)));
  }
});

test('verify pages are read-only, failures keep their absolute index, incomplete scans never upload', async () => {
  const { main, calls } = fixture(404);
  const page = await main({ verify: true, startFrom: 2, maxItems: 2, rawOnly: true });
  assert.equal(page.checked, 2);
  assert.equal(page.nextStartFrom, 4);
  assert.equal(page.failedSamples[0].idx, 2);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(c => c.method === 'HEAD'));
  assert.equal((await main({ onlyKey: 'other' })).error, 'key_not_found');
  const broken = fixture(404, true);
  assert.equal((await broken.main({})).error, 'incomplete_scan');
  assert.equal(broken.calls.length, 0);
});
