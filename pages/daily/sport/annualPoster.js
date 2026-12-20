const { flattenSports } = require('./common');
const { cn, num, mono, serif } = require('../../../utils/poster/tokens');
const { ellipsis } = require('../../../utils/poster/text');
const { dashed, barcodeFill } = require('../../../utils/poster/kit');
const { fillPage, grain, drawBeam, PALETTE } = require('../../../utils/poster/layouts/rangeTheme');
const { drawStopwatch } = require('./annualArt');
const { drawIcon, keyForType } = require('../../../utils/sportIcons');

// 每条记录计一次，每个日期只计一天。用 UTC 日序计算跨月连练，不受时区和夏令时影响。
function buildSportYear(days, year) {
  const months = Array.from({ length: 12 }, (_, i) =>
    Array(new Date(Date.UTC(year, i + 1, 0)).getUTCDate()).fill(0));
  const groups = new Map();
  const distanceTypes = new Set();
  let total = 0, minutes = 0, timed = 0, meters = 0, measured = 0;
  for (const sport of flattenSports(days)) {
    const date = String(sport.date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !date.startsWith(year + '-')) continue;
    const month = months[Number(date.slice(5, 7)) - 1];
    const day = Number(date.slice(-2)) - 1;
    if (!month || day < 0 || day >= month.length) continue;
    month[day]++;
    total++;
    const name = String(sport.type).trim() || '运动';
    const group = groups.get(name) || { name, count: 0, minutes: 0, meters: 0 };
    group.count++;
    if (Number.isFinite(sport.duration) && sport.duration > 0) {
      minutes += sport.duration;
      group.minutes += sport.duration;
      timed++;
    }
    const unit = String(sport.distanceUnit).trim().toLowerCase();
    const scale = unit === 'km' || unit === '公里' ? 1000 : unit === 'm' || unit === '米' ? 1 : 0;
    const distance = sport.distance * scale;
    if (Number.isFinite(distance) && distance > 0) {
      meters += distance;
      group.meters += distance;
      measured++;
      distanceTypes.add(name);
    }
    groups.set(name, group);
  }
  let active = 0, streak = 0, longest = 0;
  months.forEach(month => month.forEach(n => {
    if (n) active++;
    streak = n ? streak + 1 : 0;
    longest = Math.max(longest, streak);
  }));
  const types = Array.from(groups.values()).sort((a, b) => b.count - a.count);
  return { year, total, active, longest, minutes: Math.round(minutes), months, types,
    timed, measured, meters: Math.round(meters), distanceTypes: Array.from(distanceTypes) };
}

// 一项指标至少覆盖半数记录才作为主数字，避免偶尔一次跑步盖过全年的力量训练。
function sportHighlight(data) {
  const { total, timed, minutes, measured, meters, distanceTypes } = data;
  if (meters > 0 && measured * 2 >= total) {
    const all = names => distanceTypes.every(name => names.includes(name));
    const onFoot = all(['快走', '步行', '徒步', '跑步', '跑步机', '登山']);
    let title = '我的累计运动里程';
    if (all(['跑步', '跑步机'])) title = '我跑了';
    else if (onFoot) title = '我走过了';
    else if (all(['骑行', '动感单车'])) title = '我骑行了';
    else if (all(['游泳'])) title = '我游了';
    const km = meters >= 1000;
    const value = km ? +(meters / 1000).toFixed(2) : meters;
    const marathons = meters / 42195;
    const rounded = Math.round(marathons);
    let caption = '';
    if (onFoot && marathons >= 1) {
      const equivalent = marathons < rounded && rounded - marathons < .1
        ? '近 ' + rounded : '约 ' + +marathons.toFixed(1);
      caption = '相当于完成了' + equivalent + ' 个全程马拉松的距离';
    }
    return { key: 'distance', title, value, unit: km ? '公里' : '米', caption };
  }
  if (minutes > 0 && timed * 2 >= total) {
    return { key: 'time', title: '我运动了', value: minutes >= 60 ? +(minutes / 60).toFixed(1) : minutes,
      unit: minutes >= 60 ? '小时' : '分钟' };
  }
  return { key: 'count', title: '我运动了', value: total, unit: '次' };
}

const print = {
  blue:   ['#f9f4e7', '#1d3db4', '#ef4823', '#101d4a'],
  mint:   ['#f4f5e7', '#007464', '#ff572e', '#003e37'],
  sakura: ['#ffedee', '#a62454', '#f3613e', '#491536'],
  sunset: ['#fff0d3', '#cc4016', '#1048ac', '#391e20']
};

// 与年度片单共用纸张、光束和条码的画法。
const receiptColors = {
  blue:   { ...PALETTE.pinkBlue, bg: ['#FCE7EB', '#F1EFF9', '#DAF0FB'], ink: '#2D354E', accent: '#AD5665' },
  mint:   { ...PALETTE.greenMist, bg: ['#F0F7F4', '#E0F0EB', '#D0E7E3'] },
  sakura: PALETTE.goldSand,
  sunset: { ...PALETTE.paper, bg: ['#FDE5E0', '#FAEDE4', '#F8E1CC'] }
};

function label(ctx, text, x, y, font, fill, align = 'left', width) {
  ctx.font = font;
  ctx.fillStyle = fill;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(width ? ellipsis(text, width, s => ctx.measureText(s).width) : String(text), x, y);
}

function drawCover(ctx, data, theme) {
  const { active, total, minutes, longest, types, year } = data;
  const hero = sportHighlight(data);
  const colors = print[theme] || print.blue;
  const [paper, blue, red, ink] = colors;
  const height = posterHeight(data, 'cover');
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, 1080, height);

  label(ctx, year + '，' + hero.title, 540, 125, cn(800, 64), ink, 'center');
  const titleW = ctx.measureText(year + '，' + hero.title).width;
  for (const dir of [-1, 1]) {
    ctx.save();
    ctx.translate(540 + dir * (titleW / 2 + 58), 101);
    ctx.transform(1, 0, -.38, 1, 0, 0);
    ctx.fillStyle = red;
    for (let j = 0; j < 3; j++) ctx.fillRect(dir * 29 * j, 0, 18, 44);
    ctx.restore();
  }

  const value = String(hero.value);
  const unit = hero.unit === '公里' ? 'KM' : hero.unit === '米' ? 'M' : hero.unit;
  const unitFont = cn(900, unit.length > 1 ? 108 : 118);
  ctx.font = unitFont;
  const suffix = ctx.measureText(unit).width + 27;
  ctx.font = num(900, 402);
  const width = ctx.measureText(value).width;
  const scaleX = Math.min(1.12, (894 - suffix) / Math.max(1, width));
  ctx.save();
  ctx.translate((1080 - suffix - width * scaleX) / 2 - 12, 504);
  ctx.transform(1, 0, -.14, 1, 0, 0);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillStyle = blue;
  ctx.save();
  ctx.scale(scaleX, 1);
  ctx.fillText(value, 0, 0);
  ctx.restore();
  ctx.fillStyle = red;
  ctx.font = unitFont;
  ctx.fillText(unit, width * scaleX + 27, -3);
  ctx.restore();

  const stats = [];
  if (hero.key !== 'count') stats.push(total + ' 次运动');
  stats.push(active + ' 天坚持');
  if (hero.key === 'distance' && minutes) {
    stats.push(minutes >= 60 ? +(minutes / 60).toFixed(1) + ' 小时' : minutes + ' 分钟');
  } else {
    stats.push('最长连练 ' + longest + ' 天');
  }
  if (hero.key === 'count') stats.push(types.length + ' 种运动');
  const line = stats.join(' · ');
  ctx.font = cn(600, 49);
  const sizeForLine = 49 * Math.min(1, 940 / Math.max(1, ctx.measureText(line).width));
  label(ctx, line, 540, 590, cn(600, sizeForLine), ink, 'center');

  drawTypeTotals(ctx, types, colors, height, hero.caption);
  label(ctx, '标记吧 · 每日运动', 540, height - 70, cn(500, 28), blue, 'center');
  grain(ctx, 0, 0, 1080, height, 'sport', 'rgba(255,255,255,.32)', 'rgba(27,25,20,.10)');
}

function typeDetail(type) {
  const meters = Math.round(type.meters);
  const minutes = Math.round(type.minutes);
  const parts = [];
  if (meters) parts.push(meters >= 1000 ? +(meters / 1000).toFixed(2) + ' 公里' : meters + ' 米');
  if (minutes) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    parts.push(hours ? hours + ' 小时' + (rest ? ' ' + rest + ' 分' : '') : rest + ' 分钟');
  }
  return parts.join('  ·  ');
}

function fitLabel(ctx, text, x, y, maxWidth, weight, size, color) {
  ctx.font = cn(weight, size);
  const scale = Math.min(1, maxWidth / Math.max(1, ctx.measureText(text).width));
  label(ctx, text, x, y, cn(weight, size * scale), color);
}

// 小量项目单列，大量项目左右排开，按次数从高到低逐行阅读。
const SINGLE_COLUMN_LIMIT = 6;
function drawTypeTotals(ctx, types, [paper, blue, red, ink], height, caption) {
  const paired = types.length > SINGLE_COLUMN_LIMIT;
  const cols = paired ? 2 : 1;
  const rows = Math.ceil(types.length / cols);
  const end = height - (caption ? 265 : 158);
  const step = Math.min(274, (end - 686) / rows);
  const start = (end + 686 - step * rows) / 2;
  const w = paired ? 434 : 922;
  const iconSize = paired ? 64 : Math.min(118, step * .69);
  const size = paired ? 38 : Math.min(64, step * .39);
  const countSize = paired ? 45 : Math.min(94, step * .59);
  const detailSize = paired ? 30 : Math.min(37, step * .285);
  const gap = paired ? 17 : 36;
  ctx.save();
  for (let col = 0; col < cols; col++) {
    const left = 79 + col * 488;
    const n = Math.ceil((types.length - col) / cols);
    ctx.fillStyle = blue;
    ctx.fillRect(left, start - 4, w, 6);
    ctx.fillRect(left, start + n * step, w, 6);
  }
  types.forEach((type, i) => {
    const row = Math.floor(i / cols);
    const left = 79 + (i % cols) * 488;
    const right = left + w;
    const y = start + (row + .5) * step;
    if (row) {
      ctx.fillStyle = blue;
      ctx.globalAlpha = .28;
      ctx.fillRect(left, start + row * step, w, 2);
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = blue;
    ctx.beginPath();
    ctx.arc(left + iconSize / 2, y, iconSize / 2, 0, Math.PI * 2);
    ctx.fill();
    drawIcon(ctx, keyForType(type.name), left + iconSize * .1, y - iconSize * .4, iconSize * .8, paper, 1.8);

    const detail = typeDetail(type);
    const x = left + iconSize + gap;
    const offset = detail ? detailSize * .65 : 0;
    const cy = paired ? y - offset : y;
    const suffix = paired ? 28 : size * .68;
    label(ctx, '次', right, cy + countSize * .09, cn(700, suffix), ink, 'right');
    label(ctx, type.count, right - suffix - 10, cy, num(900, countSize), red, 'right');
    const room = right - suffix - 10 - ctx.measureText(String(type.count)).width - x - gap;
    fitLabel(ctx, type.name, x, y - offset, room, 700, size, ink);
    if (detail) {
      fitLabel(ctx, detail, x, y + size * .59, paired ? right - x : room, 500, detailSize, ink);
    }
  });
  ctx.restore();
  if (caption) label(ctx, caption, 540, height - 172, cn(600, 43), ink, 'center', 935);
}

function posterHeight(data, format) {
  const count = data.types.length;
  if (format === 'receipt') return Math.min(6000, Math.max(1440, 750 + count * 58));
  if (count <= SINGLE_COLUMN_LIMIT) return 1440;
  return Math.min(6000, Math.max(1440, 950 + Math.ceil(count / 2) * 119));
}

function drawReceipt(ctx, data, theme) {
  const P = receiptColors[theme] || receiptColors.blue;
  const height = posterHeight(data, 'receipt');
  fillPage(ctx, height, P);
  grain(ctx, 0, 0, 1080, height, 'sport-paper', P.speckA, P.speckB);
  const rows = data.types;
  const rowH = Math.min(130, Math.floor((height - 750) / rows.length));
  const x0 = 144, x1 = 936;
  const block = rowH * rows.length;
  const top = (height - block - 640) / 2;
  const rule = y => dashed(ctx, x0, y, x1, y, 2, P.faint, 5, 7);
  const mid = top + 78;
  drawBeam(ctx, { x: x0 + 122, y: mid }, mid - 135, mid + 128, 1080, P, 'sport');
  drawStopwatch(ctx, x0 + 61, mid, 0.295, P.ink, P.hole, P.accent);
  label(ctx, data.year + ' 运动小票', 610, mid, serif(700, 73), P.ink, 'center');

  const start = top + 292;
  rule(start - 94);
  label(ctx, '#', x0, start - 49, mono(600, 31), P.soft);
  label(ctx, '运动项目', x0 + 91, start - 49, cn(600, 32), P.ink);
  label(ctx, '次数', x1, start - 49, cn(600, 32), P.ink, 'right');
  rule(start - 5);
  const size = Math.min(49, Math.floor(rowH * .58));
  rows.forEach(({ name, count }, i) => {
    const y = start + (i + .5) * rowH;
    label(ctx, String(i + 1).padStart(2, '0'), x0, y, mono(500, Math.round(size * .78)), P.soft);
    const font = cn(500, size);
    ctx.font = font;
    const title = ellipsis(name, 482, s => ctx.measureText(s).width);
    label(ctx, title, x0 + 91, y, font, P.ink);
    const left = x0 + 118 + ctx.measureText(title).width;
    label(ctx, count, x1, y, mono(600, size + 3), P.ink, 'right');
    const right = x1 - ctx.measureText(String(count)).width - 24;
    if (right > left) dashed(ctx, left, y + 3, right, y + 3, 2, P.faint, 3, 11);
  });
  const base = start + block + 6;
  rule(base);
  label(ctx, 'TOTAL', x0, base + 69, mono(700, 47), P.ink);
  label(ctx, '次', x1, base + 70, cn(500, 40), P.ink, 'right');
  label(ctx, data.total, x1 - 58, base + 69, mono(700, 70), P.accent, 'right');
  rule(base + 132);
  label(ctx, '#' + data.year, 540, base + 196, mono(500, 25), P.soft, 'center');
  barcodeFill(ctx, 271, base + 219, 538, 68, 'sport-' + data.year + '-' + data.total, 3, P.ink);
  label(ctx, '标记吧 · 每日运动', 540, base + 342, cn(400, 26), P.wm, 'center');
}

function drawSportYear(ctx, data, themeId, format) {
  if (format === 'receipt') drawReceipt(ctx, data, themeId);
  else drawCover(ctx, data, themeId);
}

module.exports = { buildSportYear, drawSportYear, sportHighlight, posterHeight };
