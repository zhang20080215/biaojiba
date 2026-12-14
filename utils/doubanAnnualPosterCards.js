const { drawCover, fillRoundRect, line } = require('./poster/kit');
const { cn, serif, mono } = require('./poster/tokens');

const OVERVIEW_CARDS = [
  { id: 'overview', name: '总览', short: '总览' },
  { id: 'monthly', name: '月度清单', short: '月度清单' },
  { id: 'cover', name: '01 封面', short: '封面', pageNo: '01 / 04' },
  { id: 'rhythm', name: '02 节律', short: '节律', pageNo: '02 / 04' },
  { id: 'awards', name: '03 榜单', short: '榜单', pageNo: '03 / 04' },
  { id: 'taste', name: '04 版图', short: '版图', pageNo: '04 / 04' }
];

const SPLIT_CARD_IDS = ['cover', 'rhythm', 'awards', 'taste'];
const FIXED_XHS_CARD_IDS = ['monthly', ...SPLIT_CARD_IDS];
const MONTH_EN = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const MONTHLY_MAX_PER_CELL = 10;

function isSplitCard(cardId) {
  return FIXED_XHS_CARD_IDS.includes(cardId);
}

function groupMoviesByMonth(movies) {
  const buckets = Array.from({ length: 12 }, () => []);
  for (const m of (movies || [])) {
    const mm = Number(String((m && m.date) || '').slice(5, 7));
    if (mm >= 1 && mm <= 12) buckets[mm - 1].push(m);
  }
  return buckets;
}

function getCardMovies(review, cardId) {
  const movies = (review && review.movies) || [];
  const details = (review && review.details) || {};
  if (cardId === 'monthly') {
    const buckets = groupMoviesByMonth(movies);
    const out = [];
    for (const list of buckets) {
      for (const m of list.slice(0, MONTHLY_MAX_PER_CELL)) out.push(m);
    }
    return out;
  }
  if (cardId === 'cover') {
    const hero = (details.hero && details.hero.length ? details.hero : details.gallery) || [];
    return hero.length ? hero.slice(0, 3) : movies.slice(0, 3);
  }
  if (cardId === 'rhythm') return [];
  if (cardId === 'awards') {
    const byKey = new Map(movies.map(m => [m.key, m]));
    const picked = [];
    for (const item of (details.moments || []).slice(0, 6)) {
      const m = item && item.movieKey && byKey.get(item.movieKey);
      if (m) picked.push(m);
    }
    return picked;
  }
  if (cardId === 'taste') return movies.slice(0, 120);
  return movies;
}

function drawCardMasthead(ctx, theme, vocab, summary, pageNo, padX, rightColX) {
  fillRoundRect(ctx, padX, 54, 10, 10, 2, theme.accent);
  ctx.textAlign = 'left';
  ctx.fillStyle = theme.ink;
  ctx.font = serif(700, 22);
  ctx.fillText(theme.id === 'darkroom' ? vocab.archiveTitle : vocab.issueTitle, padX + 18, 67);

  ctx.textAlign = 'right';
  ctx.fillStyle = theme.accent;
  ctx.font = mono(700, 16);
  ctx.fillText(pageNo, rightColX, 66);
  const pw = ctx.measureText(pageNo).width;

  ctx.fillStyle = theme.ink3;
  ctx.font = cn(500, 15);
  ctx.fillText(`ISSUE ${summary.year} · ${vocab.headerSub}  |  `, rightColX - pw - 6, 66);
  ctx.textAlign = 'left';

  line(ctx, padX, 82, rightColX, 82, 2, theme.lineStrong);
}

function drawCoverCard(ctx, theme, review, covers, options, helpers) {
  const { WIDTH, XHS_WIDTH, drawBackground, drawFooter, drawSectionHead, strokeRoundRect, truncateText, wrapLines, getVocab, getStatItems } = helpers;
  const vocab = getVocab(review);
  const { summary = {}, persona = {}, details = {}, movies = [] } = review;
  const padX = 56;
  const contentW = WIDTH - padX * 2;
  const rightColX = WIDTH - padX;
  const scale = XHS_WIDTH / WIDTH;
  const logicalH = 1440;

  ctx.save();
  ctx.scale(scale, scale);
  drawBackground(ctx, theme, WIDTH, logicalH);
  ctx.textBaseline = 'alphabetic';

  drawCardMasthead(ctx, theme, vocab, summary, '01 / 04', padX, rightColX);

  // 1. Persona Hero Card (y: 104..462)
  const heroY = 104;
  const heroH = 356;
  fillRoundRect(ctx, padX, heroY, contentW, heroH, 12, theme.surface);
  strokeRoundRect(ctx, padX, heroY, contentW, heroH, 12, theme.line, 1.2);
  fillRoundRect(ctx, padX, heroY, 8, heroH, 4, theme.accent);

  const hx = padX + 36;
  const hw = contentW - 72;
  ctx.fillStyle = theme.accent;
  ctx.font = mono(700, 16);
  ctx.fillText(`${vocab.personaKicker || '2026 年度人格'}  ·  COVER STORY`, hx, heroY + 46);

  const personaTitle = (persona && persona.title) || (vocab.mediaType === 'book' ? '2026 书房慢读行者' : '2026 银幕漫游者');
  ctx.fillStyle = theme.ink;
  ctx.font = serif(700, Array.from(personaTitle).length > 7 ? 54 : 64);
  ctx.fillText(truncateText(ctx, personaTitle, hw), hx, heroY + 124);

  line(ctx, hx, heroY + 148, hx + 64, heroY + 148, 3, theme.accent);

  ctx.fillStyle = theme.ink;
  ctx.font = cn(500, 22);
  const quoteLines = wrapLines(ctx, details.editorialQuote || '', hw, 2);
  quoteLines.forEach((ln, i) => ctx.fillText(ln, hx, heroY + 190 + i * 32));

  const descY = heroY + 190 + quoteLines.length * 32 + 12;
  if (persona && persona.desc) {
    ctx.fillStyle = theme.ink2;
    ctx.font = cn(400, 18.5);
    const descLines = wrapLines(ctx, persona.desc, hw, 2);
    descLines.forEach((ln, i) => ctx.fillText(ln, hx, descY + i * 28));
  }

  // Keywords row at bottom of hero card
  const keywords = (details.keywords || []).slice(0, 5);
  let kx = hx;
  const ky = heroY + heroH - 48;
  ctx.font = cn(600, 16);
  for (const kw of keywords) {
    const label = `# ${String(kw)}`;
    const kwW = ctx.measureText(label).width + 24;
    if (kx + kwW > hx + hw) break;
    fillRoundRect(ctx, kx, ky, kwW, 32, 6, theme.accentSoft);
    ctx.fillStyle = theme.accent;
    ctx.fillText('#', kx + 12, ky + 22);
    ctx.fillStyle = theme.ink;
    ctx.fillText(String(kw), kx + 26, ky + 22);
    kx += kwW + 10;
  }

  // 2. 6-Metric Core Data Grid (y: 484..748)
  const stats = getStatItems(summary, details, vocab);
  const gridY = 484;
  const cellGap = 16;
  const cellW = Math.floor((contentW - cellGap * 2) / 3);
  const cellH = 124;
  stats.slice(0, 6).forEach((st, idx) => {
    const col = idx % 3;
    const row = Math.floor(idx / 3);
    const sx = padX + col * (cellW + cellGap);
    const sy = gridY + row * (cellH + 16);
    fillRoundRect(ctx, sx, sy, cellW, cellH, 10, theme.surface);
    strokeRoundRect(ctx, sx, sy, cellW, cellH, 10, idx === 0 ? theme.lineStrong : theme.line, 1);

    ctx.fillStyle = idx === 0 ? theme.accent : theme.ink;
    ctx.font = serif(700, 34);
    ctx.fillText(truncateText(ctx, st.value, cellW - 32), sx + 20, sy + 48);

    ctx.fillStyle = theme.ink2;
    ctx.font = cn(600, 18);
    ctx.fillText(st.label, sx + 20, sy + 80);

    ctx.fillStyle = theme.ink3;
    ctx.font = cn(400, 15.5);
    ctx.fillText(truncateText(ctx, st.sub, cellW - 32), sx + 20, sy + 106);
  });

  // 3. Representative Works Showcase (y: 774..1274)
  const actsY = 774;
  const actsH = 500;
  fillRoundRect(ctx, padX, actsY, contentW, actsH, 12, theme.surface);
  strokeRoundRect(ctx, padX, actsY, contentW, actsH, 12, theme.line, 1);

  drawSectionHead(ctx, theme, '01', vocab.threeActsTitle, padX + 28, actsY + 40, 'FEATURED PICKS', rightColX - 28);

  const hero = (details.hero && details.hero.length ? details.hero : details.gallery) || [];
  const featured = (hero.length ? hero : movies).slice(0, 3);
  if (featured.length) {
    const gap = 30;
    const cardW = Math.min(256, Math.floor((contentW - 72 - gap * (featured.length - 1)) / featured.length));
    const cardH = Math.round(cardW * 1.42);
    const totalW = featured.length * cardW + (featured.length - 1) * gap;
    const startX = padX + Math.floor((contentW - totalW) / 2);
    const fy = actsY + 62;
    featured.forEach((movie, idx) => {
      const fx = startX + idx * (cardW + gap);
      drawCover(ctx, covers[movie.key], fx, fy, cardW, cardH, {
        r: 8, s: 1, shadow: { color: 'rgba(0,0,0,0.18)', blur: 18, y: 8 }, hairline: true, title: movie.title
      });
      if (movie.roleLabel) {
        ctx.font = cn(700, 15);
        const rw = Math.min(cardW - 16, ctx.measureText(movie.roleLabel).width + 20);
        fillRoundRect(ctx, fx + 10, fy + 10, rw, 28, 5, 'rgba(16, 16, 20, 0.82)');
        ctx.fillStyle = movie.roleLabel === '年度挚爱' ? theme.accent : '#FFFFFF';
        ctx.fillText(movie.roleLabel, fx + 20, fy + 29);
      }
      ctx.textAlign = 'center';
      ctx.fillStyle = theme.ink;
      ctx.font = cn(700, 20);
      ctx.fillText(truncateText(ctx, movie.title || '未命名', cardW + 8), fx + cardW / 2, fy + cardH + 34);
      const meta = [movie.dateLabel || '', movie.rating ? `${movie.rating}★` : ''].filter(Boolean).join(' · ');
      if (meta) {
        ctx.fillStyle = theme.ink3;
        ctx.font = mono(500, 15);
        ctx.fillText(truncateText(ctx, meta, cardW), fx + cardW / 2, fy + cardH + 58);
      }
      ctx.textAlign = 'left';
    });
  }

  drawFooter(ctx, theme, padX, 1300, summary, personaTitle, options, vocab);
  ctx.restore();
}

function drawRhythmCard(ctx, theme, review, _covers, options, helpers) {
  const { WIDTH, XHS_WIDTH, drawBackground, drawFooter, drawSectionHead, strokeRoundRect, truncateText, getVocab } = helpers;
  const vocab = getVocab(review);
  const unit = vocab.unit || '部';
  const rhythmUnit = (review.details && review.details.rhythmUnit) || unit;
  const { summary = {}, persona = {}, details = {} } = review;
  const padX = 56;
  const contentW = WIDTH - padX * 2;
  const rightColX = WIDTH - padX;
  const scale = XHS_WIDTH / WIDTH;
  const logicalH = 1440;

  ctx.save();
  ctx.scale(scale, scale);
  drawBackground(ctx, theme, WIDTH, logicalH);
  ctx.textBaseline = 'alphabetic';

  drawCardMasthead(ctx, theme, vocab, summary, '02 / 04', padX, rightColX);

  // 1. 12-Month Rhythm & 4 Seasons Card (y: 104..648)
  const topY = 104;
  const topH = 544;
  fillRoundRect(ctx, padX, topY, contentW, topH, 12, theme.surface);
  strokeRoundRect(ctx, padX, topY, contentW, topH, 12, theme.line, 1);

  const innerX = padX + 28;
  const innerRight = rightColX - 28;
  const innerW = contentW - 56;
  const peakLabel = summary.busiestMonth ? `峰值 ${summary.busiestMonth}月 · ${summary.busiestMonthCount || 0} ${rhythmUnit}` : '';
  drawSectionHead(ctx, theme, '01', vocab.rhythmTitle, innerX, topY + 42, peakLabel, innerRight, theme.accent);

  const largest = Math.max(1, summary.busiestMonthCount || 1);
  const barBaseY = topY + 324;
  const maxBarH = 216;
  const step12 = Math.floor(innerW / 12);
  const barW = 30;
  line(ctx, innerX, barBaseY + 2, innerRight, barBaseY + 2, 1.5, theme.line);
  (summary.monthlyMovieBars || []).forEach(({ month, count }, index) => {
    const cx = innerX + index * step12 + Math.floor(step12 / 2);
    const bx = cx - Math.floor(barW / 2);
    const isPeak = count > 0 && count === largest;
    if (count > 0) {
      const bh = Math.max(10, Math.round(maxBarH * count / largest));
      fillRoundRect(ctx, bx, barBaseY - bh, barW, bh, 6, isPeak ? theme.accent : theme.barFill);
      ctx.textAlign = 'center';
      ctx.fillStyle = isPeak ? theme.accent : theme.ink2;
      ctx.font = mono(isPeak ? 700 : 600, 16);
      ctx.fillText(String(count), cx, barBaseY - bh - 10);
    } else {
      fillRoundRect(ctx, bx, barBaseY - 4, barW, 4, 2, theme.barFaint);
    }
    ctx.textAlign = 'center';
    ctx.fillStyle = isPeak ? theme.ink : theme.ink3;
    ctx.font = mono(isPeak ? 700 : 500, 16);
    ctx.fillText(`${month}月`, cx, barBaseY + 28);
  });
  ctx.textAlign = 'left';

  // 4 Season Boxes
  const seasons = (details.seasons || []).slice(0, 4);
  const maxSeasonC = Math.max(1, ...seasons.map(s => s.count || 0));
  const sTop = topY + 388;
  const sGap = 16;
  const sW = Math.floor((innerW - sGap * 3) / 4);
  const sH = 128;
  seasons.forEach((s, idx) => {
    const sx = innerX + idx * (sW + sGap);
    const isTop = s.count > 0 && s.count === maxSeasonC;
    fillRoundRect(ctx, sx, sTop, sW, sH, 10, isTop ? theme.accentSoft : theme.ribbon);
    strokeRoundRect(ctx, sx, sTop, sW, sH, 10, isTop ? theme.accent : theme.lineSoft, 1);

    ctx.fillStyle = isTop ? theme.accent : theme.ink2;
    ctx.font = cn(700, 18);
    ctx.fillText(s.name, sx + 18, sTop + 34);

    ctx.textAlign = 'right';
    ctx.fillStyle = theme.ink3;
    ctx.font = mono(600, 16);
    ctx.fillText(`${s.percent || 0}%`, sx + sW - 18, sTop + 34);
    ctx.textAlign = 'left';

    ctx.fillStyle = isTop ? theme.accent : theme.ink;
    ctx.font = serif(700, 32);
    ctx.fillText(`${s.count || 0} ${rhythmUnit}`, sx + 18, sTop + 78);

    const barMaxW = sW - 36;
    fillRoundRect(ctx, sx + 18, sTop + 98, barMaxW, 8, 4, theme.surfaceAlt);
    if (s.count > 0) {
      fillRoundRect(ctx, sx + 18, sTop + 98, Math.max(8, Math.round(barMaxW * s.count / maxSeasonC)), 8, 4, isTop ? theme.accent : theme.barFill);
    }
  });

  // 2. Bottom Dual Cards: Genres (Left) | Ratings (Right) (y: 672..1274)
  const bTop = 672;
  const bH = 602;
  const bGap = 20;
  const colW = Math.floor((contentW - bGap) / 2);
  const col2X = padX + colW + bGap;

  // Left: Genres Top 8
  fillRoundRect(ctx, padX, bTop, colW, bH, 12, theme.surface);
  strokeRoundRect(ctx, padX, bTop, colW, bH, 12, theme.line, 1);
  const gX = padX + 26;
  const gRight = padX + colW - 26;
  const gW = colW - 52;
  drawSectionHead(ctx, theme, '02', vocab.genreLabel, gX, bTop + 42, details.genres && details.genres.total ? `共 ${details.genres.total} 类` : '', gRight);

  const genreRows = ((details.genres && details.genres.rows) || []).slice(0, 8);
  if (genreRows.length) {
    const maxG = Math.max(1, genreRows[0].count || 1);
    genreRows.forEach((row, idx) => {
      const ry = bTop + 98 + idx * 60;
      const isTop = idx === 0;
      ctx.fillStyle = isTop ? theme.ink : theme.ink2;
      ctx.font = cn(isTop ? 700 : 500, 19);
      ctx.fillText(truncateText(ctx, row.label, 120), gX, ry);

      ctx.textAlign = 'right';
      ctx.fillStyle = isTop ? theme.accent : theme.ink2;
      ctx.font = mono(isTop ? 700 : 500, 17);
      ctx.fillText(`${row.count} ${unit}`, gRight, ry);
      ctx.textAlign = 'left';

      fillRoundRect(ctx, gX, ry + 12, gW, 10, 5, theme.surfaceAlt);
      fillRoundRect(ctx, gX, ry + 12, Math.max(10, Math.round(gW * row.count / maxG)), 10, 5, isTop ? theme.accent : theme.barFill);
    });
  } else {
    ctx.fillStyle = theme.ink3;
    ctx.font = cn(400, 19);
    ctx.fillText('暂无分类资料', gX, bTop + 110);
  }

  // Right: Ratings 5★..1★ + Summary box
  fillRoundRect(ctx, col2X, bTop, colW, bH, 12, theme.surface);
  strokeRoundRect(ctx, col2X, bTop, colW, bH, 12, theme.line, 1);
  const rX = col2X + 26;
  const rRight = col2X + colW - 26;
  const rW = colW - 52;
  drawSectionHead(ctx, theme, '03', '评分分布', rX, bTop + 42, details.fiveStarRate ? `五星率 ${details.fiveStarRate}%` : '', rRight, theme.accent);

  const ratingRows = (Array.isArray(details.ratings) && details.ratings.length)
    ? details.ratings
    : [5, 4, 3, 2, 1].map(stars => ({ stars, count: 0, percent: 0 }));
  const maxR = Math.max(1, ...ratingRows.map(r => r.count || 0));
  ratingRows.slice(0, 5).forEach((row, idx) => {
    const ry = bTop + 104 + idx * 72;
    const isFive = row.stars === 5;
    ctx.fillStyle = isFive ? theme.accent : theme.ink;
    ctx.font = mono(700, 20);
    ctx.fillText(`${row.stars}★`, rX, ry);

    ctx.textAlign = 'right';
    ctx.fillStyle = isFive && row.count > 0 ? theme.accent : theme.ink2;
    ctx.font = mono(isFive ? 700 : 500, 17);
    ctx.fillText(`${row.count} ${unit} (${row.percent || 0}%)`, rRight, ry);
    ctx.textAlign = 'left';

    fillRoundRect(ctx, rX, ry + 14, rW, 12, 6, theme.surfaceAlt);
    if (row.count > 0) {
      fillRoundRect(ctx, rX, ry + 14, Math.max(12, Math.round(rW * row.count / maxR)), 12, 6, isFive ? theme.accent : theme.barFill);
    }
  });

  // Bottom highlight box inside Ratings card
  const boxY = bTop + bH - 122;
  fillRoundRect(ctx, rX, boxY, rW, 92, 10, theme.ribbon);
  strokeRoundRect(ctx, rX, boxY, rW, 92, 10, theme.lineSoft, 1);
  ctx.fillStyle = theme.ink3;
  ctx.font = cn(500, 16);
  ctx.fillText(details.isWeread ? '有效阅读天数' : '年度五星力荐', rX + 20, boxY + 34);
  ctx.fillStyle = theme.accent;
  ctx.font = serif(700, 30);
  ctx.fillText(
    details.isWeread ? `${summary.activeDays || 0} 天` : `${details.fiveStars || 0} ${unit} · ${details.fiveStarRate || 0}%`,
    rX + 20,
    boxY + 72
  );

  const personaTitle = (persona && persona.title) || '2026 年度特刊';
  drawFooter(ctx, theme, padX, 1300, summary, personaTitle, options, vocab);
  ctx.restore();
}

function drawAwardsCard(ctx, theme, review, covers, options, helpers) {
  const { WIDTH, XHS_WIDTH, drawBackground, drawFooter, strokeRoundRect, truncateText, wrapLines, getVocab } = helpers;
  const vocab = getVocab(review);
  const { summary = {}, persona = {}, details = {} } = review;
  const padX = 56;
  const contentW = WIDTH - padX * 2;
  const rightColX = WIDTH - padX;
  const scale = XHS_WIDTH / WIDTH;
  const logicalH = 1440;

  ctx.save();
  ctx.scale(scale, scale);
  drawBackground(ctx, theme, WIDTH, logicalH);
  ctx.textBaseline = 'alphabetic';

  drawCardMasthead(ctx, theme, vocab, summary, '03 / 04', padX, rightColX);

  ctx.fillStyle = theme.accent;
  ctx.font = mono(700, 16);
  ctx.fillText('ANNUAL AWARDS  ·  HIGHLIGHTS', padX, 126);

  ctx.fillStyle = theme.ink;
  ctx.font = serif(700, 42);
  ctx.fillText(vocab.awardsTitle, padX, 174);

  const awards = (details.moments || []).slice(0, 6);
  const listTop = 200;
  const availH = 1076;
  const gap = 16;
  const count = Math.max(1, awards.length);
  const rowH = Math.min(182, Math.floor((availH - gap * (count - 1)) / count));

  if (awards.length) {
    awards.forEach((item, idx) => {
      const ry = listTop + idx * (rowH + gap);
      fillRoundRect(ctx, padX, ry, contentW, rowH, 12, theme.surface);
      strokeRoundRect(ctx, padX, ry, contentW, rowH, 12, idx === 0 ? theme.lineStrong : theme.line, 1);

      const coverH = rowH - 28;
      const coverW = Math.round(coverH * 0.7);
      const cx = padX + 18;
      const cy = ry + 14;
      const coverNode = item.movieKey && covers[item.movieKey];
      if (coverNode) {
        drawCover(ctx, coverNode, cx, cy, coverW, coverH, { r: 6, s: 1, shadow: false, hairline: true, title: item.movieTitle || item.headline });
      } else {
        fillRoundRect(ctx, cx, cy, coverW, coverH, 6, theme.accentSoft);
        strokeRoundRect(ctx, cx, cy, coverW, coverH, 6, theme.line, 1);
        ctx.textAlign = 'center';
        ctx.fillStyle = theme.accent;
        ctx.font = mono(700, 26);
        ctx.fillText(`0${idx + 1}`, cx + coverW / 2, cy + coverH / 2 + 10);
        ctx.textAlign = 'left';
      }

      const tx = cx + coverW + 22;
      const tw = rightColX - 22 - tx;

      // Tag pill + Kicker
      ctx.font = cn(700, 16);
      const tagW = ctx.measureText(item.tag || '').width + 20;
      fillRoundRect(ctx, tx, ry + 20, tagW, 28, 5, theme.accentSoft);
      ctx.fillStyle = theme.accent;
      ctx.fillText(item.tag || '', tx + 10, ry + 39);

      if (item.kicker) {
        ctx.textAlign = 'right';
        ctx.fillStyle = theme.ink2;
        ctx.font = mono(500, 16);
        ctx.fillText(truncateText(ctx, item.kicker, tw - tagW - 14), rightColX - 22, ry + 39);
        ctx.textAlign = 'left';
      }

      // Headline
      ctx.fillStyle = theme.ink;
      ctx.font = serif(700, 28);
      ctx.fillText(truncateText(ctx, item.headline || '', tw), tx, ry + 84);

      // Full note (up to 2 lines)
      ctx.fillStyle = theme.ink2;
      ctx.font = cn(400, 18.5);
      const noteLines = wrapLines(ctx, item.note || '', tw, 2);
      noteLines.forEach((ln, i) => ctx.fillText(ln, tx, ry + 118 + i * 26));
    });
  } else {
    fillRoundRect(ctx, padX, listTop, contentW, 240, 12, theme.surface);
    strokeRoundRect(ctx, padX, listTop, contentW, 240, 12, theme.line, 1);
    ctx.textAlign = 'center';
    ctx.fillStyle = theme.ink3;
    ctx.font = cn(500, 22);
    ctx.fillText('继续记录更多作品，解锁你的年度私人奖项', WIDTH / 2, listTop + 128);
    ctx.textAlign = 'left';
  }

  const personaTitle = (persona && persona.title) || '2026 年度特刊';
  drawFooter(ctx, theme, padX, 1300, summary, personaTitle, options, vocab);
  ctx.restore();
}

function drawTasteCard(ctx, theme, review, covers, options, helpers) {
  const { WIDTH, XHS_WIDTH, drawBackground, drawFooter, drawSectionHead, strokeRoundRect, truncateText, getVocab } = helpers;
  const vocab = getVocab(review);
  const unit = vocab.unit || '部';
  const { summary = {}, persona = {}, details = {}, movies = [] } = review;
  const padX = 56;
  const contentW = WIDTH - padX * 2;
  const rightColX = WIDTH - padX;
  const scale = XHS_WIDTH / WIDTH;
  const logicalH = 1440;

  ctx.save();
  ctx.scale(scale, scale);
  drawBackground(ctx, theme, WIDTH, logicalH);
  ctx.textBaseline = 'alphabetic';

  drawCardMasthead(ctx, theme, vocab, summary, '04 / 04', padX, rightColX);

  // 1. Persona Axes (y: 104..492)
  const axesY = 104;
  const axesH = 388;
  fillRoundRect(ctx, padX, axesY, contentW, axesH, 12, theme.surface);
  strokeRoundRect(ctx, padX, axesY, contentW, axesH, 12, theme.line, 1);

  const ax = padX + 30;
  const aRight = rightColX - 30;
  const aW = contentW - 60;
  drawSectionHead(ctx, theme, '01', vocab.atlasTitle || '审美坐标', ax, axesY + 40, persona && persona.title ? persona.title : '', aRight, theme.accent);

  const axes = (persona && Array.isArray(persona.axes) ? persona.axes : []).slice(0, 4);
  if (axes.length) {
    axes.forEach((axis, idx) => {
      const y = axesY + 96 + idx * 76;
      const pct = Math.max(0, Math.min(100, Number(axis.percent) || 50));
      const rightStrong = pct >= 50;

      ctx.fillStyle = rightStrong ? theme.ink3 : theme.ink;
      ctx.font = cn(rightStrong ? 500 : 700, 18.5);
      ctx.fillText(axis.leftLabel || '', ax, y);

      ctx.textAlign = 'center';
      ctx.fillStyle = theme.accent;
      ctx.font = mono(700, 17);
      const axisMid = [axis.name || '', axis.valueText || `${pct}%`].filter(Boolean).join(' · ');
      ctx.fillText(axisMid, ax + aW / 2, y);

      ctx.textAlign = 'right';
      ctx.fillStyle = rightStrong ? theme.ink : theme.ink3;
      ctx.font = cn(rightStrong ? 700 : 500, 18.5);
      ctx.fillText(axis.rightLabel || '', aRight, y);
      ctx.textAlign = 'left';

      const trackY = y + 18;
      fillRoundRect(ctx, ax, trackY, aW, 10, 5, theme.surfaceAlt);
      const midX = ax + aW / 2;
      const dotX = ax + Math.round(aW * pct / 100);
      const fillStart = Math.min(midX, dotX);
      const fillWidth = Math.max(10, Math.abs(dotX - midX));
      fillRoundRect(ctx, fillStart, trackY, fillWidth, 10, 5, theme.accent);

      ctx.beginPath();
      ctx.arc(dotX, trackY + 5, 9, 0, Math.PI * 2);
      ctx.fillStyle = theme.surface;
      ctx.fill();
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = theme.accent;
      ctx.stroke();
    });
  } else {
    ctx.fillStyle = theme.ink3;
    ctx.font = cn(400, 19);
    ctx.fillText('继续记录以生成四维审美坐标', ax, axesY + 140);
  }

  // 2. Regions / Authors Wall (y: 512..736)
  const regY = 512;
  const regH = 224;
  fillRoundRect(ctx, padX, regY, contentW, regH, 12, theme.surface);
  strokeRoundRect(ctx, padX, regY, contentW, regH, 12, theme.line, 1);

  const regTitle = details.isWeread ? '常读作者' : vocab.regionLabel;
  const regUnit = details.isWeread ? '位' : (vocab.regionUnit || '个');
  const regions = (details.regions && details.regions.rows) || [];
  drawSectionHead(ctx, theme, '02', regTitle, ax, regY + 38, details.regions && details.regions.total ? `共覆盖 ${details.regions.total} ${regUnit}` : '', aRight);

  if (regions.length) {
    let rx = ax;
    let ry = regY + 62;
    const pillH = 40;
    const gapX = 12;
    const gapY = 12;
    ctx.font = cn(600, 17);
    for (let i = 0; i < Math.min(12, regions.length); i++) {
      const r = regions[i];
      const label = `${r.label}  ${r.count}${unit}`;
      const rw = Math.min(aW, ctx.measureText(label).width + 28);
      if (rx + rw > aRight) {
        rx = ax;
        ry += pillH + gapY;
        if (ry + pillH > regY + regH - 14) break;
      }
      const isTop = i < 3;
      fillRoundRect(ctx, rx, ry, rw, pillH, 8, isTop ? theme.accentSoft : theme.ribbon);
      strokeRoundRect(ctx, rx, ry, rw, pillH, 8, isTop ? theme.accent : theme.lineSoft, 1);
      ctx.fillStyle = isTop ? theme.accent : theme.ink;
      ctx.fillText(truncateText(ctx, label, rw - 18), rx + 14, ry + 26);
      rx += rw + gapX;
    }
  } else {
    ctx.fillStyle = theme.ink3;
    ctx.font = cn(400, 19);
    ctx.fillText('暂无地区/作者分布资料', ax, regY + 112);
  }

  // 3. Annual Cover Wall (y: 756..1274) — dynamically fits up to 120 covers completely inside the box
  const wallY = 756;
  const wallH = 518;
  fillRoundRect(ctx, padX, wallY, contentW, wallH, 12, theme.surface);
  strokeRoundRect(ctx, padX, wallY, contentW, wallH, 12, theme.line, 1);

  const wallMovies = movies.slice(0, 120);
  const wallRight = movies.length > wallMovies.length
    ? `展示 ${wallMovies.length} / 全年 ${movies.length} ${unit}`
    : `全年共 ${movies.length} ${unit}`;
  drawSectionHead(ctx, theme, '03', `${summary.year} 年度记忆墙`, ax, wallY + 40, wallRight, aRight, theme.accent);

  if (wallMovies.length) {
    const gridStartY = wallY + 62;
    const availH = wallY + wallH - 22 - gridStartY; // 434
    const n = wallMovies.length;
    let best = { cols: 10, rows: Math.ceil(n / 10), cardW: 40, cardH: 57, gap: 6 };
    for (let cols = 5; cols <= 20; cols++) {
      const rows = Math.ceil(n / cols);
      const gap = cols >= 14 ? 4 : cols >= 10 ? 6 : 8;
      const maxW = Math.floor((aW - gap * (cols - 1)) / cols);
      const maxH = Math.floor((availH - gap * (rows - 1)) / rows);
      const cardW = Math.min(maxW, Math.floor(maxH / 1.42));
      const cardH = Math.round(cardW * 1.42);
      if (cardW > best.cardW && rows * cardH + (rows - 1) * gap <= availH) {
        best = { cols, rows, cardW, cardH, gap };
      }
    }
    const usedW = best.cols * best.cardW + (best.cols - 1) * best.gap;
    const usedH = best.rows * best.cardH + (best.rows - 1) * best.gap;
    const offsetX = ax + Math.floor((aW - usedW) / 2);
    const offsetY = gridStartY + Math.floor((availH - usedH) / 2);
    wallMovies.forEach((m, idx) => {
      const col = idx % best.cols;
      const row = Math.floor(idx / best.cols);
      const mx = offsetX + col * (best.cardW + best.gap);
      const my = offsetY + row * (best.cardH + best.gap);
      drawCover(ctx, covers[m.key], mx, my, best.cardW, best.cardH, { r: 4, s: 1, shadow: false, hairline: true, title: m.title });
    });
  }

  const personaTitle = (persona && persona.title) || '2026 年度特刊';
  drawFooter(ctx, theme, padX, 1300, summary, personaTitle, options, vocab);
  ctx.restore();
}

function monthSummaryLine(list, isBook) {
  const unit = isBook ? '本' : '部';
  if (!list.length) return '留白之月';
  if (list.length === 1) return `一${unit}《${list[0].title || (isBook ? '未命名书籍' : '未命名电影')}》`;
  const counts = new Map();
  for (const m of list) {
    for (const g of (m.genres || [])) {
      if (g) counts.set(g, (counts.get(g) || 0) + 1);
    }
  }
  const topGenres = Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), 'zh'))
    .slice(0, 3)
    .map(([g]) => g);
  if (topGenres.length) return topGenres.join(' · ');
  return `当月记录 ${list.length} ${unit}`;
}

function drawMonthlyShelfCard(ctx, theme, review, covers, _options, helpers) {
  const { WIDTH, XHS_WIDTH, truncateText, getVocab } = helpers;
  const vocab = getVocab(review);
  const isBook = vocab.mediaType === 'book';
  const unit = vocab.unit || (isBook ? '本' : '部');
  const { summary = {}, persona = {}, details = {}, movies = [] } = review;
  const padX = 64;
  const contentW = WIDTH - padX * 2; // 952
  const rightColX = WIDTH - padX;
  const scale = XHS_WIDTH / WIDTH;
  const logicalH = 1440;

  ctx.save();
  ctx.scale(scale, scale);

  // Clean, borderless editorial paper background (like reference)
  const grad = ctx.createLinearGradient(0, 0, WIDTH * 0.25, logicalH);
  grad.addColorStop(0, theme.bgTop);
  grad.addColorStop(1, theme.bgBottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, WIDTH, logicalH);
  ctx.textBaseline = 'alphabetic';

  // 1. Top micro-kicker
  const sourceEnMap = {
    douban_movie: 'DOUBAN · CINEMA PORTRAIT',
    douban_book: 'DOUBAN · READING PORTRAIT',
    weread: 'WEREAD · READING PORTRAIT',
    daily_movie: 'DAILY · CINEMA PORTRAIT',
    daily_read: 'DAILY · READING PORTRAIT'
  };
  const kickerLeft = `${summary.year || 2026} ${sourceEnMap[vocab.sourceId] || (isBook ? 'READING PORTRAIT' : 'CINEMA PORTRAIT')}`;
  ctx.textAlign = 'left';
  ctx.fillStyle = theme.ink3;
  ctx.font = mono(500, 15);
  ctx.fillText(kickerLeft, padX, 66);

  ctx.textAlign = 'right';
  ctx.font = cn(400, 15);
  ctx.fillText('年度清单', rightColX, 66);
  ctx.textAlign = 'left';

  // 2. Large serif title + Year
  const mainTitle = isBook ? '阅读清单' : '观影清单';
  ctx.fillStyle = theme.ink;
  ctx.font = serif(700, 76);
  ctx.fillText(mainTitle, padX, 154);

  ctx.textAlign = 'right';
  ctx.fillStyle = theme.ink2;
  ctx.font = serif(400, 48);
  ctx.fillText(String(summary.year || 2026), rightColX, 148);
  ctx.textAlign = 'left';

  // 3. Persona line
  const personaTitle = (persona && persona.title) || (isBook ? '书房慢读行者' : '银幕漫游者');
  const keywords = (details.keywords || []).slice(0, 3).join(' · ');
  ctx.fillStyle = theme.ink;
  ctx.font = serif(600, 30);
  ctx.fillText(truncateText(ctx, personaTitle, 380), padX, 206);
  const pTitleW = ctx.measureText(truncateText(ctx, personaTitle, 380)).width;

  if (keywords) {
    ctx.fillStyle = theme.ink3;
    ctx.font = cn(400, 17);
    ctx.fillText(truncateText(ctx, keywords, contentW - pTitleW - 24), padX + pTitleW + 18, 204);
  }

  // 4. One-line editorial description
  const topGenreText = details.genres && details.genres.rows && details.genres.rows.length
    ? `以${details.genres.rows.slice(0, 2).map(r => r.label).join('、')}为主，`
    : '';
  const descText = `${topGenreText}按月份排列当年实际${isBook ? '读过的书' : '看过的电影'}。`;
  ctx.fillStyle = theme.ink2;
  ctx.font = cn(400, 17.5);
  ctx.fillText(truncateText(ctx, descText, contentW), padX, 244);

  // 5. Meta row + fine hairline
  ctx.fillStyle = theme.ink2;
  ctx.font = cn(500, 16);
  const activeText = summary.activeDays ? `${summary.activeDays} 天有${isBook ? '阅读' : '观影'} · ` : '';
  ctx.fillText(`${activeText}共 ${summary.movieCount || movies.length} ${unit}`, padX, 282);

  ctx.textAlign = 'right';
  ctx.fillStyle = theme.ink3;
  ctx.font = cn(400, 14);
  ctx.fillText(`由 ${summary.year || 2026} ${vocab.sourceName || ''}记录生成`, rightColX, 282);
  ctx.textAlign = 'left';

  line(ctx, padX, 300, rightColX, 300, 1, theme.line);

  // 6. 12-Month 2-Column Shelf Grid (y: 320..1340, 6 rows x 2 cols)
  const buckets = groupMoviesByMonth(movies);
  const colGap = 48;
  const colW = Math.floor((contentW - colGap) / 2); // 452
  const gridTop = 324;
  const rowH = 166;
  const coverGap = 5;
  const coverW = Math.floor((colW - coverGap * (MONTHLY_MAX_PER_CELL - 1)) / MONTHLY_MAX_PER_CELL); // 40
  const coverH = Math.round(coverW * 1.42); // 57

  for (let m = 0; m < 12; m++) {
    const col = m % 2;
    const row = Math.floor(m / 2);
    const x = padX + col * (colW + colGap);
    const y = gridTop + row * rowH;
    const list = buckets[m];

    // Month title + EN + count
    ctx.fillStyle = list.length ? theme.ink : theme.ink3;
    ctx.font = serif(600, 24);
    const mLabel = `${m + 1}月`;
    ctx.fillText(mLabel, x, y + 24);
    const mw = ctx.measureText(mLabel).width;

    ctx.fillStyle = theme.ink3;
    ctx.font = mono(500, 14);
    ctx.fillText(MONTH_EN[m], x + mw + 10, y + 23);

    ctx.textAlign = 'right';
    ctx.fillStyle = list.length ? theme.ink2 : theme.ink3;
    ctx.font = cn(400, 15);
    ctx.fillText(list.length ? `${list.length} ${unit}` : '—', x + colW, y + 23);
    ctx.textAlign = 'left';

    // Monthly subtitle
    ctx.fillStyle = theme.ink3;
    ctx.font = cn(400, 14.5);
    ctx.fillText(truncateText(ctx, monthSummaryLine(list, isBook), colW), x, y + 50);

    // Cover strip (up to 10 covers)
    const stripY = y + 66;
    if (list.length) {
      list.slice(0, MONTHLY_MAX_PER_CELL).forEach((item, idx) => {
        const cx = x + idx * (coverW + coverGap);
        drawCover(ctx, covers[item.key], cx, stripY, coverW, coverH, {
          r: 2.5,
          s: 1,
          shadow: { color: 'rgba(0,0,0,0.12)', blur: 6, y: 2 },
          hairline: true,
          title: item.title
        });
      });
    } else {
      line(ctx, x, stripY + Math.round(coverH / 2), x + 44, stripY + Math.round(coverH / 2), 1, theme.lineSoft);
    }

    // Subtle divider under each cell
    line(ctx, x, y + rowH - 18, x + colW, y + rowH - 18, 1, theme.lineSoft);
  }

  // 7. Minimal archival footer (y: 1368..1404)
  line(ctx, padX, 1364, rightColX, 1364, 1, theme.line);
  ctx.fillStyle = theme.ink3;
  ctx.font = cn(400, 14);
  ctx.fillText(`${summary.year || 2026} · ${mainTitle} · ${vocab.sourceName || '标记吧'}`, padX, 1396);

  ctx.textAlign = 'right';
  ctx.fillText(`封面与${isBook ? '书目' : '片目'}来自真实${isBook ? '阅读' : '观影'}记录`, rightColX, 1396);
  ctx.textAlign = 'left';

  ctx.restore();
}

function drawOverviewCard(ctx, theme, review, covers, cardId, options, helpers) {
  if (cardId === 'monthly') return drawMonthlyShelfCard(ctx, theme, review, covers, options, helpers);
  if (cardId === 'cover') return drawCoverCard(ctx, theme, review, covers, options, helpers);
  if (cardId === 'rhythm') return drawRhythmCard(ctx, theme, review, covers, options, helpers);
  if (cardId === 'awards') return drawAwardsCard(ctx, theme, review, covers, options, helpers);
  if (cardId === 'taste') return drawTasteCard(ctx, theme, review, covers, options, helpers);
  return null;
}

module.exports = { OVERVIEW_CARDS, SPLIT_CARD_IDS, isSplitCard, getCardMovies, drawOverviewCard };
