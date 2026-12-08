const CanvasHelper = require('../../../utils/canvasHelper.js');
const { WIDTH, HEIGHT, FPS, SECONDS, TERRAIN_PATH, createFootprintRenderer } = require('./footprintVideo.js');

function compileShader(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    return shader;
}

function createFrameTarget(gl) {
    const vertex = compileShader(gl, gl.VERTEX_SHADER, `
        attribute vec2 position;
        varying vec2 uv;
        void main() {
            uv = vec2((position.x + 1.0) * 0.5, (1.0 - position.y) * 0.5);
            gl_Position = vec4(position, 0.0, 1.0);
        }
    `);
    const fragment = compileShader(gl, gl.FRAGMENT_SHADER, `
        precision mediump float;
        uniform sampler2D frame;
        varying vec2 uv;
        void main() { gl_FragColor = texture2D(frame, uv); }
    `);
    const program = gl.createProgram();
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, 'position');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(gl.getUniformLocation(program, 'frame'), 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, WIDTH, HEIGHT, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.viewport(0, 0, WIDTH, HEIGHT);

    return {
        draw(image) {
            const rgba = image.data;
            const pixels = new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, WIDTH, HEIGHT, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            gl.flush();
        },
        destroy() {
            gl.deleteTexture(texture);
            gl.deleteBuffer(buffer);
            gl.deleteProgram(program);
        }
    };
}

async function withTimeout(operation) {
    let timer;
    try {
        return await Promise.race([
            operation,
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('视频录制超时')), 10000); })
        ]);
    } finally {
        clearTimeout(timer);
    }
}

async function recordFootprintVideo(stops, theme, { isCancelled, onProgress }) {
    const canvas2d = wx.createOffscreenCanvas({ type: '2d', width: WIDTH, height: HEIGHT });
    const canvasGl = wx.createOffscreenCanvas({ type: 'webgl', width: WIDTH, height: HEIGHT });
    const ctx = canvas2d.getContext('2d');
    const gl = canvasGl.getContext('webgl', { preserveDrawingBuffer: true });
    if (!ctx || !gl) throw new Error('离屏画布不可用');
    const terrain = await withTimeout(new CanvasHelper(canvas2d, ctx, { width: WIDTH, height: HEIGHT }).loadImage(TERRAIN_PATH, 1));
    if (isCancelled()) return '';
    const drawFrame = createFootprintRenderer(stops, theme, terrain);
    let target;
    let recorder;
    let stopped;
    try {
        target = createFrameTarget(gl);
        recorder = wx.createMediaRecorder(canvasGl, {
            width: WIDTH, height: HEIGHT, fps: FPS, videoBitsPerSecond: 2400, duration: 60
        });
        const stopEvent = new Promise(resolve => {
            recorder.on('stop', result => { stopped = true; resolve(result); });
        });
        await withTimeout(recorder.start());
        const deadline = Date.now() + 50000;
        const frames = FPS * SECONDS;
        for (let i = 0; i < frames; i++) {
            if (isCancelled()) return '';
            if (stopped || Date.now() >= deadline) throw new Error('视频录制提前终止');
            let frameError;
            await withTimeout(recorder.requestFrame(() => {
                try {
                    if (isCancelled()) return;
                    drawFrame(ctx, i * SECONDS / (frames - 1));
                    target.draw(ctx.getImageData(0, 0, WIDTH, HEIGHT));
                } catch (err) {
                    frameError = err;
                }
            }));
            if (frameError) throw frameError;
            if ((i + 1) % 8 === 0 && !isCancelled()) onProgress(Math.floor((i + 1) * 99 / frames));
        }
        if (isCancelled()) return '';
        const result = await withTimeout(recorder.stop());
        const filePath = result?.tempFilePath || (await withTimeout(stopEvent))?.tempFilePath;
        if (!filePath) throw new Error('视频文件生成失败');
        return filePath;
    } finally {
        try {
            if (recorder) await withTimeout(recorder.destroy());
        } catch (err) {
            console.warn('city video recorder cleanup failed', err);
        } finally {
            if (target) target.destroy();
        }
    }
}

module.exports = recordFootprintVideo;
