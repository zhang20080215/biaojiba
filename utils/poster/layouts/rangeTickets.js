// 版式 · 票夹（范围，月度默认）。2026-11 按小票定下来的方向重做：渐变底 + 放映机光柱打在标题上（公共部分在 rangeTheme.js），
// 去掉 MARKED、编号、观影日 / 平均分、最爱章和票根歪斜，字只留片名、日期、星级。
// 票根是实物，所以每张带投影和齿孔缺口；固定 3:4（小红书信息流的比例）：张数越多列越多、票越小，列数按「票能最大」算。
// 最多 60 张，放不下时挑星级高的，底部写「还有 N 张没夹进来」。env.palette 配色。油墨字只有小票有，票夹不支持。
const kit = require('../kit.js');
const text = require('../text.js');
const { topPicks, vocabOf } = require('../model.js');
const { W, HEAD_H, BEAM_BOTTOM, PROJECTOR_MID, resolvePalette, grain, fillPage, drawBeam, drawHeader, drawTitleBlock, lensOf } = require('./rangeTheme.js');

const H = 1440;
const HD_W = 1242;
const MAX_TICKETS = 120;
const LONG_FROM = 25;                            // ≤ 24 张严格 1080×1440（3:4）；≥ 25 张升级 1242 高清宽并纵向延展，收录最多 120 部作品
const SIDE = 72;                                // 票夹左右最小留白
const TOP = 72;                                 // 抬头上沿
const GRID_TOP = TOP + HEAD_H + 16;
const BOTTOM_PAD = 92;                          // 署名区域高度
const GRID_BOTTOM = H - BOTTOM_PAD;             // 3:4 模式署名上方
const MORE_H = 44;
const MAX_TICKET_W = 290;
const STARS_FROM = 84;                          // 票宽够这么多才画星星

function supports(kind) { return kind === 'range'; }

function picks(model) {
  const films = (model && Array.isArray(model.films)) ? model.films : [];
  return topPicks(films, MAX_TICKETS);
}

function coverFilms(model) { return picks(model); }

function layoutOf(model) {
  const films = (model && Array.isArray(model.films)) ? model.films : [];
  const opts = { annual: !!(model && model.annual), hideTitle: !!(model && model.hideTitle), hideScore: !!(model && model.hideScore) };
  const list = topPicks(films, MAX_TICKETS);
  const more = films.length - list.length;
  const n = list.length;
  if (n < LONG_FROM) {
    const areaH = GRID_BOTTOM - GRID_TOP - (more > 0 ? MORE_H : 0);
    const g = geometry(n, areaH, opts);
    return { list, more, g, height: H, areaH, scale: 1, outW: W, outH: H };
  }
  // 长票夹模式：升级 1242 高清宽度，按总数选择舒适列数（5 / 6 / 7 列），保证每张票清晰且 120 张总高 ≤ 6000
  const cols = n <= 45 ? 5 : n <= 96 ? 6 : 7;
  const areaW = W - 2 * SIDE;
  const rows = Math.ceil(n / cols);
  let w = MAX_TICKET_W;
  while (w > 40 && cols * w + (cols - 1) * gapOf(w, opts) > areaW) w--;
  const gap = gapOf(w, opts);
  const parts = ticketParts(w, opts);
  const rowGap = (opts.hideTitle || opts.hideScore) ? Math.max(12, Math.round(gap * 0.85)) : gap;
  const gridW = cols * w + (cols - 1) * gap;
  const gridH = rows * parts.h + (rows - 1) * rowGap;
  const empty = cols * rows - n;
  const g = { cols, rows, w, gap, rowGap, empty, parts, gridW, gridH };
  const height = Math.max(H, GRID_TOP + gridH + (more > 0 ? MORE_H + 16 : 0) + BOTTOM_PAD);
  const scale = HD_W / W;
  return { list, more, g, height, areaH: gridH, scale, outW: HD_W, outH: Math.round(height * scale) };
}

function measure(model) {
  const L = layoutOf(model);
  return { width: L.outW, height: L.outH };
}

/** 票根白底文字区尺寸：全宽统一为单行居中片名/日期 + 下方一行居中星星 */
function stubMetrics(w, opts) {
  const hideScore = !!(opts && opts.hideScore);
  const annual = opts && opts.annual;
  const fs = annual ? Math.max(13, Math.min(31, Math.round(w * .108))) : Math.max(12, Math.min(24, Math.round(w * 0.115)));
  const lh = Math.round(fs * 1.28);
  const starSize = annual ? Math.round(Math.min(23, w * .08)) : Math.max(10, Math.min(20, Math.round(w * 0.095)));
  const stars = !hideScore && w >= STARS_FROM;
  const pad = Math.round(fs * 0.55);
  const starGap = stars ? Math.round(fs * 0.45) : 0;
  const h = pad + lh + starGap + (stars ? starSize : 0) + pad;
  return { fs, lh, starSize, stars, pad, starGap, h };
}

/** 一张票各段的高度（都随票宽走） */
function ticketParts(w, opts) {
  const pad = Math.round(w * (opts && opts.annual ? .052 : .07));
  const coverW = w - 2 * pad, coverH = Math.round(coverW * 1.42);
  const below = Math.round(w * 0.03), perf = Math.max(14, Math.round(w * 0.1));
  const stub = stubMetrics(w, opts).h;
  return { w, pad, coverW, coverH, below, perf, stub, h: pad + coverH + below + perf + stub };
}

/** 这样排的整块高度（gap 随票宽走，票小了缝也窄） */
function gapOf(w, opts) { return Math.round(Math.max(14, w * (opts && opts.annual ? .16 : .14))); }

/** 试每种列数，取票最大的那种。票高随宽度不是连续的（够宽才写片名），所以从大往小一格格试 */
function geometry(count, areaH, opts) {
  const areaW = W - 2 * SIDE;
  const n = Math.max(1, count);
  let best = null;
  for (let cols = 1; cols <= Math.min(n, 10); cols++) {
    const rows = Math.ceil(n / cols);
    let w = opts && opts.annual && n <= 2 ? (n === 1 ? 520 : 436) : MAX_TICKET_W;
    const fits = v => cols * v + (cols - 1) * gapOf(v, opts) <= areaW && rows * ticketParts(v, opts).h + (rows - 1) * gapOf(v, opts) <= areaH;
    while (w > 40 && !fits(w)) w--;
    // 票差不多大时，选最后一行空位少的（排满最整齐），再一样就选更宽的
    const empty = cols * rows - n;
    const close = best && Math.abs(w - best.w) <= 4;
    if (!best || (w > best.w + 4) || (close && empty <= best.empty)) best = { cols, rows, w, gap: gapOf(w, opts), empty };
  }
  const parts = ticketParts(best.w, opts);
  const gridW = best.cols * best.w + (best.cols - 1) * best.gap;
  let rowGap = best.gap;
  if (best.rows > 1 && opts && (opts.hideTitle || opts.hideScore)) {
    const baseGridH = best.rows * parts.h + (best.rows - 1) * best.gap;
    const extra = areaH - baseGridH;
    if (extra > 0) {
      rowGap = best.gap + Math.min(Math.round(best.gap * 0.6), Math.floor(extra * 0.45 / (best.rows - 1)));
    }
  }
  const gridH = best.rows * parts.h + (best.rows - 1) * rowGap;
  return Object.assign(best, { rowGap, parts, gridW, gridH });
}

function drawPaper(ctx, x, y, t, P) {
  const r = Math.round(t.w * (P.annual ? .04 : .06));
  const notchY = y + t.pad + t.coverH + t.below + t.perf / 2;
  const nr = Math.max(6, Math.round(t.w * 0.058));
  const path = () => kit.ticketPath(ctx, x, y, t.w, t.h, r, notchY, nr);
  if (P.annual) {
    kit.withShadow(ctx, { color: `rgba(${P.shadow},0.16)`, blur: t.w * .085, y: t.w * .032 }, 1, () => {
      path();
      ctx.fillStyle = P.paper;
      ctx.fill();
    });
    kit.dashed(ctx, x + nr + 5, notchY, x + t.w - nr - 5, notchY, 1.3, P.paperFaint, 5, 5);
    return;
  }
  // 两层投影：大而散的托起来，小而实的压住边
  kit.withShadow(ctx, { color: `rgba(${P.shadow},0.26)`, blur: Math.max(14, t.w * 0.16), y: Math.max(6, t.w * 0.06) }, 1, () => { path(); ctx.fillStyle = P.paper; ctx.fill(); });
  kit.withShadow(ctx, { color: `rgba(${P.shadow},0.24)`, blur: 4, y: 1 }, 1, () => { path(); ctx.fillStyle = P.paper; ctx.fill(); });
  kit.dashed(ctx, x + nr + 6, notchY, x + t.w - nr - 6, notchY, 2, P.paperFaint, 5, 5);
}

function drawStub(ctx, f, x, y, t, P, fontsReady, V, model) {
  const top = y + t.h - t.stub;
  const cx = x + t.w / 2;
  const sm = stubMetrics(t.w, model);
  const showStars = !model.hideScore && f.rating > 0 && sm.stars;
  const sGap = Math.max(1, Math.round(sm.starSize * 0.16));
  const sW = 5 * sm.starSize + 4 * sGap;
  const maxW = t.w - 2 * Math.max(4, Math.round(t.pad * 0.6));
  ctx.fillStyle = model.hideTitle ? P.paperSoft : P.paperInk;
  if (P.annual) {
    const titleH = sm.h - (sm.stars ? sm.starSize + sm.pad + 2 : 0);
    if (model.hideTitle) {
      ctx.font = P.n(500, sm.fs);
      ctx.textAlign = 'center';
      ctx.fillText(f.md, cx, top + titleH / 2);
      ctx.textAlign = 'left';
    } else {
      P.drawCaption(ctx, f.title || V.untitled, cx, top + titleH / 2, maxW, titleH, sm.fs);
    }
    if (showStars) kit.stars(ctx, cx - sW / 2, top + titleH + 2, f.rating, sm.starSize, sGap, P.paperStar, P.paperFaint);
    return;
  }
  ctx.font = model.hideTitle ? P.n(500 + P.fw, sm.fs, fontsReady) : P.f(600 + P.fw, sm.fs);
  const label = text.ellipsis(model.hideTitle ? f.md : (f.title || V.untitled), maxW, s => ctx.measureText(s).width);
  const titleY = showStars ? top + sm.pad + sm.lh / 2 : top + t.stub / 2;
  ctx.textAlign = 'center';
  ctx.fillText(label, cx, titleY);
  ctx.textAlign = 'left';
  if (showStars) {
    const starTop = top + sm.pad + sm.lh + sm.starGap;
    kit.stars(ctx, cx - sW / 2, starTop, f.rating, sm.starSize, sGap, P.paperAccent, P.paperFaint);
  }
}

function draw(ctx, model, covers, env) {
  const e = env || {};
  const fontsReady = !!e.fontsReady;
  const P = e.recordTheme || resolvePalette({ palette: e.palette });
  const V = vocabOf(model.vocab);
  const { list, more, g, height: pageH, areaH, scale } = layoutOf(model);

  if (scale !== 1) {
    ctx.save();
    ctx.scale(scale, scale);
  }

  // 1. 渐变底
  fillPage(ctx, pageH, P);
  grain(ctx, 0, 0, W, pageH, 'page', P.speckA, P.speckB);

  // 2. 排票：抬头的左缘跟票对齐；票很少时（票夹比抬头窄太多）票居中，抬头用固定边距
  const left = Math.round((W - g.gridW) / 2);
  const x0 = left <= 200 ? left : 96, x1 = W - x0;
  // 票少时别悬在正中：离标题近一点，空白留给下面
  const gridY = list.length < LONG_FROM ? Math.round(GRID_TOP + (areaH - g.gridH) * 0.3) : GRID_TOP;

  // 光柱从放映机（电影）/ 台灯（读书）打到标题上；词表 cinema: false 的主题不画图形和光柱，标题在内容区居中
  if (V.cinema) drawBeam(ctx, lensOf(x0, TOP), Math.max(10, TOP - 64), TOP + BEAM_BOTTOM, W, P, model.ymDot);

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  const count = String(model.stats.count);
  const period = model.mode === 'all' ? '我' : `${model.periodTitle}${model.mode === 'month' ? '' : ' 年'}`;
  const title = model.customTitle || V.ticketsTitle(period, count);
  const accent = model.customTitle ? '' : count;
  if (V.cinema) drawHeader(ctx, x0, x1, TOP, title, model.spanText, P, fontsReady, accent, V.icon);
  else drawTitleBlock(ctx, x0, x1, TOP + PROJECTOR_MID, title, model.spanText, P, fontsReady, accent);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  // 3. 票根
  const t = g.parts;
  list.forEach((f, i) => {
    const row = Math.floor(i / g.cols);
    // 最后一行不满时居中
    const shift = row === g.rows - 1 ? g.empty * (t.w + g.gap) / 2 : 0;
    const x = Math.round(left + shift + (i % g.cols) * (t.w + g.gap));
    const y = gridY + row * (t.h + g.rowGap);
    drawPaper(ctx, x, y, t, P);
    kit.drawCover(ctx, (covers || {})[f.key] || null, x + t.pad, y + t.pad, t.coverW, t.coverH,
      { r: Math.round(t.w * 0.025), shadow: false, hairline: false, title: model.hideTitle ? '' : f.title });
    drawStub(ctx, f, x, y, t, P, fontsReady, V, model);
  });

  if (more > 0) {
    ctx.fillStyle = P.soft;
    ctx.font = P.f(500 + P.fw, 24);
    text.drawSpaced(ctx, `还有 ${more} ${V.ticketUnit}没夹进来`, W / 2, pageH - BOTTOM_PAD - MORE_H / 2 + 4, 2, 'center');
  }

  // 4. 署名
  ctx.textBaseline = 'alphabetic';
  if (!model.hideWatermark && P.annual) P.sign(ctx, W / 2, pageH - 44);
  else if (!model.hideWatermark) kit.watermark(ctx, W / 2, pageH - 44, 1, P.wm, P.accent, (w, size) => P.f(w + P.fw, size));
  if (scale !== 1) ctx.restore();
}

module.exports = { supports, coverFilms, measure, draw, geometry, ticketParts, MAX_TICKETS };
