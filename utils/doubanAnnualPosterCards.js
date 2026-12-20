const { drawCover, line } = require('./poster/kit');
const { drawReportCover, reportFooter } = require('./poster/reportCover');
const { serif, mono } = require('./poster/tokens');
const { ellipsis, wrapLines } = require('./poster/text');

const {
  WALL_SIZE, rankedMovies, uniqueArt, favoritePages, privateAwards, wallMovies,
  innerTheme, drawFavorites, drawAwards
} = require('./poster/reportHighlights');

const { tastePicks, drawRhythm, drawTaste, drawWall, drawOverview } = require('./poster/reportAtlas');

const OVERVIEW_CARDS = [
  { id: 'cover', name: '封面' },
  { id: 'favorites', name: '挚爱' },
  { id: 'awards', name: '颁奖' },
  { id: 'rhythm', name: '日历' },
  { id: 'taste', name: '偏爱' },
  { id: 'wall', name: '全景' },
  { id: 'overview', name: '总览', extra: true }
];
const SPLIT_CARD_IDS = OVERVIEW_CARDS.filter(c => !c.extra).map(c => c.id);
const W = 1080;

// 面板、页脚和批量导出均使用同一份目录。仅有阅读统计时不生成空书单和奖项页。
function issuePlan(review) {
  const count = review.movies.length;
  const favorites = favoritePages(review);
  const counts = { favorites: favorites.length, wall: Math.ceil(count / WALL_SIZE) };
  const cards = count ? OVERVIEW_CARDS : OVERVIEW_CARDS.filter(c => ['cover', 'rhythm', 'taste', 'overview'].includes(c.id));
  const pages = cards.filter(c => !c.extra).flatMap(({ id }) =>
    Array.from({ length: counts[id] || 1 }, (_, pageIndex) => ({ card: id, pageIndex }))
  );
  return { cards, pages, counts, favorites };
}

function isSplitCard(cardId) {
  return SPLIT_CARD_IDS.includes(cardId);
}

function getCardMovies(review, cardId, storyId, pageIndex = 0, plan, hideScore = false) {
  const { movies = [] } = review;
  if (cardId === 'rhythm') return [];
  if (cardId === 'taste') return tastePicks(review);
  if (cardId === 'favorites') return (plan ? plan.favorites : favoritePages(review))[pageIndex] || [];
  if (cardId === 'awards') return privateAwards(review).map(item => item.movie);
  if (cardId === 'wall') return wallMovies(review, pageIndex);
  if (cardId !== 'cover') return movies;
  return coverStory(review, storyId, hideScore).movies;
}

function label(ctx, value, x, y, font, color, align = 'left', maxWidth) {
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  const str = String(value);
  ctx.fillText(maxWidth ? ellipsis(str, maxWidth, s => ctx.measureText(s).width) : str, x, y);
}

// 只提供记录能支撑的主题。标题与作品共用同一份选择，避免切换主题后配图仍是另一份片单。
function getCoverStories(review, hideScore = false) {
  const { summary: s, details: d, movies, vocab } = review;
  const book = vocab && vocab.mediaType === 'book';
  const unit = book ? '本' : '部';
  const count = movies.length;
  const first = [book ? '读了' : '看了', count, book ? '本书' : '部电影'];
  const ranked = rankedMovies(review);
  const stories = [];
  function add(id, name, line1, line2, items) {
    stories.push({ id, name, first: line1, second: line2, movies: uniqueArt(items, 6) });
  }
  if (d.isWeread) {
    // 微信读书沿用报告的 fiveStars 字段表示完读数。
    const days = s.activeDays ? ['有', s.activeDays, '天在读书'] : ['我的阅读时光'];
    if (d.fiveStars) add('finished', '完读', days, ['读完了', d.fiveStars, '本'], ranked.filter(m => m.finishReading));
    const hasTime = d.durationDisplay && !d.durationDisplay.startsWith('约');
    const line = count ? ['翻过', count, '本书'] : ['我的阅读手记'];
    add('time', hasTime ? '时长' : '书架', days, hasTime ? [d.durationDisplay] : line, ranked);
    return stories;
  }
  if (count <= 1) {
    add('first', '开篇', [book ? '这一年的书' : '这一年的电影'], count ? ['从这' + unit + '开始'] : ['等一个开场'], movies);
    return stories;
  }
  if (!hideScore && d.fiveStars) {
    const line = d.fiveStars === count ? ['每一' + unit + '都是五星']
      : [d.fiveStars * 4 < d.ratedCount ? '只给了' : '给了', d.fiveStars, unit + '五星'];
    add('stars', '五星', first, line, movies.filter(m => m.rating === 5).reverse());
  } else if (!hideScore && d.ratedCount === count) {
    add('rating', '评分', first, ['没有一' + unit + '五星'], ranked);
  }
  const genre = d.genres.rows[0];
  if (genre && genre.count >= 2 && genre.label.length <= 5) {
    const matches = ranked.filter(m => Array.isArray(m.genres) && m.genres.includes(genre.label));
    const name = genre.label + (book || /片$|剧$|动画$|纪录片$/.test(genre.label) ? '' : '片');
    if (matches.length >= 2) add('genre', '类型', first, [matches.length, unit + '是' + name], matches);
  }
  if (!book && d.oldestMovie && d.oldestMovie.year <= s.year - 10) {
    const classics = ranked.filter(m => m.year >= 1880 && m.year <= s.year - 10);
    add('classic', '老片', first, ['最老那部', s.year - d.oldestMovie.year, '岁'], classics.sort((a, b) => a.year - b.year));
  } else if (d.yearSpan >= 10 && d.oldestMovie && d.newestMovie) {
    const keys = [d.oldestMovie.key, d.newestMovie.key];
    add('span', '年代', first, ['跨越了', d.yearSpan, '年'], ranked.filter(m => keys.includes(m.key)));
  }
  if (!stories.length || (s.activeDays > 0 && stories.length < 3)) {
    const days = s.activeDays ? ['有', s.activeDays, book ? '天在读书' : '天在看电影'] : ['这一年'];
    add('days', '天数', days, first, movies.slice().reverse());
  }
  return stories;
}

function coverStory(review, storyId, hideScore) {
  const stories = getCoverStories(review, hideScore);
  return stories.find(item => item.id === storyId) || stories[0];
}

// 缺图时直接排印书名或片名，避免用重复的默认海报填充。
function artwork(ctx, movie, node, x, y, w, h, index, hideTitle) {
  if (node) {
    drawCover(ctx, node, x, y, w, h, { shadow: false, hairline: false, r: 0 });
    return;
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(w / 360, h / 510);
  const tones = [['#22374A', '#EBA767'], ['#98483C', '#E9B995'], ['#44675F', '#EBCE91']];
  const [base, sun] = tones[index % tones.length];
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, 360, 510);
  ctx.fillStyle = sun;
  ctx.beginPath();
  ctx.arc(180, 304, 102, Math.PI, Math.PI * 2);
  ctx.fill();
  for (let i = 0; i < 12; i++) {
    const r = Math.sqrt(102 * 102 - i * i * 64);
    line(ctx, 180 - r, 311 + 8 * i, 180 + r, 311 + 8 * i, 6 - i * 0.4, sun);
  }
  const font = serif(700, 44);
  ctx.font = font;
  const lines = wrapLines(hideTitle ? String(index + 1).padStart(2, '0') : movie.title, 308, 2, s => ctx.measureText(s).width);
  lines.forEach((str, i) => label(ctx, str, 180, 105 + (i - (lines.length - 1) / 2) * 58, font, '#FFFAEF', 'center'));
  label(ctx, movie.year || movie.date || '', 180, 452, mono(500, 26), sun, 'center');
  ctx.restore();
}

function drawOverviewCard(ctx, theme, review, covers, cardId, options, helpers) {
  const layout = helpers.wallPlan;
  const logicalH = layout ? layout.logicalH : 1440;
  const style = options.coverStyle || 'cinema';
  const pageIndex = options.pageIndex || options.wallPage || 0;
  const plan = options.plan || issuePlan(review);
  const { pages } = plan;
  const index = pages.findIndex(p => p.card === cardId && p.pageIndex === pageIndex);
  const number = index + 1;
  const total = pages.length;
  const pageNo = number && total > 1 ? String(number).padStart(2, '0') + ' / ' + String(total).padStart(2, '0') : '';
  const printOptions = { ...options, pageNo };
  const helpersForCard = {
    label, hideTitle: options.hideTitle, hideScore: options.hideScore,
    artwork: (...args) => artwork(...args, options.hideTitle)
  };
  ctx.save();
  ctx.scale(helpers.XHS_WIDTH / W, (layout ? layout.outH : helpers.XHS_HEIGHT) / logicalH);
  if (cardId === 'cover') {
    drawReportCover(ctx, theme, review, covers, coverStory(review, options.storyId, options.hideScore), printOptions, helpersForCard);
  } else {
    const list = getCardMovies(review, cardId, options.storyId, pageIndex, plan);
    const hero = list[0];
    ctx.save();
    ctx.scale(1, logicalH / 1440);
    const t = innerTheme(ctx, theme, style, hero && covers[hero.key]);
    ctx.restore();
    const p = { ...helpersForCard, t, style, covers, review, year: review.summary.year, showQr: !!options.qrImage };
    if (cardId === 'favorites') drawFavorites(ctx, p, list);
    else if (cardId === 'awards') drawAwards(ctx, p);
    else if (cardId === 'wall') drawWall(ctx, p, list, pageIndex);
    else if (cardId === 'rhythm') drawRhythm(ctx, p);
    else if (cardId === 'taste') drawTaste(ctx, p, list);
    else if (cardId === 'overview') drawOverview(ctx, p, layout);
    ctx.translate(0, logicalH - 1440);
    reportFooter(ctx, printOptions, label, t.ink2);
  }
  ctx.restore();
}

module.exports = { OVERVIEW_CARDS, SPLIT_CARD_IDS, issuePlan, isSplitCard, getCoverStories, getCardMovies, drawOverviewCard, artwork, label };
