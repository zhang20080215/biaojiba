// 范围海报的公共底子（小票、票夹共用）：配色表、渐变底、放映机、光柱、标题。
// 配色和光柱是小票反复改出来的，定稿的取舍都在 rangeStatement.js 头注释里。
const T = require('../tokens.js');
const kit = require('../kit.js');
const text = require('../text.js');
const tint = require('../tint.js');

const W = 1080;
const HEAD_H = 182;                             // 抬头（放映机 + 标题）的高度
const PROJECTOR_MID = 69;                       // 放映机竖直中线，相对抬头上沿
const BEAM_BOTTOM = 198;                        // 光柱在画布右缘的下沿，相对抬头上沿（比抬头低，光柱才是朝右张开的）

function hexRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return `${n >> 16},${(n >> 8) & 255},${n & 255}`;
}

/** a 往 b 混 t（0~1）：油墨字要不透明的浅色，半透明字过 inkEdge 会变成实色 */
function mixHex(a, b, t) {
  const pa = hexRgb(a).split(',').map(Number), pb = hexRgb(b).split(',').map(Number);
  return `rgb(${pa.map((v, i) => Math.round(v + (pb[i] - v) * t)).join(',')})`;
}

// 一套配色：bg = 整张海报的斜向渐变（云霞用 glows 两团柔光），ink 墨色，accent 点缀色，beam 光柱色，hole 放映机上挖出来的孔的颜色。
// paper* 是白票上的字：深色配色的 ink 是浅色，落到白纸上看不见，要另给一组。shadow 是票的投影色，带底色才不脏
function palette(o) {
  const ink = hexRgb(o.ink);
  const paperInk = o.paperInk || o.ink;
  return {
    paper: o.paper || '#FFFDF9', paperInk, paperAccent: o.paperAccent || o.accent,
    paperSoft: mixHex(paperInk, '#FFFDF9', 0.38), paperFaint: mixHex(paperInk, '#FFFDF9', 0.8),
    shadow: o.shadow,
    id: o.id, name: o.name, bg: o.bg, deep: !!o.deep, glows: o.glows || null,
    f: T.cn, n: T.num, fw: 0,
    softSolid: mixHex(o.ink, o.hole, o.deep ? 0.24 : 0.34), faintSolid: mixHex(o.ink, o.hole, o.deep ? 0.7 : 0.76),
    ink: o.ink, accent: o.accent, title: o.title || o.ink,
    soft: `rgba(${ink},${o.deep ? 0.76 : 0.66})`, faint: `rgba(${ink},${o.deep ? 0.3 : 0.22})`,
    beam: o.beam, beamA: o.beamA || [0.6, 0.14], hole: o.hole,
    titleShadow: o.deep ? 'rgba(0,0,0,0.3)' : 'rgba(255,255,255,0)',
    wm: `rgba(${ink},0.6)`,
    speckA: o.deep ? 'rgba(255,255,255,0.05)' : 'rgba(255,255,255,0.22)',
    speckB: o.deep ? 'rgba(0,0,0,0.06)' : `rgba(${ink},0.035)`
  };
}

const PALETTES = [
  palette({ id: 'pinkBlue', name: '粉蓝', bg: ['#FDE3E3', '#F1E6F5', '#C8EDFE'],
    ink: '#28304C', accent: '#EF6355', beam: '255,178,140', hole: '#F2EEF6', shadow: '110,110,160' }),
  palette({ id: 'paper', name: '暖纸', bg: ['#FCF9F2', '#F5EFE3', '#ECE4D5'],
    ink: '#181614', accent: '#B83828', beam: '216,154,116', beamA: [0.36, 0.08], hole: '#F6F1E7', shadow: '96,84,66' }),
  palette({ id: 'night', name: '暗房', deep: true, bg: ['#18171C', '#111014', '#0A0A0D'],
    ink: '#F4F0E8', title: '#FAF7F0', accent: '#DFC18A', beam: '223,193,138', beamA: [0.42, 0.09], hole: '#1D1C22', shadow: '0,0,0',
    paperInk: '#1A1816', paperAccent: '#A97828' }),
  palette({ id: 'greenMist', name: '青瓷', bg: ['#F3F7F2', '#E8F0E8', '#DCE7DD'],
    ink: '#15241E', accent: '#2A6B54', beam: '120,186,158', beamA: [0.38, 0.09], hole: '#EAF1EA', shadow: '62,92,78' }),
  palette({ id: 'cloud', name: '靛蓝', bg: ['#F6F8FD', '#EDF2FA', '#E2EBF8'],
    ink: '#0F172A', accent: '#1D4ED8', beam: '124,162,248', beamA: [0.38, 0.09], hole: '#EEF3FB', shadow: '56,82,138' }),
  palette({ id: 'olive', name: '午夜', deep: true, bg: ['#131C31', '#0D1425', '#080D18'],
    ink: '#F1F5F9', title: '#F8FAFC', accent: '#F97316', beam: '249,146,72', beamA: [0.40, 0.09], hole: '#18233C', shadow: '4,8,20',
    paperInk: '#131C31', paperAccent: '#D95A0B' }),
  palette({ id: 'goldSand', name: '玫瑰', bg: ['#FCF5F3', '#F7EAE7', '#F0DDD9'],
    ink: '#241418', accent: '#9F2B47', beam: '224,148,164', beamA: [0.36, 0.09], hole: '#F8ECE9', shadow: '112,68,78' }),
  palette({ id: 'arctic', name: '雪村', bg: ['#FAF8F4', '#F1F5F9', '#E4EDF5'],
    ink: '#2B3642', accent: '#C83A2B', beam: '164,192,218', beamA: [0.42, 0.10], hole: '#F0F4F8', shadow: '76,102,128' })
];
const PALETTE = {};
PALETTES.forEach(p => { PALETTE[p.id] = p; });
const DEFAULT_PALETTE = 'pinkBlue';
/** 油墨字：换粗宋、字重加半档（粗宋笔画细；再粗笔画多的字会糊成一团），浅色换成不透明的，标题不要影子（影子也会被压成实色） */
function withInk(P) {
  return Object.assign({}, P, {
    f: T.serif, n: (w, size) => T.serif(w, size), fw: 100,
    soft: P.softSolid, faint: P.faintSolid, titleShadow: 'rgba(0,0,0,0)'
  });
}

// 分享页选项用
const PALETTE_LIST = PALETTES.map(p => ({ id: p.id, name: p.name, swatch: `linear-gradient(135deg, ${p.bg.join(', ')})` }));

/** 纸张颗粒：随机撒浅、深两种细点，范围内同一 seed 每次一样 */
function grain(ctx, x, y, w, h, seed, colorA, colorB) {
  const rnd = kit.seeded(seed);
  const n = Math.round(w * h / 700);
  for (let i = 0; i < n; i++) {
    ctx.fillStyle = i % 2 ? colorA : colorB;
    const s = rnd() < 0.12 ? 2 : 1;
    ctx.fillRect(x + rnd() * w, y + rnd() * h, s, s);
  }
}

function fillPage(ctx, H, P) {
  if (P.glows) {
    // 两团柔光：从左上、右下两个角漫开，没有边
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, W, H);
    const r = Math.max(W, H) * 0.72;
    P.glows.forEach((color, i) => {
      const cx = i ? W : 0, cy = i ? H : 0;
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, `rgba(${color},0.6)`);
      g.addColorStop(1, `rgba(${color},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    });
    return;
  }
  const g = ctx.createLinearGradient(0, 0, W, H);
  P.bg.forEach((c, i) => g.addColorStop(i / (P.bg.length - 1), c));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

/**
 * 放映机（侧面朝右），(x, y) 是左上角，设计尺寸 150×124，返回镜头中心。
 * 整体一个墨色剪影，细节用底色挖出来（片盘的孔、机身散热槽）—— 小尺寸下比线稿耐看。
 */
function drawProjector(ctx, x, y, P) {
  const ink = P.ink, hole = P.hole;
  const reel = (cx, cy, r) => {
    ctx.fillStyle = ink;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = hole;
    for (let i = 0; i < 5; i++) {
      const a = -Math.PI / 2 + i * Math.PI * 2 / 5;
      ctx.beginPath(); ctx.arc(cx + Math.cos(a) * r * 0.55, cy + Math.sin(a) * r * 0.55, r * 0.2, 0, Math.PI * 2); ctx.fill();
    }
    ctx.beginPath(); ctx.arc(cx, cy, r * 0.13, 0, Math.PI * 2); ctx.fill();
  };
  reel(x + 42, y + 30, 30);
  reel(x + 100, y + 36, 24);
  // 机身
  kit.fillRoundRect(ctx, x + 14, y + 62, 112, 44, 7, ink);
  // 散热槽
  for (let i = 0; i < 4; i++) kit.fillRoundRect(ctx, x + 28 + i * 11, y + 74, 5, 20, 2, hole);
  // 旋钮
  ctx.fillStyle = hole;
  ctx.beginPath(); ctx.arc(x + 102, y + 84, 7, 0, Math.PI * 2); ctx.fill();
  // 镜头：从机身往外收的短筒
  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.moveTo(x + 122, y + 70);
  ctx.lineTo(x + 146, y + 74);
  ctx.lineTo(x + 146, y + 94);
  ctx.lineTo(x + 122, y + 98);
  ctx.closePath();
  ctx.fill();
  // 支脚
  kit.fillRoundRect(ctx, x + 30, y + 104, 12, 14, 2, ink);
  kit.fillRoundRect(ctx, x + 96, y + 104, 12, 14, 2, ink);
  kit.fillRoundRect(ctx, x + 18, y + 116, 102, 6, 3, ink);
  return { x: x + 146, y: y + 84 };
}

/**
 * 台灯（每日读书用，替换放映机）：同样 150×124、同一个出光点 (146, 84)，光柱、标题位置和电影完全一样。
 * 一盏摇臂台灯立在两本叠着的书上 —— 只画灯像机械臂 / 喇叭，书才说明这是「读书」。
 * 墨色剪影，书页、关节用底色挖出来；灯罩略向下倾，口上一颗亮着的灯泡（光柱色）。
 */
function drawLamp(ctx, x, y, P) {
  const ink = P.ink, hole = P.hole;
  const glow = `rgb(${P.beam})`;
  const arm = (x1, y1, x2, y2, w) => {
    ctx.strokeStyle = ink;
    ctx.lineWidth = w;
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(x + x1, y + y1); ctx.lineTo(x + x2, y + y2); ctx.stroke();
  };
  const dot = (cx, cy, r, color) => {
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(x + cx, y + cy, r, 0, Math.PI * 2); ctx.fill();
  };
  // 两本平放的书（侧面）：上下封面 + 一端书脊是墨色，中间露出一层书页，书页里一道细线。
  // 下面一本书脊在左、上面一本书脊在右，错开叠放；两本之间留 2 像素缝，分得开
  const book = (bx, by, bw, spineLeft) => {
    kit.fillRoundRect(ctx, x + bx, y + by, bw, 16, 3, ink);
    const px = spineLeft ? bx + 12 : bx + 3, pw = bw - 15;
    kit.fillRoundRect(ctx, x + px, y + by + 3.5, pw, 9, 1.5, hole);
    kit.fillRoundRect(ctx, x + px + 2, y + by + 7.2, pw - 4, 1.6, 0.8, ink);
  };
  book(8, 106, 92, true);
  book(16, 88, 74, false);
  // 灯座立在上面那本书上
  kit.fillRoundRect(ctx, x + 30, y + 80, 44, 8, 4, ink);
  kit.fillRoundRect(ctx, x + 42, y + 70, 20, 14, 6, ink);
  // 两节灯臂 + 关节
  arm(52, 74, 60, 26, 12);
  arm(60, 26, 120, 61, 11);
  dot(60, 26, 11, ink);
  dot(60, 26, 4, hole);
  // 灯罩：坐标原点放在灯口中心、朝右，整体往下倾一点；后面是圆顶，前面张开
  ctx.save();
  ctx.translate(x + 146, y + 84);
  ctx.rotate(0.22);
  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.moveTo(0, -29);
  ctx.quadraticCurveTo(-14, -26, -30, -15);
  ctx.arc(-34, 0, 15, -Math.PI / 2, Math.PI / 2, true);
  ctx.quadraticCurveTo(-14, 26, 0, 29);
  ctx.closePath();
  ctx.fill();
  kit.fillRoundRect(ctx, -56, -6, 10, 12, 3, ink);    // 灯罩后面的小尾巴
  // 灯口：底色的一圈内沿 + 亮着的灯泡
  ctx.save();
  ctx.scale(0.3, 1);
  ctx.fillStyle = hole;
  ctx.beginPath(); ctx.arc(-8, 0, 23, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
  ctx.fillStyle = glow;
  ctx.beginPath(); ctx.arc(-6, 0, 9, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
  dot(120, 61, 7, ink);
  dot(120, 61, 2.5, hole);
  return { x: x + 146, y: y + 84 };
}

/** 一个光锥：镜头处窄、向右张开。(ox, oy) 是原点偏移，k 是缩放（离屏小图用） */
function fillCone(ctx, lens, top, bottom, right, ox, oy, k, P, alpha) {
  const g = ctx.createLinearGradient((lens.x - ox) * k, 0, (right - ox) * k, 0);
  g.addColorStop(0, `rgba(${P.beam},${P.beamA[0] * alpha})`);
  g.addColorStop(0.5, `rgba(${P.beam},${P.beamA[0] * 0.6 * alpha})`);
  g.addColorStop(1, `rgba(${P.beam},${P.beamA[1] * alpha})`);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo((lens.x - ox) * k, (lens.y - 9 - oy) * k);
  ctx.lineTo((right - ox) * k, (top - oy) * k);
  ctx.lineTo((right - ox) * k, (bottom - oy) * k);
  ctx.lineTo((lens.x - ox) * k, (lens.y + 9 - oy) * k);
  ctx.closePath();
  ctx.fill();
}

/** 光柱：从镜头向右打开到小票右缘，里面飘一点灰尘。
 * 小程序 canvas 不保证有 blur：先画到八分之一大小的离屏图，再放大贴回来，边缘自然就柔了。
 * 叠多层锥形也能出柔边，但深色底上看得见一层层的台阶，所以只在离屏图不可用时退回去。 */
function drawBeam(ctx, lens, top, bottom, right, P, seed) {
  const SCALE = P.annual ? 1 / 13 : 1 / 8, PAD = 48;
  const ox = lens.x - PAD, oy = top - PAD;
  const bw = right + PAD - ox, bh = bottom + PAD - oy;
  const small = tint.makeOffscreen(Math.ceil(bw * SCALE), Math.ceil(bh * SCALE));
  if (small) {
    fillCone(small.getContext('2d'), lens, top, bottom, right, ox, oy, SCALE, P, 1);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(small, ox, oy, small.width / SCALE, small.height / SCALE);
    ctx.restore();
  } else {
    for (let i = 0; i < 7; i++) {
      const t = 1 - i * 0.055;
      fillCone(ctx, lens, lens.y - (lens.y - top) * t, lens.y + (bottom - lens.y) * t, right, 0, 0, 1, P, 1 / 7);
    }
  }
  // 灰尘：越远越散
  const rnd = kit.seeded(seed);
  for (let i = 0; i < (P.annual ? 22 : 46); i++) {
    const t = 0.08 + rnd() * 0.9;
    const px = lens.x + (right - lens.x) * t;
    const spread = (rnd() - 0.5) * 1.7;
    const py = lens.y + spread * (spread < 0 ? lens.y - top : bottom - lens.y) * t;
    ctx.fillStyle = `rgba(${P.beam},${0.25 + rnd() * 0.5})`;
    ctx.beginPath();
    ctx.arc(px, py, 0.8 + rnd() * 1.6, 0, Math.PI * 2);
    ctx.fill();
  }
}

// 放映机最左边是大片盘（设计坐标 x = 12），往左挪 12，整机才和内容左缘对齐
function projectorX(x0) { return x0 - 12; }
function lensOf(x0, y) { return { x: projectorX(x0) + 146, y: y + 8 + 84 }; }

/** 标题排版：一行放得下用大字，放不下折两行（自定义标题最多 20 字，两行一定放得下） */
function titleLines(ctx, str, room, P) {
  const SPACING = 4;
  const measureAt = size => {
    ctx.font = P.annual ? T.serif(500, size) : P.f(700 + P.fw, size);
    return t => ctx.measureText(t).width + SPACING * Math.max(0, Array.from(t).length - 1);
  };
  const sizes = P.annual ? [59, 52, 46, 40] : [64, 56, 48, 40];
  for (let i = 0; i < sizes.length; i++) {
    if (measureAt(sizes[i])(str) <= room) return { size: sizes[i], lines: [str] };
  }
  return text.fitTitle(str, room, [38, 34, 30, 26], measureAt);
}

/**
 * 抬头：放映机 + 打在光柱里的标题 + 起止日期。x0 / x1 是内容左右边界，光柱另外画（它不走油墨）。
 * 放映机贴左边界，标题和日期在放映机右边的空间里居中，整块与放映机在同一条水平中线上。
 * accentWord：标题里要用点缀色的那段（票夹的张数），只在标题一行放得下时生效。返回标题占的矩形（油墨要按字号单独压）。
 */
function drawHeader(ctx, x0, x1, y, title, span, P, fontsReady, accentWord, icon) {
  // icon：'projector'（电影，默认）| 'lamp'（读书）。两个图形出光点相同，光柱不用跟着改
  if (P.annual) {
    // 以镜头为缩放中心，避免光束与机身脱节。
    const lens = lensOf(x0, y);
    ctx.save();
    ctx.translate(lens.x, lens.y);
    ctx.scale(.85, .85);
    ctx.translate(-lens.x, -lens.y);
  }
  (icon === 'lamp' ? drawLamp : drawProjector)(ctx, projectorX(x0), y + 8, P);
  if (P.annual) ctx.restore();
  return drawTitleBlock(ctx, x0 + 186, x1, y + PROJECTOR_MID, title, span, P, fontsReady, accentWord);
}

/** 标题 + 日期：在 left~right 里居中，整块的竖直中线在 midY。返回标题占的矩形 */
function drawTitleBlock(ctx, left, right, midY, title, span, P, fontsReady, accentWord) {
  const room = right - left, cx = left + room / 2;
  const SPACING = 4;
  const fit = titleLines(ctx, title, room, P);
  const lh = Math.round(fit.size * 1.22);
  const cap = fit.size * 0.42, dateMid = fit.size / 2 + 24, DATE_HALF = 10;
  const blockH = cap + (fit.lines.length - 1) * lh + dateMid + DATE_HALF;
  const firstMid = midY - blockH / 2 + cap;
  const lastMid = firstMid + (fit.lines.length - 1) * lh;
  kit.withShadow(ctx, { color: P.titleShadow, blur: 10, y: 1 }, 1, () => {
    ctx.fillStyle = P.title;
    ctx.font = P.annual ? T.serif(500, fit.size) : P.f(700 + P.fw, fit.size);
    const parts = accentWord && fit.lines.length === 1 ? fit.lines[0].split(accentWord) : null;
    if (parts && parts.length === 2) {
      const measure = t => text.spacedWidth(t, SPACING, c => ctx.measureText(c).width);
      const gapW = SPACING;
      const total = measure(parts[0]) + gapW + measure(accentWord) + gapW + measure(parts[1]);
      let x = cx - total / 2;
      x += text.drawSpaced(ctx, parts[0], x, firstMid, SPACING, 'left') + gapW;
      ctx.fillStyle = P.accent;
      x += text.drawSpaced(ctx, accentWord, x, firstMid, SPACING, 'left') + gapW;
      ctx.fillStyle = P.title;
      text.drawSpaced(ctx, parts[1], x, firstMid, SPACING, 'left');
    } else {
      fit.lines.forEach((line, i) => text.drawSpaced(ctx, line, cx, firstMid + i * lh, SPACING, 'center'));
    }
    if (P.annual) ctx.fillStyle = P.ink;
    ctx.font = P.annual ? T.mono(600, 22) : P.n(500 + P.fw, 21, fontsReady);
    text.drawSpaced(ctx, span, cx, lastMid + dateMid, 1, 'center');
  });

  const titleTop = Math.round(firstMid - lh / 2 - 4);
  return { x: left, y: titleTop, w: room, h: Math.round(lastMid + lh / 2 + 4) - titleTop, size: fit.size };
}

/** 选配色（油墨字开了就换粗宋那一组） */
function resolvePalette(env) {
  const e = env || {};
  const base = e.recordTheme || PALETTE[e.palette] || PALETTE[DEFAULT_PALETTE];
  return e.inked ? withInk(base) : base;
}

module.exports = {
  W, HEAD_H, BEAM_BOTTOM, PROJECTOR_MID, PALETTE, PALETTE_LIST, DEFAULT_PALETTE, resolvePalette, withInk,
  palette, grain, fillPage, drawBeam, drawHeader, drawTitleBlock, lensOf
};
