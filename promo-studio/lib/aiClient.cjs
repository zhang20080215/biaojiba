'use strict';

const fs = require('fs');
const path = require('path');
const { getSettings } = require('./store.cjs');
const contentEngine = require('./contentEngine.cjs');

function extractJsonFromText(text) {
  const cleaned = String(text || '').trim();
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : cleaned;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace === -1) {
    throw new Error('AI 返回内容未包含合法 JSON');
  }
  return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
}

function fileToInlineImage(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const ext = path.extname(filePath).slice(1).toLowerCase();
  const mimeType = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
  const data = fs.readFileSync(filePath).toString('base64');
  return { mimeType, data, dataUrl: `data:${mimeType};base64,${data}` };
}

function buildAiProPromptPack(campaign) {
  const pages = campaign.pages || [];
  const scenes = campaign.videoScenes || [];
  const styleKey = campaign.style || 'notion';
  const aspect = campaign.platform === '抖音' ? '9:16' : '3:4';

  const geminiWebImagePrompts = pages.map((p, idx) => ({
    index: idx + 1,
    role: p.role || 'content',
    headline: p.headline || `第 ${idx + 1} 页`,
    prompt: p.imagePrompt || contentEngine.buildMasterImagePrompt(p, styleKey, idx, pages.length, aspect),
  }));

  const flowVeoPrompts = scenes.map((s, idx) => ({
    index: idx + 1,
    timeRange: s.timeRange || '',
    subtitle: s.subtitle || '',
    prompt: `${s.veoPrompt || ''}\nFormat: 9:16 vertical, 24fps cinematic 35mm look, natural lighting, no on-screen text, no watermark.`,
  }));

  return {
    geminiWebUrl: 'https://gemini.google.com/app',
    flowVeoUrl: 'https://labs.google/fx/tools/flow',
    whiskUrl: 'https://labs.google/fx/tools/whisk',
    notebookLmUrl: 'https://notebooklm.google.com/',
    geminiWebImagePrompts,
    flowVeoPrompts,
  };
}

async function generateCampaignWithAI(input) {
  const settings = getSettings({ includeRawSecrets: true });
  const provider = input.provider || settings.provider;
  const style = input.style || 'notion';
  const angle = input.angle || 'contrast';
  const aspect = input.platform === '抖音' ? '9:16' : '3:4';

  // High-CTR human-crafted playbook when in AI Pro manual mode or no API key configured
  if (
    provider === 'aipro-manual' ||
    (provider === 'gemini' && !settings.geminiApiKey) ||
    (provider === 'openrouter' && !settings.openrouterApiKey)
  ) {
    const draft = contentEngine.selectPlaybook({
      topic: input.topic,
      angle,
      style,
      themeTitle: input.themeTitle,
      themeDesc: input.themeDesc,
      hook: input.hook,
      endingQuestion: input.endingQuestion,
    });
    const compiled = contentEngine.attachPromptsToDraft(draft, style, aspect);
    return {
      source: 'playbook',
      note: provider === 'aipro-manual'
        ? '已按高点击爆款结构生成人话文案 + 逐页精细信息图 Prompt（可直接贴进 Gemini 网页版生图）'
        : '未填写 API Key，已用内置高点击真人样本库生成初稿（填入 Gemini/OpenRouter Key 可实时 AI 定制）',
      draft: compiled,
      aiProPack: buildAiProPromptPack({ ...input, ...compiled }),
    };
  }

  const systemPrompt = contentEngine.buildHighCtrSystemPrompt({
    platform: input.platform || '小红书',
    angle,
    style,
  });

  const userPrompt = [
    `选题方向：${input.topic || input.themeTitle || '电影评分反差与避雷'}`,
    input.themeTitle ? `对应小程序真实主题：${input.themeTitle}（${input.themeDesc || ''}）` : '',
    input.hook ? `希望突出的情绪/反差：${input.hook}` : '',
    input.extraNotes ? `补充要求：${input.extraNotes}` : '',
    '请生成 3 个高点击备选标题、去AI味真实影迷口吻正文、4 页高点击信息图（每页必须有具体的视觉隐喻、荧光笔高亮词、真实电影/数字细节）以及 4 段纯口语竖屏短视频分镜。',
  ].filter(Boolean).join('\n');

  let rawText = '';

  if (provider === 'gemini') {
    const model = input.model || settings.geminiTextModel || 'gemini-2.5-flash';
    const baseUrl = (settings.geminiBaseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
    const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(settings.geminiApiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0.9,
          responseMimeType: 'application/json',
        },
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || `Gemini API 失败 (${res.status})`);
    rawText = data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  } else if (provider === 'openrouter') {
    const model = input.model || settings.openrouterTextModel || 'google/gemini-2.5-flash';
    const baseUrl = (settings.openrouterBaseUrl || 'https://openrouter.ai/api/v1').replace(/\/$/, '');
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.openrouterApiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.9,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || `OpenRouter 失败 (${res.status})`);
    rawText = data.choices?.[0]?.message?.content || '';
  }

  const parsed = extractJsonFromText(rawText);
  const fallback = contentEngine.selectPlaybook({ topic: input.topic, angle, style });
  const merged = contentEngine.attachPromptsToDraft({
    titleOptions: Array.isArray(parsed.titleOptions) && parsed.titleOptions.length ? parsed.titleOptions : [parsed.title || fallback.title],
    title: parsed.title || fallback.title,
    body: parsed.body || fallback.body,
    tags: Array.isArray(parsed.tags) && parsed.tags.length ? parsed.tags : fallback.tags,
    endingQuestion: parsed.endingQuestion || fallback.endingQuestion,
    pages: Array.isArray(parsed.pages) && parsed.pages.length ? parsed.pages : fallback.pages,
    videoScenes: Array.isArray(parsed.videoScenes) && parsed.videoScenes.length ? parsed.videoScenes : fallback.videoScenes,
  }, style, aspect);

  return {
    source: provider,
    note: `已通过 ${provider} 生成高点击人话文案与逐页精细信息图 Prompt`,
    draft: merged,
    aiProPack: buildAiProPromptPack({ ...input, ...merged }),
  };
}

/**
 * Generates an infographic/cover image via Gemini native image model or OpenRouter.
 * Supports passing a reference image (refImagePath) to lock visual style across the whole carousel!
 */
async function generateImageWithAI({ prompt, aspectRatio = '3:4', outputPath, refImagePath = '', provider: overrideProvider, model: overrideModel }) {
  const settings = getSettings({ includeRawSecrets: true });
  const provider = overrideProvider || settings.provider;
  const refImg = fileToInlineImage(refImagePath);
  const finalPrompt = refImg
    ? `${prompt}\n\n[STYLE CONSISTENCY] Match the exact hand-drawn illustration style, line weight, typography feel, color accents, and whitespace rhythm of the attached reference image.`
    : prompt;

  if (provider === 'gemini') {
    if (!settings.geminiApiKey) throw new Error('请先在右上角「引擎设置」填入 GEMINI_API_KEY，或直接复制下方 Prompt 去 Gemini 网页版免费生图');
    const model = overrideModel || settings.geminiImageModel || 'gemini-2.5-flash-image-preview';
    const baseUrl = (settings.geminiBaseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');

    if (model.toLowerCase().startsWith('imagen')) {
      const url = `${baseUrl}/models/${encodeURIComponent(model)}:predict?key=${encodeURIComponent(settings.geminiApiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instances: [{ prompt: finalPrompt }],
          parameters: { sampleCount: 1, aspectRatio },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || `Imagen 失败 (${res.status})`);
      const b64 = data.predictions?.[0]?.bytesBase64Encoded;
      if (!b64) throw new Error('Imagen 未返回图片数据');
      fs.writeFileSync(outputPath, Buffer.from(b64, 'base64'));
      return { outputPath, model, provider: 'gemini-imagen', usedRef: false };
    }

    const parts = [];
    if (refImg) {
      parts.push({ inlineData: { mimeType: refImg.mimeType, data: refImg.data } });
    }
    parts.push({ text: `${finalPrompt}\nAspect ratio: ${aspectRatio}.` });

    const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(settings.geminiApiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          responseModalities: ['IMAGE', 'TEXT'],
        },
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || `Gemini 生图失败 (${res.status})`);
    const respParts = data.candidates?.[0]?.content?.parts || [];
    const imgPart = respParts.find((p) => p.inlineData?.data);
    if (!imgPart) throw new Error('Gemini 响应中未包含图片，请确认所选模型支持原生生图');
    fs.writeFileSync(outputPath, Buffer.from(imgPart.inlineData.data, 'base64'));
    return { outputPath, model, provider: 'gemini', usedRef: Boolean(refImg) };
  }

  if (provider === 'openrouter') {
    if (!settings.openrouterApiKey) throw new Error('请先在右上角「引擎设置」填入 OPENROUTER_API_KEY');
    const model = overrideModel || settings.openrouterImageModel || 'google/gemini-3-pro-image-preview';
    const baseUrl = (settings.openrouterBaseUrl || 'https://openrouter.ai/api/v1').replace(/\/$/, '');

    const content = refImg
      ? [
          { type: 'image_url', image_url: { url: refImg.dataUrl } },
          { type: 'text', text: `${finalPrompt}\nAspect ratio: ${aspectRatio}.` },
        ]
      : `${finalPrompt}\nAspect ratio: ${aspectRatio}.`;

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.openrouterApiKey}`,
      },
      body: JSON.stringify({
        model,
        modalities: ['image', 'text'],
        messages: [{ role: 'user', content }],
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || `OpenRouter 生图失败 (${res.status})`);
    const msg = data.choices?.[0]?.message;
    const imageUrl = msg?.images?.[0]?.image_url?.url || msg?.images?.[0]?.url || '';
    if (imageUrl.startsWith('data:image/')) {
      fs.writeFileSync(outputPath, Buffer.from(imageUrl.split(',')[1], 'base64'));
      return { outputPath, model, provider: 'openrouter', usedRef: Boolean(refImg) };
    }
    if (imageUrl.startsWith('http')) {
      const imgRes = await fetch(imageUrl);
      fs.writeFileSync(outputPath, Buffer.from(await imgRes.arrayBuffer()));
      return { outputPath, model, provider: 'openrouter', usedRef: Boolean(refImg) };
    }
    throw new Error('OpenRouter 响应中未找到生成的图片');
  }

  throw new Error('当前为 Google AI Pro 协同模式：请点「复制专业 Prompt」贴入 Gemini 网页版生图，然后直接拖入该页即可！');
}

async function generateVideoWithVeo({ prompt, aspectRatio = '9:16', durationSeconds = 5, outputPath, model: overrideModel }) {
  const settings = getSettings({ includeRawSecrets: true });
  if (!settings.geminiApiKey) {
    throw new Error('调用 Veo API 需要 GEMINI_API_KEY；若使用 Google AI Pro 会员额度，请复制下方 Flow 提示词生成后拖入拼接。');
  }
  const model = overrideModel || settings.geminiVideoModel || 'veo-2.0-generate-001';
  const baseUrl = (settings.geminiBaseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
  const startUrl = `${baseUrl}/models/${encodeURIComponent(model)}:predictLongRunning?key=${encodeURIComponent(settings.geminiApiKey)}`;

  const startRes = await fetch(startUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      instances: [{ prompt }],
      parameters: { aspectRatio, durationSeconds },
    }),
  });
  const op = await startRes.json();
  if (!startRes.ok) throw new Error(op.error?.message || `Veo 启动失败 (${startRes.status})`);
  const opName = op.name;
  if (!opName) throw new Error('Veo 未返回任务 Operation');

  for (let i = 0; i < 48; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    const pollRes = await fetch(`${baseUrl}/${opName}?key=${encodeURIComponent(settings.geminiApiKey)}`);
    const pollData = await pollRes.json();
    if (!pollRes.ok) throw new Error(pollData.error?.message || 'Veo 状态轮询失败');
    if (pollData.done) {
      if (pollData.error) throw new Error(pollData.error.message || 'Veo 生成失败');
      const videoUri = pollData.response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri
        || pollData.response?.generatedVideos?.[0]?.video?.uri;
      if (!videoUri) throw new Error('Veo 未返回视频下载地址');
      const dlUrl = videoUri.includes('?')
        ? `${videoUri}&key=${encodeURIComponent(settings.geminiApiKey)}`
        : `${videoUri}?key=${encodeURIComponent(settings.geminiApiKey)}`;
      const videoRes = await fetch(dlUrl);
      if (!videoRes.ok) throw new Error(`下载 Veo 视频失败 (${videoRes.status})`);
      fs.writeFileSync(outputPath, Buffer.from(await videoRes.arrayBuffer()));
      return { outputPath, model, provider: 'gemini-veo' };
    }
  }
  throw new Error('Veo 生成超时，请稍后重试');
}

module.exports = {
  buildAiProPromptPack,
  generateCampaignWithAI,
  generateImageWithAI,
  generateVideoWithVeo,
};
