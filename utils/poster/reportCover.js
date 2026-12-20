const { cn, serif, mono } = require('./tokens');
const { drawCover, rotated, withShadow } = require('./kit');

// 封面使用 1080 × 1440 的设计坐标，在外层统一映射到导出尺寸。
const COVER_STYLES = [
  { id: 'cinema', name: '光影漫游' },
  { id: 'festival', name: '独立电影节' },
  { id: 'journal', name: '清透手札' }
];

function gradient(ctx, y, end, stops) {
  const g = ctx.createLinearGradient(0, y, 0, end);
  for (const [at, color] of stops) g.addColorStop(at, color);
  ctx.fillStyle = g;
  ctx.fillRect(0, y, 1080, end - y);
}

function glow(ctx, x, y, radius, color) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
  g.addColorStop(0, color);
  // Canvas 按直通道插值，透明黑会在浅色底上留下灰圈。
  const rgb = color[0] === '#' ? color.slice(1).match(/../g).map(c => parseInt(c, 16)) : color.slice(5).split(',').slice(0, 3);
  g.addColorStop(1, 'rgba(' + rgb.join(',') + ',0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 1080, 1440);
}

// 在铺底之前直接缩绘已加载的图片。按色相累加饱和度，避免大片黑白字幕把色彩平均成灰色。
function samplePoster(ctx, node) {
  if (!node || !ctx.getImageData) return null;
  ctx.save();
  try {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(node, 0, 0, 24, 32);
    const { data } = ctx.getImageData(0, 0, 24, 32);
    const bins = Array.from({ length: 12 }, () => ({ weight: 0, rgb: [0, 0, 0] }));
    let top = 0, bottom = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const hi = Math.max(r, g, b);
      const chroma = hi - Math.min(r, g, b);
      const row = Math.floor(i / 96);
      const detail = Math.min(hi, 255 - hi) + chroma;
      if (row >= 3 && row < 14) top += detail;
      if (row >= 18 && row < 29) bottom += detail;
      if (chroma < 32 || hi < 72 || data[i + 3] < 128) continue;
      const hue = hi === r ? (g - b) / chroma : hi === g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma;
      const bin = bins[(Math.round(hue * 2) + 12) % 12];
      const weight = chroma * chroma;
      bin.weight += weight;
      for (let j = 0; j < 3; j++) bin.rgb[j] += data[i + j] * weight;
    }
    const main = bins.reduce((a, b) => a.weight > b.weight ? a : b);
    const color = main.weight ? main.rgb.map(c => Math.round(c / main.weight)) : null;
    const focusY = bottom > top * 1.45 ? 1 : top > bottom * 1.2 ? 0.05 : 0.4;
    return { color, focusY };
  } catch (_) {
    return null;
  } finally {
    ctx.restore();
  }
}

// 按整行宽度缩放标题，避免长片名或四位数挤掉结尾。
function titleLine(ctx, label, text, x, y, font, size, ink, maxWidth, align = 'left') {
  ctx.font = font(size);
  const scale = Math.min(1, maxWidth / ctx.measureText(text).width);
  label(ctx, text, x, y, font(size * scale), ink, align);
}

function cinemaShade(t, color) {
  const rgb = t.id === 'editorial' ? color || [72, 118, 231]
    : t.accent.slice(1).match(/../g).map(c => parseInt(c, 16));
  return (k, a = 1) => 'rgba(' + rgb.map((c, i) => Math.min(255, Math.round(c * k) + [8, 9, 22][i])).join(',') + ',' + a + ')';
}

function festivalColors(t) {
  return t.id === 'editorial' ? ['#1425CC', '#E0FF47', '#FF6230']
    : t.dark ? [t.bgTop, t.accent, '#FAF7FF'] : [t.accent, '#F3FDFF', '#F9E659'];
}

function journalBackground(ctx, t) {
  const light = t.id === 'editorial';
  const ink = light ? '#253D58' : t.ink;
  const accent = light ? '#315ADA' : t.accent;
  gradient(ctx, 0, 1440, [[0, light ? '#BBDDFB' : t.bgTop], [0.55, light ? '#E5F7FF' : t.surface], [1, light ? '#D3EDEB' : t.bgBottom]]);
  glow(ctx, 68, 536, 696, light ? '#F5F7FF' : t.bgBottom);
  glow(ctx, 1090, 945, 683, light ? '#D6C8FF' : t.accentSoft);
  glow(ctx, 770, 159, 473, light ? '#D2FAEF' : t.surfaceAlt);
  return { ink, accent };
}

function cinema(ctx, p) {
  const { films, story, covers, t, year, book, label, artwork } = p;
  const hero = films[0];
  const node = covers[hero.key];
  const sample = samplePoster(ctx, node) || {};
  const shade = cinemaShade(t, sample.color);
  const ink = '#ffffff';
  const base = shade(0.17);
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, 1080, 1440);
  if (node) {
    drawCover(ctx, node, 0, 0, 1080, 932, { r: 0, hairline: false, shadow: false, focusY: sample.focusY });
  } else {
    glow(ctx, 460, 438, 658, shade(1));
    rotated(ctx, 540, 481, -5, () => artwork(ctx, hero, null, -220, -313, 440, 626, 0));
  }
  gradient(ctx, 0, 355, [[0, 'rgba(2,5,17,.76)'], [1, 'rgba(2,5,17,0)']]);
  gradient(ctx, 553, 932, [[0, shade(0.17, 0)], [0.58, shade(0.17, 0.75)], [1, base]]);
  ctx.fillStyle = base;
  ctx.fillRect(0, 932, 1080, 508);
  glow(ctx, 1168, 1360, 925, shade(1.11, 0.82));
  glow(ctx, 335, 1750, 830, shade(0.71, 0.72));
  label(ctx, year + (book ? '    我的年度书单' : '    我的年度影单'), 73, 95, cn(500, 35), ink);
  const count = p.count;
  const poetic = ['stars', 'days', 'rating'].includes(story.id);
  const first = poetic ? (book ? '这一年，我在书里' : '这一年，我在电影里') : story.first.join('');
  const second = poetic ? '过了 ' + count + ' 种人生' : story.second.join('');
  titleLine(ctx, label, first, 68, 883, size => serif(500, size), 83, ink, 952);
  titleLine(ctx, label, second, 66, 1024, size => serif(600, size), 120, ink, 952);
  const caption = (poetic || p.hideTitle) ? p.caption : !count ? hero.title : '《' + hero.title + '》' + (hero.year ? '   ' + hero.year : '');
  label(ctx, caption, 73, 1201, cn(400, 38), 'rgba(255,255,255,.9)', 'left', 934);
  return 'rgba(255,255,255,.7)';
}

function festival(ctx, p) {
  const { t, book, films, covers, year, label, artwork } = p;
  const [blue, lime, punch] = festivalColors(t);
  ctx.fillStyle = blue;
  ctx.fillRect(0, 0, 1080, 1440);
  label(ctx, book ? '我的私人书展' : '我的私人影展', 54, 111, cn(800, 83), lime);
  label(ctx, year, 1024, 112, cn(700, 82), lime, 'right');

  // 大数字的字框取决于系统字体。按实际宽度缩放，保留一至四位数的视觉重心。
  const digits = String(p.count || p.days || year);
  ctx.save();
  ctx.font = '900 690px "Arial Black", "Helvetica Neue", Arial, sans-serif';
  ctx.fillStyle = lime;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const spacing = 38;
  const width = Array.from(digits).reduce((n, ch) => n + ctx.measureText(ch).width - spacing, spacing);
  const scale = Math.min(1.68, 997 / width);
  ctx.translate((1080 - width * scale) / 2 - 15, 673);
  ctx.scale(scale, 0.96);
  for (const ch of digits) {
    ctx.fillText(ch, 0, 0);
    ctx.translate(ctx.measureText(ch).width - spacing, 0);
  }
  ctx.restore();

  rotated(ctx, 540, 945, -8, () => {
    const list = films.slice(0, 4);
    const step = list.length === 1 ? 1240 : list.length === 2 ? 613 : list.length === 3 ? 412 : 302;
    ctx.fillStyle = '#101019';
    ctx.fillRect(-650, -237, 1300, 474);
    ctx.fillStyle = lime;
    for (let x = -630; x < 640; x += 48) {
      ctx.fillRect(x, -224, 25, 16);
      ctx.fillRect(x, 208, 25, 16);
    }
    list.forEach((m, i) => {
      const x = (i - list.length / 2) * step + 6;
      const node = covers[m.key];
      if (node) drawCover(ctx, node, x, -193, step - 12, 386, { shadow: false, r: 0, hairline: false, focusY: 0.65 });
      else if (step <= 420) artwork(ctx, m, null, x, -193, step - 12, 386, i);
      else {
        ctx.fillStyle = '#192131';
        ctx.fillRect(x, -193, step - 12, 386);
        label(ctx, p.hideTitle ? String(m.year || year) : m.title, x + step / 2, 0, serif(600, 62), lime, 'center', Math.min(920, step - 108));
      }
    });
  });

  rotated(ctx, 885, 704, 10, () => {
    ctx.fillStyle = punch;
    ctx.beginPath();
    for (let i = 0; i < 44; i++) {
      const angle = i * Math.PI / 22;
      const r = i % 2 ? 132 : 152;
      ctx.lineTo(r * Math.cos(angle), r * Math.sin(angle));
    }
    ctx.closePath();
    ctx.fill();
    const unit = p.count ? (book ? '本书' : '部电影') : (p.days ? '天' : '年');
    label(ctx, unit, 0, 0, cn(800, 58), '#131423', 'center');
  });
  const sub = p.story.id === 'days' ? p.story.first.join('') : p.story.second.join('');
  titleLine(ctx, label, sub, 1016, 1255, size => cn(700, size), 66, lime, 874, 'right');
  return lime;
}

function inkYear(ctx, year, color) {
  if (String(year) !== '2026') {
    ctx.font = 'italic 128px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = color;
    ctx.fillText(String(year), 540, 229);
    return;
  }
  // 手写年款，单位是笔迹自身的坐标。
  rotated(ctx, 535, 182, -5, () => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const x of [-231, -27]) {
      ctx.moveTo(x, -20);
      ctx.bezierCurveTo(x + 53, -116, x + 164, -74, x + 21, 26);
      ctx.bezierCurveTo(x - 61, 82, x - 8, 34, x + 75, 46);
    }
    ctx.moveTo(-55, -51);
    ctx.bezierCurveTo(-102, -94, -174, 53, -121, 49);
    ctx.bezierCurveTo(-81, 47, -24, -81, -71, -53);
    ctx.moveTo(233, -94);
    ctx.bezierCurveTo(177, -101, 72, 55, 127, 64);
    ctx.bezierCurveTo(193, 71, 225, -67, 119, 17);
    ctx.stroke();
  });
}

function journal(ctx, p) {
  const { t, year, book, films, covers, label, artwork } = p;
  const { ink, accent } = journalBackground(ctx, t);
  inkYear(ctx, year, accent);
  // 手绘的四角星跟随年款配色。
  ctx.fillStyle = accent;
  for (const [x, y, r] of [[234, 245, 27], [191, 278, 11], [822, 151, 17]]) {
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.quadraticCurveTo(x + 2, y - 2, x + r, y);
    ctx.quadraticCurveTo(x + 2, y + 2, x, y + r);
    ctx.quadraticCurveTo(x - 2, y + 2, x - r, y);
    ctx.quadraticCurveTo(x - 2, y - 2, x, y - r);
    ctx.fill();
  }
  label(ctx, book ? '我 的 阅 读 手 札' : '我 的 电 影 手 札', 540, 365, serif(500, 72), ink, 'center');
  const list = films.slice(0, 3);
  const width = list.length === 1 ? 360 : list.length === 2 ? 353 : 282;
  const height = Math.round(width * 1.42);
  list.forEach((m, i) => {
    const offset = i - (list.length - 1) / 2;
    const x = 540 + offset * (width + 53);
    const y = 723 + Math.abs(offset) * 48;
    rotated(ctx, x, y, offset * 5 - 1.6, () => {
      withShadow(ctx, { color: 'rgba(35,69,101,.23)', blur: 38, y: 18 }, 1, () => {
        ctx.fillStyle = '#FFF';
        ctx.fillRect(-width / 2 - 13, -height / 2 - 13, width + 26, height + (p.hideTitle ? 26 : 87));
      });
      artwork(ctx, m, covers[m.key], -width / 2, -height / 2, width, height, i);
      if (!p.hideTitle) label(ctx, m.title, 0, height / 2 + 36, serif(500, 25), '#34455A', 'center', width - 16);
    });
  });
  titleLine(ctx, label, p.caption, 540, 1183, size => serif(500, size), 50, ink, 960, 'center');
  return t.dark ? t.ink2 : '#4F6279';
}

function drawReportCover(ctx, t, review, covers, story, options, helpers) {
  const { label } = helpers;
  const book = review.vocab.mediaType === 'book';
  const count = review.movies.length;
  const year = review.summary.year;
  if (options.hideScore && ['stars', 'rating'].includes(story.id)) {
    story = { ...story, id: 'days', second: [review.summary.activeDays, book ? ' 天在读书' : ' 天在看电影'] };
  }
  const found = story.movies.filter(m => covers[m.key]);
  const keepYears = story.id === 'classic' || story.id === 'span';
  const works = found.length && !keepYears ? found : story.movies;
  const films = works.length ? works : [{ title: review.persona.title, year }];
  const unit = book ? '本' : '部';
  const caption = story.id === 'stars'
    ? count + ' ' + (book ? '本书' : '部电影') + '，' + review.details.fiveStars + ' ' + unit + '五星'
    : story.first.join('') + '，' + story.second.join('');
  const draw = options.coverStyle === 'festival' ? festival : options.coverStyle === 'journal' ? journal : cinema;
  const color = draw(ctx, { ...helpers, t, covers, films, book, count, year, caption, story, days: review.summary.activeDays });
  reportFooter(ctx, options, label, color);
}

function reportFooter(ctx, options, label, color) {
  label(ctx, options.pageNo, 65, 1380, mono(400, 23), color);
  if (!options.hideWatermark) label(ctx, '标记吧 · 小程序制作', 540, 1380, cn(400, 23), color, 'center');
  if (options.qrImage) ctx.drawImage(options.qrImage, 936, 1322, 88, 88);
}

module.exports = {
  COVER_STYLES, drawReportCover, reportFooter, cinemaShade, festivalColors, journalBackground,
  gradient, glow, samplePoster, inkYear
};
