// 年度单片奖卡沿用每日选片揭晓时的票根、虚化衬底和斜印章。
const { annualHeading } = require('../annualView.js');
const { DESIGN_W: W, DESIGN_H: H, cn } = require('./tokens.js');
const kit = require('./kit.js');
const { wrapLines } = require('./text.js');
const { prepareTint, drawTintRect } = require('./tint.js');
const { stage, footer, text, artwork, titleLines, awardLines, drawAwards, excerptLines, reviewQuotes } = require('./annualArt.js');
const { DEFAULT_FOCUS } = require('./annualNotes.js');

const MID = W / 2;
const TICKET_W = 900;
const LEFT = (W - TICKET_W) / 2;
const INNER = TICKET_W - 112;
const RADIUS = 42;
const NOTCH = 30;
const BODY_TOP = NOTCH * 2 + 30;
const BODY_BOTTOM = 62;
const REVIEW_W = INNER - 72;
const REVIEW_FONT = cn(400, 30);
const REVIEW_LH = 48;
const AWARD_LH = 46;

async function prepareCardTint(node) {
  // 只复用本地图片，旧影单的远程封面不为虚化再发一次请求。
  if (!node || !/^(?:wxfile:\/\/|https?:\/\/(?:tmp|usr)\/|\/)/.test(node.src)) return null;
  try { return await prepareTint(node); } catch (_) { return null; }
}

function stamp(ctx, title, top) {
  const { name, year } = annualHeading(title);
  // 印章留在封面左侧的空隙内，长影单名换行，避免压住原图。
  const w = 166;
  const font = cn(600, 23);
  ctx.font = font;
  const lines = wrapLines(name, w - 24, 5, s => ctx.measureText(s).width);
  const h = 34 + lines.length * 30 + (year ? 38 : 0);
  const cx = LEFT + 28 + w / 2;
  const cy = top + 36 + h / 2;
  kit.rotated(ctx, cx, cy, -6, () => {
    ctx.translate(-cx, -cy);
    kit.withShadow(ctx, { color: 'rgba(20,12,8,0.14)', blur: 16, y: 6 }, 1, () => {
      kit.fillRoundRect(ctx, cx - w / 2, cy - h / 2, w, h, 15, 'rgba(255,254,250,0.96)');
    });
    lines.forEach((s, i) => text(ctx, s, cx, cy - h / 2 + 32 + 30 * i, font, '#93415E', 'center', w - 24));
    if (year) text(ctx, year, cx, cy + h / 2 - 36, cn(700, 34), '#30292B', 'center');
  });
}

function ticket(ctx, node, movie, title, colors, tint, focus, top, height, hero) {
  const perforation = top + hero + NOTCH;
  const hasTint = tint && (tint.blurred || tint.avg);
  if (hasTint) {
    ctx.save();
    ctx.globalAlpha = colors.dark ? 0.18 : 0.12;
    drawTintRect(ctx, tint, 0, 0, W, H);
    ctx.restore();
  }
  kit.withShadow(ctx, { color: colors.dark ? 'rgba(0,0,0,0.42)' : 'rgba(30,35,45,0.21)', blur: 64, y: 28 }, 1, () => {
    kit.ticketPath(ctx, LEFT, top, TICKET_W, height, RADIUS, perforation, NOTCH);
    ctx.fillStyle = colors.paper;
    ctx.fill();
  });
  ctx.save();
  kit.topRoundRectPath(ctx, LEFT, top, TICKET_W, hero, RADIUS);
  ctx.clip();
  if (hasTint) drawTintRect(ctx, tint, LEFT, top, TICKET_W, hero);
  else {
    ctx.fillStyle = colors.swatch;
    ctx.fillRect(LEFT, top, TICKET_W, hero);
  }
  const shade = ctx.createLinearGradient(0, top, 0, top + hero);
  shade.addColorStop(0, 'rgba(0,0,0,0.04)');
  shade.addColorStop(1, 'rgba(0,0,0,0.22)');
  ctx.fillStyle = shade;
  ctx.fillRect(LEFT, top, TICKET_W, hero);
  ctx.restore();

  const h = Math.round(hero * 0.8);
  const w = Math.round(h * 236 / 336);
  const y = top + Math.round(hero * 0.11);
  if (node) {
    kit.drawCover(ctx, node, MID - w / 2, y, w, h, {
      focusY: (focus == null ? DEFAULT_FOCUS : focus) / 100,
      r: 22, hairline: false, shadow: { color: 'rgba(0,0,0,0.36)', blur: 54, y: 24 }
    });
  } else artwork(ctx, null, movie.posterIndex, MID - w / 2, y, w, h, colors);
  stamp(ctx, title, top);
  kit.dashed(ctx, LEFT + 52, perforation, W - LEFT - 52, perforation, 3, colors.rule, 12, 10);
}

function metadata(ctx, movie, y, colors) {
  const year = movie.posterYear;
  const rating = movie.noteRating ? String(movie.noteRating) : '';
  const font = cn(400, 28);
  ctx.font = font;
  const yearWidth = year ? ctx.measureText(year).width : 0;
  const gap = year && rating ? 36 : 0;
  const scoreWidth = rating ? 5 * 32 + 4 * 6 + 14 + ctx.measureText(rating).width : 0;
  const x = MID - (yearWidth + gap + scoreWidth) / 2;
  if (year) text(ctx, year, x, y, font, colors.muted);
  if (rating) {
    const sx = x + yearWidth + gap;
    const span = kit.stars(ctx, sx, y - 16, movie.noteRating, 32, 6, colors.gold, colors.rule);
    text(ctx, rating, sx + span + 14, y, font, colors.muted);
  }
}

function drawCard(ctx, title, movie, covers, style, focus, tint) {
  const node = covers[movie._id];
  ctx.save();
  const colors = stage(ctx, H, style, node);
  const awards = awardLines(ctx, movie, INNER, [32, 28, 24]);
  const name = movie.hideTitle ? { lines: [], size: 0 } : titleLines(ctx, movie.title, INNER, [58, 50, 42]);
  const titleLH = Math.round(name.size * 1.26);
  ctx.font = REVIEW_FONT;
  const lines = excerptLines(ctx, movie.noteReview || movie.noteDescription || '', REVIEW_W - 8, 4);
  const hasMeta = movie.posterYear || movie.noteRating;
  const awardHeight = awards.rows.length ? awards.rows.length * AWARD_LH + 16 : 0;
  const body = awardHeight + name.lines.length * titleLH + (hasMeta ? 58 : 0)
    + (lines.length ? 26 + lines.length * REVIEW_LH : 0);
  // 先留出齿孔、票面文字与上下边距，内容多时让封面等比缩小。
  const bodyHeight = BODY_TOP + body + BODY_BOTTOM;
  const hero = Math.min(860, 1220 - bodyHeight);
  const height = hero + bodyHeight;
  const top = Math.round((H - 76 - height) / 2);
  ticket(ctx, node, movie, title, colors, tint, focus, top, height, hero);
  let y = top + hero + BODY_TOP;
  if (awards.rows.length) {
    drawAwards(ctx, awards, MID, y + AWARD_LH / 2, AWARD_LH, colors, true);
    y += awardHeight;
  }
  for (const s of name.lines) {
    text(ctx, s, MID, y + titleLH / 2, cn(600, name.size), colors.ink, 'center', INNER);
    y += titleLH;
  }
  if (hasMeta) {
    metadata(ctx, movie, y + 34, colors);
    y += 58;
  }
  if (lines.length) {
    y += 26 + REVIEW_LH / 2;
    reviewQuotes(ctx, lines, MID, y, REVIEW_W, REVIEW_FONT, REVIEW_LH, colors, 37, true);
    lines.forEach((s, i) => text(ctx, s, MID, y + i * REVIEW_LH, REVIEW_FONT, colors.body, 'center', REVIEW_W));
  }
  footer(ctx, H, colors);
  ctx.restore();
}

module.exports = { drawCard, prepareCardTint };
