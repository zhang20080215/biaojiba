'use strict';

const state = {
  tab: 'ideate',
  selectedAngle: 'contrast',
  selectedStyle: 'notion',
  health: {},
  catalog: { themes: [], coreFeatures: [], playbooks: [] },
  campaigns: [],
  currentId: null,
  settings: {},
};

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
  return data;
}

function toast(msg, ms = 3200) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), ms);
}

function esc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function currentCampaign() {
  return state.campaigns.find((c) => c.id === state.currentId) || null;
}

function switchTab(tab) {
  state.tab = tab;
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${tab}`));
}

function renderAngleAndStylePills() {
  const angleBox = document.getElementById('anglePills');
  angleBox.innerHTML = (state.health.hookAngles || []).map((a) => `
    <button class="choice-pill ${state.selectedAngle === a.id ? 'active' : ''}" data-angle="${a.id}" title="${esc(a.desc)}">${esc(a.name)}</button>
  `).join('');
  angleBox.querySelectorAll('[data-angle]').forEach((b) => {
    b.addEventListener('click', () => {
      state.selectedAngle = b.dataset.angle;
      renderAngleAndStylePills();
    });
  });

  const styleBox = document.getElementById('stylePills');
  styleBox.innerHTML = (state.health.visualStyles || []).map((s) => `
    <button class="choice-pill ${state.selectedStyle === s.id ? 'active' : ''}" data-style="${s.id}" title="${esc(s.desc)}">${esc(s.name.split('（')[0])}</button>
  `).join('');
  styleBox.querySelectorAll('[data-style]').forEach((b) => {
    b.addEventListener('click', () => {
      state.selectedStyle = b.dataset.style;
      renderAngleAndStylePills();
    });
  });
}

function renderThemeDropdown() {
  const sel = document.getElementById('selectTheme');
  const items = [
    ...(state.catalog.coreFeatures || []),
    ...(state.catalog.themes || []),
  ];
  sel.innerHTML = '<option value="">不限定（自由痛点选题）</option>' +
    items.map((t) => `<option value="${esc(t.id)}">${esc(t.emoji || '✨')} ${esc(t.title)}</option>`).join('');
}

function renderRail() {
  const wrap = document.getElementById('campaignRail');
  if (!state.campaigns.length) {
    wrap.innerHTML = '<div class="muted">暂无草稿，点右侧样板立即生成</div>';
    return;
  }
  wrap.innerHTML = state.campaigns.map((c) => `
    <div class="rail-item ${c.id === state.currentId ? 'active' : ''}" data-id="${esc(c.id)}">
      <div class="rail-item-title">${esc(c.title || c.topic || '未命名内容')}</div>
      <div class="rail-item-meta">${esc(c.platform || '小红书')} · ${(c.pages || []).length} 页 · ${(c.assets || []).length} 成图/视频</div>
    </div>
  `).join('');
  wrap.querySelectorAll('.rail-item').forEach((el) => {
    el.addEventListener('click', () => {
      state.currentId = el.dataset.id;
      renderRail();
      hydrateWorkspace();
    });
  });
}

function renderCompliance(comp) {
  const pill = document.getElementById('qualityBadge');
  const box = document.getElementById('complianceBox');
  if (!comp) return;

  const map = {
    pass: ['ok', `✅ 可发布 ${comp.score}分`],
    warning: ['warn', `⚠️ 需润色 ${comp.score}分`],
    blocked: ['blocked', `🚫 含违禁词 (${comp.vetoCount})`],
  };
  const [cls, txt] = map[comp.status] || ['neutral', '待检测'];
  pill.className = `pill ${cls}`;
  pill.textContent = txt;

  box.className = `compliance-box ${comp.status}`;
  if (!comp.issues.length) {
    box.innerHTML = `<strong>✅ 双检通过（${comp.score}/100）</strong><br/><span class="muted">无平台违禁词、无说明书黑话；「标记吧」自然露出 ${comp.brandMentions} 次。</span>`;
    return;
  }
  box.innerHTML = `
    <strong>${comp.status === 'blocked' ? '🚫 命中平台红线，禁止直接发' : '⚠️ 检测到可优化项'}（${comp.score}/100）</strong>
    ${comp.issues.map((i) => `
      <div class="issue-row ${i.severity === 'warn' ? 'warn' : ''}">
        <strong>[${esc(i.fieldLabel)}] ${esc(i.category)}</strong>：${esc(i.matches.join('、'))}<br/>
        <span class="muted">${esc(i.suggestion)}</span>
      </div>
    `).join('')}
  `;
}

function hydrateWorkspace() {
  const c = currentCampaign();
  if (!c) return;

  state.selectedAngle = c.angle || state.selectedAngle;
  state.selectedStyle = c.style || state.selectedStyle;
  renderAngleAndStylePills();

  document.getElementById('inputTopic').value = c.topic || '';
  document.getElementById('selectPlatform').value = c.platform || '小红书';
  document.getElementById('editTitle').value = c.title || '';
  document.getElementById('editBody').value = c.body || '';
  document.getElementById('editEnding').value = c.endingQuestion || '';
  document.getElementById('editTags').value = (c.tags || []).join(' ');

  // 3 title options
  const optsBox = document.getElementById('titleOptionsBox');
  const opts = c.titleOptions || [];
  optsBox.innerHTML = opts.length
    ? `<div class="muted">点击切换高点击备选标题：</div>` + opts.map((t, i) => `
      <button class="title-opt" data-pick-title="${esc(t)}"><strong>方案 ${i + 1}：</strong>${esc(t)}</button>
    `).join('')
    : '';
  optsBox.querySelectorAll('[data-pick-title]').forEach((b) => {
    b.addEventListener('click', () => {
      document.getElementById('editTitle').value = b.dataset.pickTitle;
      scheduleCompliance();
      toast('已切换标题');
    });
  });

  renderCompliance(c.compliance);
  renderOutlinePreview(c);
  renderVisualPages(c);
  renderVideoWorkspace(c);
}

function renderOutlinePreview(c) {
  const wrap = document.getElementById('outlinePreview');
  const pages = c.pages || [];
  wrap.innerHTML = pages.map((p, i) => `
    <div class="outline-item">
      <div class="outline-head">
        <span>P${i + 1} · ${esc(p.headline)}</span>
        <span class="muted">${esc(p.role || 'content')}</span>
      </div>
      <div class="muted" style="margin:4px 0;">${esc(p.subheadline || '')}</div>
      <div>${(p.highlightWords || []).map((w) => `<span class="hl-tag">${esc(w)}</span>`).join('')}</div>
      <div class="muted" style="margin-top:6px;">🎨 画面隐喻：${esc(p.visualMetaphor || '')}</div>
    </div>
  `).join('');
}

function renderVisualPages(c) {
  const refSel = document.getElementById('refImageSelect');
  const images = (c.assets || []).filter((a) => a.kind === 'image');
  const prevRef = refSel.value;
  refSel.innerHTML = [
    '<option value="repo:movie-rating-search/01-cover-bilei.png">🎯 标杆画风：01-cover-bilei.png（Notion 极简手绘）</option>',
    ...images.map((img) => `<option value="${esc(img.name)}">🖼️ 本任务成图：${esc(img.name)}</option>`),
    '<option value="">不传参考图（自由发挥）</option>',
  ].join('');
  if ([...refSel.options].some((o) => o.value === prevRef)) refSel.value = prevRef;

  const grid = document.getElementById('pagesGrid');
  const pages = c.pages || [];
  grid.innerHTML = pages.map((p, i) => {
    const imgAsset = p.generatedImage ? (c.assets || []).find((a) => a.name === p.generatedImage) : null;
    return `
      <div class="page-card" data-page-index="${i}">
        <div class="page-card-top">
          <strong>P${i + 1} · ${esc(p.role === 'cover' ? '首图封面（决定点击率）' : p.role === 'ending' ? '互动收尾页' : '高干货内页')}</strong>
          <div class="btn-group">
            <button class="btn xs hl btn-copy-prompt" data-idx="${i}">📋 复制给 Gemini 网页版</button>
            <button class="btn xs primary btn-gen-img" data-idx="${i}">✨ API 直出大图</button>
          </div>
        </div>

        <div class="page-preview-slot">
          ${imgAsset
            ? `<a href="${imgAsset.url}" target="_blank"><img src="${imgAsset.url}?t=${Date.now()}" /></a>`
            : `<div style="padding:18px;text-align:center;">
                 <div style="font-weight:700;margin-bottom:6px;">「${esc(p.headline)}」</div>
                 <div class="muted" style="margin-bottom:10px;">${esc(p.visualMetaphor)}</div>
                 <label class="btn xs ghost" style="cursor:pointer;">
                   📥 导入 AI Pro 生成的成图
                   <input type="file" accept="image/*" class="slot-upload" data-idx="${i}" style="display:none;" />
                 </label>
               </div>`}
        </div>

        <div class="row-2">
          <input class="p-headline" type="text" value="${esc(p.headline)}" placeholder="大字金句" />
          <input class="p-sub" type="text" value="${esc(p.subheadline)}" placeholder="副标题" />
        </div>
        <textarea class="p-metaphor" rows="2" placeholder="画面视觉隐喻">${esc(p.visualMetaphor || '')}</textarea>

        <details class="prompt-details">
          <summary>查看 / 编辑完整生图 Prompt（Notion 手绘 / Nano Banana Pro 精度）</summary>
          <textarea class="p-prompt" rows="9">${esc(p.imagePrompt || '')}</textarea>
        </details>
      </div>
    `;
  }).join('');

  grid.querySelectorAll('.btn-copy-prompt').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const prompt = btn.closest('.page-card').querySelector('.p-prompt').value;
      await navigator.clipboard.writeText(prompt);
      toast('已复制专业生图 Prompt！直接去 Gemini 网页版粘贴生成即可');
    });
  });

  grid.querySelectorAll('.btn-gen-img').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.idx);
      const card = btn.closest('.page-card');
      const prompt = card.querySelector('.p-prompt').value;
      btn.disabled = true;
      btn.textContent = '生图中...';
      try {
        const res = await api('/api/generate/image', {
          method: 'POST',
          body: JSON.stringify({
            campaignId: c.id,
            pageIndex: idx,
            prompt,
            aspectRatio: c.platform === '抖音' ? '9:16' : '3:4',
            refImage: document.getElementById('refImageSelect').value,
          }),
        });
        await refreshCampaigns(c.id);
        toast(`P${idx + 1} 生图完成！${res.usedRef ? '（已锁定参考图画风）' : ''}`);
      } catch (err) {
        toast(err.message, 5500);
      } finally {
        btn.disabled = false;
        btn.textContent = '✨ API 直出大图';
      }
    });
  });

  grid.querySelectorAll('.slot-upload').forEach((input) => {
    input.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const idx = Number(input.dataset.idx);
      const dataUrl = await fileToDataUrl(file);
      await api('/api/assets/upload', {
        method: 'POST',
        body: JSON.stringify({ campaignId: c.id, pageIndex: idx, fileName: `p${idx + 1}-${file.name}`, dataUrl }),
      });
      await refreshCampaigns(c.id);
      toast(`已导入 P${idx + 1} 成图`);
    });
  });
}

function renderVideoWorkspace(c) {
  const list = document.getElementById('scenesList');
  const scenes = c.videoScenes || [];
  list.innerHTML = scenes.map((s, i) => `
    <div class="scene-card" data-scene-idx="${i}">
      <div class="page-card-top" style="margin-bottom:8px;">
        <strong>镜头 ${i + 1} · ${esc(s.timeRange)}（${esc(s.phase)}）</strong>
        <div class="btn-group">
          <button class="btn xs hl btn-copy-veo" data-idx="${i}">📋 复制 Flow Prompt</button>
          <button class="btn xs primary btn-gen-veo" data-idx="${i}">🎥 Veo API 生成</button>
        </div>
      </div>
      <input class="s-sub" type="text" value="${esc(s.subtitle)}" placeholder="屏幕大字金句" style="margin-bottom:6px;" />
      <textarea class="s-narration" rows="2" placeholder="口语化旁白">${esc(s.narration)}</textarea>
      <textarea class="s-veo" rows="2" placeholder="Google Flow / Veo 英文运镜 Prompt" style="margin-top:6px;">${esc(s.veoPrompt || '')}</textarea>
    </div>
  `).join('');

  list.querySelectorAll('.btn-copy-veo').forEach((b) => {
    b.addEventListener('click', async () => {
      const txt = b.closest('.scene-card').querySelector('.s-veo').value;
      await navigator.clipboard.writeText(txt);
      toast('已复制 Flow/Veo 视频 Prompt');
    });
  });

  list.querySelectorAll('.btn-gen-veo').forEach((b) => {
    b.addEventListener('click', async () => {
      const idx = Number(b.dataset.idx);
      const prompt = b.closest('.scene-card').querySelector('.s-veo').value;
      b.disabled = true;
      b.textContent = 'Veo 生成中...';
      try {
        await api('/api/generate/veo', {
          method: 'POST',
          body: JSON.stringify({ campaignId: c.id, sceneIndex: idx, prompt }),
        });
        await refreshCampaigns(c.id);
        toast(`镜头 ${idx + 1} Veo 视频已生成`);
      } catch (err) {
        toast(err.message, 5500);
      } finally {
        b.disabled = false;
        b.textContent = '🎥 Veo API 生成';
      }
    });
  });

  const assets = c.assets || [];
  const media = assets.filter((a) => a.kind === 'image' || a.kind === 'video');
  const checklist = document.getElementById('mediaChecklist');
  checklist.innerHTML = media.length
    ? media.map((m) => `
      <label class="media-chip">
        <input type="checkbox" value="${esc(m.name)}" data-kind="${m.kind}" checked />
        <span>${m.kind === 'video' ? '🎬' : '🖼️'} ${esc(m.name)}</span>
      </label>
    `).join('')
    : '<span class="muted">请先在「② 信息图直出」生成/导入高颜值图片，或上传 Google Flow 视频片段</span>';

  const audios = assets.filter((a) => a.kind === 'audio');
  const audioSel = document.getElementById('videoAudioSelect');
  audioSel.innerHTML = '<option value="">静音轨（可在抖音直接选热门 BGM）</option>' +
    audios.map((a) => `<option value="${esc(a.name)}" selected>🎙️ ${esc(a.name)}</option>`).join('');

  const latestVideo = [...assets].reverse().find((a) => a.kind === 'video');
  document.getElementById('videoPlayerBox').innerHTML = latestVideo
    ? `<video src="${latestVideo.url}?t=${Date.now()}" controls></video>`
    : '<div class="muted">合成后的 9:16 竖屏成片将在这里实时播放</div>';
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

function collectDraftFromEditors() {
  const base = currentCampaign() || {};
  const pages = [...document.querySelectorAll('#pagesGrid .page-card')].map((el, i) => ({
    ...(base.pages?.[i] || {}),
    headline: el.querySelector('.p-headline').value,
    subheadline: el.querySelector('.p-sub').value,
    visualMetaphor: el.querySelector('.p-metaphor').value,
    imagePrompt: el.querySelector('.p-prompt').value,
  }));
  const videoScenes = [...document.querySelectorAll('#scenesList .scene-card')].map((el, i) => ({
    ...(base.videoScenes?.[i] || {}),
    subtitle: el.querySelector('.s-sub').value,
    narration: el.querySelector('.s-narration').value,
    veoPrompt: el.querySelector('.s-veo').value,
  }));

  return {
    ...base,
    topic: document.getElementById('inputTopic').value.trim() || base.topic,
    platform: document.getElementById('selectPlatform').value,
    angle: state.selectedAngle,
    style: state.selectedStyle,
    title: document.getElementById('editTitle').value,
    body: document.getElementById('editBody').value,
    endingQuestion: document.getElementById('editEnding').value,
    tags: document.getElementById('editTags').value.split(/\s+/).filter(Boolean),
    pages: pages.length ? pages : (base.pages || []),
    videoScenes: videoScenes.length ? videoScenes : (base.videoScenes || []),
  };
}

let compTimer = null;
function scheduleCompliance() {
  clearTimeout(compTimer);
  compTimer = setTimeout(async () => {
    try {
      const comp = await api('/api/compliance/check', {
        method: 'POST',
        body: JSON.stringify(collectDraftFromEditors()),
      });
      renderCompliance(comp);
    } catch {}
  }, 250);
}

async function generateDraft(extra = {}) {
  const themeId = document.getElementById('selectTheme').value;
  const allThemes = [...(state.catalog.coreFeatures || []), ...(state.catalog.themes || [])];
  const theme = allThemes.find((t) => t.id === themeId);

  const payload = {
    topic: extra.topic !== undefined ? extra.topic : document.getElementById('inputTopic').value.trim(),
    platform: extra.platform || document.getElementById('selectPlatform').value,
    angle: extra.angle || state.selectedAngle,
    style: extra.style || state.selectedStyle,
    themeTitle: theme?.title || '',
    themeDesc: theme?.description || '',
  };

  const res = await api('/api/generate/draft', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  await refreshCampaigns(res.campaign.id);
  toast(res.note || '已生成高点击内容方案');
}

async function refreshCampaigns(selectId) {
  const data = await api('/api/campaigns');
  state.campaigns = data.campaigns || [];
  if (selectId) state.currentId = selectId;
  else if (!state.currentId && state.campaigns.length) state.currentId = state.campaigns[0].id;
  renderRail();
  hydrateWorkspace();
}

function populateSettings(s) {
  document.getElementById('cfgProvider').value = s.provider || 'gemini';
  document.getElementById('cfgGeminiTextModel').value = s.geminiTextModel || '';
  document.getElementById('cfgGeminiImageModel').value = s.geminiImageModel || '';
  document.getElementById('cfgGeminiVideoModel').value = s.geminiVideoModel || '';
  document.getElementById('cfgOrImageModel').value = s.openrouterImageModel || '';
  document.getElementById('cfgGeminiBaseUrl').value = s.geminiBaseUrl || '';
  document.getElementById('geminiKeyState').textContent = s.hasGeminiKey ? `(已配置 ${s.geminiApiKeyMasked})` : '(未配置)';
  document.getElementById('openrouterKeyState').textContent = s.hasOpenrouterKey ? `(已配置 ${s.openrouterApiKeyMasked})` : '(未配置)';
}

function bindEvents() {
  document.querySelectorAll('.tab-btn').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
  document.getElementById('btnGoVisuals').addEventListener('click', () => switchTab('visuals'));

  ['editTitle', 'editBody', 'editEnding', 'editTags'].forEach((id) => {
    document.getElementById(id).addEventListener('input', scheduleCompliance);
  });

  document.getElementById('btnGenerateDraft').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '策划中...';
    try {
      await generateDraft();
    } catch (err) {
      toast(err.message, 5000);
    } finally {
      btn.disabled = false;
      btn.textContent = '✨ 生成高点击文案 & 整套图卡设计';
    }
  });

  document.querySelectorAll('[data-playbook]').forEach((b) => {
    b.addEventListener('click', async () => {
      const map = {
        'rating-contrast': { topic: '影评人吹爆、观众骂烂？烂番茄两个分差在哪', angle: 'contrast', style: 'notion' },
        'top250-identity': { topic: '豆瓣 Top250 看过多少部算真影迷？', angle: 'identity', style: 'notion' },
        'weekend-mood': { topic: '周五晚上脑子已死：按 3 种情绪直接挑电影', angle: 'mood', style: 'notion' },
        'travel-5a-flex': { topic: '全国 359 个 5A 景区，你点亮了多少个？', angle: 'identity', style: 'magazine' },
      };
      await generateDraft(map[b.dataset.playbook]);
    });
  });

  document.getElementById('btnNewQuick').addEventListener('click', () => generateDraft({ topic: '影评人吹爆、观众骂烂？烂番茄两个分差在哪', angle: 'contrast', style: 'notion' }));

  document.getElementById('btnSaveDraft').addEventListener('click', async () => {
    const res = await api('/api/campaigns', { method: 'POST', body: JSON.stringify(collectDraftFromEditors()) });
    await refreshCampaigns(res.campaign.id);
    toast('已保存');
  });

  document.getElementById('btnSanitize').addEventListener('click', async () => {
    const [b, t] = await Promise.all([
      api('/api/compliance/sanitize', { method: 'POST', body: JSON.stringify({ text: document.getElementById('editBody').value }) }),
      api('/api/compliance/sanitize', { method: 'POST', body: JSON.stringify({ text: document.getElementById('editTitle').value }) }),
    ]);
    document.getElementById('editBody').value = b.text;
    document.getElementById('editTitle').value = t.text;
    scheduleCompliance();
    toast('已清理违禁词');
  });

  document.getElementById('btnRecompilePrompts').addEventListener('click', async () => {
    const draft = collectDraftFromEditors();
    const res = await api('/api/prompts/compile', {
      method: 'POST',
      body: JSON.stringify({
        pages: draft.pages.map((p) => ({ ...p, imagePrompt: '' })),
        style: state.selectedStyle,
        aspect: draft.platform === '抖音' ? '9:16' : '3:4',
      }),
    });
    const saved = await api('/api/campaigns', {
      method: 'POST',
      body: JSON.stringify({ ...draft, style: state.selectedStyle, pages: res.pages }),
    });
    await refreshCampaigns(saved.campaign.id);
    toast('已按当前画风重新编译全部生图 Prompt');
  });

  document.getElementById('btnCopyAllPrompts').addEventListener('click', async () => {
    const draft = collectDraftFromEditors();
    const all = (draft.pages || []).map((p, i) => `========== P${i + 1} · ${p.headline} ==========\n${p.imagePrompt}`).join('\n\n');
    await navigator.clipboard.writeText(all);
    toast('已复制整组生图 Prompt！');
  });

  document.getElementById('videoUploadInput').addEventListener('change', async (e) => {
    const c = currentCampaign();
    if (!c) return;
    for (const file of [...e.target.files]) {
      const dataUrl = await fileToDataUrl(file);
      await api('/api/assets/upload', {
        method: 'POST',
        body: JSON.stringify({ campaignId: c.id, fileName: file.name, dataUrl }),
      });
    }
    e.target.value = '';
    await refreshCampaigns(c.id);
    toast('素材已导入');
  });

  document.getElementById('btnGenTts').addEventListener('click', async (e) => {
    const draft = collectDraftFromEditors();
    if (!draft.id) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await api('/api/campaigns', { method: 'POST', body: JSON.stringify(draft) });
      const text = (draft.videoScenes || []).map((s) => s.narration).filter(Boolean).join('。');
      const res = await api('/api/video/tts', { method: 'POST', body: JSON.stringify({ campaignId: draft.id, text }) });
      await refreshCampaigns(draft.id);
      toast(`中文配音已生成 (${res.durationSeconds.toFixed(1)}s)`);
    } catch (err) {
      toast(err.message, 5000);
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('btnAssembleImages').addEventListener('click', async (e) => {
    const c = currentCampaign();
    if (!c) return;
    const imgs = [...document.querySelectorAll('#mediaChecklist input:checked')].filter((i) => i.dataset.kind === 'image').map((i) => i.value);
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '合成中...';
    try {
      const res = await api('/api/video/assemble', {
        method: 'POST',
        body: JSON.stringify({
          campaignId: c.id,
          mode: 'slideshow',
          files: imgs,
          secondsPerSlide: Number(document.getElementById('slideSeconds').value) || 4,
          audioFile: document.getElementById('videoAudioSelect').value,
        }),
      });
      await refreshCampaigns(c.id);
      toast(`竖屏成片已合成 (${res.durationSeconds.toFixed(1)}s)`);
    } catch (err) {
      toast(err.message, 5500);
    } finally {
      btn.disabled = false;
      btn.textContent = '⚡ 高清信息图动效合成为 MP4';
    }
  });

  document.getElementById('btnConcatVideos').addEventListener('click', async (e) => {
    const c = currentCampaign();
    if (!c) return;
    const vids = [...document.querySelectorAll('#mediaChecklist input:checked')].filter((i) => i.dataset.kind === 'video').map((i) => i.value);
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await api('/api/video/assemble', {
        method: 'POST',
        body: JSON.stringify({
          campaignId: c.id,
          mode: 'concat',
          files: vids,
          audioFile: document.getElementById('videoAudioSelect').value,
        }),
      });
      await refreshCampaigns(c.id);
      toast(`视频片段已拼接 (${res.durationSeconds.toFixed(1)}s)`);
    } catch (err) {
      toast(err.message, 5500);
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('btnExportKit').addEventListener('click', async () => {
    const draft = collectDraftFromEditors();
    if (!draft.id) return toast('请先生成或选择一个内容任务');
    await api('/api/campaigns', { method: 'POST', body: JSON.stringify(draft) });
    const res = await api('/api/export/bundle', { method: 'POST', body: JSON.stringify({ campaignId: draft.id }) });
    await refreshCampaigns(draft.id);
    toast(`发布包已导出：${res.folderPath}`, 4500);
  });

  const modal = document.getElementById('settingsModal');
  document.getElementById('btnOpenSettings').addEventListener('click', () => modal.classList.remove('hidden'));
  document.getElementById('btnCloseSettings').addEventListener('click', () => modal.classList.add('hidden'));
  document.getElementById('btnSaveSettings').addEventListener('click', async () => {
    const patch = {
      provider: document.getElementById('cfgProvider').value,
      geminiTextModel: document.getElementById('cfgGeminiTextModel').value.trim(),
      geminiImageModel: document.getElementById('cfgGeminiImageModel').value.trim(),
      geminiVideoModel: document.getElementById('cfgGeminiVideoModel').value.trim(),
      openrouterImageModel: document.getElementById('cfgOrImageModel').value.trim(),
      geminiBaseUrl: document.getElementById('cfgGeminiBaseUrl').value.trim(),
    };
    const gk = document.getElementById('cfgGeminiKey').value.trim();
    const ok = document.getElementById('cfgOpenrouterKey').value.trim();
    if (gk) patch.geminiApiKey = gk;
    if (ok) patch.openrouterApiKey = ok;
    state.settings = await api('/api/settings', { method: 'POST', body: JSON.stringify(patch) });
    document.getElementById('cfgGeminiKey').value = '';
    document.getElementById('cfgOpenrouterKey').value = '';
    populateSettings(state.settings);
    modal.classList.add('hidden');
    toast('引擎配置已保存');
  });
}

async function init() {
  bindEvents();
  const [health, catalog, settings] = await Promise.all([
    api('/api/health'),
    api('/api/catalog'),
    api('/api/settings'),
  ]);
  state.health = health;
  state.catalog = catalog;
  state.settings = settings;

  renderAngleAndStylePills();
  renderThemeDropdown();
  populateSettings(settings);
  await refreshCampaigns();

  // If fresh studio, auto-create the highest-CTR starter playbook so user immediately sees real quality
  if (!state.campaigns.length) {
    await generateDraft({ topic: '影评人吹爆、观众骂烂？烂番茄两个分差在哪', angle: 'contrast', style: 'notion' });
  }
}

init().catch((err) => toast(`初始化失败：${err.message}`, 6000));
