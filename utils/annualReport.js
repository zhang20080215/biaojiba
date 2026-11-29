/**
 * 年度观影 & 阅读报告纯计算模块
 * 零云端新表依赖，直接消费 syncDailyLog { action: 'getAll' } 返回的 days 数组
 */

const MOOD_LABELS = {
  love: '😍 超爱',
  happy: '😂 欢乐',
  touched: '😢 泪目',
  shocked: '😱 震撼',
  healing: '🥰 治愈',
  thinking: '🤔 深思',
  bored: '😴 无聊',
  letdown: '😞 失望',
  thrilled: '🔥 热血',
  scared: '😨 惊悚',
  romantic: '💞 心动',
  nostalgic: '🕰️ 怀旧',
  cool: '😎 过瘾',
  confused: '🤯 烧脑'
};

function flattenYearEntries(days, year) {
  const prefix = String(year) + '-';
  const list = [];
  const activeDates = new Set();
  (Array.isArray(days) ? days : []).forEach(d => {
    const date = String((d && d.date) || '');
    if (!date.startsWith(prefix)) return;
    const entries = Array.isArray(d.entries) ? d.entries : [];
    if (!entries.length) return;
    activeDates.add(date);
    const month = Number(date.slice(5, 7)) || 1;
    entries.forEach(en => {
      const m = (en && en.meta) || {};
      if (!m.title) return;
      list.push({
        date,
        month,
        key: m.doubanId ? `id:${m.doubanId}` : `t:${m.title}`,
        title: String(m.title),
        poster: m.poster || m.originalPoster || '',
        rating: Number(m.rating) || 0,
        mood: m.mood || '',
        source: m.source || 'douban',
        note: m.note || ''
      });
    });
  });
  return { list, activeDates };
}

function dedupeByKey(entries) {
  const map = new Map();
  entries.forEach(item => {
    const prev = map.get(item.key);
    if (!prev || item.rating > prev.rating || item.date >= prev.date) {
      map.set(item.key, {
        ...item,
        rating: Math.max(prev ? prev.rating : 0, item.rating)
      });
    }
  });
  return Array.from(map.values());
}

function buildAnnualSummary({ year = 2026, movieDays = [], readDays = [], persona = null } = {}) {
  const mv = flattenYearEntries(movieDays, year);
  const rd = flattenYearEntries(readDays, year);

  const movies = dedupeByKey(mv.list);
  const books = dedupeByKey(rd.list);

  const allDates = new Set([...mv.activeDates, ...rd.activeDates]);

  // 电影按月分布（1..12）
  const monthCounts = Array(12).fill(0);
  const monthSeen = Array.from({ length: 12 }, () => new Set());
  mv.list.forEach(it => {
    const idx = Math.max(0, Math.min(11, it.month - 1));
    if (!monthSeen[idx].has(it.key)) {
      monthSeen[idx].add(it.key);
      monthCounts[idx] += 1;
    }
  });
  const maxMonthCount = Math.max(1, ...monthCounts);
  const monthlyMovieBars = monthCounts.map((count, i) => ({
    month: i + 1,
    count,
    heightPct: count > 0 ? Math.max(14, Math.round((count / maxMonthCount) * 100)) : 4
  }));

  let busiestMonth = 0;
  let busiestMonthCount = 0;
  monthCounts.forEach((c, i) => {
    if (c > busiestMonthCount) {
      busiestMonthCount = c;
      busiestMonth = i + 1;
    }
  });

  // 平均分 & 五星佳作
  const ratedMovies = movies.filter(m => m.rating > 0);
  const avgMovieRating = ratedMovies.length
    ? (ratedMovies.reduce((s, m) => s + m.rating, 0) / ratedMovies.length).toFixed(1)
    : '—';

  const topMovies = movies
    .filter(m => m.rating >= 4.5)
    .sort((a, b) => b.rating - a.rating || b.date.localeCompare(a.date))
    .slice(0, 6)
    .map(m => ({ title: m.title, rating: m.rating, poster: m.poster || '' }));

  const topBooks = books
    .filter(b => b.rating >= 4.5)
    .sort((a, b) => b.rating - a.rating || b.date.localeCompare(a.date))
    .slice(0, 6)
    .map(b => ({ title: b.title, rating: b.rating, poster: b.poster || '' }));

  // 用于页面封面的视觉锚点：优先取带封面的高分片/书（最多 4 张）
  const highlightCovers = topMovies.concat(topBooks).concat(movies).concat(books)
    .filter(x => x.poster)
    .reduce((acc, x) => {
      if (acc.length < 4 && !acc.some(a => a.title === x.title)) acc.push({ title: x.title, poster: x.poster });
      return acc;
    }, []);

  // 最常心情
  const moodCounts = {};
  mv.list.concat(rd.list).forEach(it => {
    if (it.mood) moodCounts[it.mood] = (moodCounts[it.mood] || 0) + 1;
  });
  const topMoodKey = Object.keys(moodCounts).sort((a, b) => moodCounts[b] - moodCounts[a])[0] || '';
  const topMoodLabel = MOOD_LABELS[topMoodKey] || topMoodKey || '';

  const jjwxcCount = books.filter(b => b.source === 'jjwxc').length;
  const totalWorks = movies.length + books.length;
  const hasData = totalWorks > 0;

  let headline = `${year} 年，从第一条观影或阅读记录开始`;
  if (movies.length && books.length) {
    headline = `${year} 年，你在 ${movies.length} 部电影与 ${books.length} 本书里度过了 ${allDates.size} 天`;
  } else if (movies.length) {
    headline = `${year} 年，你在 ${movies.length} 部光影故事里停留了 ${mv.activeDates.size} 天`;
  } else if (books.length) {
    headline = `${year} 年，你在 ${books.length} 本书页间留下了 ${rd.activeDates.size} 天的足迹`;
  }

  return {
    year,
    hasData,
    headline,
    movieCount: movies.length,
    bookCount: books.length,
    totalWorks,
    activeDays: allDates.size,
    avgMovieRating,
    busiestMonth,
    busiestMonthCount,
    topMoodLabel,
    topMovies,
    topBooks,
    highlightCovers,
    jjwxcCount,
    monthlyMovieBars,
    personaTitle: persona && persona.title ? persona.title : '',
    personaBadges: (persona && Array.isArray(persona.badges)) ? persona.badges : []
  };
}

module.exports = {
  buildAnnualSummary
};
