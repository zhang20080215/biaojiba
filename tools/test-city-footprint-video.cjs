const assert = require('node:assert/strict');
const test = require('node:test');
const { FPS, SECONDS, TERRAIN_PATH, buildFootprint, createFootprintRenderer } = require('../pages/city/share/footprintVideo.js');
const recordFootprintVideo = require('../pages/city/share/recordFootprintVideo.js');

const theme = { key: 'goldSand' };
const cities = [
    { _id: 'bj', name: '北京', province: '北京' },
    { _id: 'gz', name: '广州', province: '广东' },
    { _id: 'sz', name: '深圳', province: '广东' },
    { _id: 'cd', name: '成都', province: '四川' },
    { _id: 'other', name: '没有坐标的地点', province: '广东' }
];
const stops = buildFootprint(cities,
    { bj: 'watched', gz: 'watched', sz: 'watched', cd: 'wish', other: 'watched' },
    { bj: 'later', gz: 'batch1', sz: 'batch2' }, [
        { _id: 'later', marked_at: '2026-12-01' },
        { _id: 'batch1', marked_at: '2026-10-01' },
        { _id: 'batch2', marked_at: new Date('2026-10-01') }
    ]);

function mockedMethods(overrides) {
    return new Proxy(overrides, { get: (target, key) => target[key] ?? (() => {}) });
}

test('只播放去过的城市，按打卡时间排序，缺少坐标的城市仍计入总览', () => {
    assert.deepEqual(stops.map(stop => stop.name), ['广州', '深圳', '北京', '没有坐标的地点']);
    assert.ok(stops.slice(0, 3).every(stop => stop.point.every(Number.isFinite)));
    assert.equal(stops[3].point, null);

    const text = [];
    const mapBounds = [];
    const terrain = {};
    const ctx = mockedMethods({
        createLinearGradient: () => ({ addColorStop() {} }),
        fillText: value => text.push(value),
        drawImage: (image, ...bounds) => { assert.equal(image, terrain); mapBounds.push(bounds); }
    });
    const drawFrame = createFootprintRenderer(stops, theme, terrain);
    drawFrame(ctx, 1);
    drawFrame(ctx, 2);
    assert.ok(text.includes('广州'));
    assert.ok(!text.includes('北京'));
    assert.ok(mapBounds[1][2] > mapBounds[0][2], '开场推近第一座城市');
    text.length = 0;
    drawFrame(ctx, SECONDS);
    assert.ok(mapBounds[2][2] < mapBounds[1][2], '结束前拉回全景');
    assert.deepEqual(text.slice(2, 7), ['我的城市足迹', '4', '2', '去过的城市', '点亮的省级地区']);
});

test('录像逐帧上传，完成和中断时都释放录制资源', async t => {
    const calls = [];
    const ctx = mockedMethods({
        createLinearGradient: () => ({ addColorStop() {} }),
        getImageData: () => ({ data: new Uint8ClampedArray(4) })
    });
    const gl = mockedMethods({
        getShaderParameter: () => true,
        getProgramParameter: () => true,
        drawArrays: () => calls.push('draw'),
        deleteTexture: () => calls.push('release-texture')
    });
    const previousWx = global.wx;
    t.after(() => { global.wx = previousWx; });
    let onStop;
    global.wx = {
        getImageInfo({ src, success }) {
            assert.equal(src, TERRAIN_PATH);
            success({ path: src });
        },
        createOffscreenCanvas: ({ type }) => ({
            getContext: () => type === '2d' ? ctx : gl,
            createImage: () => ({ set src(path) { assert.equal(path, TERRAIN_PATH); this.onload(); } })
        }),
        createMediaRecorder: () => ({
            on(event, listener) { if (event === 'stop') onStop = listener; },
            async start() { calls.push('start'); },
            async requestFrame(draw) { draw(); },
            async stop() {
                calls.push('stop');
                setTimeout(() => onStop({ tempFilePath: 'wxfile://footprint.mp4' }), 0);
            },
            async destroy() { calls.push('destroy'); }
        })
    };
    const progress = [];
    assert.equal(await recordFootprintVideo(stops, theme, { isCancelled: () => false, onProgress: p => progress.push(p) }), 'wxfile://footprint.mp4');
    assert.deepEqual(calls, ['start', ...Array(FPS * SECONDS).fill('draw'), 'stop', 'destroy', 'release-texture']);
    assert.equal(progress[progress.length - 1], 99);

    calls.length = 0;
    assert.equal(await recordFootprintVideo(stops, theme, { isCancelled: () => calls.includes('draw'), onProgress() {} }), '');
    assert.deepEqual(calls, ['start', 'draw', 'destroy', 'release-texture']);
});
