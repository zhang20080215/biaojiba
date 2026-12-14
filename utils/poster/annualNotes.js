// 清透手札：3:4 固定画布，每页最多三部，短评与片名共用文字列。
const { DESIGN_W: W, DESIGN_H: H, cn } = require('./tokens.js');
const { line, stars } = require('./kit.js');
const { PAD, stage, header, footer, artwork, text, titleLines, awardLines, drawAwards, reviewQuotes, excerptLines } = require('./annualArt.js');

const PAGE_SIZE = 3;
const SIZE = { width: W, height: H };
const IMAGE_W = 406;
const IMAGE_H = 242;
const X = PAD + IMAGE_W + 56;
const TEXT_W = W - PAD - X;
const ROW_H = 354;
const DEFAULT_FOCUS = 42;

function caption(ctx, movie, cy, colors) {
  const year = movie.posterYear;
  ctx.font = cn(400, 23);
  const yearWidth = year ? ctx.measureText(year).width + 16 : 0;
  const award = awardLines(ctx, movie, TEXT_W, [21, 20]);
  const name = movie.hideTitle ? { lines: [] } : titleLines(ctx, movie.title, TEXT_W - yearWidth);
  const awardH = award.rows.length ? award.rows.length * 31 + 14 : 0;
  const nameH = movie.hideTitle && year ? 36 : name.lines.length * 48;
  const quote = movie.noteReview || movie.noteDescription || '';
  const bodyFont = cn(400, 25);
  const ratingH = movie.noteRating ? 38 : 0;
  const bodyWidth = TEXT_W - (movie.noteReview ? 32 : 0);
  ctx.font = bodyFont;
  // 上下至少留 24px。短评能放下时保留作者的分行，否则按可用空间摘录。
  const available = ROW_H - 48 - awardH - nameH - ratingH - 16;
  const leading = Math.min(43, Math.floor(available / 2));
  const limit = Math.min(3, Math.floor(available / leading));
  const lines = excerptLines(ctx, quote, bodyWidth - 8, limit);
  const bodyH = lines.length ? 16 + lines.length * leading : 0;
  let y = cy - (awardH + nameH + ratingH + bodyH) / 2;
  if (awardH) {
    drawAwards(ctx, award, X, y + 16, 31, colors);
    y += awardH;
  }
  if (movie.hideTitle && year) text(ctx, year, X, y + 18, cn(400, 23), colors.muted);
  name.lines.forEach((s, i) => {
    const baseline = y + 24 + i * 48;
    text(ctx, s, X, baseline, cn(400, name.size), colors.ink, 'left', TEXT_W - yearWidth);
    if (year && i === name.lines.length - 1) {
      const end = X + Math.min(ctx.measureText(s).width, TEXT_W - yearWidth);
      text(ctx, year, end + 16, baseline + 4, cn(400, 23), colors.muted);
    }
  });
  y += nameH;
  if (movie.noteRating) {
    const span = stars(ctx, X, y + 10, movie.noteRating, 20, 5, colors.gold, colors.rule);
    text(ctx, String(movie.noteRating), X + span + 14, y + 21, cn(400, 21), colors.muted);
    y += ratingH;
  }
  y += 16 + leading / 2;
  if (movie.noteReview) reviewQuotes(ctx, lines, X, y, bodyWidth, bodyFont, leading, colors, 26);
  lines.forEach((s, i) => text(ctx, s, X, y + i * leading, bodyFont, colors.body, 'left', bodyWidth));
}

function draw(ctx, title, movies, covers, focus = {}, style) {
  ctx.save();
  const lead = movies.find(movie => covers[movie._id]);
  const colors = stage(ctx, H, style, lead && covers[lead._id]);
  header(ctx, title, colors);
  const top = 226 + (PAGE_SIZE - movies.length) * ROW_H / 2;
  movies.forEach((movie, i) => {
    const y = top + i * ROW_H;
    const cy = y + ROW_H / 2;
    if (i) line(ctx, PAD, y, W - PAD, y, 1, colors.rule);
    const pos = focus[movie.posterIndex];
    artwork(ctx, covers[movie._id], movie.posterIndex, PAD, cy - IMAGE_H / 2, IMAGE_W, IMAGE_H, colors,
      (pos == null ? DEFAULT_FOCUS : pos) / 100);
    caption(ctx, movie, cy, colors);
  });
  footer(ctx, H, colors);
  ctx.restore();
}

module.exports = { PAGE_SIZE, SIZE, DEFAULT_FOCUS, draw };
