const { cn, serif, mono } = require('./tokens');
const { drawCover, rotated, line, withShadow } = require('./kit');
const { wrapLines } = require('./text');
const { heading, rankedMovies, uniqueArt, WALL_SIZE } = require('./reportHighlights');

const W = 1080;

function monthsOf(movies) {
  const months = Array.from({ length: 12 }, () => []);
  for (const m of movies) {
    const month = Number(String(m.date || '').slice(5, 7));
    if (Number.isInteger(month) && month >= 1 && month <= 12) months[month - 1].push(m);
  }
  return months;
}

function tastePicks(review) {
  const { details: d } = review;
  const genres = d.genres.rows.slice(0, 3);
  const ranked = rankedMovies(review);
  const matched = [];
  for (const { label } of genres) {
    const movie = ranked.find(m => Array.isArray(m.genres) && m.genres.includes(label) && !matched.includes(m));
    if (movie) matched.push(movie);
  }
  return uniqueArt([...matched, ...ranked], 3);
}

function fontFor(style, size) {
  return style === 'festival' ? cn(800, size) : serif(600, size);
}

function fitted(ctx, p, text, x, y, size, width, color, align = 'left') {
  const font = fontFor(p.style, size);
  ctx.font = font;
  const ratio = Math.min(1, width / Math.max(1, ctx.measureText(String(text)).width));
  p.label(ctx, text, x, y, fontFor(p.style, size * ratio), color, align);
}

function dot(ctx, x, y, radius, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, 2 * Math.PI);
  ctx.fill();
}

// 只用微信读书提供的月度时长，不从书籍标记日期推断读书天数。
function monthlyBars(ctx, p, top, height) {
  const { summary } = p.review;
  const values = summary.monthlyMovieBars || [];
  const peak = Math.max(1, ...values.map(v => v.count));
  const { t, label } = p;
  values.forEach(({ month, count }, i) => {
    const x = 100 + i * 80;
    const h = count / peak * height;
    const color = count === peak ? t.accent : t.ink2;
    ctx.fillStyle = count ? color : t.line;
    ctx.fillRect(x - 22, top + height - h, 44, Math.max(3, h));
    if (count) label(ctx, count, x, top + height - h - 26, cn(600, 26), color, 'center');
    label(ctx, month + '月', x, top + height + 38, cn(500, 24), t.ink2, 'center');
  });
}

function drawRhythm(ctx, p) {
  const { t, review, style, label } = p;
  const { summary: s, details: d, movies, vocab: v } = review;
  const book = v.mediaType === 'book';
  const festival = style === 'festival';
  const journal = style === 'journal';
  heading(ctx, p, book ? '阅读日历' : '观影日历');
  const y = journal ? 348 : 286;
  const days = String(s.activeDays || 0);
  const font = style === 'festival' ? cn(800, 146) : serif(500, 142);
  label(ctx, days, 63, y, font, t.accent);
  const endX = 83 + ctx.measureText(days).width;
  label(ctx, '天', endX, y + 21, cn(500, 44), t.ink);
  const unit = d.isWeread ? ' 小时' : ' ' + v.unit;
  const peak = s.busiestMonthCount;
  const activeMonths = s.monthlyMovieBars.filter(b => b.count);
  const singlePeak = peak && activeMonths.length > 1 && activeMonths.filter(b => b.count === peak).length === 1;
  const headline = d.isWeread ? '共读了 ' + d.durationDisplay
    : (book ? '读过 ' : '看过 ') + movies.length + (book ? ' 本书' : ' 部电影');
  const secondary = singlePeak ? s.busiestMonth + ' 月最多，共 ' + peak + unit
    : d.isWeread ? (peak ? '每月阅读时长（小时）' : d.dominantBand)
    : d.maxStreak > 1 ? '最长连续 ' + d.maxStreak + ' 天' : activeMonths.length + ' 个月有记录';
  label(ctx, headline, 1014, y - 23, cn(600, 39), t.ink, 'right', 548);
  label(ctx, secondary, 1014, y + 37, cn(400, 31), t.ink2, 'right', 548);
  if (d.isWeread) {
    if (peak) return monthlyBars(ctx, p, 551, 654);
    return readingSummary(ctx, p, 790);
  }

  const top = journal ? 476 : 421;
  const rowHeight = (1308 - top) / 3;
  monthsOf(movies).forEach((list, i) => {
    const x = 61 + (i % 4) * 244;
    const y = top + Math.floor(i / 4) * rowHeight;
    const days = new Date(s.year, i + 1, 0).getDate();
    const offset = (new Date(s.year, i, 1).getDay() + 6) % 7;
    const counts = Array(days + 1).fill(0);
    for (const m of list) counts[Number(m.date.slice(8, 10))]++;
    const best = singlePeak && list.length === peak;
    if (festival && best) {
      ctx.fillStyle = t.ink;
      ctx.fillRect(x - 9, y - 21, 232, 51);
    }
    const text = festival && best ? t.base : t.ink;
    label(ctx, (i + 1) + '月', x + 4, y + 6, cn(600, 34), text);
    if (list.length) label(ctx, list.length + v.unit, x + 199, y + 6, cn(500, 26), text, 'right');
    if (journal && best) {
      ctx.strokeStyle = t.accent;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(x, y + 34);
      ctx.quadraticCurveTo(x + 49, y + 23, x + 77, y + 32);
      ctx.stroke();
    }
    for (let day = 1; day <= days; day++) {
      const pos = offset + day - 1;
      const cx = x + 14 + (pos % 7) * 31;
      const cy = y + 62 + Math.floor(pos / 7) * 31;
      const active = counts[day] > 0;
      const radius = active ? 12 : 7;
      if (festival) {
        ctx.fillStyle = active ? t.accent : t.line;
        ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
      } else {
        dot(ctx, cx, cy, radius, active ? t.accent : t.line);
      }
      if (counts[day] > 1) dot(ctx, cx, cy, 4, journal ? '#FFFFFF' : t.base);
    }
  });
  const multi = s.activeDays < movies.length;
  if (multi) {
    dot(ctx, 425, 1321, 10, t.accent);
    dot(ctx, 425, 1321, 4, journal ? '#FFFFFF' : t.base);
    label(ctx, '同一天记录多' + v.unit, 449, 1321, cn(400, 26), t.ink2);
  }
}

function readingSummary(ctx, p, y) {
  const { review, t, label } = p;
  fitted(ctx, p, review.persona.title, 540, y, 80, 925, t.ink, 'center');
  const note = review.persona.desc || review.details.editorialQuote || '';
  ctx.font = cn(400, 36);
  wrapLines(note, 810, 3, s => ctx.measureText(s).width).forEach((s, i) =>
    label(ctx, s, 540, y + 116 + 62 * i, cn(400, 36), t.ink2, 'center'));
}

function print(ctx, p, movie, x, y, w, angle, i) {
  const h = w * 1.42;
  rotated(ctx, x, y, angle, () => {
    const edge = Math.max(4, w * 0.028);
    withShadow(ctx, { color: 'rgba(20,34,61,.22)', blur: w * .10, y: w * .04 }, 1, () => {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(-w / 2 - edge, -h / 2 - edge, w + 2 * edge, h + 2 * edge);
    });
    p.artwork(ctx, movie, p.covers[movie.key], -w / 2, -h / 2, w, h, i);
  });
}

function drawTaste(ctx, p, list) {
  const { review, t, label, style, artwork, covers } = p;
  const { persona, details: d, vocab } = review;
  const book = vocab.mediaType === 'book';
  const journal = style === 'journal';
  const festival = style === 'festival';
  heading(ctx, p, '我的年度偏爱');
  if (!list.length) return readingSummary(ctx, p, 653);
  if (journal) {
    list.forEach((m, i) => {
      const k = i - (list.length - 1) / 2;
      print(ctx, p, m, 540 + k * 303, 525 + Math.abs(k) * 20, 276, 7 * k, i);
    });
  } else {
    const w = Math.min(425, (festival ? 1180 : 964) / list.length);
    const h = festival ? 447 : 510;
    rotated(ctx, 540, 478, festival ? -5 : 0, () => {
      list.forEach((m, i) => {
        const x = (i - list.length / 2) * w + 5;
        const node = covers[m.key];
        if (node) drawCover(ctx, node, x, -h / 2, w - 10, h, { r: 0, shadow: false, hairline: false, focusY: .58 });
        else artwork(ctx, m, null, x, -h / 2, w - 10, h, i);
      });
    });
  }

  const center = journal ? 540 : 65;
  const align = journal ? 'center' : 'left';
  const y = journal ? 858 : 835;
  fitted(ctx, p, persona.title, center, y, 98, 955, t.ink, align);
  const genres = d.genres.rows.slice(0, 3);
  const other = d.regions.rows.slice(0, 3);
  if (!genres.length && !other.length) {
    const note = p.hideScore ? d.yearRangeText || '' : d.editorialQuote || persona.desc || '';
    ctx.font = cn(400, 37);
    wrapLines(note, 935, 4, s => ctx.measureText(s).width).forEach((s, i) =>
      label(ctx, s, center, 1010 + i * 65, cn(400, 37), t.ink2, align));
    return;
  }
  const rows = genres.length ? genres : other;
  const max = Math.max(1, ...rows.map(r => r.count));
  rows.forEach(({ label: name, count }, i) => {
    const cy = 984 + i * 92;
    label(ctx, name, 67, cy, cn(500, 36), t.ink, 'left', 233);
    ctx.fillStyle = t.line;
    ctx.fillRect(320, cy - 8, 533, 16);
    ctx.fillStyle = t.accent;
    ctx.fillRect(320, cy - 8, 533 * count / max, 16);
    label(ctx, count + ' ' + vocab.unit, 1012, cy, cn(600, 33), t.ink, 'right');
  });
  const regions = other.map(row => row.label).join('  ·  ');
  const source = d.isWeread ? '常读作者' : book ? '出版来源' : '常看地区';
  const foot = genres.length && regions ? source + '     ' + regions : d.yearRangeText || '';
  if (foot) label(ctx, foot, center, 1276, cn(400, 34), t.ink2, align, 950);
}

// 在固定画幅内枚举行列数，优先保留画面，再把末排空位分摊给各排。
function mosaicLayout(n, width, height, maxCols = 16) {
  let best = null;
  for (let cols = 1; cols <= Math.min(n, maxCols); cols++) {
    const rows = Math.ceil(n / cols);
    const w = Math.min(width / cols, height / rows / 1.22);
    const h = Math.min(height / rows, w * 1.52);
    const score = w * h * (1 - 0.55 * Math.abs(h / w - 1.41));
    if (!best || score > best.score) best = { w, h, rows, cols, score };
  }
  return best;
}

function mosaic(ctx, p, list, x, y, width, height, long = false) {
  const { artwork, covers, style, t } = p;
  const n = list.length;
  if (!n) return;
  const layout = long ? { rows: Math.ceil(n / 16), cols: 16, w: width / 16, h: height / Math.ceil(n / 16) }
    : mosaicLayout(n, width, height);
  const { rows, cols, w, h } = layout;
  const gap = Math.max(2, Math.min(14, w * (style === 'journal' ? .065 : .039)));
  const triptych = n === 3 && rows === 2;
  const frameW = triptych ? width : cols * w;
  const frameH = triptych ? Math.min(height, width * .95) : rows * h;
  const top = y + (height - frameH) / 2;
  const start = x + (width - frameW) / 2;
  if (style === 'journal') {
    withShadow(ctx, { color: 'rgba(28,53,87,.2)', blur: 30, y: 12 }, 1, () => {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(start - 9, top - 9, frameW + 18, frameH + 18);
    });
  }
  if (style === 'festival') {
    ctx.fillStyle = t.ink;
    ctx.fillRect(start - 5, top - 5, frameW + 10, frameH + 10);
  }
  if (triptych) {
    list.forEach((m, i) => {
      const left = i ? frameW * 2 / 3 : 0;
      const tileH = i ? frameH / 2 : frameH;
      artwork(ctx, m, covers[m.key], start + left + gap / 2, top + (i === 2 ? tileH : 0) + gap / 2,
        frameW * (i ? 1 : 2) / 3 - gap, tileH - gap, i);
    });
    return;
  }
  let i = 0;
  for (let row = 0; row < rows; row++) {
    const inRow = Math.ceil((n - i) / (rows - row));
    const step = frameW / inRow;
    for (let col = 0; col < inRow; col++, i++) {
      const m = list[i];
      artwork(ctx, m, covers[m.key], start + col * step + gap / 2, top + row * h + gap / 2, step - gap, h - gap, i);
    }
  }
}

function drawWall(ctx, p, list, page) {
  const { review, t, label, style } = p;
  const journal = style === 'journal';
  const title = review.vocab.mediaType === 'book' ? '年度书架' : '年度银幕';
  heading(ctx, p, title);
  const top = journal ? 283 : 206;
  const total = review.movies.length;
  const from = page * WALL_SIZE + 1;
  const text = total > WALL_SIZE ? from + ' – ' + (from + list.length - 1) + '   /   ' + total + ' ' + review.vocab.unit
    : '这一年，' + (review.vocab.mediaType === 'book' ? '读过 ' : '看过 ') + total + (review.vocab.mediaType === 'book' ? ' 本书' : ' 部电影');
  if (!list.length) return readingSummary(ctx, p, 690);
  const pad = journal ? 68 : 41;
  mosaic(ctx, p, list, pad, top, W - pad * 2, 1229 - top);
  label(ctx, text, 540, 1300, fontFor(style, 40), t.ink, 'center');
}

function drawOverview(ctx, p, layout) {
  const { t, review, label, style } = p;
  const { summary: s, persona, details: d, vocab: v } = review;
  const book = v.mediaType === 'book';
  const journal = style === 'journal';
  const total = review.movies.length;
  const headingText = book ? '年度阅读报告' : '年度观影报告';
  heading(ctx, p, headingText);
  if (!total) {
    readingSummary(ctx, p, 418);
    if (s.busiestMonthCount) monthlyBars(ctx, p, 810, 380);
    else label(ctx, d.durationDisplay, 540, 1010, fontFor(style, 84), t.accent, 'center');
    return;
  }
  const left = 67, right = 1013;
  const y = journal ? 334 : 254;
  fitted(ctx, p, persona.title, left, y, 72, 914, t.ink);
  const info = [
    [total, book ? '本书' : '部电影'],
    [s.activeDays, '天' + v.verb],
    p.hideScore && !d.isWeread ? [d.maxStreak || 0, '天连记'] : [d.fiveStars, d.isWeread ? '本读完' : v.unit + '五星']
  ];
  info.forEach(([count, unit], i) => {
    const x = left + i * 323;
    fitted(ctx, p, count, x, y + 122, 85, 190, t.accent);
    const end = x + ctx.measureText(String(count)).width;
    label(ctx, unit, end + 14, y + 135, cn(500, 30), t.ink2);
  });
  const byline = [d.genres.rows[0] && d.genres.rows[0].label, d.regions.rows[0] && d.regions.rows[0].label,
    d.isWeread ? d.durationDisplay : d.yearRangeText].filter(Boolean).join('    /    ');
  line(ctx, left, y + 200, right, y + 200, 2, t.line);
  if (byline) label(ctx, byline, left, y + 251, cn(500, 34), t.ink2, 'left', 912);
  const selected = layout.wallMovies;
  const top = byline ? y + 315 : y + 247;
  const truncated = selected.length < total;
  const bottom = layout.logicalH - (truncated || p.showQr ? 152 : 119);
  mosaic(ctx, p, selected, 59, top, 962, bottom - top, layout.outH > 1660);
  if (truncated) {
    const note = '前 ' + selected.length + ' ' + v.unit + '  /  共 ' + total + ' ' + v.unit;
    label(ctx, note, 540, bottom + 48, cn(500, 26), t.ink2, 'center');
  }
}

module.exports = { tastePicks, drawRhythm, drawTaste, drawWall, drawOverview };
