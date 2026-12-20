const { cn, num } = require('../../utils/poster/tokens');
const { barcodeFill, dashed } = require('../../utils/poster/kit');
const { fillPage } = require('../../utils/poster/layouts/rangeTheme');
const { gradient } = require('../../utils/poster/reportCover');
const { rankedMovies, uniqueArt } = require('../../utils/poster/reportHighlights');
const { artwork, label } = require('../../utils/doubanAnnualPosterCards');

const MOSAIC_LIMIT = 500;

// 只限制封面所需的图片请求。优先保留高分作品，其余从年初到年末等距选取。
function selectMosaicWorks(review) {
  const { movies, details } = review;
  if (movies.length <= MOSAIC_LIMIT) return movies;
  const ranked = rankedMovies(review);
  const liked = details.isWeread ? ranked.filter(m => m.readTimeSec > 0) : ranked.filter(m => m.rating >= 4);
  const selected = new Set(uniqueArt(liked.length ? liked : ranked, 3));
  const rest = movies.filter(movie => !selected.has(movie));
  const slots = MOSAIC_LIMIT - selected.size;
  for (let i = 0; i < slots; i++) {
    selected.add(rest[Math.round(i * (rest.length - 1) / (slots - 1))]);
  }
  return movies.filter(movie => selected.has(movie));
}

function buildIssue(review) {
  return { cover: selectMosaicWorks(review) };
}

// 500 × 550 的粗体数字轮廓，内孔反向绕行，不依赖设备字体或 evenodd 支持。
function digitPath(ctx, digit) {
  ctx.beginPath();
  if (digit === 2) {
    ctx.moveTo(0, 204);
    ctx.lineTo(0, 139);
    ctx.quadraticCurveTo(0, 0, 150, 0);
    ctx.lineTo(350, 0);
    ctx.quadraticCurveTo(500, 0, 500, 140);
    ctx.lineTo(500, 193);
    ctx.quadraticCurveTo(500, 249, 433, 293);
    ctx.lineTo(230, 421);
    ctx.lineTo(500, 421);
    ctx.lineTo(500, 550);
    ctx.lineTo(0, 550);
    ctx.lineTo(0, 442);
    ctx.quadraticCurveTo(0, 399, 58, 361);
    ctx.lineTo(302, 202);
    ctx.quadraticCurveTo(331, 184, 331, 156);
    ctx.quadraticCurveTo(331, 117, 281, 117);
    ctx.lineTo(217, 117);
    ctx.quadraticCurveTo(169, 117, 169, 163);
    ctx.lineTo(169, 204);
  } else {
    ctx.moveTo(0, 150);
    ctx.quadraticCurveTo(0, 0, 158, 0);
    ctx.lineTo(342, 0);
    ctx.quadraticCurveTo(500, 0, 500, 150);
    if (digit === 6) {
      ctx.lineTo(500, 158);
      ctx.lineTo(330, 158);
      ctx.quadraticCurveTo(330, 108, 279, 108);
      ctx.lineTo(219, 108);
      ctx.quadraticCurveTo(167, 108, 167, 164);
      ctx.lineTo(167, 237);
      ctx.quadraticCurveTo(201, 197, 285, 197);
      ctx.lineTo(359, 197);
      ctx.quadraticCurveTo(500, 197, 500, 326);
    }
    ctx.lineTo(500, 400);
    ctx.quadraticCurveTo(500, 550, 342, 550);
    ctx.lineTo(158, 550);
    ctx.quadraticCurveTo(0, 550, 0, 400);
    ctx.closePath();
    const top = digit === 6 ? 303 : 122;
    ctx.moveTo(167, top + 53);
    ctx.lineTo(167, 378);
    ctx.quadraticCurveTo(167, 431, 220, 431);
    ctx.lineTo(280, 431);
    ctx.quadraticCurveTo(333, 431, 333, 378);
    ctx.lineTo(333, top + 53);
    ctx.quadraticCurveTo(333, top, 280, top);
    ctx.lineTo(220, top);
    ctx.quadraticCurveTo(167, top, 167, top + 53);
  }
  ctx.closePath();
}

const DIGITS = [2, 0, 2, 6];
const scanlines = {};

// 直接复用绘制轮廓，按扫描线记录交点。无需读 Canvas 像素，手机和离线出图共用。
function digitSpans(digit) {
  if (scanlines[digit]) return scanlines[digit];
  const rows = Array.from({ length: 550 }, () => []);
  let x, y, startX, startY;
  function lineTo(nx, ny) {
    const end = Math.max(y, ny);
    for (let row = Math.ceil(Math.min(y, ny) - .5); row + .5 < end; row++) {
      rows[row].push(x + (nx - x) * (row + .5 - y) / (ny - y));
    }
    x = nx;
    y = ny;
  }
  digitPath({
    beginPath() {},
    moveTo(nx, ny) { x = startX = nx; y = startY = ny; },
    lineTo,
    quadraticCurveTo(cx, cy, nx, ny) {
      const x0 = x, y0 = y;
      for (let i = 1; i <= 16; i++) {
        const t = i / 16, u = 1 - t;
        lineTo(u * u * x0 + 2 * u * t * cx + t * t * nx, u * u * y0 + 2 * u * t * cy + t * t * ny);
      }
    },
    closePath() { lineTo(startX, startY); }
  }, digit);
  rows.forEach(row => row.sort((a, b) => a - b));
  scanlines[digit] = rows;
  return rows;
}

// 积分估算每格露出的面积，中心必须落在笔画里。只露一角的格子留作补边。
function grid(cols, rows) {
  const w = 500 / cols, h = 550 / rows;
  const gap = Math.min(2, w * .035);
  const cells = [];
  DIGITS.forEach((digit, index) => {
    const spans = digitSpans(digit);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const x = col * w, y = row * h;
        let visible = 0, center = false;
        for (let j = 0; j < 9; j++) {
          const cuts = spans[Math.floor(y + h * (j + .5) / 9)];
          for (let k = 0; k < cuts.length; k += 2) {
            const left = Math.max(x, cuts[k]), right = Math.min(x + w, cuts[k + 1]);
            visible += Math.max(0, right - left);
            if (j === 4 && left < x + w / 2 && x + w / 2 < right) center = true;
          }
        }
        const fraction = visible / (9 * w);
        if (fraction > 0) cells.push({ index, x, y, w: w - gap, h: h - gap, fraction, center });
      }
    }
  });
  return cells;
}

function mosaicLayout(count) {
  if (!count) return [];
  const places = Array.from({ length: count }, () => []);
  if (count <= 4) {
    DIGITS.forEach((_, index) => places[index % count].push({ index, x: 0, y: 0, w: 500, h: 550 }));
    return places;
  }
  // 以竖版海报比例估算起始密度，逐行或逐列增加，直到每部都有至少约 2/3 可见。
  let cols = Math.max(2, Math.floor(Math.sqrt(count / 2.2)));
  let rows = Math.max(1, Math.floor(cols * .75));
  let cells, primary;
  do {
    cells = grid(cols, rows);
    primary = cells.filter(c => c.center && c.fraction >= .66);
    if (rows < cols * .75) rows++;
    else cols++;
  } while (primary.length < count);
  // 优先保留完整的格子，按观影顺序填充；余下边角从全年均匀选图。
  const best = new Set(primary.sort((a, b) => b.fraction - a.fraction).slice(0, count));
  let next = 0, edge = 0;
  for (const cell of cells) {
    if (best.has(cell)) places[next++].push(cell);
  }
  for (const cell of cells) {
    if (best.has(cell)) continue;
    // 补边优先借用另一位数字的海报，避免两张相邻的海报完全相同。
    let i = (Math.floor((edge++ + .5) * count / (cells.length - count)) + Math.floor(count / 2)) % count;
    for (let step = 0; step < count && places[i].some(p => p.index === cell.index); step++) {
      i = (i + 1) % count;
    }
    places[i].push(cell);
  }
  return places;
}

function ticketStat({ movies, vocab, summary, details }) {
  // 仅微信读书允许只同步阅读统计，没有书目时不虚构本数。
  if (!movies.length && details && details.isWeread) {
    if (summary.activeDays) return { value: summary.activeDays, unit: '天阅读', caption: 'READING DAYS' };
    return { value: details.durationDisplay, unit: '阅读', caption: 'READING TIME' };
  }
  return vocab.mediaType === 'book'
    ? { value: movies.length, unit: '本书', caption: 'BOOKS READ' }
    : { value: movies.length, unit: '部电影', caption: 'FILMS WATCHED' };
}

function coverLine(review) {
  const { value, unit } = ticketStat(review);
  return [value, typeof value === 'number' ? ' ' + unit : unit];
}

function shareLine(review, state = {}) {
  if (!review) return '用电影和书，拼出你的 2026';
  if (state.poster === 'records') {
    const book = review.vocab.mediaType === 'book';
    return '我的 2026 ' + (book ? '书单' : '片单') + ' · ' + review.movies.length + (book ? ' 本书' : ' 部电影');
  }
  return '我的 2026 · ' + coverLine(review).join('');
}

// 每批只持有当前图片节点。保存位置而非原图，边缘补图也在同一批绘完。
function startMosaic(ctx, review, plan, theme, options, size) {
  const places = mosaicLayout(plan.cover.length);
  const dark = theme.deep;
  // 占位、分批贴图与描边共用同一套坐标，给下方票根留出空间。
  function positionDigit(index) {
    ctx.translate(46, 48);
    ctx.scale(988 / 1024, 988 / 1024);
    ctx.translate(index % 2 * 524, Math.floor(index / 2) * 574);
    digitPath(ctx, DIGITS[index]);
  }
  function drawScaled(draw) {
    ctx.save();
    ctx.scale(size.width / 1080, size.height / 1440);
    try { draw(); } finally { ctx.restore(); }
  }
  drawScaled(() => {
    fillPage(ctx, 1440, theme);
    drawTicketStub(ctx, review, theme, options);
    // 立即显示年份，图片就绪时逐格覆盖。成图保留细窄的暗色格缝。
    if (places.length) DIGITS.forEach((_, i) => {
      ctx.save();
      positionDigit(i);
      ctx.fillStyle = dark ? '#262634' : '#bcb7b1';
      ctx.fill();
      ctx.restore();
    });
  });
  return {
    batch(start, movies, covers) {
      const groups = DIGITS.map(() => []);
      movies.forEach((movie, i) => {
        for (const cell of places[start + i]) groups[cell.index].push({ cell, movie, order: start + i });
      });
      drawScaled(() => groups.forEach((items, index) => {
        if (!items.length) return;
        ctx.save();
        positionDigit(index);
        ctx.clip();
        for (const { cell, movie, order } of items) {
          const node = covers[movie.key];
          if (places.length <= 2 && node) {
            const single = places.length === 1;
            artwork(ctx, movie, node, single ? -(index % 2) * 524 : 0,
              -Math.floor(index / 2) * 574, single ? 1024 : 500, 1124, order, options.hideTitle);
          } else {
            artwork(ctx, movie, node, cell.x, cell.y, cell.w, cell.h, order, options.hideTitle);
          }
        }
        ctx.restore();
      }));
    },
    finish() {
      drawScaled(() => DIGITS.forEach((_, i) => {
        ctx.save();
        positionDigit(i);
        ctx.save();
        ctx.clip();
        if (!places.length) gradient(ctx, 0, 550, [[0, '#F4D299'], [.55, '#D78663'], [1, '#926582']]);
        ctx.fillStyle = dark ? 'rgba(255,240,212,.09)' : 'rgba(13,14,25,.08)';
        ctx.fillRect(0, 0, 500, 550);
        ctx.restore();
        ctx.strokeStyle = dark ? '#ffffff44' : '#00000044';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }));
    }
  };
}

function drawTicketStub(ctx, review, theme, options) {
  const { ink, accent, wm } = theme;
  const { value, unit, caption } = ticketStat(review);
  dashed(ctx, 46, 1183, 1034, 1183, 2, wm, 10, 10);

  // 根据实际字宽摆放单位，超长阅读时长也不挤到条码。
  const text = String(value);
  const size = typeof value === 'number' ? 134 : 84;
  ctx.font = cn(700, 46);
  const available = 670 - ctx.measureText(unit).width;
  const valueFont = typeof value === 'number' ? num : cn;
  ctx.font = valueFont(700, size);
  const scale = Math.min(1, available / Math.max(1, ctx.measureText(text).width));
  const font = valueFont(700, Math.floor(size * scale));
  label(ctx, text, 45, 1282, font, ink);
  const unitX = 45 + ctx.measureText(text).width + 18;
  label(ctx, unit, unitX, 1305, cn(700, 46), ink);
  label(ctx, caption.split('').join(' '), 54, 1375, num(700, 25), accent);

  barcodeFill(ctx, 744, 1238, 290, 85, '2026-' + caption + '-' + text, 2.5, ink);
  if (!options.hideWatermark) label(ctx, '标记吧 · 小程序制作', 1034, 1373, cn(400, 24), wm, 'right');
}

function mosaicSize(count) {
  const scale = count > 240 ? 1.5 : 1;
  return { width: 1242 * scale, height: 1660 * scale };
}

module.exports = { buildIssue, coverLine, shareLine, mosaicLayout, mosaicSize, startMosaic };
