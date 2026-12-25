// utils/canvasHelper.js - Canvas绘图工具类
const imageCacheManager = require('./imageCacheManager');

// 跨海报页会话级 tempFileURL 缓存（匹配 maxAge=60min，缓存 50min 留 10min 安全余量）
const CLOUD_TEMP_TTL_MS = 50 * 60 * 1000;
const CLOUD_TEMP_BATCH_SIZE = 50;
const _cloudTempCache = new Map();
const _cloudTempInflight = new Map();
let _batchQueue = [];
let _batchTimer = null;

function flushCloudTempBatch() {
  _batchTimer = null;
  const items = _batchQueue;
  _batchQueue = [];
  if (!items.length) return;

  for (let i = 0; i < items.length; i += CLOUD_TEMP_BATCH_SIZE) {
    const chunk = items.slice(i, i + CLOUD_TEMP_BATCH_SIZE);
    const fileList = chunk.map(x => ({ fileID: x.fileID, maxAge: 60 * 60 }));
    wx.cloud.getTempFileURL({ fileList }).then(res => {
      const urlMap = {};
      ((res && res.fileList) || []).forEach(f => {
        if (f && f.fileID && f.tempFileURL) urlMap[f.fileID] = f.tempFileURL;
      });
      const expireAt = Date.now() + CLOUD_TEMP_TTL_MS;
      chunk.forEach(item => {
        const url = urlMap[item.fileID];
        _cloudTempInflight.delete(item.fileID);
        if (url) {
          _cloudTempCache.set(item.fileID, { url, expireAt });
          item.resolve(url);
        } else {
          item.reject(new Error('获取临时URL失败'));
        }
      });
    }).catch(err => {
      chunk.forEach(item => {
        _cloudTempInflight.delete(item.fileID);
        item.reject(err);
      });
    });
  }
}

function CanvasHelper(canvas, ctx, canvasSize) {
  this.canvas = canvas;
  this.ctx = ctx;
  this.canvasSize = canvasSize;
  this.imageCache = {}; // 图片缓存，使用对象代替Map以提高兼容性
}

CanvasHelper.prototype.loadImage = async function (url, retryCount = 3, options = {}) {
  // 1. 检查本页面内存缓存（最快）
  if (this.imageCache[url]) {
    return this.imageCache[url];
  }

  // 辅助函数：根据路径创建Image对象（用于 Canvas 2D）
  const createImageObject = (path) => {
    return new Promise((resolve, reject) => {
      if (this.canvas && this.canvas.createImage) {
        const img = this.canvas.createImage();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Image Object Load Error: ' + path));
        img.src = path;
      } else {
        resolve(path); // 降级为旧版路径
      }
    });
  };

  // 如果是网络图片或云存储图片，需要先下载到本地
  let localPath = url;

  // 判断是否是网络图片（http/https开头）
  // 开发者工具把本机文件映射为 http://usr/、http://tmp/，无需再次 downloadFile。
  const remote = /^https?:\/\//.test(url) && !/^http:\/\/(usr|tmp)\//.test(url);
  if (remote) {
    // 2. 查询跨页面会话缓存（列表页预下载的本地路径）
    const cachedPath = imageCacheManager.getLocalPath(url);
    if (cachedPath) {
      try {
        if (options.directLocal && this.canvas && this.canvas.createImage) {
          return await createImageObject(cachedPath);
        }
        // 验证临时文件仍然可访问
        const res = await this._getImageInfo(cachedPath);
        const imgObj = await createImageObject(res.path);
        this.imageCache[url] = imgObj;
        console.debug('[ImageCache] 命中跨页面缓存:', url.substring(url.lastIndexOf('/') + 1));
        return imgObj;
      } catch (e) {
        // 临时文件已失效，继续正常下载
        console.debug('[ImageCache] 缓存路径失效，重新下载');
      }
    }

    // 3. 正常下载（静默，不输出日志）
    try {
      localPath = await this._downloadFile(url);
      // 写入跨页面会话缓存，供下次复用
      imageCacheManager.cacheLocalPath(url, localPath);
    } catch (err) {
      console.error('下载网络图片失败:', err);
      // 如果下载失败，尝试直接使用URL（某些情况下wx.getImageInfo支持网络URL）
    }
  }

  // 拼贴只需 Canvas 节点。优先直接解码下载成功的文件，失败时再走原有兼容流程。
  if (options.directLocal && localPath !== url && this.canvas && this.canvas.createImage) {
    try { return await createImageObject(localPath); } catch (_) {}
  }
  // 尝试获取图片信息
  for (let i = 0; i < retryCount; i++) {
    try {
      const res = await this._getImageInfo(localPath);
      const imgObj = await createImageObject(res.path);
      this.imageCache[url] = imgObj;
      return imgObj;
    } catch (err) {
      console.error(`加载图片失败 (尝试 ${i + 1}/${retryCount}):`, err, 'URL:', url);
      if (i === retryCount - 1) {
        // 最后一次尝试，如果localPath是下载的临时文件，尝试使用原始URL
        if (remote && localPath !== url) {
          try {
            const res = await this._getImageInfo(url);
            const imgObj = await createImageObject(res.path);
            this.imageCache[url] = imgObj;
            return imgObj;
          } catch (finalErr) {
            throw err; // 抛出原始错误
          }
        }
        throw err;
      }
      // 等待后重试
      await this._sleep(500 * (i + 1));
    }
  }
};

CanvasHelper.prototype._getImageInfo = function (url) {
  return new Promise((resolve, reject) => {
    wx.getImageInfo({
      src: url,
      success: resolve,
      fail: reject
    });
  });
};

CanvasHelper.prototype._sleep = function (ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
};

CanvasHelper.prototype.drawAvatar = async function (avatarUrl, x, y, size) {
  const ctx = this.ctx;
  try {
    let imagePath;

    // 处理微信头像URL
    if (avatarUrl.startsWith('https://thirdwx.qlogo.cn')) {
      const tempPath = await this._downloadFile(avatarUrl);
      imagePath = await this.loadImage(tempPath);
    } else {
      imagePath = await this.loadImage(avatarUrl);
    }

    ctx.save();
    ctx.beginPath();
    ctx.arc(x + size / 2, y + size / 2, size / 2, 0, 2 * Math.PI);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(imagePath, x, y, size, size);
    ctx.restore();
  } catch (err) {
    console.error('绘制头像失败:', err);
    this._drawDefaultAvatar(x, y, size);
  }
};

CanvasHelper.prototype._downloadFile = function (url) {
  return new Promise((resolve, reject) => {
    wx.downloadFile({
      url,
      success: res => {
        if (res.statusCode === 200) {
          resolve(res.tempFilePath);
        } else {
          reject(new Error(`下载失败: ${res.statusCode}`));
        }
      },
      fail: reject
    });
  });
};

CanvasHelper.prototype._drawDefaultAvatar = function (x, y, size) {
  const ctx = this.ctx;
  ctx.save();
  ctx.beginPath();
  ctx.arc(x + size / 2, y + size / 2, size / 2, 0, 2 * Math.PI);
  ctx.closePath();
  ctx.clip();
  ctx.fillStyle = "#eee";
  ctx.fillRect(x, y, size, size);
  ctx.restore();
};

CanvasHelper.prototype.getCloudTempUrl = async function (fileID) {
  if (!fileID || typeof fileID !== 'string') throw new Error('无效的 fileID');

  // 1. 若已开启外部 COS 切流且命中静态封面目录，直连 COS（0 次微信 getTempFileURL 调用）
  if (typeof imageCacheManager.resolveExternalCoverUrl === 'function') {
    const externalUrl = imageCacheManager.resolveExternalCoverUrl(fileID, 'poster');
    if (externalUrl) return externalUrl;
  }

  // 2. 命中会话内 50 分钟缓存直接复用
  const cached = _cloudTempCache.get(fileID);
  if (cached && cached.expireAt > Date.now()) return cached.url;
  if (cached) _cloudTempCache.delete(fileID);

  // 3. 并发去重 + 自动 50 个微批量合并，避免 250 部海报逐张发起 250 次换链
  if (_cloudTempInflight.has(fileID)) return _cloudTempInflight.get(fileID);

  const p = new Promise((resolve, reject) => {
    _batchQueue.push({ fileID, resolve, reject });
    if (_batchQueue.length >= CLOUD_TEMP_BATCH_SIZE) {
      if (_batchTimer) { clearTimeout(_batchTimer); _batchTimer = null; }
      flushCloudTempBatch();
    } else if (!_batchTimer) {
      _batchTimer = setTimeout(flushCloudTempBatch, 20);
    }
  });
  _cloudTempInflight.set(fileID, p);
  return p;
};

CanvasHelper.prototype.clear = function () {
  const { width, height } = this.canvasSize;
  this.ctx.clearRect(0, 0, width, height);
};

CanvasHelper.prototype.clearCache = function () {
  this.imageCache = {};
};

// 添加其他方法
CanvasHelper.prototype.drawRoundRectPath = function (x, y, w, h, r) {
  const ctx = this.ctx;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
};

CanvasHelper.prototype.drawGradientBorder = function (x, y, width, height, borderWidth, borderRadius) {
  const ctx = this.ctx;
  const gradient = ctx.createLinearGradient(x, y, x + width, y + height);
  gradient.addColorStop(0, '#fdecec');
  gradient.addColorStop(1, '#d2f1fe');

  ctx.fillStyle = gradient;
  this.drawRoundRectPath(x, y, width, height, borderRadius);
  ctx.fill();

  ctx.fillStyle = '#fcfcfc';
  this.drawRoundRectPath(
    x + borderWidth,
    y + borderWidth,
    width - borderWidth * 2,
    height - borderWidth * 2,
    borderRadius - borderWidth
  );
  ctx.fill();
};

module.exports = CanvasHelper;
