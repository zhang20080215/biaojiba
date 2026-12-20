const { cn, serif, mono } = require('./tokens');
const { drawCover, rotated, stars, withShadow } = require('./kit');
const wheat = require('./wheat');
const { cinemaShade, festivalColors, journalBackground, gradient, glow, samplePoster, inkYear } = require('./reportCover');

const WALL_SIZE = 100;
const FAVORITES_LIMIT = 20;

// 主海报与精选页引用同一批原始记录，图片补全后可以直接复用。
function rankedMovies(review) {
  const score = review.details.isWeread ? 'readTimeSec' : 'rating';
  return review.movies.slice().sort((a, b) => (b[score] || 0) - (a[score] || 0));
}

function uniqueArt(movies, limit = Infinity) {
  const seen = new Set();
  const result = [];
  for (const movie of movies) {
    const id = movie.poster || movie.key;
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(movie);
    if (result.length === limit) break;
  }
  return result;
}

function favoritePages(review) {
  const ranked = rankedMovies(review);
  const liked = review.details.isWeread ? [] : ranked.filter(m => m.rating >= 4);
  // 没有高分作品时仍保留一页年度印象，避免重复生成整份全景墙。
  const items = liked.length ? uniqueArt(liked) : uniqueArt(ranked, FAVORITES_LIMIT);
  const count = Math.ceil(items.length / FAVORITES_LIMIT);
  const pages = [];
  let start = 0;
  for (let page = 0; page < count; page++) {
    const size = Math.ceil((items.length - start) / (count - page));
    pages.push(items.slice(start, start + size));
    start += size;
  }
  return pages;
}

// 每行差至多一部，避免 7、10、13、17 部时，末行只剩一部。
function favoriteRows(n) {
  if (!n) return [];
  const cols = n <= 3 ? n : n === 4 ? 2 : n <= 9 ? 3 : n <= 16 ? 4 : 5;
  const rows = Math.ceil(n / cols);
  return Array.from({ length: rows }, (_, i) => Math.floor(n / rows) + (i < n % rows ? 1 : 0));
}

function minutes(seconds) {
  return Math.max(1, Math.round(seconds / 60)) + ' 分钟';
}

function privateAwards(review) {
  const { movies, details: d } = review;
  const book = review.vocab.mediaType === 'book';
  const picks = [];
  const seen = new Set();
  function add(movie, title, reason) {
    if (!movie || picks.length >= 4 || seen.has(movie.poster || movie.key)) return;
    seen.add(movie.poster || movie.key);
    picks.push({ movie, title, reason });
  }
  if (d.isWeread) {
    const ranked = rankedMovies(review);
    if (ranked[0] && ranked[0].readTimeSec) add(ranked[0], '最长陪伴', '共读了 ' + minutes(ranked[0].readTimeSec));
    const finished = ranked.find(m => m.finishReading && !seen.has(m.poster || m.key));
    if (finished) add(finished, '读到尾页', finished.author || '今年读完的书');
    const reading = ranked.find(m => !m.finishReading && m.readTimeSec && !seen.has(m.poster || m.key));
    if (reading) add(reading, '在读时光', '已读 ' + minutes(reading.readTimeSec));
    if (!picks.length) add(movies[0], '年度书架', movies[0] && movies[0].author);
    return picks;
  }

  // 保留报告的选片规则，只取能由该作品本身证明的理由。日统计不当作单片奖。
  const byKey = new Map(movies.map(m => [m.key, m]));
  const moments = new Map((d.moments || []).map(item => [item.id, byKey.get(item.movieKey)]));
  const vintage = moments.get('vintage');
  if (vintage) add(vintage, book ? '最复古的一本' : '最复古的一帧', vintage.year + (book ? ' 年出版' : ' 年上映'));
  const gem = moments.get('gem');
  if (gem && gem.ratingCount > 0 && gem.ratingCount <= 10000) {
    add(gem, '小众发现', '豆瓣 ' + gem.ratingCount + ' 人评分');
  }
  for (const [id, name] of [['contrarian-love', '独家偏爱'], ['contrarian-cool', '口味分歧'], ['resonance', '口碑共鸣']]) {
    const movie = moments.get(id);
    if (!movie || !movie.rating || (id === 'resonance' && movie.rating < 4)) continue;
    add(movie, name, '我给 ' + movie.rating + ' 星  ·  豆瓣 ' + Number(movie.doubanRating).toFixed(1));
  }
  const first = movies[0], last = movies[movies.length - 1];
  if (first) add(first, book ? '开年首读' : '开年首映', first.date + '  标记');
  if (last) add(last, '年度压轴', last.date + '  标记');
  const best = movies.find(m => m.rating === 5 && !seen.has(m.poster || m.key));
  if (best) add(best, '五星之选', best.date + '  标记');
  return picks;
}

// 三种版式共用封面取色与纸张参数。日历和全景无需额外加载封面来取色。
function innerTheme(ctx, t, style, node) {
  if (style === 'journal') {
    const { ink, accent } = journalBackground(ctx, t);
    return { ...t, ink, accent, ink2: t.dark ? t.ink2 : '#445875', line: t.dark ? t.line : '#B2C8D8' };
  }
  if (style === 'festival') {
    const [base, ink] = festivalColors(t);
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, 1080, 1440);
    return { ...t, base, ink, accent: ink, ink2: '#FFFFFF', line: 'rgba(255,255,255,.25)', dark: true };
  }
  const sample = samplePoster(ctx, node) || {};
  const shade = cinemaShade(t, sample.color);
  const base = shade(0.13);
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, 1080, 1440);
  glow(ctx, 1050, 1420, 1150, shade(0.76, 0.94));
  glow(ctx, -40, 0, 960, shade(0.49, 0.7));
  return {
    ...t, base, shade, focusY: sample.focusY, dark: true, ink: '#FFFFFF', ink2: 'rgba(255,255,255,.84)',
    accent: '#FFE0AA', line: 'rgba(255,255,255,.22)', lineStrong: 'rgba(255,255,255,.55)'
  };
}

function heading(ctx, p, title) {
  const { style, label, t, year } = p;
  if (style === 'festival') {
    label(ctx, title, 58, 110, cn(800, 86), t.ink);
    label(ctx, year, 1022, 110, cn(800, 74), t.ink, 'right');
  } else if (style === 'journal') {
    ctx.save();
    ctx.translate(540, 94);
    ctx.scale(0.54, 0.54);
    ctx.translate(-535, -182);
    inkYear(ctx, year, t.accent);
    ctx.restore();
    label(ctx, Array.from(title).join(' '), 540, 204, serif(500, 59), t.ink, 'center');
  } else {
    label(ctx, title, 72, 119, serif(600, 78), t.ink);
    label(ctx, year, 1008, 119, serif(500, 50), t.accent, 'right');
  }
}

function rating(ctx, p, movie, x, y, width, size, color) {
  const { label, review } = p;
  if (p.hideScore && !review.details.isWeread) return;
  if (!review.details.isWeread && movie.rating) {
    stars(ctx, x - size * 3, y - size / 2, movie.rating, size, size / 4, color, 'rgba(150,160,180,.4)');
  } else {
    const meta = movie.readTimeSec ? minutes(movie.readTimeSec) : movie.author || movie.date || movie.year || '';
    label(ctx, meta, x, y, cn(400, size + 5), color, 'center', width);
  }
}

function framed(ctx, p, movie, i, x, y, w, angle, h = w * 1.42) {
  rotated(ctx, x, y, angle, () => {
    withShadow(ctx, { color: 'rgba(26,56,90,.2)', blur: 28, y: 13 }, 1, () => {
      ctx.fillStyle = '#fff';
      ctx.fillRect(-w / 2 - 10, -h / 2 - 10, w + 20, h + 20);
    });
    p.artwork(ctx, movie, p.covers[movie.key], -w / 2, -h / 2, w, h, i);
  });
}

function spotlight(ctx, p, hero, title) {
  const { t, covers, artwork, label } = p;
  const node = covers[hero.key];
  const end = 1110;
  if (node) {
    drawCover(ctx, node, 0, 0, 1080, end, { shadow: false, hairline: false, r: 0, focusY: t.focusY });
    gradient(ctx, 0, 330, [[0, 'rgba(0,0,0,.92)'], [.4, 'rgba(0,0,0,.55)'], [1, 'rgba(0,0,0,0)']]);
    gradient(ctx, end - 438, end, [[0, t.shade(.13, 0)], [1, t.base]]);
    ctx.fillStyle = t.base;
    ctx.fillRect(0, end, 1080, 1440 - end);
    glow(ctx, 1050, 1420, 1150, t.shade(.76, .94));
  } else {
    const w = 466;
    artwork(ctx, hero, null, (1080 - w) / 2, 201, w, w * 1.42, 0);
  }
  heading(ctx, p, title);
  if (!p.hideTitle) label(ctx, hero.title, 540, end - 112, serif(600, 74), '#FFFFFF', 'center', 970);
  rating(ctx, p, hero, 540, end - 25, 820, 32, t.accent);
}

function grid(n, cols, top, bottom, callback) {
  const rows = Math.ceil(n / cols);
  const cellW = 972 / cols, cellH = (bottom - top) / rows;
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / cols);
    const rowCount = Math.min(cols, n - row * cols);
    const x = 540 + (i % cols - (rowCount - 1) / 2) * cellW;
    callback(i, x, top + (row + 0.5) * cellH, cellW, cellH);
  }
}

function drawFavorites(ctx, p, list) {
  const { label, style, t, covers, review } = p;
  const title = review.details.isWeread ? '年度伴读' : list.some(m => m.rating >= 4) ? '年度挚爱' : '年度印象';
  if (!list.length) return readingNote(ctx, p, title);
  if (style === 'cinema' && list.length === 1) return spotlight(ctx, p, list[0], title);
  heading(ctx, p, title);

  const festival = style === 'festival';
  const journal = style === 'journal';
  const rows = favoriteRows(list.length);
  const top = journal ? 270 : 192;
  const cellH = (1320 - top) / rows.length;
  const maxCellW = 976 / rows[0];
  const size = [0, 38, 32, 28, 24][rows.length];
  const star = Math.round(size * 0.64);
  const showDetail = !p.hideScore || review.details.isWeread;
  const caption = size * ((p.hideTitle ? 0 : 1.35) + (showDetail ? 1.3 : 0));
  const inset = journal ? Math.round(size * 1.64) : 18;
  const maxH = cellH - caption - inset;
  const w = Math.min(maxCellW - inset, maxH / (rows.length >= 3 ? 1.24 : 1.42), 560);
  const h = Math.round(Math.min(maxH, w * 1.42));
  const cellW = Math.min(maxCellW, w + size * 2.45);
  let index = 0;
  rows.forEach((rowCount, row) => {
    const y = top + (row + 0.5) * cellH - (h + caption) / 2;
    for (let col = 0; col < rowCount; col++) {
      const x = 540 + (col - (rowCount - 1) / 2) * cellW;
      const m = list[index];
      if (festival) {
        ctx.fillStyle = t.ink;
        ctx.fillRect(x - w / 2, y, w, h + caption);
      }
      if (journal) {
        const angle = [-4, 2, -2, 2, -3, 4][index % 6] * (rows.length >= 3 ? 0.45 : 1);
        framed(ctx, p, m, index, x, y + h / 2, w, angle, h);
      } else {
        p.artwork(ctx, m, covers[m.key], x - w / 2, y, w, h, index);
      }
      const textWidth = festival ? w - 12 : cellW - 16;
      const textY = y + h + (journal ? 18 : 0);
      const font = length => festival ? cn(700, length) : serif(600, length);
      ctx.font = font(size);
      const titleSize = size * Math.max(0.82, Math.min(1, textWidth / ctx.measureText(m.title).width));
      if (!p.hideTitle) label(ctx, m.title, x, textY + size * 0.87, font(titleSize), festival ? t.base : t.ink, 'center', textWidth);
      rating(ctx, p, m, x, textY + size * (p.hideTitle ? .78 : 1.98), textWidth, star, festival ? t.base : t.accent);
      index++;
    }
  });
}

function awardName(ctx, label, name, x, y, size, color) {
  const font = cn(600, size);
  ctx.font = font;
  const space = ctx.measureText(name).width / 2 + size;
  wheat(ctx, x - space, y, size, 1, color);
  wheat(ctx, x + space, y, size, -1, color);
  label(ctx, name, x, y, font, color, 'center');
}

function drawAwards(ctx, p) {
  const { label, style, t, covers, review } = p;
  const list = privateAwards(review);
  const title = review.vocab.mediaType === 'book' ? '私人阅读奖' : '私人电影奖';
  if (!list.length) return readingNote(ctx, p, title);
  heading(ctx, p, title);
  const journal = style === 'journal';
  const cinema = style === 'cinema';
  const cols = journal && list.length !== 1 ? 2 : 1;
  grid(list.length, cols, journal ? 270 : 203, 1318, (i, x, y, cw, ch) => {
    const { movie: m, title, reason: original } = list[i];
    const name = p.hideScore && title === '五星之选' ? '年度之选' : title;
    const reason = p.hideScore && /星|评分/.test(original) ? (m.date || m.author || '') : original;
    const node = covers[m.key];
    const h = Math.min(ch - 18, 630);
    if (journal || list.length === 1) {
      const w = Math.min(cw - 90, (ch - 250) / 1.42, 465);
      framed(ctx, p, m, i, x, y - 85, w, i % 2 ? 3 : -3);
      const baseline = y + w * .71 - 20;
      awardName(ctx, label, name, x, baseline, 34, t.accent);
      if (!p.hideTitle) label(ctx, m.title, x, baseline + 58, serif(600, 40), t.ink, 'center', cw - 28);
      label(ctx, reason || '', x, baseline + (p.hideTitle ? 58 : 110), cn(400, 27), t.ink2, 'center', cw - 28);
      return;
    }
    const center = cinema ? 732 : 644;
    if (cinema) {
      const start = y - h / 2;
      ctx.fillStyle = t.base;
      ctx.fillRect(58, start, 964, h);
      if (node) {
        drawCover(ctx, node, 58, start, 510, h, { r: 0, shadow: false, hairline: false, focusY: i === 0 && t.focusY < 0.3 ? 0.28 : 0.56 });
        const fade = ctx.createLinearGradient(294, 0, 566, 0);
        fade.addColorStop(0, t.shade(.13, 0));
        fade.addColorStop(1, t.base);
        ctx.fillStyle = fade;
        ctx.fillRect(294, start, 274, h);
      } else {
        const w = Math.min(287, h * .70);
        p.artwork(ctx, m, null, 257 - w / 2, start, w, h, i);
      }
    } else {
      const paper = i % 2 ? '#FFFFFF' : t.ink;
      ctx.fillStyle = paper;
      ctx.fillRect(58, y - h / 2, 964, h);
      const w = Math.min(245, (h - 20) * .70);
      p.artwork(ctx, m, node, 172 - w / 2, y - h / 2 + 10, w, h - 20, i);
      ctx.fillStyle = t.base;
      for (let j = 0; j <= 12; j++) ctx.fillRect(938, y - h / 2 + h * j / 13, 3, h / 27);
      rotated(ctx, 982, y, 90, () => label(ctx, p.year, 0, 0, mono(700, 40), t.base, 'center'));
    }
    awardName(ctx, label, name, center, y - (p.hideTitle ? 36 : 70), 35, cinema ? t.accent : t.base);
    if (!p.hideTitle) label(ctx, m.title, center, y + 3, cinema ? serif(600, 51) : cn(800, 53), cinema ? t.ink : t.base, 'center', cinema ? 520 : 547);
    label(ctx, reason || '', center, y + (p.hideTitle ? 36 : 74), cn(400, 30), cinema ? t.ink2 : t.base, 'center', 515);
  });
}

function readingNote(ctx, p, title) {
  heading(ctx, p, title);
  const { review, label, t } = p;
  const info = review.details;
  label(ctx, review.persona.title, 540, 642, serif(600, 86), t.ink, 'center', 940);
  const note = [info.dominantBand, info.durationDisplay].filter(Boolean).join(' · ');
  label(ctx, note, 540, 784, cn(400, 48), t.accent, 'center', 940);
}

function wallMovies(review, page = 0) {
  return review.movies.slice(page * WALL_SIZE, (page + 1) * WALL_SIZE);
}

module.exports = {
  WALL_SIZE, rankedMovies, uniqueArt, favoritePages, favoriteRows, privateAwards, wallMovies,
  innerTheme, heading, drawFavorites, drawAwards
};
