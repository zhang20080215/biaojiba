'use strict';

const fs = require('fs');
const path = require('path');
const { REPO_ROOT } = require('./store.cjs');

function loadThemeCatalog() {
  const catalogPath = path.join(REPO_ROOT, 'utils', 'themeCatalog.js');
  try {
    delete require.cache[require.resolve(catalogPath)];
    const themes = require(catalogPath);
    if (!Array.isArray(themes)) return [];
    return themes.map((item) => ({
      id: item.id,
      title: item.title,
      description: item.description || '',
      tag: item.tag || '',
      category: item.category || 'other',
      emoji: item.placeholderEmoji || '✨',
      brand: Array.isArray(item.brand) ? item.brand : ['#526631', '#2E401C'],
      isNew: Boolean(item.isNew),
      url: item.url || '',
    }));
  } catch (err) {
    return [];
  }
}

function loadSchedule30Days() {
  const schedulePath = path.join(REPO_ROOT, 'docs', '推广', '内容策略与30天选题表.md');
  if (!fs.existsSync(schedulePath)) return [];
  const raw = fs.readFileSync(schedulePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const rows = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) continue;
    const cols = trimmed.split('|').slice(1, -1).map((c) => c.trim());
    if (cols.length < 6) continue;
    const dayNum = Number(cols[0]);
    if (!Number.isInteger(dayNum)) continue;
    rows.push({
      id: `day-${dayNum}`,
      day: dayNum,
      platform: cols[1],
      format: cols[2],
      topic: cols[3],
      hook: cols[4],
      endingQuestion: cols[5],
    });
  }
  return rows;
}

function loadExistingPromoAssets() {
  const xhsRoot = path.join(REPO_ROOT, 'docs', '推广', 'xhs-images');
  if (!fs.existsSync(xhsRoot)) return [];
  const groups = [];
  for (const entry of fs.readdirSync(xhsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(xhsRoot, entry.name);
    const images = fs.readdirSync(dir)
      .filter((f) => /\.(png|jpg|jpeg|webp)$/i.test(f))
      .map((f) => ({
        name: f,
        url: `/repo-promo/${encodeURIComponent(entry.name)}/${encodeURIComponent(f)}`,
      }));
    groups.push({
      group: entry.name,
      images,
    });
  }
  return groups;
}

function getCoreFeatures() {
  return [
    {
      id: 'movie-search',
      title: '全平台电影评分查询',
      tag: '评分科普',
      emoji: '🍅',
      description: '一次聚合豆瓣、IMDb、烂番茄专业分与观众分，看懂专业评价与大众口碑分差',
      brand: ['#E06D53', '#B8452E'],
    },
    {
      id: 'daily-guess',
      title: '每日猜电影（填字/九宫格/线索）',
      tag: '互动挑战',
      emoji: '🧩',
      description: '每日一题电影交叉填格、纵横填字与9条线索猜片，检验影迷浓度',
      brand: ['#6A8E4E', '#44612D'],
    },
    {
      id: 'daily-movie-read',
      title: '每日观影 / 读书打卡海报',
      tag: '每日记录',
      emoji: '🎞️',
      description: '记录观影与阅读日历，一键生成票根、拍立得、小票、金句多版式高颜值海报',
      brand: ['#C99B5E', '#8F632B'],
    },
    {
      id: 'custom-list',
      title: '自建影单 · 书单',
      tag: '片单书单',
      emoji: '📋',
      description: '自由组合最多200部私人片单书单，生成专属进度海报墙',
      brand: ['#5E6E96', '#2E3A59'],
    },
    {
      id: 'child-growth',
      title: '0~7岁儿童发育评估',
      tag: '育儿工具',
      emoji: '📏',
      description: '依据 WS/T 423-2022 国家标准精准计算百分位，生成可分享成长评估海报',
      brand: ['#6C97C4', '#3A6EA5'],
    },
  ];
}

module.exports = {
  loadThemeCatalog,
  loadSchedule30Days,
  loadExistingPromoAssets,
  getCoreFeatures,
};
