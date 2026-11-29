'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const STUDIO_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(STUDIO_ROOT, '..');
const DATA_DIR = path.join(STUDIO_ROOT, 'data');
const OUTPUT_DIR = path.join(STUDIO_ROOT, 'output');
const ENV_FILE = path.join(STUDIO_ROOT, '.env.local');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const CAMPAIGNS_FILE = path.join(DATA_DIR, 'campaigns.json');
const LEDGER_FILE = path.join(DATA_DIR, 'ledger.json');

const DEFAULT_SETTINGS = {
  provider: 'gemini', // 'gemini' | 'openrouter' | 'aipro-manual'
  geminiBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  geminiTextModel: 'gemini-2.5-flash',
  geminiImageModel: 'gemini-2.5-flash-image-preview',
  geminiVideoModel: 'veo-2.0-generate-001',
  openrouterBaseUrl: 'https://openrouter.ai/api/v1',
  openrouterTextModel: 'google/gemini-2.5-flash',
  openrouterImageModel: 'google/gemini-3-pro-image-preview',
  proxyUrl: '',
  defaultBrandTheme: 'warm', // 'warm' | 'pinkblue' | 'mist' | 'dark'
  defaultFooterSignature: '标记吧 · 我的专属记录',
  voiceRate: 1,
};

function ensureDirs() {
  for (const dir of [DATA_DIR, OUTPUT_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

function readJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(filePath, data) {
  ensureDirs();
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function readSecrets() {
  const secrets = {
    GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY || '',
  };
  if (fs.existsSync(ENV_FILE)) {
    const lines = fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx === -1) continue;
      const key = trimmed.slice(0, idx).trim();
      const val = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      if (key in secrets && val) {
        secrets[key] = val;
      }
    }
  }
  return secrets;
}

function writeSecrets(patch) {
  const current = readSecrets();
  const next = {
    GEMINI_API_KEY: patch.geminiApiKey !== undefined ? String(patch.geminiApiKey).trim() : current.GEMINI_API_KEY,
    OPENROUTER_API_KEY: patch.openrouterApiKey !== undefined ? String(patch.openrouterApiKey).trim() : current.OPENROUTER_API_KEY,
  };
  const content = [
    '# Promo Studio local secrets (git-ignored)',
    `GEMINI_API_KEY=${next.GEMINI_API_KEY}`,
    `OPENROUTER_API_KEY=${next.OPENROUTER_API_KEY}`,
    '',
  ].join('\n');
  fs.writeFileSync(ENV_FILE, content, 'utf8');
  return next;
}

function maskKey(k) {
  if (!k) return '';
  if (k.length <= 8) return '****';
  return `${k.slice(0, 4)}****${k.slice(-4)}`;
}

function getSettings({ includeRawSecrets = false } = {}) {
  const saved = readJson(SETTINGS_FILE, {});
  const secrets = readSecrets();
  const merged = { ...DEFAULT_SETTINGS, ...saved };
  if (includeRawSecrets) {
    return {
      ...merged,
      geminiApiKey: secrets.GEMINI_API_KEY,
      openrouterApiKey: secrets.OPENROUTER_API_KEY,
    };
  }
  return {
    ...merged,
    hasGeminiKey: Boolean(secrets.GEMINI_API_KEY),
    hasOpenrouterKey: Boolean(secrets.OPENROUTER_API_KEY),
    geminiApiKeyMasked: maskKey(secrets.GEMINI_API_KEY),
    openrouterApiKeyMasked: maskKey(secrets.OPENROUTER_API_KEY),
  };
}

function updateSettings(patch) {
  const current = readJson(SETTINGS_FILE, {});
  const allowedKeys = Object.keys(DEFAULT_SETTINGS);
  const next = { ...DEFAULT_SETTINGS, ...current };
  for (const key of allowedKeys) {
    if (patch[key] !== undefined) {
      next[key] = patch[key];
    }
  }
  writeJson(SETTINGS_FILE, next);
  if (patch.geminiApiKey !== undefined || patch.openrouterApiKey !== undefined) {
    writeSecrets(patch);
  }
  return getSettings();
}

function listCampaigns() {
  const list = readJson(CAMPAIGNS_FILE, []);
  return list.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

function getCampaign(id) {
  return listCampaigns().find((c) => c.id === id) || null;
}

function saveCampaign(campaign) {
  const list = readJson(CAMPAIGNS_FILE, []);
  const now = new Date().toISOString();
  const id = campaign.id || `cmp_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  const idx = list.findIndex((c) => c.id === id);
  const record = {
    id,
    createdAt: idx >= 0 ? list[idx].createdAt : now,
    ...list[idx],
    ...campaign,
    id,
    updatedAt: now,
  };
  if (idx >= 0) {
    list[idx] = record;
  } else {
    list.unshift(record);
  }
  writeJson(CAMPAIGNS_FILE, list);
  ensureCampaignDir(id);
  return record;
}

function deleteCampaign(id) {
  const list = readJson(CAMPAIGNS_FILE, []);
  const next = list.filter((c) => c.id !== id);
  writeJson(CAMPAIGNS_FILE, next);
  return { deleted: list.length !== next.length };
}

function ensureCampaignDir(campaignId) {
  ensureDirs();
  const safeId = String(campaignId).replace(/[^a-zA-Z0-9_-]/g, '');
  const dir = path.join(OUTPUT_DIR, safeId);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function listCampaignAssets(campaignId) {
  const dir = ensureCampaignDir(campaignId);
  const files = fs.readdirSync(dir).filter((f) => !f.startsWith('.'));
  return files.map((name) => {
    const fullPath = path.join(dir, name);
    const stat = fs.statSync(fullPath);
    const ext = path.extname(name).toLowerCase();
    let kind = 'file';
    if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) kind = 'image';
    else if (['.mp4', '.mov', '.webm'].includes(ext)) kind = 'video';
    else if (['.mp3', '.wav', '.m4a'].includes(ext)) kind = 'audio';
    return {
      name,
      kind,
      size: stat.size,
      mtime: stat.mtime.toISOString(),
      url: `/output/${encodeURIComponent(campaignId)}/${encodeURIComponent(name)}`,
      fullPath,
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

function listLedger() {
  return readJson(LEDGER_FILE, []);
}

function saveLedgerEntry(entry) {
  const list = readJson(LEDGER_FILE, []);
  const id = entry.id || `ldg_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
  const now = new Date().toISOString();
  const record = {
    id,
    createdAt: now,
    ...entry,
    id,
    updatedAt: now,
  };
  const idx = list.findIndex((item) => item.id === id);
  if (idx >= 0) list[idx] = { ...list[idx], ...record };
  else list.unshift(record);
  writeJson(LEDGER_FILE, list);
  return record;
}

function deleteLedgerEntry(id) {
  const list = readJson(LEDGER_FILE, []);
  const next = list.filter((item) => item.id !== id);
  writeJson(LEDGER_FILE, next);
  return { deleted: list.length !== next.length };
}

module.exports = {
  STUDIO_ROOT,
  REPO_ROOT,
  DATA_DIR,
  OUTPUT_DIR,
  DEFAULT_SETTINGS,
  ensureDirs,
  ensureCampaignDir,
  getSettings,
  updateSettings,
  listCampaigns,
  getCampaign,
  saveCampaign,
  deleteCampaign,
  listCampaignAssets,
  listLedger,
  saveLedgerEntry,
  deleteLedgerEntry,
};
