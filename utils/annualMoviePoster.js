const { annualAwards, annualEntries } = require('./annualView.js');
const { DESIGN_W: WIDTH, DESIGN_H: HEIGHT, cn } = require('./poster/tokens.js');
const { line } = require('./poster/kit.js');
const { wrapLines } = require('./poster/text.js');
const { THEMES, PAD, stage, header, footer,
  artwork, text, titleLines, awardLayout, awardLines, drawAwards, reviewQuotes } = require('./poster/annualArt.js');
const { drawCard, prepareCardTint } = require('./poster/annualTicket.js');
const notes = require('./poster/annualNotes.js');

const PAGE_SIZE = 4;
const COVER_PAGE_SIZE = 20;
const ROW_PAD = 32;
const BODY_LEADING = 47;
const FOOTER_HEIGHT = 132;
const INNER = WIDTH - 2 * PAD;

function noteForPoster(text) {
  const paragraphs = String(text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  return paragraphs.join(paragraphs.length > 8 ? ' ' : '\n');
}

function metadata(movie) {
  const rating = movie.noteRating ? `我的评分 ${movie.noteRating} 星` : '';
  return [movie.posterYear, rating].filter(Boolean).join(' · ');
}

// 长评按正文实际行数排版。分页预估和画布测量必须使用同一套间距。
function compose(measure, title, description, movies) {
  function block(value, x, size, leading, color, weight = 400, gap = 12, limit = Infinity, right = 0) {
    const font = cn(weight, size);
    const lines = String(value || '').split('\n').flatMap(paragraph =>
      wrapLines(paragraph, WIDTH - PAD - x - 12 - right, limit, s => measure(s, font, size)));
    return { x, font, leading, color, gap, right, lines, height: leading * lines.length };
  }
  const intro = block(String(description || '').replace(/\s+/g, ' '), PAD, 26, 45, 'body', 300);
  const headerHeight = 195 + intro.height;
  let y = headerHeight;
  const rows = movies.map(movie => {
    const x = PAD + 126 + 40;
    const award = awardLayout(movie, WIDTH - PAD - x, [21, 20], measure, 7);
    const blocks = [
      { award, x, leading: 32, height: award.rows.length * 32 },
      block(movie.hideTitle ? '' : String(movie.title || '').replace(/\s+/g, ' '), x, 35, 48, 'ink', 400, 12, 3),
      block(metadata(movie), x, 23, 36, 'muted'),
    ].filter(part => part.height);
    const textHeight = blocks.reduce((h, part) => h + part.height + 12, -12);
    const headHeight = Math.max(180, textHeight);
    const body = [];
    const both = movie.showLabels || (movie.noteReview && movie.noteDescription);
    for (const [key, label] of [['noteReview', '评语'], ['noteDescription', '描述']]) {
      if (!movie[key]) continue;
      const heading = both && block(label, x, 21, 37, 'muted', 400, 20);
      if (heading) body.push(heading);
      const part = block(movie[key], x, 26, BODY_LEADING, 'body', 400, 12, Infinity, key === 'noteReview' ? 32 : 0);
      body.push({ ...part, key, overhead: part.gap + (heading ? heading.height + heading.gap : 0) });
    }
    const height = ROW_PAD * 2 + headHeight + body.reduce((h, part) => h + part.height + part.gap, 0);
    const row = { movie, y, blocks, body, headHeight, textHeight, height };
    y += height;
    return row;
  });
  return { width: WIDTH, height: y + FOOTER_HEIGHT, title, intro, rows, headerHeight };
}

// 续页重复片名和奖项。先算最少页数，再均分行数，避免尾页仅剩一两行。
function splitReview(row, capacity) {
  const sections = row.body.filter(part => part.key);
  const showLabels = sections.length > 1;
  const overhead = sections[0].overhead;
  const maxLines = Math.max(1, Math.floor((capacity - overhead) / BODY_LEADING));
  const extraLines = Math.ceil(overhead / BODY_LEADING);
  const total = sections.reduce((sum, section) => sum + section.lines.length, 0);
  const pages = sections.reduce((sum, section) => sum + Math.ceil(section.lines.length / maxLines), 0);
  const shared = Math.ceil((total + (sections.length - 1) * extraLines) / maxLines);
  const limit = shared <= pages ? Math.ceil((total + (sections.length - 1) * extraLines) / shared) : maxLines;
  const parts = [];
  let remaining = 0;
  for (const { key, lines } of sections) {
    if (remaining) remaining -= extraLines;
    for (let start = 0; start < lines.length;) {
      if (remaining <= 0) {
        parts.push({ ...row.movie, showLabels, noteReview: '', noteDescription: '' });
        remaining = limit;
      }
      const end = Math.min(start + remaining, lines.length);
      parts[parts.length - 1][key] = lines.slice(start, end).join('\n');
      remaining -= end - start;
      start = end;
    }
  }
  return parts;
}

// 同一部电影共用原图。仅在封面按奖项展开，其他版式保留原始片单。
function coverEntries(movies) {
  const films = new Map();
  for (const movie of movies) {
    const key = movie.doubanId ? 'douban:' + movie.doubanId : movie._id || movie;
    const labels = annualAwards(movie);
    if (!films.has(key)) {
      films.set(key, { ...movie, awardNames: movie.awardPositions ? labels : [...new Set(labels)] });
    } else {
      const film = films.get(key);
      film.awardNames = [...new Set([...film.awardNames, ...labels])];
      if (!film.cover) film.cover = movie.cover;
    }
  }
  return annualEntries(Array.from(films.values()));
}

function paginate(title, description, movies, mode = 'review', visibility = {}) {
  const input = mode === 'cover' ? coverEntries(movies) : movies;
  const entries = input.map((movie, index) => ({
    ...movie,
    posterIndex: index,
    hideTitle: visibility.title === false,
    posterYear: (String(movie.year || '').match(/^\d{4}/) || [''])[0],
    noteRating: visibility.rating === false ? 0 : movie.noteRating,
    noteReview: visibility.review === false ? '' : noteForPoster(movie.noteReview),
    // 选片描述仅在长评中独立成段，短版不能用它回填已隐藏的评语。
    noteDescription: (visibility.review === false && mode !== 'review') ||
      (movie.noteReview && movie.noteReview === movie.noteDescription) ? '' : noteForPoster(movie.noteDescription),
  }));
  if (mode === 'card') return entries.length ? entries.map(movie => [movie]) : [[]];
  if (mode === 'cover' || mode === 'notes') {
    const size = mode === 'notes' ? notes.PAGE_SIZE : COVER_PAGE_SIZE;
    const pages = [];
    for (let i = 0; i < entries.length; i += size) pages.push(entries.slice(i, i + size));
    return pages.length ? pages : [[]];
  }
  // 大于全角字宽的预估给真机字体留余量，分页不依赖封面下载或 Canvas 初始化。
  const measure = (text, _font, size) => Array.from(text).length * size * 1.1;
  const { headerHeight, rows } = compose(measure, title, description, entries);
  const pages = [[]];
  const fixedHeight = headerHeight + FOOTER_HEIGHT;
  let pageHeight = fixedHeight;
  let page = pages[0];
  for (const row of rows) {
    if (page.length === PAGE_SIZE || (pageHeight + row.height > HEIGHT && page.length)) {
      page = [];
      pages.push(page);
      pageHeight = fixedHeight;
    }
    if (fixedHeight + row.height <= HEIGHT) {
      page.push(row.movie);
      pageHeight += row.height;
      continue;
    }

    const parts = splitReview(row, HEIGHT - fixedHeight - ROW_PAD * 2 - row.headHeight);
    parts.forEach((entry, i) => {
      if (i) {
        page = [];
        pages.push(page);
      }
      page.push(entry);
    });
    pageHeight = HEIGHT;
  }
  return pages;
}

function layout(ctx, title, description, movies) {
  ctx.save();
  const model = compose((s, font) => {
    ctx.font = font;
    return ctx.measureText(s).width;
  }, title, description, movies);
  ctx.restore();
  // 短页把余白均匀分配到条目之间，保持每页 3:4。
  const extra = Math.max(0, HEIGHT - model.height) / Math.max(model.rows.length, 1);
  model.rows.forEach((row, i) => {
    row.y += extra * i;
    row.padding = ROW_PAD + extra / 2;
  });
  model.height = HEIGHT;
  return model;
}

function draw(ctx, model, covers, style) {
  ctx.save();
  const { height, rows, intro } = model;
  const colors = stage(ctx, height, style, rows.length && covers[rows[0].movie._id]);
  header(ctx, model.title, colors);
  function paint(block, y) {
    const { lines, x, font, color, leading } = block;
    if (block.award) {
      drawAwards(ctx, block.award, x, y + leading / 2, leading, colors);
      return y + block.height;
    }
    const review = block.key === 'noteReview';
    const width = WIDTH - PAD - x - block.right;
    if (review) reviewQuotes(ctx, lines, x, y + leading / 2, width, font, leading, colors, 30);
    lines.forEach((s, i) => text(ctx, s, x, y + (i + 0.5) * leading, font, colors[color], 'left', width));
    return y + block.height;
  }
  paint(intro, 166);
  rows.forEach(({ movie, y, blocks, body, headHeight, textHeight, padding }) => {
    line(ctx, PAD, y, WIDTH - PAD, y, 1, colors.rule);
    artwork(ctx, covers[movie._id], movie.posterIndex, PAD, y + padding, 126, 180, colors);
    let top = y + padding + (headHeight - textHeight) / 2;
    blocks.forEach(part => { top = paint(part, top) + 12; });
    top = y + padding + headHeight;
    body.forEach(part => {
      top += part.gap;
      top = paint(part, top);
    });
  });
  footer(ctx, height, colors);
  ctx.restore();
}

// 封面保留整页总览。少量影片用左图右文，多片网格给每行相同列宽。
function coverLayout(count, options = {}) {
  const slots = [];
  const list = count <= 4;
  const rows = list ? count : count <= 8 ? 2 : count <= 15 ? 3 : 4;
  const cols = list ? 1 : Math.ceil(count / rows);
  const gap = cols === 5 ? 22 : 36;
  const w = (INNER + gap) / cols - gap;
  const dense = !list && rows === 4;
  const start = dense ? 202 : 222;
  const rh = ((dense ? 1322 : 1302) - start) / Math.max(1, rows);
  for (let i = 0; i < count; i++) {
    slots.push({ x: PAD + (i % cols) * (w + gap), y: start + Math.floor(i / cols) * rh, w, h: rh - 24 });
  }
  return { width: WIDTH, height: HEIGHT, slots, list, showFilmTitle: options.showFilmTitle !== false };
}

function filmInfo(ctx, movie, x, cy, width, showFilmTitle, colors) {
  const award = awardLines(ctx, movie, width, [23, 21]);
  const name = showFilmTitle ? titleLines(ctx, movie.title, width) : { lines: [] };
  const meta = metadata(movie);
  const awardH = award.rows.length ? award.rows.length * 35 + 14 : 0;
  const height = awardH + name.lines.length * 48 + (meta ? 50 : 0);
  const center = x + width / 2;
  let y = cy - height / 2;
  drawAwards(ctx, award, center, y + 17, 35, colors, true);
  y += awardH;
  for (const s of name.lines) {
    text(ctx, s, center, y + 24, cn(400, name.size), colors.ink, 'center', width);
    y += 48;
  }
  if (meta) text(ctx, meta, center, y + 33, cn(400, 23), colors.muted, 'center', width);
}

// 同一页的封面和文字保持齐线；多列排版为评分单独预留一行。
function galleryItem(ctx, movie, image, index, slot, separateRatings, multiAward, showFilmTitle, colors) {
  const { x, y, w, h } = slot;
  const compact = h < 300 || w < 180;
  const size = compact ? 20 : w < 215 ? 24 : 28;
  const labelY = showFilmTitle ? (compact ? 67 : 83) : (compact ? 22 : 29);
  const labelStep = compact ? 25 : 30;
  const ratingY = labelY + (multiAward ? labelStep : 0) + (separateRatings ? labelStep : 0);
  const caption = ratingY + 12;
  const ih = Math.min(w * 1.44, h - caption);
  const iw = Math.min(w, ih * (multiAward ? 1.1 : 0.96));
  const top = y + (h - ih - caption) / 2;
  const center = x + w / 2;
  const left = center - iw / 2;
  artwork(ctx, image, index, left, top, iw, ih, colors);
  const bottom = top + ih;
  if (showFilmTitle) {
    const name = titleLines(ctx, movie.title, iw, [size, size - 3, size - 5]);
    const font = cn(400, name.size);
    const nameY = bottom + (compact ? 31 : 38);
    name.lines.forEach((s, i) => text(ctx, s, center, nameY + (i - (name.lines.length - 1) / 2) * name.size * 1.1,
      font, colors.ink, 'center', iw));
  }
  const sub = cn(400, compact ? 17 : 20);
  const award = awardLines(ctx, movie, w, compact ? [17, 16] : [20, 18]);
  drawAwards(ctx, award, center, bottom + labelY, labelStep, colors, true);
  if (!award.rows.length && movie.posterYear) text(ctx, movie.posterYear, center, bottom + labelY, sub, colors.muted, 'center');
  if (movie.noteRating) text(ctx, movie.noteRating + '星', center, bottom + ratingY, sub, colors.muted, 'center');
}

function drawCoverPoster(ctx, model, title, movies, covers, style) {
  ctx.save();
  const lead = movies.find(movie => covers[movie._id]);
  const colors = stage(ctx, HEIGHT, style, lead && covers[lead._id]);
  header(ctx, title, colors);
  const multiAward = movies.some(movie => annualAwards(movie).length > 1);
  const separateRatings = movies.some(movie => movie.noteRating);
  movies.forEach((movie, i) => {
    const slot = model.slots[i];
    const index = movie.posterIndex == null ? i : movie.posterIndex;
    const image = covers[movie._id];
    if (!model.list) return galleryItem(ctx, movie, image, index, slot, separateRatings, multiAward, model.showFilmTitle, colors);
    const cy = slot.y + slot.h / 2;
    const h = Math.min(578, slot.h - 36);
    const w = Math.round(h * 0.7);
    if (i) line(ctx, PAD, slot.y - 12, WIDTH - PAD, slot.y - 12, 1, colors.rule);
    artwork(ctx, image, index, PAD, cy - h / 2, w, h, colors);
    filmInfo(ctx, movie, PAD + w + 56, cy, INNER - w - 56, model.showFilmTitle, colors);
  });
  footer(ctx, HEIGHT, colors);
  ctx.restore();
}

module.exports = { PAGE_SIZE, COVER_PAGE_SIZE, MAX_PAGE_HEIGHT: HEIGHT, THEMES, paginate, layout, coverLayout, draw, drawCoverPoster, drawCard, prepareCardTint, notes };
