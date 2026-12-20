const { drawCover, fillRoundRect, roundRectPath, line, barcode, filmHoles, SHADOW } = require('./poster/kit');
const { cn, serif, mono } = require('./poster/tokens');
const { OVERVIEW_CARDS, SPLIT_CARD_IDS, isSplitCard, getCoverStories, getCardMovies, drawOverviewCard } = require('./doubanAnnualPosterCards');

const WIDTH = 1080;
const HEIGHT = 1440;
const XHS_WIDTH = 1242;
const XHS_HEIGHT = 1660;

const THEMES = {
  editorial: {
    id: 'editorial',
    name: '暖纸',
    swatch: '#F3EDE0',
    bgTop: '#FCF9F2',
    bgBottom: '#F3EDE0',
    surface: '#FFFFFF',
    surfaceAlt: '#EAE2D3',
    ribbon: 'rgba(24, 22, 20, 0.028)',
    mat: 'rgba(24, 22, 20, 0.032)',
    ink: '#181614',
    ink2: '#554E45',
    ink3: '#887F72',
    accent: '#B83828',
    accentSoft: 'rgba(184, 56, 40, 0.085)',
    line: '#DDD5C7',
    lineSoft: 'rgba(24, 22, 20, 0.09)',
    lineStrong: '#181614',
    barFill: '#3A352F',
    barFaint: '#DBD3C5',
    coverBorder: 'rgba(24, 22, 20, 0.10)',
    dark: false
  },
  darkroom: {
    id: 'darkroom',
    name: '暗房',
    swatch: '#1A191F',
    filmHoles: true,
    bgTop: '#141317',
    bgBottom: '#0A0A0D',
    surface: '#1B1A20',
    surfaceAlt: '#27262F',
    ribbon: 'rgba(255, 255, 255, 0.03)',
    mat: 'rgba(255, 255, 255, 0.03)',
    ink: '#F4F0E8',
    ink2: '#BDB6A8',
    ink3: '#827B70',
    accent: '#DFC18A',
    accentSoft: 'rgba(223, 193, 138, 0.14)',
    line: 'rgba(223, 193, 138, 0.22)',
    lineSoft: 'rgba(255, 255, 255, 0.08)',
    lineStrong: 'rgba(223, 193, 138, 0.48)',
    barFill: '#8E8677',
    barFaint: '#2C2A31',
    coverBorder: 'rgba(255, 255, 255, 0.14)',
    dark: true
  },
  celadon: {
    id: 'celadon',
    name: '青瓷',
    swatch: '#2A6B54',
    bgTop: '#F3F7F2',
    bgBottom: '#E5EDE5',
    surface: '#FFFFFF',
    surfaceAlt: '#DCE5DC',
    ribbon: 'rgba(21, 36, 30, 0.03)',
    mat: 'rgba(21, 36, 30, 0.03)',
    ink: '#15241E',
    ink2: '#485C53',
    ink3: '#7C8E85',
    accent: '#2A6B54',
    accentSoft: 'rgba(42, 107, 84, 0.09)',
    line: '#CED9CE',
    lineSoft: 'rgba(21, 36, 30, 0.09)',
    lineStrong: '#15241E',
    barFill: '#3E544B',
    barFaint: '#CFD9CF',
    coverBorder: 'rgba(21, 36, 30, 0.10)',
    dark: false
  },
  klein: {
    id: 'klein',
    name: '靛蓝',
    swatch: '#1D4ED8',
    bgTop: '#F5F7FC',
    bgBottom: '#E8EEF8',
    surface: '#FFFFFF',
    surfaceAlt: '#DCE3F0',
    ribbon: 'rgba(15, 23, 42, 0.03)',
    mat: 'rgba(15, 23, 42, 0.03)',
    ink: '#0F172A',
    ink2: '#475569',
    ink3: '#7E8BA0',
    accent: '#1D4ED8',
    accentSoft: 'rgba(29, 78, 216, 0.085)',
    line: '#CBD5E6',
    lineSoft: 'rgba(15, 23, 42, 0.08)',
    lineStrong: '#0F172A',
    barFill: '#334155',
    barFaint: '#CBD5E1',
    coverBorder: 'rgba(15, 23, 42, 0.10)',
    dark: false
  },
  midnight: {
    id: 'midnight',
    name: '午夜',
    swatch: '#0F172A',
    bgTop: '#10182B',
    bgBottom: '#080D18',
    surface: '#162138',
    surfaceAlt: '#22314F',
    ribbon: 'rgba(255, 255, 255, 0.03)',
    mat: 'rgba(255, 255, 255, 0.03)',
    ink: '#F1F5F9',
    ink2: '#B0BDD1',
    ink3: '#74849E',
    accent: '#F97316',
    accentSoft: 'rgba(249, 115, 22, 0.15)',
    line: 'rgba(148, 163, 184, 0.22)',
    lineSoft: 'rgba(255, 255, 255, 0.08)',
    lineStrong: 'rgba(249, 115, 22, 0.55)',
    barFill: '#64748B',
    barFaint: '#1E293B',
    coverBorder: 'rgba(255, 255, 255, 0.14)',
    dark: true
  },
  rosewood: {
    id: 'rosewood',
    name: '玫瑰',
    swatch: '#9F2B47',
    bgTop: '#FCF5F3',
    bgBottom: '#F3E5E2',
    surface: '#FFFFFF',
    surfaceAlt: '#E9D9D6',
    ribbon: 'rgba(36, 20, 24, 0.028)',
    mat: 'rgba(36, 20, 24, 0.03)',
    ink: '#241418',
    ink2: '#634A50',
    ink3: '#947B81',
    accent: '#9F2B47',
    accentSoft: 'rgba(159, 43, 71, 0.085)',
    line: '#E0CFCC',
    lineSoft: 'rgba(36, 20, 24, 0.08)',
    lineStrong: '#241418',
    barFill: '#523A40',
    barFaint: '#DFD0CD',
    coverBorder: 'rgba(36, 20, 24, 0.10)',
    dark: false
  },
  arctic: {
    id: 'arctic',
    name: '雪村',
    swatch: 'linear-gradient(135deg, #FAF8F4 0%, #DCE8F2 65%, #C83A2B 100%)',
    bgTop: '#FAF8F4',
    bgBottom: '#E9F0F6',
    surface: '#FFFFFF',
    surfaceAlt: '#DDE6EE',
    ribbon: 'rgba(43, 54, 66, 0.028)',
    mat: 'rgba(43, 54, 66, 0.03)',
    ink: '#2B3642',
    ink2: '#5A6B7C',
    ink3: '#8B9CAC',
    accent: '#C83A2B',
    accentSoft: 'rgba(200, 58, 43, 0.085)',
    line: '#CFDCE7',
    lineSoft: 'rgba(43, 54, 66, 0.08)',
    lineStrong: '#2B3642',
    barFill: '#4A6075',
    barFaint: '#D5E0EA',
    coverBorder: 'rgba(43, 54, 66, 0.10)',
    dark: false
  }
};

const FREE_OVERVIEW_IDS = new Set(['editorial', 'darkroom']);

const OVERVIEW_PALETTES = Object.values(THEMES).map(t => ({
  id: t.id,
  name: t.name,
  swatch: t.swatch,
  pro: !FREE_OVERVIEW_IDS.has(t.id)
}));

function truncateText(ctx, text, maxWidth) {
  const str = String(text || '').trim();
  if (!str) return '';
  if (ctx.measureText(str).width <= maxWidth) return str;
  const chars = Array.from(str);
  let out = '';
  for (const ch of chars) {
    if (ctx.measureText(out + ch + '…').width > maxWidth) break;
    out += ch;
  }
  return out ? out + '…' : str.slice(0, 1);
}

function wrapLines(ctx, text, maxWidth, maxLines) {
  const chars = Array.from(String(text || '').trim());
  const lines = [];
  let current = '';
  for (let i = 0; i < chars.length; i++) {
    const next = current + chars[i];
    if (current && ctx.measureText(next).width > maxWidth) {
      lines.push(current);
      if (lines.length === maxLines) {
        lines[maxLines - 1] = truncateText(ctx, lines[maxLines - 1], maxWidth);
        return lines;
      }
      current = chars[i];
    } else {
      current = next;
    }
  }
  if (current) {
    if (lines.length === maxLines - 1) lines.push(truncateText(ctx, current, maxWidth));
    else if (lines.length < maxLines) lines.push(current);
  }
  return lines;
}

function strokeRoundRect(ctx, x, y, w, h, r, color, lineWidth = 1.5) {
  roundRectPath(ctx, x, y, w, h, r);
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.stroke();
}

function drawBackground(ctx, theme, w, h) {
  const grad = ctx.createLinearGradient(0, 0, w * 0.3, h);
  grad.addColorStop(0, theme.bgTop);
  grad.addColorStop(1, theme.bgBottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  if (theme.dark) {
    const glow = ctx.createLinearGradient(w * 0.5, 0, w * 0.5, Math.min(h, 720));
    glow.addColorStop(0, theme.id === 'midnight' ? 'rgba(249, 115, 22, 0.10)' : 'rgba(223, 193, 138, 0.11)');
    glow.addColorStop(0.55, 'rgba(196, 60, 43, 0.02)');
    glow.addColorStop(1, 'rgba(10, 10, 12, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, Math.min(h, 720));

    if (theme.filmHoles) {
      filmHoles(ctx, 10, 34, h - 68, true, 14, 26, 24, '#24232A');
      filmHoles(ctx, w - 24, 34, h - 68, true, 14, 26, 24, '#24232A');
    }
    strokeRoundRect(ctx, 34, 34, w - 68, h - 68, 4, theme.line, 1.5);
  } else {
    strokeRoundRect(ctx, 34, 34, w - 68, h - 68, 2, theme.line, 1.5);
    const tick = 14;
    const corners = [
      [34, 34, 1, 1],
      [w - 34, 34, -1, 1],
      [34, h - 34, 1, -1],
      [w - 34, h - 34, -1, -1]
    ];
    for (const [cx, cy, dx, dy] of corners) {
      line(ctx, cx, cy, cx + dx * tick, cy, 2.5, theme.ink);
      line(ctx, cx, cy, cx, cy + dy * tick, 2.5, theme.ink);
    }
  }
}

function getVocab(review) {
  const v = (review && review.vocab) || {};
  const mediaType = v.mediaType || 'movie';
  return {
    sourceId: v.sourceId || '',
    sourceName: v.sourceName || '',
    mediaType,
    unit: v.unit || '部',
    itemNoun: v.itemNoun || '部作品',
    totalLabel: v.totalLabel || '总观影数',
    durationLabel: v.durationLabel || '累计银幕时长',
    awardsTitle: v.awardsTitle || '2026 私人影展之最',
    threeActsTitle: v.threeActsTitle || '年度三幕代表作',
    rhythmTitle: v.rhythmTitle || '十二月观影节律',
    genreLabel: v.genreLabel || '偏爱类型',
    regionLabel: v.regionLabel || '制片国家与地区',
    listTabLabel: v.listTabLabel || (mediaType === 'book' ? '完整书单' : '完整片单'),
    issueTitle: v.issueTitle || '2026 年度观影特刊',
    archiveTitle: v.archiveTitle || '2026 银幕放映档案',
    headerSub: v.headerSub || '我的豆瓣观影回顾 · 标记吧',
    footerMottoLight: v.footerMottoLight || '愿 2027 仍有好电影相伴',
    footerMottoDark: v.footerMottoDark || '二〇二六 · 银幕不散场',
    sourceNote: v.sourceNote || '标记吧小程序 · 2026 豆瓣观影档案'
  };
}

function drawFooter(ctx, theme, padX, footerTop, summary, personaTitle, options, vocab) {
  line(ctx, padX, footerTop, WIDTH - padX, footerTop, 1.5, theme.lineStrong);

  ctx.textAlign = 'left';
  ctx.fillStyle = theme.ink;
  ctx.font = serif(700, 27);
  ctx.fillText(theme.dark ? vocab.footerMottoDark : vocab.footerMottoLight, padX, footerTop + 46);

  ctx.fillStyle = theme.ink3;
  ctx.font = cn(400, 19);
  ctx.fillText(vocab.sourceNote, padX, footerTop + 78);

  const qrImage = options && options.qrImage;
  if (qrImage && qrImage.width && qrImage.height) {
    const boxSize = 80;
    const qrX = WIDTH - padX - boxSize;
    const qrY = footerTop + 14;
    fillRoundRect(ctx, qrX, qrY, boxSize, boxSize, 12, '#FFFFFF');
    strokeRoundRect(ctx, qrX, qrY, boxSize, boxSize, 12, theme.line, 1);
    ctx.drawImage(qrImage, qrX + 5, qrY + 5, boxSize - 10, boxSize - 10);

    ctx.textAlign = 'right';
    ctx.fillStyle = theme.ink;
    ctx.font = cn(600, 20);
    ctx.fillText('长按扫码', qrX - 16, footerTop + 46);
    ctx.fillStyle = theme.ink3;
    ctx.font = cn(400, 18);
    ctx.fillText('生成你的年度特刊', qrX - 16, footerTop + 76);
    ctx.textAlign = 'left';
  } else {
    const rightX = WIDTH - padX;
    fillRoundRect(ctx, rightX - 4, footerTop + 26, 4, 54, 2, theme.accent);

    ctx.textAlign = 'right';
    ctx.fillStyle = theme.ink;
    ctx.font = serif(700, 21);
    ctx.fillText(`${summary.year} · 年度典藏`, rightX - 18, footerTop + 48);

    ctx.fillStyle = theme.ink3;
    ctx.font = mono(500, 15);
    const serial = String(summary.movieCount || 0).padStart(3, '0');
    ctx.fillText(`EDITION NO. ${serial}`, rightX - 18, footerTop + 76);
    ctx.textAlign = 'left';
  }
}

function getStatItems(summary, details, vocab) {
  const unit = vocab.unit || '部';
  const topRegion = details.regions && details.regions.rows && details.regions.rows[0]
    ? `最多：${details.regions.rows[0].label}` : vocab.regionLabel;
  if (details.isWeread) {
    return [
      { value: `${summary.movieCount || 0} 本`, label: '2026 读过', sub: `读完 ${details.fiveStars || 0} 本` },
      { value: details.durationDisplay || `约 ${details.estimatedHours || 0}h`, label: '累计阅读时长', sub: details.dominantBand || '微信读书统计' },
      { value: `${summary.activeDays || 0} 天`, label: '有效阅读天数', sub: '单日阅读满 1 分钟' },
      { value: `${(details.genres && details.genres.total) || '—'} 类`, label: '涉猎分类', sub: details.genres && details.genres.rows[0] ? `最爱：${details.genres.rows[0].label}` : '阅读分类' },
      { value: `${(details.regions && details.regions.total) || '—'} 位`, label: '常读作者', sub: topRegion },
      { value: details.yearRangeText || `${summary.movieCount || 0} 本`, label: '笔记 / 书架', sub: '2026 微信读书档案' }
    ];
  }
  return [
    { value: `${summary.movieCount || 0} ${unit}`, label: vocab.totalLabel, sub: `约每 ${details.avgDaysPerMovie || 1} 天 1 ${unit}` },
    { value: details.durationDisplay || `约 ${details.estimatedHours || 0}h`, label: vocab.durationLabel, sub: `周末${vocab.unit === '本' ? '阅读' : '观影'} ${details.weekendDays || 0} 天` },
    { value: `${details.fiveStars || 0} ${unit}`, label: '五星挚爱', sub: `占已评分 ${details.fiveStarRate || 0}%` },
    { value: `${summary.activeDays || 0} 天`, label: '标记天数', sub: `最长连续 ${details.maxStreak || 0} 天` },
    { value: `${(details.regions && details.regions.total) || '—'}`, label: vocab.regionLabel, sub: topRegion },
    { value: details.yearRangeText ? details.yearRangeText.replace(/\s*—\s*/, '–') : String(summary.year), label: vocab.unit === '本' ? '出版年份跨度' : '上映年份跨度', sub: `${details.newReleasesCount || 0} 新出 · ${details.classicCount || 0} 经典` }
  ];
}

function drawRhythmAndSeasons(ctx, theme, x, y, w, summary, details, vocab) {
  const unit = details.rhythmUnit || vocab.unit || '部';
  ctx.textAlign = 'left';
  ctx.fillStyle = theme.ink3;
  ctx.font = mono(600, 18);
  ctx.fillText(`RHYTHM & SEASONS  ·  ${vocab.rhythmTitle}与四季`, x, y);

  const largest = Math.max(1, summary.busiestMonthCount || 1);
  const chartBaseY = y + 148;
  const maxBarH = 98;
  const barStep = Math.floor(w / 12);
  const barW = 20;

  line(ctx, x, chartBaseY + 1, x + w, chartBaseY + 1, 1, theme.line);

  (summary.monthlyMovieBars || []).forEach(({ month, count }, index) => {
    const cx = x + index * barStep + Math.floor(barStep / 2);
    const bx = cx - Math.floor(barW / 2);
    if (count > 0) {
      const bh = Math.max(8, Math.round(maxBarH * count / largest));
      fillRoundRect(ctx, bx, chartBaseY - bh, barW, bh, 3, theme.barFill);
      ctx.fillStyle = theme.ink2;
      ctx.font = mono(600, 16);
      ctx.textAlign = 'center';
      ctx.fillText(String(count), cx, chartBaseY - bh - 8);
    } else {
      fillRoundRect(ctx, bx, chartBaseY - 3, barW, 3, 1.5, theme.barFaint);
    }
    ctx.fillStyle = theme.ink3;
    ctx.font = mono(400, 17);
    ctx.textAlign = 'center';
    ctx.fillText(`${month}月`, cx, chartBaseY + 26);
  });
  ctx.textAlign = 'left';

  // Seasons 4-column strip
  const seasons = (details && details.seasons) || [];
  const sy = chartBaseY + 48;
  const sGap = 14;
  const sW = Math.floor((w - sGap * 3) / 4);
  seasons.forEach((s, idx) => {
    const sx = x + idx * (sW + sGap);
    fillRoundRect(ctx, sx, sy, sW, 74, 8, theme.surface);
    strokeRoundRect(ctx, sx, sy, sW, 74, 8, theme.line, 1);

    ctx.fillStyle = theme.ink;
    ctx.font = serif(700, 22);
    ctx.fillText(`${s.name}季`, sx + 14, sy + 30);

    ctx.textAlign = 'right';
    ctx.fillStyle = theme.ink2;
    ctx.font = mono(600, 18);
    ctx.fillText(`${s.count} ${unit}`, sx + sW - 14, sy + 29);
    ctx.textAlign = 'left';

    fillRoundRect(ctx, sx + 14, sy + 44, sW - 28, 6, 3, theme.surfaceAlt);
    if (s.barPct > 0) {
      fillRoundRect(ctx, sx + 14, sy + 44, Math.max(8, Math.round((sW - 28) * s.barPct / 100)), 6, 3, theme.barFill);
    }
    ctx.fillStyle = theme.ink3;
    ctx.font = mono(400, 15);
    ctx.fillText(`${s.monthsLabel} · ${s.percent}%`, sx + 14, sy + 66);
  });

  return sy + 74;
}

function drawRatingBars(ctx, theme, x, y, w, details, vocab) {
  const unit = (vocab && vocab.unit) || '部';
  ctx.textAlign = 'left';
  ctx.fillStyle = theme.ink3;
  ctx.font = mono(600, 18);
  ctx.fillText('RATINGS  ·  五星评分分布', x, y);

  if (details.tasteGapLabel) {
    ctx.textAlign = 'right';
    ctx.fillStyle = theme.accent;
    ctx.font = cn(600, 18);
    ctx.fillText(details.tasteGapLabel, x + w, y);
    ctx.textAlign = 'left';
  }

  const rows = (details && Array.isArray(details.ratings) && details.ratings.length)
    ? details.ratings
    : [5, 4, 3, 2, 1].map(stars => ({ stars, count: 0, percent: 0 }));
  const maxC = Math.max(1, ...rows.map(r => r.count || 0));

  rows.forEach((row, idx) => {
    const ry = y + 32 + idx * 38;
    ctx.fillStyle = theme.ink;
    ctx.font = mono(700, 19);
    ctx.fillText(`${row.stars}★`, x, ry + 15);

    const tx = x + 46;
    const tw = w - 122;
    fillRoundRect(ctx, tx, ry + 3, tw, 12, 4, theme.surfaceAlt);
    if (row.count > 0) {
      const fw = Math.max(10, Math.round(tw * row.count / maxC));
      fillRoundRect(ctx, tx, ry + 3, fw, 12, 4, row.stars === 5 ? theme.accent : theme.barFill);
    }
    ctx.textAlign = 'right';
    ctx.fillStyle = theme.ink2;
    ctx.font = mono(500, 18);
    ctx.fillText(`${row.count}${unit}`, x + w, ry + 15);
    ctx.textAlign = 'left';
  });

  return y + 32 + 5 * 38;
}

function drawGenreBars(ctx, theme, x, y, w, details, vocab) {
  const unit = (vocab && vocab.unit) || '部';
  const labelTitle = (vocab && vocab.genreLabel) || '偏爱类型';
  ctx.textAlign = 'left';
  ctx.fillStyle = theme.ink3;
  ctx.font = mono(600, 18);
  ctx.fillText(`GENRES  ·  ${labelTitle}`, x, y);

  const rows = ((details && details.genres && details.genres.rows) || []).slice(0, 5);
  if (!rows.length) {
    ctx.fillStyle = theme.ink3;
    ctx.font = cn(400, 20);
    ctx.fillText('暂无分类资料', x, y + 42);
    return y + 222;
  }
  const maxC = Math.max(1, rows[0].count || 1);
  rows.forEach((row, idx) => {
    const ry = y + 32 + idx * 38;
    ctx.fillStyle = theme.ink;
    ctx.font = cn(500, 20);
    ctx.fillText(truncateText(ctx, row.label, 84), x, ry + 15);

    const tx = x + 90;
    const tw = w - 160;
    fillRoundRect(ctx, tx, ry + 3, tw, 12, 4, theme.surfaceAlt);
    const fw = Math.max(10, Math.round(tw * row.count / maxC));
    fillRoundRect(ctx, tx, ry + 3, fw, 12, 4, theme.barFill);

    ctx.textAlign = 'right';
    ctx.fillStyle = theme.ink2;
    ctx.font = mono(500, 18);
    ctx.fillText(`${row.count}${unit}`, x + w, ry + 15);
    ctx.textAlign = 'left';
  });

  return y + 32 + 5 * 38;
}

function drawPersonaAxes(ctx, theme, x, y, w, persona, vocab) {
  const axes = (persona && Array.isArray(persona.axes)) ? persona.axes : [];
  if (!axes.length) return y;

  const axisHeading = (vocab && vocab.mediaType === 'book') ? '阅读口味坐标' : '观影口味坐标';
  ctx.textAlign = 'left';
  ctx.fillStyle = theme.ink3;
  ctx.font = mono(600, 18);
  ctx.fillText(`TASTE AXES  ·  ${axisHeading}`, x, y);

  const cols = axes.length >= 2 ? 2 : 1;
  const gap = 36;
  const colW = Math.floor((w - gap * (cols - 1)) / cols);
  let maxBottom = y;

  axes.forEach((ax, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const axX = x + col * (colW + gap);
    const axY = y + 34 + row * 74;

    ctx.fillStyle = theme.ink;
    ctx.font = cn(600, 20);
    ctx.fillText(ax.name || '', axX, axY);

    ctx.textAlign = 'right';
    ctx.fillStyle = theme.accent;
    ctx.font = mono(600, 18);
    ctx.fillText(ax.valueText || '', axX + colW, axY);
    ctx.textAlign = 'left';

    const trackY = axY + 14;
    fillRoundRect(ctx, axX, trackY, colW, 6, 3, theme.surfaceAlt);
    const pct = Math.max(0, Math.min(100, Number(ax.percent) || 50));
    const dotX = axX + Math.round(colW * pct / 100);
    ctx.beginPath();
    ctx.arc(dotX, trackY + 3, 8, 0, Math.PI * 2);
    ctx.fillStyle = theme.accent;
    ctx.fill();

    ctx.fillStyle = theme.ink3;
    ctx.font = cn(400, 17);
    ctx.fillText(ax.leftLabel || '', axX, trackY + 28);
    ctx.textAlign = 'right';
    ctx.fillText(ax.rightLabel || '', axX + colW, trackY + 28);
    ctx.textAlign = 'left';

    maxBottom = Math.max(maxBottom, trackY + 36);
  });

  return maxBottom;
}

const MAX_WALL_COLS = 16;
const MAX_WALL_ROWS = 32;
const MAX_WALL_POSTERS = MAX_WALL_COLS * MAX_WALL_ROWS; // 512

function fitPosterGrid(count, boxW, boxH, maxColsLimit = MAX_WALL_COLS) {
  const n = Math.max(1, count);
  const aspect = 1.44;
  let best = { cols: 1, rows: n, gap: 10, cardW: 24, cardH: 24 * aspect };
  const maxCols = Math.min(n, maxColsLimit);
  for (let cols = 1; cols <= maxCols; cols++) {
    const rows = Math.ceil(n / cols);
    const gap = cols >= 15 ? 4 : cols >= 10 ? 6 : cols >= 7 ? 8 : 10;
    const wAvail = (boxW - gap * (cols - 1)) / cols;
    const hAvail = (boxH - gap * (rows - 1)) / rows;
    if (wAvail <= 0 || hAvail <= 0) continue;
    const cardW = Math.min(wAvail, hAvail / aspect);
    const cardH = cardW * aspect;
    if (cardW > best.cardW) {
      best = { cols, rows, gap, cardW, cardH };
    }
  }
  best.cardW = Math.floor(best.cardW);
  best.cardH = Math.floor(best.cardH);
  return best;
}

function planEditorialWall(review) {
  const allMovies = (review && review.movies) || [];
  const wallMovies = allMovies.slice(0, MAX_WALL_POSTERS);
  const details = (review && review.details) || {};
  const hasAtlas = Boolean(details.regions && details.regions.rows && details.regions.rows.length);
  const padX = 56;
  const contentW = WIDTH - padX * 2; // 968
  const wallHeadY = hasAtlas ? 720 : 710;
  const matY = wallHeadY + 14;
  const wallPad = 14;
  const wallW = contentW - wallPad * 2; // 940
  const baseMatH = 1294 - matY;
  const baseWallH = baseMatH - wallPad * 2;
  const scale = XHS_WIDTH / WIDTH; // 1.15
  const baseLogicalH = Math.ceil(XHS_HEIGHT / scale); // 1444

  if (!wallMovies.length) {
    return {
      wallMovies, totalCount: allMovies.length, hasAtlas, wallHeadY, matY, matH: baseMatH,
      wallPad, wallW, wallH: baseWallH, grid: null, footerTop: 1306,
      logicalH: baseLogicalH, outW: XHS_WIDTH, outH: XHS_HEIGHT, scale
    };
  }

  const fit = fitPosterGrid(wallMovies.length, wallW, baseWallH, MAX_WALL_COLS);
  // Keep strict 1242x1660 (3:4) when cards stay crisp (>= 48px logical width, ~up to 112 movies);
  // for larger libraries (up to 512 movies), lock 16 cols x up to 32 rows and extend height cleanly!
  if (fit.cardW >= 48) {
    return {
      wallMovies, totalCount: allMovies.length, hasAtlas, wallHeadY, matY, matH: baseMatH,
      wallPad, wallW, wallH: baseWallH, grid: fit, footerTop: 1306,
      logicalH: baseLogicalH, outW: XHS_WIDTH, outH: XHS_HEIGHT, scale
    };
  }

  const cols = MAX_WALL_COLS;
  const gap = 4;
  const cardW = Math.floor((wallW - gap * (cols - 1)) / cols); // 55px
  const cardH = Math.floor(cardW * 1.44); // 79px
  const rows = Math.min(MAX_WALL_ROWS, Math.ceil(wallMovies.length / cols));
  const usedH = rows * cardH + (rows - 1) * gap;
  const matH = usedH + wallPad * 2;
  const footerTop = matY + matH + 12;
  const logicalH = footerTop + 138;
  return {
    wallMovies, totalCount: allMovies.length, hasAtlas, wallHeadY, matY, matH,
    wallPad, wallW, wallH: usedH,
    grid: { cols, rows, gap, cardW, cardH },
    footerTop, logicalH, outW: XHS_WIDTH, outH: Math.round(logicalH * scale), scale
  };
}

// Deterministic size: 1242x1660 (3:4) for split cards & <= ~112 movies; overview extends vertically up to 16x32 (512 movies)
function computeOverviewSize(review, _style = 'editorial', cardId = 'overview') {
  if (isSplitCard(cardId)) return { width: XHS_WIDTH, height: XHS_HEIGHT };
  const plan = planEditorialWall(review);
  return { width: plan.outW, height: plan.outH };
}

// ── Layout A: 纸质特刊（严格 1242×1660 小红书高清 3:4 比例，杂志多栏全内容 + 底部全年海报墙） ──
function drawSectionHead(ctx, theme, num, title, x, y, rightText, rightX, rightColor) {
  ctx.textAlign = 'left';
  ctx.fillStyle = theme.accent;
  ctx.font = mono(700, 14);
  ctx.fillText(num, x, y);
  const numW = ctx.measureText(num).width;

  ctx.fillStyle = theme.ink;
  ctx.font = cn(700, 15);
  ctx.fillText(title, x + numW + 8, y);

  if (rightText) {
    ctx.textAlign = 'right';
    ctx.fillStyle = rightColor || theme.ink3;
    ctx.font = cn(500, 13);
    ctx.fillText(rightText, rightX, y);
    ctx.textAlign = 'left';
  }
}

function drawEditorialPoster(ctx, review, covers, options, style = 'editorial') {
  const theme = THEMES[style] || THEMES.editorial;
  const vocab = getVocab(review);
  const unit = vocab.unit || '部';
  const rhythmUnit = (review.details && review.details.rhythmUnit) || unit;
  const { movies = [], summary, persona, details } = review;
  const padX = 56;
  const contentW = WIDTH - padX * 2; // 968
  const rightColX = WIDTH - padX;    // 1024

  const plan = planEditorialWall(review);
  const scale = plan.scale;
  const logicalH = plan.logicalH;

  ctx.save();
  ctx.scale(scale, scale);

  drawBackground(ctx, theme, WIDTH, logicalH);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  // ── TIER 1: EDITORIAL COVER MASTHEAD & HERO (y: 52..294) ──
  fillRoundRect(ctx, padX, 54, 10, 10, 2, theme.accent);

  ctx.fillStyle = theme.ink;
  ctx.font = serif(700, 22);
  ctx.fillText(theme.id === 'darkroom' ? vocab.archiveTitle : vocab.issueTitle, padX + 18, 67);

  ctx.textAlign = 'right';
  ctx.fillStyle = theme.ink3;
  ctx.font = cn(500, 15.5);
  ctx.fillText(`ISSUE ${summary.year} · ${vocab.headerSub}`, rightColX, 66);
  ctx.textAlign = 'left';

  line(ctx, padX, 80, rightColX, 80, 2, theme.lineStrong);

  // Hero Identity (Left) + Big Count (Right)
  const heroSplitX = rightColX - 240;
  const leftMaxW = heroSplitX - padX - 24;
  const personaTitle = (persona && persona.title) || (vocab.mediaType === 'book' ? '2026 书房慢读行者' : '2026 银幕漫游者');
  ctx.fillStyle = theme.ink;
  ctx.font = serif(700, Array.from(personaTitle).length > 7 ? 44 : 52);
  ctx.fillText(truncateText(ctx, personaTitle, leftMaxW), padX, 140);

  ctx.fillStyle = theme.ink2;
  ctx.font = cn(400, 18.5);
  const quoteLines = wrapLines(ctx, details.editorialQuote || (persona && persona.desc) || '', leftMaxW, 2);
  quoteLines.forEach((ln, i) => ctx.fillText(ln, padX, 172 + i * 26));

  // Subtle keyword tags
  const keywords = (details.keywords || []).slice(0, 4);
  let px = padX;
  const py = quoteLines.length > 1 ? 208 : 190;
  ctx.font = cn(500, 14.5);
  for (const kw of keywords) {
    const label = `# ${String(kw)}`;
    const pw = ctx.measureText(label).width + 18;
    if (px + pw > padX + leftMaxW) break;
    fillRoundRect(ctx, px, py, pw, 25, 4, theme.accentSoft);
    ctx.fillStyle = theme.accent;
    ctx.fillText('#', px + 9, py + 17.5);
    ctx.fillStyle = theme.ink;
    ctx.fillText(String(kw), px + 21, py + 17.5);
    px += pw + 8;
  }

  // Hero Big Count (Right)
  const countStr = String(summary.movieCount || 0);
  ctx.textAlign = 'right';
  ctx.fillStyle = theme.accent;
  ctx.font = serif(700, countStr.length >= 4 ? 82 : 104);
  ctx.fillText(countStr, rightColX, 168);

  ctx.fillStyle = theme.ink;
  ctx.font = cn(600, 18);
  ctx.fillText(`${vocab.itemNoun} · ${details.durationDisplay || ('约 ' + (details.estimatedHours || 0) + 'h')}`, rightColX, 198);

  ctx.fillStyle = theme.ink3;
  ctx.font = mono(500, 15);
  ctx.fillText(
    details.isWeread ? `有效阅读 ${summary.activeDays || 0} 天` : `五星 ${details.fiveStars || 0} ${unit} · ${details.fiveStarRate || 0}%`,
    rightColX,
    222
  );
  ctx.textAlign = 'left';

  // Sleek 4-Item Non-Duplicate Metadata Bar (y: 244..294)
  line(ctx, padX, 246, rightColX, 246, 1, theme.line);
  const subStats = details.isWeread ? [
    { v: `${summary.activeDays || 0} 天`, l: '有效阅读天数' },
    { v: `${(details.genres && details.genres.total) || '—'} 类`, l: '涉猎分类' },
    { v: `${(details.regions && details.regions.total) || '—'} 位`, l: '常读作者' },
    { v: details.yearRangeText || `${summary.movieCount} 本`, l: '笔记 / 书架' }
  ] : [
    { v: `${summary.activeDays || 0} 天`, l: '标记天数' },
    { v: `${details.maxStreak || 0} 天`, l: '最长连续' },
    { v: `${(details.regions && details.regions.total) || '—'}`, l: vocab.regionLabel },
    { v: details.yearRangeText ? details.yearRangeText.replace(/\s*—\s*/, '–') : String(summary.year), l: vocab.mediaType === 'book' ? '出版年份跨度' : '上映年份跨度' }
  ];
  const colW4 = contentW / 4;
  subStats.forEach((st, idx) => {
    const sx = padX + idx * colW4;
    if (idx > 0) line(ctx, sx, 258, sx, 286, 1, theme.line);
    const tx = idx > 0 ? sx + 20 : sx;
    ctx.fillStyle = theme.ink3;
    ctx.font = cn(400, 13.5);
    ctx.fillText(st.l, tx, 275);
    const lw = ctx.measureText(st.l).width;
    ctx.fillStyle = theme.ink;
    ctx.font = serif(700, 19);
    ctx.fillText(truncateText(ctx, st.v, colW4 - lw - 34), tx + lw + 10, 276);
  });

  // ── TIER 2: TWO CLEAN WHITE-PAPER EDITORIAL CARDS (y: 304..664, h: 360) ──
  const cardTop = 304;
  const cardH = 360;
  const cardGap = 20;
  const leftCardW = 474;
  const rightCardW = contentW - leftCardW - cardGap; // 474
  const leftCardX = padX;
  const rightCardX = padX + leftCardW + cardGap;

  // Card 1: Left — 节律、四季、偏爱类型与评分分布
  fillRoundRect(ctx, leftCardX, cardTop, leftCardW, cardH, 10, theme.surface);
  strokeRoundRect(ctx, leftCardX, cardTop, leftCardW, cardH, 10, theme.line, 1);

  const lcPad = 20;
  const lcX = leftCardX + lcPad;
  const lcRight = leftCardX + leftCardW - lcPad;
  const lcW = leftCardW - lcPad * 2; // 434

  const peakLabel = summary.busiestMonth ? `峰值 ${summary.busiestMonth}月 · ${summary.busiestMonthCount || 0}${rhythmUnit}` : '';
  drawSectionHead(ctx, theme, '01', `${vocab.rhythmTitle}`, lcX, cardTop + 30, peakLabel, lcRight, theme.accent);

  // 12-Month Bars
  const largest = Math.max(1, summary.busiestMonthCount || 1);
  const barBaseY = cardTop + 116;
  const maxBarH = 56;
  const step12 = Math.floor(lcW / 12);
  const barW = 14;
  line(ctx, lcX, barBaseY + 1, lcRight, barBaseY + 1, 1, theme.line);
  (summary.monthlyMovieBars || []).forEach(({ month, count }, index) => {
    const cx = lcX + index * step12 + Math.floor(step12 / 2);
    const bx = cx - Math.floor(barW / 2);
    const isPeak = count > 0 && count === largest;
    if (count > 0) {
      const bh = Math.max(5, Math.round(maxBarH * count / largest));
      fillRoundRect(ctx, bx, barBaseY - bh, barW, bh, 3, isPeak ? theme.accent : theme.barFill);
      ctx.fillStyle = isPeak ? theme.accent : theme.ink2;
      ctx.font = mono(isPeak ? 700 : 500, 12);
      ctx.textAlign = 'center';
      ctx.fillText(String(count), cx, barBaseY - bh - 5);
    } else {
      fillRoundRect(ctx, bx, barBaseY - 2, barW, 2, 1, theme.barFaint);
    }
    ctx.fillStyle = isPeak ? theme.ink : theme.ink3;
    ctx.font = mono(isPeak ? 600 : 400, 12);
    ctx.textAlign = 'center';
    ctx.fillText(`${month}月`, cx, barBaseY + 17);
  });
  ctx.textAlign = 'left';

  // Clean 1-line Seasons Strip inside Left Card (no cramped mini boxes!)
  const seasons = (details && details.seasons) || [];
  const maxSeasonC = Math.max(1, ...seasons.map(s => s.count || 0));
  const seasonY = cardTop + 158;
  const sStep = lcW / 4;
  seasons.slice(0, 4).forEach((s, idx) => {
    const sx = lcX + idx * sStep;
    const isTop = s.count > 0 && s.count === maxSeasonC;
    if (idx > 0) line(ctx, sx, seasonY - 11, sx, seasonY + 4, 1, theme.line);
    const cx = sx + sStep / 2;
    ctx.textAlign = 'center';
    ctx.fillStyle = isTop ? theme.accent : theme.ink2;
    ctx.font = cn(isTop ? 700 : 500, 13.5);
    ctx.fillText(`${s.name} ${s.count}${rhythmUnit} (${s.percent}%)`, cx, seasonY);
  });
  ctx.textAlign = 'left';

  // Divider inside Left Card
  const lcMidY = cardTop + 176;
  line(ctx, lcX, lcMidY, lcRight, lcMidY, 1, theme.lineSoft);

  // Bottom half of Left Card: Genres (Left) | Ratings (Right)
  const subColW = 204;
  const subCol2X = lcX + subColW + 26;
  line(ctx, lcX + subColW + 13, lcMidY + 14, lcX + subColW + 13, cardTop + cardH - 18, 1, theme.lineSoft);

  // Genres Top 5
  drawSectionHead(ctx, theme, '02', vocab.genreLabel, lcX, lcMidY + 26, '', lcX + subColW);
  const genreRows = ((details && details.genres && details.genres.rows) || []).slice(0, 5);
  if (genreRows.length) {
    const maxG = Math.max(1, genreRows[0].count || 1);
    genreRows.forEach((row, idx) => {
      const ry = lcMidY + 56 + idx * 27;
      const isTop = idx === 0;
      ctx.fillStyle = isTop ? theme.ink : theme.ink2;
      ctx.font = cn(isTop ? 600 : 500, 14);
      ctx.fillText(truncateText(ctx, row.label, 52), lcX, ry);

      const tx = lcX + 56;
      const tw = subColW - 102;
      fillRoundRect(ctx, tx, ry - 9, tw, 7.5, 4, theme.surfaceAlt);
      fillRoundRect(ctx, tx, ry - 9, Math.max(7, Math.round(tw * row.count / maxG)), 7.5, 4, isTop ? theme.accent : theme.barFill);

      ctx.textAlign = 'right';
      ctx.fillStyle = isTop ? theme.accent : theme.ink2;
      ctx.font = mono(isTop ? 700 : 500, 13);
      ctx.fillText(`${row.count}${unit}`, lcX + subColW, ry);
      ctx.textAlign = 'left';
    });
  } else {
    ctx.fillStyle = theme.ink3;
    ctx.font = cn(400, 14);
    ctx.fillText('暂无分类资料', lcX, lcMidY + 58);
  }

  // Ratings 5★..1★
  drawSectionHead(ctx, theme, '03', '评分分布', subCol2X, lcMidY + 26, '', subCol2X + subColW);
  const ratingRows = (details && Array.isArray(details.ratings) && details.ratings.length)
    ? details.ratings
    : [5, 4, 3, 2, 1].map(stars => ({ stars, count: 0, percent: 0 }));
  const maxR = Math.max(1, ...ratingRows.map(r => r.count || 0));
  ratingRows.slice(0, 5).forEach((row, idx) => {
    const ry = lcMidY + 56 + idx * 27;
    const isFive = row.stars === 5;
    ctx.fillStyle = isFive ? theme.accent : theme.ink;
    ctx.font = mono(700, 14);
    ctx.fillText(`${row.stars}★`, subCol2X, ry);

    const tx = subCol2X + 32;
    const tw = subColW - 82;
    fillRoundRect(ctx, tx, ry - 9, tw, 7.5, 4, theme.surfaceAlt);
    if (row.count > 0) {
      fillRoundRect(ctx, tx, ry - 9, Math.max(7, Math.round(tw * row.count / maxR)), 7.5, 4, isFive ? theme.accent : theme.barFill);
    }

    ctx.textAlign = 'right';
    ctx.fillStyle = isFive && row.count > 0 ? theme.accent : theme.ink2;
    ctx.font = mono(isFive ? 700 : 500, 13);
    ctx.fillText(`${row.count}${unit}`, subCol2X + subColW, ry);
    ctx.textAlign = 'left';
  });

  // Card 2: Right — 私人影展之最 + 2×2 宽敞口味坐标
  fillRoundRect(ctx, rightCardX, cardTop, rightCardW, cardH, 10, theme.surface);
  strokeRoundRect(ctx, rightCardX, cardTop, rightCardW, cardH, 10, theme.line, 1);

  const rcPad = 20;
  const rcX = rightCardX + rcPad;
  const rcRight = rightCardX + rightCardW - rcPad;
  const rcW = rightCardW - rcPad * 2; // 434

  const awards = (details.moments || []).slice(0, 5);
  drawSectionHead(ctx, theme, '04', vocab.awardsTitle, rcX, cardTop + 30, awards.length ? `精选 ${awards.length} 项` : '', rcRight);

  if (awards.length) {
    const rowStep = awards.length <= 4 ? 34 : 29;
    awards.forEach((aw, idx) => {
      const ay = cardTop + 62 + idx * rowStep;
      const tagW = 90;
      fillRoundRect(ctx, rcX, ay - 14.5, tagW, 20, 3, theme.accentSoft);
      ctx.textAlign = 'center';
      ctx.fillStyle = theme.accent;
      ctx.font = cn(600, 12.5);
      ctx.fillText(truncateText(ctx, aw.tag, tagW - 8), rcX + tagW / 2, ay - 0.5);
      ctx.textAlign = 'left';

      const mainText = aw.headline || '';
      const subText = aw.sub || aw.kicker || '';
      const subMaxW = 142;

      if (subText) {
        ctx.textAlign = 'right';
        ctx.fillStyle = theme.ink3;
        ctx.font = cn(400, 12);
        ctx.fillText(truncateText(ctx, subText, subMaxW), rcRight, ay - 0.5);
        ctx.textAlign = 'left';
      }

      ctx.fillStyle = theme.ink;
      ctx.font = cn(600, 14.5);
      const maxValW = subText ? rcW - tagW - subMaxW - 18 : rcW - tagW - 12;
      ctx.fillText(truncateText(ctx, mainText, maxValW), rcX + tagW + 10, ay - 0.5);

      if (idx < awards.length - 1) {
        line(ctx, rcX, ay + Math.floor(rowStep * 0.36), rcRight, ay + Math.floor(rowStep * 0.36), 0.8, theme.lineSoft);
      }
    });
  } else {
    ctx.fillStyle = theme.ink2;
    ctx.font = cn(400, 15);
    ctx.fillText(truncateText(ctx, (persona && persona.desc) || '', rcW), rcX, cardTop + 66);
  }

  // Divider inside Right Card
  const rcMidY = cardTop + 200;
  line(ctx, rcX, rcMidY, rcRight, rcMidY, 1, theme.lineSoft);

  // Bottom half of Right Card: 05 观影/阅读口味坐标 in spacious 2×2 Grid!
  const axisHeading = vocab.mediaType === 'book' ? '阅读口味坐标' : '观影口味坐标';
  drawSectionHead(
    ctx, theme, '05', axisHeading, rcX, rcMidY + 26,
    details.tasteGapLabel ? truncateText(ctx, details.tasteGapLabel, 148) : '',
    rcRight, theme.accent
  );

  const axes = (persona && Array.isArray(persona.axes)) ? persona.axes.slice(0, 4) : [];
  if (axes.length) {
    const axGapX = 24;
    const axColW = Math.floor((rcW - axGapX) / 2); // 205
    axes.forEach((ax, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const axX = rcX + col * (axColW + axGapX);
      const ay = rcMidY + 56 + row * 56; // 56px generous row height -> ZERO overlap!

      ctx.fillStyle = theme.ink;
      ctx.font = cn(600, 13.5);
      ctx.fillText(truncateText(ctx, ax.name || '', 72), axX, ay);

      ctx.textAlign = 'right';
      ctx.fillStyle = theme.accent;
      ctx.font = mono(600, 12);
      ctx.fillText(truncateText(ctx, ax.valueText || '', axColW - 70), axX + axColW, ay);
      ctx.textAlign = 'left';

      const trackY = ay + 9;
      fillRoundRect(ctx, axX, trackY, axColW, 4, 2, theme.surfaceAlt);
      line(ctx, axX + axColW / 2, trackY - 2, axX + axColW / 2, trackY + 6, 1, theme.line);

      const pct = Math.max(0, Math.min(100, Number(ax.percent) || 50));
      const dotX = axX + Math.round(axColW * pct / 100);
      ctx.beginPath();
      ctx.arc(dotX, trackY + 2, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = theme.surface;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(dotX, trackY + 2, 4, 0, Math.PI * 2);
      ctx.fillStyle = theme.accent;
      ctx.fill();

      ctx.fillStyle = theme.ink3;
      ctx.font = cn(400, 11);
      ctx.fillText(ax.leftLabel || '', axX, trackY + 18);
      ctx.textAlign = 'right';
      ctx.fillText(ax.rightLabel || '', axX + axColW, trackY + 18);
      ctx.textAlign = 'left';
    });
  } else {
    ctx.fillStyle = theme.ink2;
    ctx.font = cn(400, 14.5);
    const dLines = wrapLines(ctx, (persona && persona.desc) || '', rcW, 3);
    dLines.forEach((ln, i) => ctx.fillText(ln, rcX, rcMidY + 58 + i * 24));
  }

  // Clean Typographic Atlas Line (y: 676..696) — zero noisy pill clutter
  const regionRows = ((details && details.regions && details.regions.rows) || []).slice(0, 7);
  let wallHeadY = 710;
  if (regionRows.length) {
    const atlasLabel = details.isWeread ? '常读作者' : vocab.regionLabel;
    ctx.fillStyle = theme.accent;
    ctx.font = cn(600, 13.5);
    ctx.fillText(atlasLabel, padX, 689);
    const lw = ctx.measureText(atlasLabel).width;
    const atlasText = regionRows.map(r => `${r.label} ${r.count}`).join('   ·   ');
    ctx.fillStyle = theme.ink2;
    ctx.font = cn(400, 13.5);
    ctx.fillText(truncateText(ctx, atlasText, contentW - lw - 16), padX + lw + 14, 689);
    wallHeadY = 720;
  }

  // ── TIER 3: GRAND FULL POSTER WALL (up to 16 cols x 32 rows = 512 movies) ──
  const wallTitle = `${summary.year} 全部${vocab.mediaType === 'book' ? '书籍' : '电影'}海报墙`;
  const wallCountText = plan.totalCount > plan.wallMovies.length
    ? `收录前 ${plan.wallMovies.length} / 共 ${plan.totalCount} ${unit}`
    : `共 ${plan.totalCount} ${unit} · 完整收录`;
  drawSectionHead(
    ctx, theme, '06',
    wallTitle,
    padX, plan.wallHeadY,
    wallCountText,
    rightColX, theme.ink2
  );

  const matX = padX;
  const matY = plan.matY;
  const matW = contentW;
  const matH = plan.matH;
  fillRoundRect(ctx, matX, matY, matW, matH, 10, theme.surface);
  strokeRoundRect(ctx, matX, matY, matW, matH, 10, theme.line, 1);

  const wallPad = plan.wallPad;
  const wallX = matX + wallPad;
  const wallY = matY + wallPad;
  const wallW = plan.wallW;
  const wallH = plan.wallH;

  if (plan.wallMovies.length && plan.grid) {
    const grid = plan.grid;
    const usedW = grid.cols * grid.cardW + (grid.cols - 1) * grid.gap;
    const usedH = grid.rows * grid.cardH + (grid.rows - 1) * grid.gap;
    const offsetX = wallX + Math.floor((wallW - usedW) / 2);
    const offsetY = wallY + Math.floor((wallH - usedH) / 2);
    const radius = grid.cardW >= 80 ? 6 : grid.cardW >= 50 ? 4 : 3;

    plan.wallMovies.forEach((movie, idx) => {
      const col = idx % grid.cols;
      const row = Math.floor(idx / grid.cols);
      const fx = offsetX + col * (grid.cardW + grid.gap);
      const fy = offsetY + row * (grid.cardH + grid.gap);

      drawCover(ctx, covers[movie.key], fx, fy, grid.cardW, grid.cardH, {
        r: radius,
        s: 1,
        shadow: false,
        hairline: true,
        title: movie.title
      });

      if (movie.rating === 5 && grid.cardW >= 54) {
        const dotR = grid.cardW >= 92 ? 5.5 : 4;
        ctx.beginPath();
        ctx.arc(fx + grid.cardW - dotR - 5, fy + dotR + 5, dotR + 1.2, 0, Math.PI * 2);
        ctx.fillStyle = theme.surface;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(fx + grid.cardW - dotR - 5, fy + dotR + 5, dotR, 0, Math.PI * 2);
        ctx.fillStyle = theme.accent;
        ctx.fill();
      }
    });
  }

  // ── FOOTER — cleanly inside archival frame ──
  drawFooter(ctx, theme, padX, plan.footerTop, summary, personaTitle, options, vocab);
  ctx.restore();
}

// ── Layout B: 暗房胶片（35mm 放映厅居中剧场风，截然不同的版式结构，呈现全部内容） ──
function drawDarkroomPoster(ctx, review, covers, options) {
  const theme = THEMES.darkroom;
  const vocab = getVocab(review);
  const { summary, persona, details } = review;
  const { width, height } = computeOverviewSize(review, 'darkroom');
  const padX = 84;
  const contentW = width - padX * 2;
  const cx = width / 2;
  const rightColX = width - padX;

  drawBackground(ctx, theme, width, height);
  ctx.textBaseline = 'alphabetic';

  // 1. Centered Cinema Title Header
  ctx.textAlign = 'center';
  ctx.fillStyle = theme.accent;
  ctx.font = mono(600, 19);
  ctx.fillText(`${vocab.archiveTitle}  ·  PRIVATE ARCHIVE`, cx, 90);

  line(ctx, padX, 110, rightColX, 110, 1, theme.lineStrong);

  ctx.fillStyle = theme.ink2;
  ctx.font = cn(500, 22);
  ctx.fillText(vocab.headerSub, cx, 154);

  const personaTitle = (persona && persona.title) || '2026 银幕漫游者';
  ctx.fillStyle = theme.ink;
  ctx.font = serif(700, Array.from(personaTitle).length > 7 ? 60 : 72);
  ctx.fillText(truncateText(ctx, personaTitle, contentW), cx, 232);

  line(ctx, cx - 44, 256, cx + 44, 256, 2, theme.accent);

  ctx.fillStyle = theme.ink2;
  ctx.font = cn(400, 24);
  const qLines = wrapLines(ctx, details.editorialQuote || '', contentW - 60, 2);
  qLines.forEach((ln, i) => ctx.fillText(ln, cx, 298 + i * 36));

  if (persona && persona.desc) {
    ctx.fillStyle = theme.ink3;
    ctx.font = cn(400, 21);
    ctx.fillText(truncateText(ctx, persona.desc, contentW - 40), cx, 370);
  }
  ctx.textAlign = 'left';

  // 2. 35mm Filmstrip Banner (Three Acts framed inside dark filmstrip with sprockets)
  let y = 402;
  const stripH = 382;
  fillRoundRect(ctx, padX, y, contentW, stripH, 10, '#09090B');
  strokeRoundRect(ctx, padX, y, contentW, stripH, 10, theme.lineStrong, 1.5);
  filmHoles(ctx, padX + 18, y + 12, contentW - 36, false, 24, 12, 22, '#24232A');
  filmHoles(ctx, padX + 18, y + stripH - 24, contentW - 36, false, 24, 12, 22, '#24232A');

  const gallery = (details.hero && details.hero.length ? details.hero : details.gallery || []).slice(0, 3);
  if (gallery.length) {
    const gGap = 26;
    const cardW = Math.min(220, Math.floor((contentW - 60 - gGap * (gallery.length - 1)) / gallery.length));
    const cardH = 266;
    const startX = padX + Math.floor((contentW - (cardW * gallery.length + gGap * (gallery.length - 1))) / 2);
    const fy = y + 40;
    gallery.forEach((movie, idx) => {
      const fx = startX + idx * (cardW + gGap);
      drawCover(ctx, covers[movie.key], fx, fy, cardW, cardH, { r: 6, s: 1, shadow: false, hairline: true, title: movie.title });
      if (movie.roleLabel) {
        ctx.font = cn(600, 15);
        const rw = Math.min(cardW - 14, ctx.measureText(movie.roleLabel).width + 18);
        fillRoundRect(ctx, fx + 8, fy + 8, rw, 26, 4, 'rgba(10, 10, 12, 0.84)');
        ctx.fillStyle = movie.roleLabel === '年度挚爱' ? theme.accent : theme.ink;
        ctx.fillText(movie.roleLabel, fx + 17, fy + 26);
      }
      ctx.fillStyle = theme.ink;
      ctx.font = cn(500, 19);
      ctx.textAlign = 'center';
      ctx.fillText(truncateText(ctx, movie.title, cardW), fx + cardW / 2, fy + cardH + 30);
    });
    ctx.textAlign = 'left';
  }
  y += stripH + 28;

  // 3. 6-Metric Cinema Dossier (3×2 dark tiles)
  const stats = getStatItems(summary, details, vocab);
  const cellGap = 14;
  const cellW = Math.floor((contentW - cellGap * 2) / 3);
  const cellH = 98;
  stats.forEach((st, idx) => {
    const col = idx % 3;
    const row = Math.floor(idx / 3);
    const sx = padX + col * (cellW + cellGap);
    const sy = y + row * (cellH + 12);
    fillRoundRect(ctx, sx, sy, cellW, cellH, 8, theme.surface);
    strokeRoundRect(ctx, sx, sy, cellW, cellH, 8, idx === 0 ? theme.lineStrong : theme.line, 1);

    ctx.fillStyle = idx === 0 ? theme.accent : theme.ink;
    ctx.font = serif(700, 29);
    ctx.fillText(truncateText(ctx, st.value, cellW - 24), sx + 16, sy + 38);

    ctx.fillStyle = theme.ink2;
    ctx.font = cn(500, 18);
    ctx.fillText(st.label, sx + 16, sy + 64);

    ctx.fillStyle = theme.ink3;
    ctx.font = cn(400, 16);
    ctx.fillText(truncateText(ctx, st.sub, cellW - 24), sx + 16, sy + 88);
  });
  y += cellH * 2 + 12 + 32;

  // 4. Screening Program: All 2026 Private Cinema Awards (Single-Column Program List!)
  const awards = (details.moments || []).slice(0, 6);
  if (awards.length) {
    line(ctx, padX, y, rightColX, y, 1, theme.line);
    y += 34;
    ctx.fillStyle = theme.accent;
    ctx.font = mono(600, 18);
    ctx.fillText(`SCREENING PROGRAM  ·  ${vocab.awardsTitle}`, padX, y);
    y += 20;

    const rowH = 104;
    awards.forEach((item, idx) => {
      const ry = y + idx * (rowH + 12);
      fillRoundRect(ctx, padX, ry, contentW, rowH, 8, theme.surface);
      strokeRoundRect(ctx, padX, ry, contentW, rowH, 8, theme.line, 1);

      // Program number
      ctx.fillStyle = theme.ink3;
      ctx.font = mono(700, 22);
      ctx.fillText('0' + (idx + 1), padX + 20, ry + 42);

      // Award tag + title
      ctx.fillStyle = theme.accent;
      ctx.font = cn(600, 19);
      ctx.fillText(item.tag, padX + 68, ry + 34);

      ctx.textAlign = 'right';
      ctx.fillStyle = theme.ink2;
      ctx.font = cn(500, 18);
      ctx.fillText(item.kicker, rightColX - 20, ry + 34);
      ctx.textAlign = 'left';

      ctx.fillStyle = theme.ink;
      ctx.font = serif(700, 26);
      ctx.fillText(truncateText(ctx, item.headline, 340), padX + 68, ry + 74);

      ctx.fillStyle = theme.ink3;
      ctx.font = cn(400, 18);
      ctx.fillText(truncateText(ctx, item.note, contentW - 430), padX + 414, ry + 73);
    });
    y += awards.length * (rowH + 12) + 22;
  }

  // 5. Rhythm & Seasons
  line(ctx, padX, y, rightColX, y, 1, theme.line);
  y += 34;
  y = drawRhythmAndSeasons(ctx, theme, padX, y, contentW, summary, details, vocab) + 32;

  // 6. Dual-Column: Genres | Ratings
  line(ctx, padX, y, rightColX, y, 1, theme.line);
  y += 34;
  const halfGap = 40;
  const halfW = Math.floor((contentW - halfGap) / 2);
  const gEnd = drawGenreBars(ctx, theme, padX, y, halfW, details, vocab);
  line(ctx, padX + halfW + halfGap / 2, y - 6, padX + halfW + halfGap / 2, gEnd - 8, 1, theme.line);
  const rEnd = drawRatingBars(ctx, theme, padX + halfW + halfGap, y, halfW, details, vocab);
  y = Math.max(gEnd, rEnd) + 24;

  // 7. Regions
  const regions = (details.regions && details.regions.rows) || [];
  if (regions.length) {
    const regTitle = details.isWeread ? '常读作者' : vocab.regionLabel;
    const regUnit = details.isWeread ? '位' : '个';
    ctx.fillStyle = theme.ink3;
    ctx.font = mono(600, 17);
    ctx.fillText(`REGIONS  ·  ${regTitle}（共 ${details.regions.total} ${regUnit}）`, padX, y);
    y += 18;
    let rx = padX;
    ctx.font = cn(500, 19);
    for (const r of regions.slice(0, 6)) {
      const label = `${r.label} ${r.count}`;
      const rw = ctx.measureText(label).width + 26;
      if (rx + rw > rightColX) break;
      fillRoundRect(ctx, rx, y, rw, 36, 6, theme.surface);
      strokeRoundRect(ctx, rx, y, rw, 36, 6, theme.line, 1);
      ctx.fillStyle = theme.ink;
      ctx.fillText(label, rx + 13, y + 24);
      rx += rw + 10;
    }
    y += 64;
  }

  // 8. Persona Axes
  if (persona && persona.axes && persona.axes.length) {
    line(ctx, padX, y, rightColX, y, 1, theme.line);
    y += 32;
    y = drawPersonaAxes(ctx, theme, padX, y, contentW, persona, vocab) + 24;
  }

  // 9. Footer
  drawFooter(ctx, theme, padX, Math.max(y + 18, height - 148), summary, personaTitle, options, vocab);
}

function drawAnnualOverview(ctx, review, covers = {}, style = 'editorial', options = {}) {
  if (options && (options.card === 'overview' || isSplitCard(options.card))) {
    const theme = THEMES[style] || THEMES.editorial;
    return drawOverviewCard(ctx, theme, review, covers, options.card, options, {
      XHS_WIDTH, XHS_HEIGHT, wallPlan: options.card === 'overview' ? planEditorialWall(review) : null
    });
  }
  return drawEditorialPoster(ctx, review, covers, options, style);
}

module.exports = {
  WIDTH, HEIGHT, XHS_WIDTH, XHS_HEIGHT, MAX_WALL_COLS, MAX_WALL_ROWS, MAX_WALL_POSTERS,
  THEMES, OVERVIEW_PALETTES, OVERVIEW_CARDS, SPLIT_CARD_IDS, isSplitCard, getCoverStories, getCardMovies,
  computeOverviewSize, drawAnnualOverview
};
