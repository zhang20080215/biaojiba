'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const store = require('./lib/store.cjs');
const catalog = require('./lib/catalog.cjs');
const compliance = require('./lib/compliance.cjs');
const contentEngine = require('./lib/contentEngine.cjs');
const aiClient = require('./lib/aiClient.cjs');
const videoAssembler = require('./lib/videoAssembler.cjs');

const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PROMO_STUDIO_PORT) || 3888;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.md': 'text/markdown; charset=utf-8',
};

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req, maxBytes = 35 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('请求体超过限制 (35MB)'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('JSON 解析失败'));
      }
    });
    req.on('error', reject);
  });
}

function serveStaticFile(req, res, filePath) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404);
    return res.end('Not Found');
  }
  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  const range = req.headers.range;
  if (range && ['.mp4', '.webm', '.wav', '.mp3'].includes(ext)) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': (end - start) + 1,
      'Content-Type': contentType,
    });
    return fs.createReadStream(filePath, { start, end }).pipe(res);
  }

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(filePath).pipe(res);
}

function safeJoin(rootDir, relPath) {
  const target = path.resolve(rootDir, relPath);
  if (!target.startsWith(path.resolve(rootDir))) return null;
  return target;
}

function resolveRefImagePath(campaignId, refSource) {
  if (!refSource) return '';
  // Built-in benchmark reference image from repo (e.g. "repo:movie-rating-search/01-cover-bilei.png")
  if (refSource.startsWith('repo:')) {
    const rel = refSource.slice('repo:'.length);
    return safeJoin(path.join(store.REPO_ROOT, 'docs', '推广', 'xhs-images'), rel) || '';
  }
  const dir = store.ensureCampaignDir(campaignId);
  return safeJoin(dir, refSource) || '';
}

async function handleApi(req, res, pathname) {
  const method = req.method;

  if (method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      nodeVersion: process.version,
      ffmpeg: videoAssembler.checkFfmpeg(),
      visualStyles: Object.values(contentEngine.VISUAL_STYLES).map(({ id, name, badge, desc }) => ({ id, name, badge, desc })),
      hookAngles: contentEngine.HOOK_ANGLES,
    });
  }

  if (method === 'GET' && pathname === '/api/catalog') {
    return sendJson(res, 200, {
      themes: catalog.loadThemeCatalog(),
      coreFeatures: catalog.getCoreFeatures(),
      schedule30Days: catalog.loadSchedule30Days(),
      existingAssets: catalog.loadExistingPromoAssets(),
      playbooks: Object.entries(contentEngine.PLAYBOOKS).map(([key, p]) => ({
        key,
        topic: p.topic,
        angle: p.angle,
        style: p.style,
        title: p.title,
      })),
    });
  }

  if (method === 'GET' && pathname === '/api/settings') {
    return sendJson(res, 200, store.getSettings());
  }
  if (method === 'POST' && pathname === '/api/settings') {
    return sendJson(res, 200, store.updateSettings(await readJsonBody(req)));
  }

  if (method === 'POST' && pathname === '/api/compliance/check') {
    return sendJson(res, 200, compliance.checkCompliance(await readJsonBody(req)));
  }
  if (method === 'POST' && pathname === '/api/compliance/sanitize') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, { text: compliance.sanitizeText(body.text) });
  }

  if (method === 'POST' && pathname === '/api/prompts/compile') {
    const body = await readJsonBody(req);
    const pages = Array.isArray(body.pages) ? body.pages : [];
    const style = body.style || 'notion';
    const aspect = body.aspect || '3:4';
    const compiled = pages.map((p, i) => ({
      ...p,
      imagePrompt: contentEngine.buildMasterImagePrompt(p, style, i, pages.length, aspect),
    }));
    return sendJson(res, 200, { pages: compiled });
  }

  if (method === 'GET' && pathname === '/api/campaigns') {
    const list = store.listCampaigns().map((c) => ({
      ...c,
      assets: store.listCampaignAssets(c.id),
      compliance: compliance.checkCompliance(c),
    }));
    return sendJson(res, 200, { campaigns: list });
  }
  if (method === 'POST' && pathname === '/api/campaigns') {
    const body = await readJsonBody(req);
    const saved = store.saveCampaign(body);
    return sendJson(res, 200, {
      campaign: {
        ...saved,
        assets: store.listCampaignAssets(saved.id),
        compliance: compliance.checkCompliance(saved),
      },
    });
  }
  if (method === 'DELETE' && pathname.startsWith('/api/campaigns/')) {
    const id = decodeURIComponent(pathname.slice('/api/campaigns/'.length));
    return sendJson(res, 200, store.deleteCampaign(id));
  }

  if (method === 'POST' && pathname === '/api/generate/draft') {
    const body = await readJsonBody(req);
    const result = await aiClient.generateCampaignWithAI(body);
    const campaign = store.saveCampaign({
      id: body.id,
      topic: body.topic || body.themeTitle || result.draft.title,
      platform: body.platform || '小红书',
      angle: body.angle || 'contrast',
      style: body.style || 'notion',
      ...result.draft,
    });
    return sendJson(res, 200, {
      source: result.source,
      note: result.note,
      campaign: {
        ...campaign,
        assets: store.listCampaignAssets(campaign.id),
        compliance: compliance.checkCompliance(campaign),
      },
    });
  }

  // Generate single page image via Gemini / OpenRouter with optional style-lock Reference Image
  if (method === 'POST' && pathname === '/api/generate/image') {
    const body = await readJsonBody(req);
    const campaign = store.getCampaign(body.campaignId);
    if (!campaign) return sendJson(res, 404, { error: '未找到对应内容任务' });
    const dir = store.ensureCampaignDir(campaign.id);
    const idx = Number(body.pageIndex) || 0;
    const fileName = `p${String(idx + 1).padStart(2, '0')}-${Date.now().toString(36)}.png`;
    const outputPath = path.join(dir, fileName);
    const refImagePath = resolveRefImagePath(campaign.id, body.refImage);

    const result = await aiClient.generateImageWithAI({
      prompt: body.prompt,
      aspectRatio: body.aspectRatio || (campaign.platform === '抖音' ? '9:16' : '3:4'),
      outputPath,
      refImagePath,
      provider: body.provider,
      model: body.model,
    });

    // Attach generated image filename to that page
    const pages = Array.isArray(campaign.pages) ? [...campaign.pages] : [];
    if (pages[idx]) {
      pages[idx] = { ...pages[idx], generatedImage: fileName };
      store.saveCampaign({ id: campaign.id, pages });
    }

    return sendJson(res, 200, {
      fileName,
      url: `/output/${encodeURIComponent(campaign.id)}/${encodeURIComponent(fileName)}`,
      usedRef: result.usedRef,
      model: result.model,
      assets: store.listCampaignAssets(campaign.id),
    });
  }

  // Upload image/video/audio (e.g. generated in Google AI Pro Gemini Web / Flow / Whisk / NotebookLM)
  if (method === 'POST' && pathname === '/api/assets/upload') {
    const body = await readJsonBody(req, 45 * 1024 * 1024);
    const campaign = store.getCampaign(body.campaignId);
    if (!campaign) return sendJson(res, 404, { error: '未找到对应内容任务' });
    const dir = store.ensureCampaignDir(campaign.id);
    const safeName = String(body.fileName || `asset-${Date.now()}.png`).replace(/[^a-zA-Z0-9._\u4e00-\u9fa5-]/g, '_');
    const dataUrl = String(body.dataUrl || '');
    const b64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
    if (!b64) return sendJson(res, 400, { error: '文件内容为空' });

    fs.writeFileSync(path.join(dir, safeName), Buffer.from(b64, 'base64'));

    if (body.pageIndex !== undefined && body.pageIndex !== null) {
      const idx = Number(body.pageIndex);
      const pages = Array.isArray(campaign.pages) ? [...campaign.pages] : [];
      if (pages[idx]) {
        pages[idx] = { ...pages[idx], generatedImage: safeName };
        store.saveCampaign({ id: campaign.id, pages });
      }
    }

    return sendJson(res, 200, {
      fileName: safeName,
      url: `/output/${encodeURIComponent(campaign.id)}/${encodeURIComponent(safeName)}`,
      assets: store.listCampaignAssets(campaign.id),
    });
  }

  if (method === 'POST' && pathname === '/api/generate/veo') {
    const body = await readJsonBody(req);
    const campaign = store.getCampaign(body.campaignId);
    if (!campaign) return sendJson(res, 404, { error: '未找到对应内容任务' });
    const dir = store.ensureCampaignDir(campaign.id);
    const idx = Number(body.sceneIndex) || 0;
    const fileName = `veo-s${String(idx + 1).padStart(2, '0')}-${Date.now().toString(36)}.mp4`;
    const outputPath = path.join(dir, fileName);

    const result = await aiClient.generateVideoWithVeo({
      prompt: body.prompt,
      aspectRatio: body.aspectRatio || '9:16',
      durationSeconds: Number(body.durationSeconds) || 5,
      outputPath,
      model: body.model,
    });

    return sendJson(res, 200, {
      fileName,
      url: `/output/${encodeURIComponent(campaign.id)}/${encodeURIComponent(fileName)}`,
      model: result.model,
      assets: store.listCampaignAssets(campaign.id),
    });
  }

  if (method === 'POST' && pathname === '/api/video/tts') {
    const body = await readJsonBody(req);
    const campaign = store.getCampaign(body.campaignId);
    if (!campaign) return sendJson(res, 404, { error: '未找到对应内容任务' });
    const dir = store.ensureCampaignDir(campaign.id);
    const text = body.text || (campaign.videoScenes || []).map((s) => s.narration).filter(Boolean).join('。');
    const fileName = `voice-${Date.now().toString(36)}.wav`;
    const outputWavPath = path.join(dir, fileName);
    videoAssembler.generateTtsAudio({ text, outputWavPath, rate: body.rate ?? 1 });
    return sendJson(res, 200, {
      fileName,
      url: `/output/${encodeURIComponent(campaign.id)}/${encodeURIComponent(fileName)}`,
      durationSeconds: videoAssembler.probeDurationSeconds(outputWavPath),
      assets: store.listCampaignAssets(campaign.id),
    });
  }

  if (method === 'POST' && pathname === '/api/video/assemble') {
    const body = await readJsonBody(req);
    const campaign = store.getCampaign(body.campaignId);
    if (!campaign) return sendJson(res, 404, { error: '未找到对应内容任务' });
    const dir = store.ensureCampaignDir(campaign.id);

    const mode = body.mode || 'slideshow';
    const audioPath = body.audioFile ? safeJoin(dir, body.audioFile) : '';
    const fileName = `final-${mode}-${Date.now().toString(36)}.mp4`;
    const outputMp4Path = path.join(dir, fileName);

    const files = (body.files || []).map((f) => safeJoin(dir, f)).filter(Boolean);
    if (!files.length) {
      return sendJson(res, 400, { error: '请先生成或导入至少 1 张高质量成图 / Veo 视频片段再合成！' });
    }

    const result = mode === 'concat'
      ? videoAssembler.concatVideoClips({ clipPaths: files, outputMp4Path, audioPath })
      : videoAssembler.assembleSlideshowVideo({
          imagePaths: files,
          outputMp4Path,
          secondsPerSlide: Number(body.secondsPerSlide) || 4,
          audioPath,
        });

    return sendJson(res, 200, {
      fileName,
      url: `/output/${encodeURIComponent(campaign.id)}/${encodeURIComponent(fileName)}`,
      durationSeconds: result.durationSeconds,
      assets: store.listCampaignAssets(campaign.id),
    });
  }

  if (method === 'POST' && pathname === '/api/export/bundle') {
    const body = await readJsonBody(req);
    const campaign = store.getCampaign(body.campaignId);
    if (!campaign) return sendJson(res, 404, { error: '未找到对应内容任务' });
    const dir = store.ensureCampaignDir(campaign.id);
    const comp = compliance.checkCompliance(campaign);
    const md = [
      `# ${campaign.title || campaign.topic}`,
      `- 平台：${campaign.platform || '小红书'} | 画风：${campaign.style || 'notion'} | 合规分：${comp.score}/100`,
      '',
      '## 备选高点击标题',
      ...(campaign.titleOptions || [campaign.title]).map((t, i) => `${i + 1}. ${t}`),
      '',
      '## 正文',
      campaign.body || '',
      '',
      `标签：${(campaign.tags || []).join(' ')}`,
      '',
      '## 逐页信息图 Prompt（可直接贴进 Gemini / Nano Banana Pro）',
      ...(campaign.pages || []).map((p, i) => `### P${i + 1} · ${p.headline}\n\`\`\`markdown\n${p.imagePrompt || ''}\n\`\`\``),
      '',
      '## 竖屏短视频分镜 & Veo 提示词',
      ...(campaign.videoScenes || []).map((s, i) => `### 镜头${i + 1} [${s.timeRange}] ${s.subtitle}\n- 口播：${s.narration}\n- Veo Prompt：\`${s.veoPrompt || ''}\``),
    ].join('\n');

    const fileName = 'publish-kit.md';
    fs.writeFileSync(path.join(dir, fileName), md, 'utf8');
    return sendJson(res, 200, {
      fileName,
      url: `/output/${encodeURIComponent(campaign.id)}/${encodeURIComponent(fileName)}`,
      folderPath: dir,
      assets: store.listCampaignAssets(campaign.id),
    });
  }

  return sendJson(res, 404, { error: 'API 路由不存在' });
}

function createServer() {
  store.ensureDirs();
  return http.createServer(async (req, res) => {
    try {
      const parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = decodeURIComponent(parsed.pathname);

      if (pathname.startsWith('/api/')) {
        return await handleApi(req, res, pathname);
      }
      if (pathname.startsWith('/output/')) {
        const filePath = safeJoin(store.OUTPUT_DIR, pathname.slice('/output/'.length));
        if (!filePath) { res.writeHead(403); return res.end('Forbidden'); }
        return serveStaticFile(req, res, filePath);
      }
      if (pathname.startsWith('/repo-promo/')) {
        const xhsRoot = path.join(store.REPO_ROOT, 'docs', '推广', 'xhs-images');
        const filePath = safeJoin(xhsRoot, pathname.slice('/repo-promo/'.length));
        if (!filePath) { res.writeHead(403); return res.end('Forbidden'); }
        return serveStaticFile(req, res, filePath);
      }

      const relPublic = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const filePath = safeJoin(PUBLIC_DIR, relPublic);
      if (!filePath) { res.writeHead(403); return res.end('Forbidden'); }
      serveStaticFile(req, res, filePath);
    } catch (err) {
      sendJson(res, 500, { error: err.message || '服务器内部错误' });
    }
  });
}

if (require.main === module) {
  const server = createServer();
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`\n✨ 标记吧 · 高质量内容生产工坊已启动: http://127.0.0.1:${PORT}\n`);
  });
}

module.exports = { createServer, handleApi };
