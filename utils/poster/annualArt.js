const { annualHeading, annualAwards } = require('../annualView.js');
// 个人年度影单的四个版式共用字体、留白、底色、页眉和页脚。
const { DESIGN_W: W, cn } = require('./tokens.js');
const { drawCover, fillRoundRect } = require('./kit.js');
const { drawSpaced, spacedWidth, fitTitle, wrapLines, ellipsis } = require('./text.js');

const PAD = 96;
const LIGHT = {
  ink: '#182732', muted: '#506B82', body: '#34424B', rule: 'rgba(70,103,136,0.18)',
  highlight: '#456984', gold: '#865E33', blank: '#E6EDF3',
};
const DARK = {
  ink: '#FAF8F1', muted: '#C3D3E1', body: '#E5ECF2', rule: 'rgba(215,232,246,0.23)',
  highlight: '#C5DCF1', gold: '#EACB90', blank: '#344657',
};
const THEMES = [
  { key: 'mist', name: '清透', paper: '#FAFBFC', swatch: '#DCEAF7', accent: '#FCF1EB', end: '#E1EAF6' },
  { key: 'citrus', name: '暖杏', paper: '#FFFCF8', swatch: '#F9E2CE', accent: '#F6EFDD', end: '#F6E3D6' },
  { key: 'journal', name: '映色', sampleCover: true, paper: '#FAFCFB', swatch: '#D5EBE2', accent: '#F3EBDD', end: '#DBEBE9' },
  { key: 'press', name: '纸白', paper: '#FFFFFF', swatch: '#F0F2F4', accent: '#FAFAFA', end: '#F4F5F6' },
  { key: 'ticket', name: '暮雾', sampleCover: true, paper: '#F9F8FC', swatch: '#E1DDF6', accent: '#FBE8EE', end: '#E1E5F7' },
  { key: 'night', name: '夜蓝', dark: true, paper: '#131D30', swatch: '#314867', accent: '#35334A', end: '#263856' },
  { key: 'pine', name: '松墨', dark: true, paper: '#102723', swatch: '#2B4D49', accent: '#414536', end: '#1D3E35',
    muted: '#BCD4C9', body: '#E0EDE5', highlight: '#CAE5D6', blank: '#304940' },
];

// 取色仍用 HSL 计算，传给画布的底色和渐变色统一用 #RRGGBB。
function hslToHex(hue, saturation, lightness) {
  const l = lightness / 100;
  const amplitude = Math.min(l, 1 - l) * saturation / 100;
  function channel(offset) {
    const k = (offset + hue / 30) % 12;
    const value = l - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255).toString(16).padStart(2, '0');
  }
  return '#' + channel(0) + channel(8) + channel(4);
}

function palette(ctx, node, theme) {
  if (!node || !theme.sampleCover || !ctx.getImageData) return theme;
  try {
    ctx.drawImage(node, 0, 0, 16, 16);
    const pixels = ctx.getImageData(0, 0, 16, 16).data;
    // 以彩度加权，忽略海报黑边、白字。用主色相重建高明度纸色，不直接混出灰棕底。
    const hues = Array(24).fill(0);
    for (let i = 0; i < pixels.length; i += 4) {
      const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
      const max = Math.max(r, g, b);
      const chroma = max - Math.min(r, g, b);
      if (chroma < 34 || pixels[i + 3] < 128) continue;
      const h = max === r ? (g - b) / chroma : max === g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma;
      hues[(Math.round(h * 4) + 24) % 24] += chroma;
    }
    const peak = Math.max(...hues);
    if (!peak) return theme;
    const h = hues.indexOf(peak) * 15;
    if (theme.key === 'journal') return { ...theme, swatch: hslToHex(h, 56, 89) };
    return { ...theme, paper: hslToHex(h, 48, 97), accent: hslToHex(h, 52, 90) };
  } catch (_) {
    return theme;
  }
}

function text(ctx, value, x, y, font, color, align = 'left', width) {
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  if (width) ctx.fillText(value, x, y, width);
  else ctx.fillText(value, x, y);
}

function stage(ctx, height, style = THEMES[0], lead) {
  const theme = { ...(style.dark ? DARK : LIGHT), ...palette(ctx, lead, style) };
  ctx.textBaseline = 'middle';
  ctx.fillStyle = theme.paper;
  ctx.fillRect(0, 0, W, height);
  if (!ctx.createRadialGradient) return theme;
  // 光晕锚定在纸面两端，长图中段保留纯色阅读区。
  function glow(x, y, rx, ry, color) {
    ctx.save();
    try {
      ctx.translate(x, y);
      ctx.scale(1, ry / rx);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
      g.addColorStop(0, color);
      g.addColorStop(1, theme.dark ? 'rgba(17,30,38,0)' : 'rgba(250,251,252,0)');
      ctx.fillStyle = g;
      ctx.fillRect(-rx, -rx, 2 * rx, 2 * rx);
    } finally {
      ctx.restore();
    }
  }
  glow(W, 0, 680, 576, theme.accent);
  glow(1048, height + 72, 734, 634, theme.end);
  glow(0, 0, 886, 576, theme.swatch);
  return theme;
}

function header(ctx, title, colors) {
  const { year, name } = annualHeading(title);
  let x = PAD;
  if (year) {
    text(ctx, year, x, 121, cn(400, 40), colors.highlight);
    x += ctx.measureText(year).width + 24;
  }
  const available = W - PAD - x;
  ctx.font = cn(400, 40);
  const width = spacedWidth(name, 5, s => ctx.measureText(s).width);
  if (width <= available && /^[\u4e00-\u9fff]+$/.test(name)) {
    ctx.fillStyle = colors.ink;
    ctx.textAlign = 'left';
    drawSpaced(ctx, name, x, 121, 5, 'left');
  } else {
    const size = Math.min(40, Math.floor(40 * available / Math.max(1, ctx.measureText(name).width)));
    text(ctx, name, x, 121, cn(400, Math.max(26, size)), colors.ink, 'left', available);
  }
}

function footer(ctx, height, colors) {
  if (colors.hideWatermark) return;
  text(ctx, '标记吧 · 小程序制作', W / 2, height - 74, cn(400, 22), colors.muted, 'center');
}

function artwork(ctx, image, index, x, y, w, h, colors, focusY = 0.42) {
  if (image) {
    drawCover(ctx, image, x, y, w, h, { focusY, r: 6, shadow: false, hairline: false });
    return;
  }
  fillRoundRect(ctx, x, y, w, h, 6, colors.blank);
  text(ctx, String(index + 1).padStart(2, '0'), x + w / 2, y + h / 2, cn(300, 35), colors.muted, 'center');
}

function titleLines(ctx, value, width, sizes = [35, 32, 29]) {
  return fitTitle(value, width, sizes, size => {
    ctx.font = cn(400, size);
    return s => ctx.measureText(s).width;
  });
}

// 与 images/annual-wheat.svg 同一枝麦穗。每组两段三次曲线，绘制时沿文字中心镜像。
const WHEAT = [
  [20, 37, 8, 31, 4, 19, 10, 5, 5, 18, 9, 29, 20, 35],
  [8, 11, 7, 6, 10, 2, 15, 0, 15, 5, 12, 10, 8, 11],
  [7, 18, 2, 16, 1, 11, 2, 7, 6, 9, 8, 13, 7, 18],
  [7, 20, 8, 14, 11, 12, 15, 11, 15, 16, 12, 19, 7, 20],
  [9, 25, 3, 24, 0, 20, 0, 16, 5, 17, 8, 20, 9, 25],
  [10, 27, 9, 22, 12, 18, 16, 17, 17, 22, 14, 25, 10, 27],
  [14, 32, 8, 33, 3, 30, 2, 26, 8, 26, 12, 28, 14, 32],
  [16, 33, 13, 29, 14, 24, 18, 22, 20, 26, 19, 31, 16, 33],
];

function wheat(ctx, x, cy, size, direction, color) {
  ctx.save();
  ctx.translate(x, cy);
  ctx.scale(direction * size / 28, size / 28);
  ctx.translate(0, -19);
  ctx.fillStyle = color;
  for (const [sx, sy, a, b, c, d, ex, ey, e, f, g, h, tx, ty] of WHEAT) {
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.bezierCurveTo(a, b, c, d, ex, ey);
    ctx.bezierCurveTo(e, f, g, h, tx, ty);
    ctx.fill();
  }
  ctx.restore();
}

// 一个奖名和左右麦穗是不可拆分的一组。分页预估与画布共用这个排版函数。
function awardLayout(movie, width, sizes, measure, limit = 2) {
  const names = annualAwards(movie);
  const rows = [];
  if (!names.length) return { rows };
  const size = sizes.find(n => names.reduce((w, s) => w + measure(s, cn(400, n), n) + 3 * n, -n) <= width)
    || sizes[sizes.length - 1];
  const font = cn(400, size);
  const fit = s => measure(s, font, size);
  const label = value => {
    const name = ellipsis(value, width - size * 2, fit);
    return { name, width: fit(name) + size * 2 };
  };
  for (const name of names) {
    const item = label(name);
    let row = rows[rows.length - 1];
    if (!row || row.width + size + item.width > width) {
      if (rows.length === limit) {
        // 多奖时为总数留出位置，避免在最后一个奖名中间截断。
        const count = label('等' + names.length + '项');
        while (row.items.length && row.width + size + count.width > width) {
          row.width -= row.items.pop().width + (row.items.length ? size : 0);
        }
        row.items.push(count);
        row.width += (row.items.length > 1 ? size : 0) + count.width;
        break;
      }
      row = { items: [], width: 0 };
      rows.push(row);
    }
    row.width += (row.items.length ? size : 0) + item.width;
    row.items.push(item);
  }
  return { rows, size, font };
}

function awardLines(ctx, movie, width, sizes) {
  return awardLayout(movie, width, sizes, (s, font) => {
    ctx.font = font;
    return ctx.measureText(s).width;
  });
}

function drawAwards(ctx, award, x, y, leading, colors, centered = false) {
  const { size, font } = award;
  award.rows.forEach((row, i) => {
    let left = centered ? x - row.width / 2 : x;
    const cy = y + i * leading;
    for (const item of row.items) {
      wheat(ctx, left, cy, size, 1, colors.gold);
      text(ctx, item.name, left + item.width / 2, cy, font, colors.gold, 'center', item.width - 2 * size);
      wheat(ctx, left + item.width, cy, size, -1, colors.gold);
      left += item.width + size;
    }
  });
}

// 「」随评语首尾定位，用镜像折线保持不同设备上的笔画一致。
function reviewQuotes(ctx, lines, x, y, width, font, leading, colors, size, centered = false) {
  if (!lines.length) return;
  ctx.font = font;
  const end = Math.min(width, ctx.measureText(lines[lines.length - 1]).width);
  const height = (lines.length - 1) * leading;
  function mark(px, py, direction) {
    ctx.save();
    ctx.translate(px, py);
    ctx.scale(direction, direction);
    ctx.strokeStyle = colors.highlight;
    ctx.lineWidth = size * .095;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.beginPath();
    ctx.moveTo(size * .48, 0);
    ctx.lineTo(0, 0);
    ctx.lineTo(0, size * .78);
    ctx.stroke();
    ctx.restore();
  }
  const startX = centered ? x - Math.min(width, ctx.measureText(lines[0]).width) / 2 : x;
  mark(startX - size * .82, y - size * .55, 1);
  mark(x + (centered ? end / 2 : end) + size * .82, y + height + size * .55, -1);
}

// 摘录尽量在标点处换行，收短前几行，避免末行只剩一两个字。
function excerptLines(ctx, quote, maxWidth = 860, limit = 4) {
  const measure = value => ctx.measureText(value).width;
  const paragraphs = quote.split('\n').filter(Boolean);
  if (paragraphs.length <= limit && paragraphs.every(line => measure(line) <= maxWidth)) return paragraphs;
  const text = quote.replace(/\s+/g, ' ').trim();
  const lines = wrapLines(text, maxWidth, limit, measure);
  if (lines.length < 2 || lines.join('') !== text) return lines;
  const target = measure(text) / lines.length;
  if (lines.length === 2) {
    const breaks = [];
    for (let i = 0; i < text.length - 1; i++) {
      if (!/[，。！？；：,.!?]/.test(text[i])) continue;
      const pair = [text.slice(0, i + 1), text.slice(i + 1).trim()];
      const longest = Math.max(...pair.map(measure));
      if (longest <= Math.min(maxWidth, target * 1.4)) breaks.push({ pair, longest });
    }
    if (breaks.length) return breaks.sort((a, b) => a.longest - b.longest)[0].pair;
  }
  for (let width = Math.ceil(target); width < maxWidth; width += 24) {
    const candidate = wrapLines(text, width, limit + 1, measure);
    if (candidate.length === lines.length) return candidate;
  }
  return lines;
}

module.exports = { PAD, THEMES, palette, stage, header, footer, artwork, text, titleLines, awardLayout, awardLines, drawAwards, reviewQuotes, excerptLines };
