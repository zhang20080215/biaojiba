// 版式 · 观影小票（范围）。2026-11 反复改过：纯色单墨色显闷，用户更喜欢分享页原来的粉蓝渐变（#FDECEC → #D2F1FE）。
// 现在是：渐变铺满整张海报，字直接落在渐变上（用户看过真机后定的：不要卡片）+ 一个点缀色（星星、部数），放映机光柱打在标题上。
// 放映机 + 光柱 + 标题 → 表头 → 逐行「序号 日期 片名 ┄┄ 星级」（数字等宽对齐）→ TOTAL → 条码。
// 内容在画布上垂直居中；12 部正好 3:4，更多变长图，最多列 110 行，超出写「… 另 N 部」（画布高度上限 6000）。
// 始终单栏：试过按部数分两栏、三栏保 3:4，用户否了 —— 小票就该是一长条。
// 不用封面。两个选项互相独立：env.palette 配色，
// env.inked 油墨字（粗宋 + kit.inkEdge 压毛边，参考用户给的铅印字样）：字先画在离屏层上，压完贴回来；离屏层不可用就直接画，只是没有毛边。
// 「云霞」配色：白底，左上一团蓝光、右下一团粉光（参考用户给的「流光卡片」）。
const kit = require('../kit.js');
const text = require('../text.js');
const tint = require('../tint.js');
const { vocabOf } = require('../model.js');
const { W, HEAD_H, BEAM_BOTTOM, PROJECTOR_MID, PALETTE, PALETTE_LIST, DEFAULT_PALETTE, resolvePalette, grain, fillPage, drawBeam, drawHeader, drawTitleBlock, lensOf } = require('./rangeTheme.js');

const MIN_H = 1440;
const HD_W = 1242;
const HD_FROM = 25;                             // ≥ 25 部时升级到 1242 高清宽输出
const X0 = 182, X1 = W - X0, INNER_W = X1 - X0;  // 内容左右边界
const PAD_BOTTOM = 12;
const CODE_GAP = 28;                            // TOTAL 下面的虚线到条码区的多留空白，结尾才收得住
const MARGIN = 104;                             // 内容上下最小留白
const MAX_ROWS = 110;
const COL_DATE = 56, COL_TITLE = 146;           // 日期、片名相对 X0 的位置
const titleColumn = model => model.mode === 'all' ? 212 : COL_TITLE;  // 全部记录的日期带年份
const STAR = 18, STAR_GAP = 4, STARS_W = 5 * STAR + 4 * STAR_GAP;
const ROW_MIN = 40, ROW_MIN_HD = 36, ROW_MAX = 50;
const MONTH_H = 38, MONTH_H_HD = 34;
const DASH_H = 30, TH_H = 30, TOTAL_H = 54, CODE_H = 142;

function supports(kind) { return kind === 'range'; }

function coverFilms() { return []; }   // 不用封面

function monthOf(f) {
  const md = String((f && f.md) || '');
  const m = md.split('.')[0];
  return /^\d{1,2}$/.test(m) ? Number(m) : 0;
}

function layout(model) {
  const rows = model.films.slice(0, MAX_ROWS);
  const more = model.films.length - rows.length;
  const isHd = rows.length >= HD_FROM;
  const scale = isHd ? HD_W / W : 1;
  const monthH = isHd ? MONTH_H_HD : MONTH_H;
  const rowMin = isHd ? ROW_MIN_HD : ROW_MIN;

  let monthBreaks = 0;
  const monthCounts = Object.create(null);
  if (model.mode === 'year' && rows.length >= 15) {
    let prevM = -1;
    const distinct = new Set();
    rows.forEach(f => {
      const m = monthOf(f);
      if (m > 0) {
        distinct.add(m);
        monthCounts[m] = (monthCounts[m] || 0) + 1;
        if (m !== prevM) { monthBreaks += 1; prevM = m; }
      }
    });
    if (distinct.size < 2) monthBreaks = 0;
  }
  const groupByMonth = monthBreaks > 0;

  const lines = rows.length + (more > 0 ? 1 : 0);
  const fixed = HEAD_H + DASH_H + TH_H + DASH_H + DASH_H + TOTAL_H + DASH_H + CODE_GAP + CODE_H + PAD_BOTTOM;
  const room = MIN_H - MARGIN - MARGIN - fixed - monthBreaks * monthH;
  const rowH = Math.max(rowMin, Math.min(model.annual ? 62 : ROW_MAX, Math.floor(room / Math.max(1, lines))));
  const contentH = fixed + lines * rowH + monthBreaks * monthH;
  const height = Math.max(MIN_H, MARGIN + contentH + MARGIN);
  return {
    rows, more, rowH, monthH, groupByMonth, monthCounts, contentH, height,
    scale, outW: isHd ? HD_W : W, outH: Math.round(height * scale)
  };
}

function measure(model) {
  const L = layout(model);
  return { width: L.outW, height: L.outH };
}

function dashAt(ctx, y, P) {
  kit.dashed(ctx, X0, y + DASH_H / 2, X1, y + DASH_H / 2, P.annual ? 1 : 1.5, P.faint, 4, 5);
  return y + DASH_H;
}

function drawTableHead(ctx, y, P, V, model) {
  const mid = y + TH_H / 2;
  ctx.fillStyle = P.ink;
  ctx.font = P.f(600 + P.fw, 21);
  text.drawSpaced(ctx, '#', X0, mid, 0, 'left');
  text.drawSpaced(ctx, '日期', X0 + COL_DATE, mid, 3, 'left');
  if (!model.hideTitle) text.drawSpaced(ctx, V.titleCol, X0 + titleColumn(model), mid, 3, 'left');
  if (!model.hideScore) text.drawSpaced(ctx, '评分', X1, mid, 3, 'right');
  return y + TH_H;
}

function drawRows(ctx, rule, L, y, P, fontsReady, V, model) {
  const titleX = X0 + titleColumn(model);
  const star = P.annual ? 16 : STAR;
  const starX = X1 - (P.annual ? 5 * star + 4 * STAR_GAP : STARS_W);
  const titleMax = (model.hideScore ? X1 : starX - 36) - titleX;
  let prevM = -1;
  L.rows.forEach((f, i) => {
    if (L.groupByMonth) {
      const m = monthOf(f);
      if (m > 0 && m !== prevM) {
        prevM = m;
        const mMid = y + L.monthH / 2 + 2;
        const mLabel = `${m < 10 ? '0' + m : m} 月`;
        const cLabel = `${L.monthCounts[m] || 0} ${V.unit}`;
        ctx.fillStyle = P.accent;
        ctx.font = P.f(700 + P.fw, 20);
        ctx.fillText(mLabel, X0, mMid);
        const lw = ctx.measureText(mLabel).width;
        ctx.fillStyle = P.soft;
        ctx.font = P.n(500 + P.fw, 18, fontsReady);
        ctx.textAlign = 'right';
        ctx.fillText(cLabel, X1, mMid);
        const rw = ctx.measureText(cLabel).width;
        ctx.textAlign = 'left';
        kit.dashed(rule, X0 + lw + 16, mMid, X1 - rw - 16, mMid, 1, P.faint, 2, 6);
        y += L.monthH;
      }
    }
    const mid = y + L.rowH / 2;
    ctx.fillStyle = P.soft;
    ctx.font = P.n(500 + P.fw, 20, fontsReady);
    text.drawTabular(ctx, i < 9 ? `0${i + 1}` : String(i + 1), X0, mid);
    text.drawTabular(ctx, model.mode === 'all' ? f.dateDot : f.md, X0 + COL_DATE, mid);
    ctx.fillStyle = P.ink;
    ctx.font = P.f(500 + P.fw, 26);
    let titleWidth = 0;
    if (!model.hideTitle) {
      if (P.annual) {
        titleWidth = P.drawCaption(ctx, f.title || V.untitled, titleX, mid, titleMax, L.rowH - 3, 25, 'left');
      } else {
        const title = text.ellipsis(f.title || V.untitled, titleMax, s => ctx.measureText(s).width);
        ctx.fillText(title, titleX, mid);
        titleWidth = ctx.measureText(title).width;
      }
    }
    const end = titleX + titleWidth + 14;
    const showStars = !model.hideScore && f.rating > 0;
    const stop = showStars ? starX - 14 : X1;
    if (end < stop) kit.dashed(rule, end, mid + 2, stop, mid + 2, P.annual ? 1 : 1.5, P.faint, 1.5, P.annual ? 9 : 6);
    if (showStars) kit.stars(ctx, starX, mid - star / 2, f.rating, star, STAR_GAP, P.star || P.accent, P.faint);
    y += L.rowH;
  });
  if (L.more > 0) {
    ctx.fillStyle = P.soft;
    ctx.font = P.f(400 + P.fw, 24);
    ctx.fillText(`… 另 ${L.more} ${V.unit}`, titleX, y + L.rowH / 2);
    y += L.rowH;
  }
  return y;
}

function drawTotal(ctx, model, y, P, fontsReady, V) {
  const mid = y + TOTAL_H / 2;
  ctx.fillStyle = P.ink;
  ctx.font = P.n(700 + P.fw, 30, fontsReady);
  text.drawSpaced(ctx, 'TOTAL', X0, mid, 3, 'left');
  ctx.font = P.f(500 + P.fw, 24);
  ctx.textAlign = 'right';
  ctx.fillText(V.unit, X1, mid + 2);
  ctx.fillStyle = P.accent;
  ctx.font = P.n(700 + P.fw, 34, fontsReady);
  ctx.fillText(String(model.stats.count), X1 - 34, mid);
  ctx.textAlign = 'left';
  return y + TOTAL_H;
}

function drawCode(ctx, model, y, P, fontsReady) {
  const cx = W / 2, barW = 520, barH = 62;
  ctx.fillStyle = P.soft;
  ctx.font = P.n(500 + P.fw, 20, fontsReady);
  text.drawSpaced(ctx, `#${model.ymDot}`, cx, y + 22, 3, 'center');
  kit.barcodeFill(ctx, cx - barW / 2, y + 42, barW, barH, model.ymDot, 2, P.ink);
}

function draw(ctx, model, covers, env) {
  const e = env || {};
  const fontsReady = !!e.fontsReady;
  const P = resolvePalette(e);
  const V = vocabOf(model.vocab);
  const L = layout(model);
  const H = L.height;

  if (L.scale !== 1) {
    ctx.save();
    ctx.scale(L.scale, L.scale);
  }

  // 1. 渐变底
  fillPage(ctx, H, P);
  grain(ctx, 0, 0, W, H, 'page', P.speckA, P.speckB);

  // 2. 内容
  const top = Math.round(MARGIN + Math.max(0, (H - MARGIN - MARGIN - L.contentH) / 2));

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  let y = top;
  // 光柱从放映机（电影）/ 台灯（读书）打到标题上；词表 cinema: false 的主题不画图形和光柱，标题在内容区居中
  if (V.cinema) drawBeam(ctx, lensOf(X0, y), top - 64, y + BEAM_BOTTOM, W, P, model.ymDot);
  // 要压油墨边的配色：字画在离屏层，压完贴回来
  const layer = e.inked ? tint.makeOffscreen(W, H) : null;
  const pen = layer ? layer.getContext('2d') : ctx;
  pen.textBaseline = 'middle';
  pen.textAlign = 'left';
  const title = model.customTitle || `${model.periodTitle}${model.mode === 'year' ? ' ' : ''}${V.receiptHead}`;
  const titleBox = V.cinema
    ? drawHeader(pen, X0, X1, y, title, model.spanText, P, fontsReady, '', V.icon)
    : drawTitleBlock(pen, X0, X1, y + PROJECTOR_MID, title, model.spanText, P, fontsReady);
  // 虚线太细，经不起油墨处理：直接画在底层 ctx，不进离屏层
  y = dashAt(ctx, y + HEAD_H, P);
  y = dashAt(ctx, drawTableHead(pen, y, P, V, model), P);
  y = dashAt(ctx, drawRows(pen, ctx, L, y, P, fontsReady, V, model), P);
  y = dashAt(ctx, drawTotal(pen, model, y, P, fontsReady, V), P) + CODE_GAP;
  drawCode(pen, model, y, P, fontsReady);
  // 署名：条码下面
  pen.textBaseline = 'alphabetic';
  if (!model.hideWatermark && P.annual) P.sign(pen, W / 2, y + 145, 1, e.inked ? P.soft : P.wm);
  else if (!model.hideWatermark) kit.watermark(pen, W / 2, y + 136, 1, e.inked ? P.soft : P.wm, P.accent, (w, size) => P.f(w + P.fw, size));
  if (layer) {
    // 大字晕得开，小字只能轻压，不然笔画糊成一团；浅字压在深底上显粗，阈值抬一点；抬过 0.25 细横线（片名「一一」）就断了
    const small = { radius: 1, strength: 0.16, threshold: P.deep ? 0.24 : 0.2 };
    const big = titleBox.size >= 48;
    const box = titleBox, boxEnd = box.y + box.h;
    kit.inkEdge(pen, box.x, box.y, box.w, box.h, model.ymDot, big ? { radius: 2, strength: 0.32, threshold: 0.22 } : small);
    const left = X0 - 40, wide = INNER_W + 80;
    kit.inkEdge(pen, left, top, box.x - left, boxEnd - top, model.ymDot + 'b', small);
    kit.inkEdge(pen, left, boxEnd, wide, Math.round(y - boxEnd), model.ymDot + 'c', small);
    // 条码、署名也压：条码的线之间只有 2 像素的缝，阈值要高，不然缝被糊死
    const codeY = Math.round(y);
    kit.inkEdge(pen, left, codeY, wide, 40, model.ymDot + 'd', small);
    kit.inkEdge(pen, left, codeY + 40, wide, 66, model.ymDot + 'e', { radius: 1, strength: 0.34, threshold: 0.44 });
    kit.inkEdge(pen, left, codeY + 106, wide, CODE_H - 106, model.ymDot + 'f', small);
    ctx.drawImage(layer, 0, 0);
  }
  if (L.scale !== 1) ctx.restore();
}

module.exports = { supports, coverFilms, measure, draw, layout, PALETTE, PALETTE_LIST, DEFAULT_PALETTE, MAX_ROWS };
