const { buildAnnualSummary } = require('./annualReport');
const { evaluatePersona } = require('./moviePersona');

const YEAR = 2026;
const POSTER_PAGE_SIZE = 36;
const DAY_MS = 86400000;
const CST_OFFSET_MS = 8 * 3600 * 1000;

const SOURCES = [
  { id: 'douban_movie', name: '豆瓣电影', mediaType: 'movie', mode: 'douban' },
  { id: 'douban_book', name: '豆瓣读书', mediaType: 'book', mode: 'douban' },
  { id: 'weread', name: '微信读书', mediaType: 'book', mode: 'weread' },
  { id: 'daily_movie', name: '每日电影', mediaType: 'movie', mode: 'daily' },
  { id: 'daily_read', name: '每日读书', mediaType: 'book', mode: 'daily' }
];

function vocabOfSource(sourceId = 'douban_movie') {
  const src = SOURCES.find(s => s.id === sourceId) || SOURCES[0];
  const isBook = src.mediaType === 'book';
  const sourceNoteMap = {
    douban_movie: '标记吧小程序 · 2026 豆瓣观影档案',
    douban_book: '标记吧小程序 · 2026 豆瓣读书档案',
    weread: '标记吧小程序 · 2026 微信读书档案',
    daily_movie: '标记吧小程序 · 2026 每日电影档案',
    daily_read: '标记吧小程序 · 2026 每日读书档案'
  };
  const headerSubMap = {
    douban_movie: '我的豆瓣观影回顾 · 标记吧',
    douban_book: '我的豆瓣读书回顾 · 标记吧',
    weread: '我的微信读书回顾 · 标记吧',
    daily_movie: '我的每日电影回顾 · 标记吧',
    daily_read: '我的每日读书回顾 · 标记吧'
  };
  return {
    sourceId: src.id,
    sourceName: src.name,
    mediaType: src.mediaType,
    unit: isBook ? '本' : '部',
    itemNoun: isBook ? '本书' : '部作品',
    verb: isBook ? '阅读' : '观影',
    totalLabel: isBook ? '总阅读数' : '总观影数',
    durationLabel: isBook ? '累计阅读时长' : '累计银幕时长',
    listTabLabel: isBook ? '完整书单' : '完整片单',
    listPosterTitle: `${YEAR}年年度${isBook ? '阅读' : '观影'}记录`,
    awardsTitle: isBook ? '2026 私人书房之最' : '2026 私人影展之最',
    threeActsTitle: isBook ? '年度三本代表作' : '年度三幕代表作',
    personaKicker: isBook ? '2026 阅读人格' : '2026 观影人格',
    rhythmTitle: isBook ? '十二月阅读节律' : '十二月观影节律',
    atlasTitle: isBook ? '书房版图与审美' : '银幕版图与审美',
    genreLabel: isBook ? '偏爱分类' : '偏爱类型',
    regionLabel: isBook ? '出版社 / 地区' : '制片国家与地区',
    regionUnit: isBook ? '家' : '国',
    issueTitle: isBook ? '2026 年度阅读特刊' : '2026 年度观影特刊',
    archiveTitle: isBook ? '2026 书房阅读档案' : '2026 银幕放映档案',
    headerSub: headerSubMap[src.id] || headerSubMap.douban_movie,
    footerMottoLight: isBook ? '愿 2027 仍有好书相伴' : '愿 2027 仍有好电影相伴',
    footerMottoDark: isBook ? '二〇二六 · 书香不散场' : '二〇二六 · 银幕不散场',
    sourceNote: sourceNoteMap[src.id] || sourceNoteMap.douban_movie
  };
}

function formatDurationCN(seconds) {
  const sec = Math.max(0, Math.round(Number(seconds) || 0));
  const totalMin = Math.floor(sec / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0 && m > 0) return `${h}小时${m}分`;
  if (h > 0) return `${h}小时`;
  return `${Math.max(1, m)}分钟`;
}

function breakdown(movies, values, limit = 6) {
  const counts = new Map();
  let covered = 0;
  for (const movie of movies) {
    const labels = new Set(values(movie).filter(Boolean));
    if (labels.size) covered += 1;
    for (const label of labels) counts.set(label, (counts.get(label) || 0) + 1);
  }
  const rows = Array.from(counts, ([label, count]) => ({ label, count }));
  rows.sort((a, b) => b.count - a.count || String(a.label).localeCompare(String(b.label), 'zh'));
  return {
    covered,
    total: rows.length,
    rows: rows.slice(0, limit).map(row => ({
      ...row,
      percent: covered ? Math.round(row.count * 100 / covered) : 0
    }))
  };
}

function formatChineseDate(dateStr) {
  if (typeof dateStr !== 'string' || dateStr.length < 10) return '';
  const m = Number(dateStr.slice(5, 7));
  const d = Number(dateStr.slice(8, 10));
  return m && d ? `${m}月${d}日` : dateStr;
}

function formatPeopleCount(n) {
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n >= 10000) return (n / 10000).toFixed(n >= 100000 ? 0 : 1) + '万';
  return n.toLocaleString('en-US');
}

function parseCstClock(markedAt) {
  if (!markedAt || typeof markedAt !== 'string') return null;
  const ts = Date.parse(markedAt);
  if (!Number.isFinite(ts)) return null;
  const cst = new Date(ts + CST_OFFSET_MS);
  const hour = cst.getUTCHours();
  const minute = cst.getUTCMinutes();
  const second = cst.getUTCSeconds();
  if (hour === 0 && minute === 0 && second === 0) return null;
  const pad = n => String(n).padStart(2, '0');
  return { hour, minute, minutesOfDay: hour * 60 + minute, timeText: `${pad(hour)}:${pad(minute)}` };
}

function eraPoeticName(decade) {
  if (!decade) return '';
  if (decade < 1970) return '影史早期经典';
  if (decade === 1970) return '1970s 新浪潮';
  if (decade === 1980) return '1980s 黄金年代';
  if (decade === 1990) return '1990s 胶片经典';
  if (decade === 2000) return '2000s 千禧光影';
  if (decade === 2010) return '2010s 叙事浪潮';
  return '2020s 当代新片';
}

function calendarStats(days) {
  let streak = 0;
  let maxStreak = 0;
  let previous = -Infinity;
  let weekendDays = 0;
  let busiestDay = null;
  for (const [date, bucket] of days.entries()) {
    const timestamp = Date.parse(date + 'T00:00:00Z');
    const weekday = new Date(timestamp).getUTCDay();
    if (weekday === 0 || weekday === 6) weekendDays += 1;
    streak = timestamp - previous === DAY_MS ? streak + 1 : 1;
    maxStreak = Math.max(streak, maxStreak);
    previous = timestamp;
    const count = bucket.entries.length;
    if (!busiestDay || count > busiestDay.count || (count === busiestDay.count && date > busiestDay.date)) {
      const lead = bucket.entries.slice().sort((a, b) => (b.meta.rating || 0) - (a.meta.rating || 0))[0];
      busiestDay = {
        date,
        dateLabel: formatChineseDate(date),
        count,
        leadKey: lead && lead.meta ? lead.meta.key : '',
        leadTitle: lead && lead.meta ? lead.meta.title : '',
        titles: bucket.entries.map(item => item.meta.title).filter(Boolean).slice(0, 3)
      };
    }
  }
  return { maxStreak, weekendDays, busiestDay: busiestDay && busiestDay.count >= 2 ? busiestDay : null };
}

function buildClockStats(movies) {
  let lateNightCount = 0;
  let latestNight = null;
  let latestNightRank = -1;
  const bands = { morning: 0, afternoon: 0, evening: 0, night: 0 };

  for (const movie of movies) {
    const clock = parseCstClock(movie.markedAt);
    if (!clock) continue;
    const h = clock.hour;
    if (h >= 0 && h < 5) {
      lateNightCount += 1;
      bands.night += 1;
    } else if (h >= 5 && h < 12) {
      bands.morning += 1;
    } else if (h >= 12 && h < 18) {
      bands.afternoon += 1;
    } else if (h >= 18 && h < 23) {
      bands.evening += 1;
    } else {
      bands.night += 1;
    }

    let rank = -1;
    if (h >= 0 && h < 5) rank = 24 * 60 + clock.minutesOfDay;
    else if (h >= 22) rank = clock.minutesOfDay;
    if (rank > latestNightRank) {
      latestNightRank = rank;
      latestNight = {
        key: movie.key,
        title: movie.title,
        date: movie.date,
        dateLabel: formatChineseDate(movie.date),
        timeText: clock.timeText,
        isAfterMidnight: h >= 0 && h < 5
      };
    }
  }

  const bandMeta = [
    { key: 'night', label: '深夜时段', count: bands.night },
    { key: 'evening', label: '晚间时段', count: bands.evening },
    { key: 'afternoon', label: '午后时段', count: bands.afternoon },
    { key: 'morning', label: '清晨时段', count: bands.morning }
  ].sort((a, b) => b.count - a.count);

  const dominantBand = bandMeta[0] && bandMeta[0].count > 0 ? bandMeta[0].label : '';
  return { lateNightCount, latestNight, dominantBand };
}

function buildSeasons(movies) {
  const defs = [
    { key: 'spring', name: '春', monthsLabel: '3–5月', count: 0 },
    { key: 'summer', name: '夏', monthsLabel: '6–8月', count: 0 },
    { key: 'autumn', name: '秋', monthsLabel: '9–11月', count: 0 },
    { key: 'winter', name: '冬', monthsLabel: '12·1–2月', count: 0 }
  ];
  for (const movie of movies) {
    const m = Number(movie.date.slice(5, 7));
    if (m >= 3 && m <= 5) defs[0].count += 1;
    else if (m >= 6 && m <= 8) defs[1].count += 1;
    else if (m >= 9 && m <= 11) defs[2].count += 1;
    else defs[3].count += 1;
  }
  const max = Math.max(1, ...defs.map(d => d.count));
  const total = Math.max(1, movies.length);
  return defs.map(d => ({
    ...d,
    percent: Math.round(d.count * 100 / total),
    barPct: d.count > 0 ? Math.max(10, Math.round(d.count * 100 / max)) : 0
  }));
}

function buildMonthlyHighlights(movies) {
  const byMonth = Array.from({ length: 12 }, () => []);
  for (const movie of movies) {
    const m = Number(movie.date.slice(5, 7));
    if (m >= 1 && m <= 12) byMonth[m - 1].push(movie);
  }
  return byMonth.map((list, idx) => {
    if (!list.length) return { month: idx + 1, count: 0, leadTitle: '', leadRating: 0 };
    const sorted = list.slice().sort((a, b) =>
      (b.rating || 0) - (a.rating || 0)
      || (b.doubanRating || 0) - (a.doubanRating || 0)
      || b.date.localeCompare(a.date)
    );
    return {
      month: idx + 1,
      count: list.length,
      leadTitle: sorted[0].title,
      leadRating: sorted[0].rating || 0
    };
  });
}

function buildTasteInsights(movies) {
  const withYear = movies.filter(m => Number.isInteger(Number(m.year)) && Number(m.year) >= 1880 && Number(m.year) <= YEAR + 1);
  let oldestMovie = null;
  let newestMovie = null;
  let newReleasesCount = 0;
  let classicCount = 0;

  for (const m of withYear) {
    if (!oldestMovie || m.year < oldestMovie.year) oldestMovie = m;
    if (!newestMovie || m.year > newestMovie.year) newestMovie = m;
    if (m.year === YEAR) newReleasesCount += 1;
    if (m.year <= YEAR - 10) classicCount += 1;
  }
  const yearSpan = oldestMovie && newestMovie ? Math.max(0, newestMovie.year - oldestMovie.year) : 0;
  const yearRangeText = oldestMovie && newestMovie
    ? (oldestMovie.year === newestMovie.year ? String(oldestMovie.year) : `${oldestMovie.year} — ${newestMovie.year}`)
    : '';

  // Best consensus: highest doubanRating among movies user liked (>= 4) or all movies
  const withDouban = movies.filter(m => Number(m.doubanRating) > 0);
  const likedWithDouban = withDouban.filter(m => m.rating >= 4);
  const resonancePool = (likedWithDouban.length ? likedWithDouban : withDouban).slice();
  resonancePool.sort((a, b) => (b.doubanRating || 0) - (a.doubanRating || 0) || (b.rating || 0) - (a.rating || 0));
  const resonanceCandidates = resonancePool.slice(0, 6).map(m => ({
    key: m.key,
    title: m.title,
    year: m.year || 0,
    rating: m.rating || 0,
    doubanRating: Number(m.doubanRating).toFixed(1)
  }));

  const avgDoubanRating = withDouban.length
    ? (withDouban.reduce((sum, m) => sum + Number(m.doubanRating), 0) / withDouban.length).toFixed(1)
    : '';

  // Hidden gem: smallest ratingCount (> 0), preferring movies user liked (rating >= 4)
  const countable = movies.filter(m => Number(m.ratingCount) > 0);
  const likedCountable = countable.filter(m => m.rating >= 4);
  const gemPool = (likedCountable.length ? likedCountable : countable).slice();
  gemPool.sort((a, b) => a.ratingCount - b.ratingCount || (b.rating || 0) - (a.rating || 0));
  const hiddenGemCandidates = gemPool.slice(0, 6).map(gem => ({
    key: gem.key,
    title: gem.title,
    year: gem.year || 0,
    rating: gem.rating || 0,
    ratingCount: gem.ratingCount,
    ratingCountText: formatPeopleCount(gem.ratingCount)
  }));
  const hiddenGem = hiddenGemCandidates[0] || null;

  // Contrarian love & contrarian cool
  const bothRated = movies.filter(m => m.rating > 0 && Number(m.doubanRating) > 0);
  const contrarianLoveCandidates = [];
  const contrarianCoolCandidates = [];
  let gapSum = 0;

  for (const m of bothRated) {
    const gap = m.rating * 2 - m.doubanRating;
    gapSum += gap;
    if (m.rating >= 4 && gap >= 1.0) {
      contrarianLoveCandidates.push({
        key: m.key,
        title: m.title,
        rating: m.rating,
        doubanRating: Number(m.doubanRating).toFixed(1),
        gap: Number(gap.toFixed(1))
      });
    }
    if (m.rating <= 3 && m.doubanRating >= 7.5 && (-gap) >= 1.6) {
      contrarianCoolCandidates.push({
        key: m.key,
        title: m.title,
        rating: m.rating,
        doubanRating: Number(m.doubanRating).toFixed(1),
        gap: Number((-gap).toFixed(1))
      });
    }
  }
  contrarianLoveCandidates.sort((a, b) => b.gap - a.gap);
  contrarianCoolCandidates.sort((a, b) => b.gap - a.gap);
  const contrarianLove = contrarianLoveCandidates[0] || null;
  const contrarianCool = contrarianCoolCandidates[0] || null;

  let tasteGapLabel = '';
  let avgGapText = '';
  if (bothRated.length >= 3) {
    const avgGap = gapSum / bothRated.length;
    avgGapText = (avgGap >= 0 ? '+' : '') + avgGap.toFixed(1);
    if (avgGap <= -0.5) tasteGapLabel = '比豆瓣大众更严格';
    else if (avgGap >= 0.5) tasteGapLabel = '比豆瓣大众更宽容';
    else tasteGapLabel = '与豆瓣大众同频';
  }

  return {
    oldestMovie: oldestMovie ? { key: oldestMovie.key, title: oldestMovie.title, year: oldestMovie.year, dateLabel: formatChineseDate(oldestMovie.date) } : null,
    newestMovie: newestMovie ? { key: newestMovie.key, title: newestMovie.title, year: newestMovie.year } : null,
    yearSpan,
    yearRangeText,
    newReleasesCount,
    classicCount,
    avgDoubanRating,
    resonanceCandidates,
    hiddenGem,
    hiddenGemCandidates,
    contrarianLove,
    contrarianLoveCandidates,
    contrarianCool,
    contrarianCoolCandidates,
    tasteGapLabel,
    avgGapText,
    comparedCount: bothRated.length
  };
}

function pickDistinct(candidates, usedKeys) {
  if (!Array.isArray(candidates) || !candidates.length) return null;
  return candidates.find(item => item && item.key && !usedKeys.has(item.key)) || candidates[0];
}

function buildHeroThreeActs(movies, picks, vocab) {
  if (!movies.length) return [];
  const isBook = vocab && vocab.mediaType === 'book';
  const selected = [];
  const used = new Set();
  const add = (movie, roleLabel) => {
    if (!movie || used.has(movie.key)) return;
    used.add(movie.key);
    selected.push({ ...movie, roleLabel });
  };

  const favorite = picks[0] || movies[movies.length - 1];
  add(favorite, '年度挚爱');
  add(movies[0], isBook ? '开年首读' : '开年首映');
  add(movies[movies.length - 1], '岁末收官');

  for (const movie of [...picks, ...movies.slice().reverse()]) {
    if (selected.length >= 3) break;
    add(movie, movie.rating >= 4 ? '五星私藏' : '年度印象');
  }

  if (selected.length === 3) {
    const favIdx = selected.findIndex(m => m.roleLabel === '年度挚爱');
    if (favIdx === 0) return [selected[1], selected[0], selected[2]];
  }
  return selected;
}

function buildCinemaAwards(movies, calendar, taste, vocab) {
  const isBook = vocab && vocab.mediaType === 'book';
  const unit = isBook ? '本' : '部';
  const seenVerb = isBook ? '读过' : '看过';
  const listWord = isBook ? '书单' : '片单';
  const pubVerb = isBook ? '出版' : '上映';
  const awards = [];
  const usedKeys = new Set();

  // 1. 最佳口碑共鸣
  const bestResonance = pickDistinct(taste.resonanceCandidates, usedKeys);
  if (bestResonance) {
    usedKeys.add(bestResonance.key);
    awards.push({
      id: 'resonance',
      movieKey: bestResonance.key,
      movieTitle: bestResonance.title,
      tag: '最佳口碑共鸣',
      kicker: bestResonance.rating > 0
        ? `豆瓣 ${bestResonance.doubanRating} 分 · 你给 ${bestResonance.rating}★`
        : `豆瓣 ${bestResonance.doubanRating} 分`,
      headline: `《${bestResonance.title}》`,
      note: bestResonance.year
        ? `${bestResonance.year} 年的经典之作，也是你今年${seenVerb}评分最高的作品之一。`
        : '全网高口碑与你的个人品味达成高度一致。'
    });
  }

  // 2. 最独到的偏爱
  const lovePick = pickDistinct(taste.contrarianLoveCandidates, usedKeys);
  if (lovePick) {
    usedKeys.add(lovePick.key);
    awards.push({
      id: 'contrarian-love',
      movieKey: lovePick.key,
      movieTitle: lovePick.title,
      tag: '最独到的偏爱',
      kicker: `你给 ${lovePick.rating}★ · 豆瓣 ${lovePick.doubanRating}`,
      headline: `《${lovePick.title}》`,
      note: `大众评分只有 ${lovePick.doubanRating}，但你给出了 ${lovePick.rating} 星，属于你的私人${isBook ? '好书' : '好片'}。`
    });
  }

  // 3. 最清醒的退场
  const coolPick = pickDistinct(taste.contrarianCoolCandidates, usedKeys);
  if (coolPick) {
    usedKeys.add(coolPick.key);
    awards.push({
      id: 'contrarian-cool',
      movieKey: coolPick.key,
      movieTitle: coolPick.title,
      tag: '最清醒的退场',
      kicker: `豆瓣 ${coolPick.doubanRating} · 你给 ${coolPick.rating}★`,
      headline: `《${coolPick.title}》`,
      note: `即便豆瓣高达 ${coolPick.doubanRating} 分，不合胃口你也没有盲从打高分。`
    });
  }

  // 4. 最私藏的冷门
  const gemPick = pickDistinct(taste.hiddenGemCandidates, usedKeys);
  if (gemPick) {
    usedKeys.add(gemPick.key);
    awards.push({
      id: 'gem',
      movieKey: gemPick.key,
      movieTitle: gemPick.title,
      tag: '最私藏的冷门',
      kicker: `仅 ${gemPick.ratingCountText} 人${seenVerb}`,
      headline: `《${gemPick.title}》`,
      note: gemPick.year
        ? `${gemPick.year} 年${pubVerb}，今年${listWord}里${isBook ? '读' : '看'}的人最少的小众发现。`
        : `今年${listWord}里${isBook ? '读' : '看'}的人最少的小众发现。`
    });
  }

  // 5. 最复古的一帧 / 一本
  if (taste.oldestMovie && taste.oldestMovie.year <= YEAR - 10) {
    const old = taste.oldestMovie;
    usedKeys.add(old.key);
    awards.push({
      id: 'vintage',
      movieKey: old.key,
      movieTitle: old.title,
      tag: isBook ? '最复古的一本' : '最复古的一帧',
      kicker: `${old.year} 年${pubVerb}`,
      headline: `《${old.title}》`,
      note: `今年${seenVerb}年代最早的${isBook ? '书' : '电影'}，标记于 ${old.dateLabel}。`
    });
  }

  // 6. 最沉浸的一天
  if (calendar.busiestDay) {
    const day = calendar.busiestDay;
    const sample = day.titles.map(t => `《${t}》`).join('、');
    awards.push({
      id: 'binge',
      movieKey: day.leadKey || '',
      movieTitle: day.leadTitle || day.titles[0] || '',
      tag: '最沉浸的一天',
      kicker: `${day.dateLabel} · 单日 ${day.count} ${unit}`,
      headline: `一天连${isBook ? '读' : '看'} ${day.count} ${unit}`,
      note: `那天一口气标记了 ${sample}${day.count > day.titles.length ? ' 等作品' : ''}。`
    });
  }

  return awards.slice(0, 6);
}

function buildPosterHighlights(awards, movies, genres, regions) {
  const lines = awards.slice(0, 3).map(item => ({
    label: item.tag,
    value: item.id === 'binge' ? `${item.kicker}` : `${item.headline}（${item.kicker}）`
  }));
  if (lines.length < 3 && genres.rows[0]) {
    lines.push({ label: '最偏爱类型', value: `${genres.rows[0].label}（共 ${genres.rows[0].count} 部）` });
  }
  if (lines.length < 3 && regions.total >= 2) {
    lines.push({ label: '银幕国家', value: `覆盖 ${regions.total} 个国家与地区` });
  }
  if (!lines.length && movies[0]) {
    lines.push({ label: '年度记录', value: `2026 年共看过 ${movies.length} 部作品` });
  }
  return lines.slice(0, 3);
}

function buildEditorialQuote({ count, fiveStars, topGenre, topEra, countryCount, vocab }) {
  const v = vocab || vocabOfSource('douban_movie');
  const isBook = v.mediaType === 'book';
  const parts = [`2026 年共${isBook ? '读过' : '看过'} ${count} ${v.itemNoun}`];
  if (topGenre && topEra) {
    parts.push(isBook ? `最常读 ${topEra}s 出版的${topGenre}类书籍` : `最常看 ${topEra}s 的${topGenre}片`);
  } else if (topGenre) {
    parts.push(`最偏爱${topGenre}题材`);
  } else if (countryCount >= 3) {
    parts.push(isBook ? `涉猎了 ${countryCount} 家出版社与机构` : `覆盖了 ${countryCount} 个国家与地区`);
  }
  if (fiveStars >= 3) {
    parts.push(`其中 ${fiveStars} ${v.unit}给出了五星好评。`);
  } else if (fiveStars > 0) {
    parts.push(`留下了 ${fiveStars} ${v.unit}五星挚爱。`);
  } else {
    parts.push(isBook ? '在字里行间留住这一年的思考。' : '记录下这一年的银幕足迹。');
  }
  return parts.join('，');
}

function buildBookPersona(movies, genres, fiveStarRate) {
  const count = movies.length;
  const topGenre = (genres && genres.rows && genres.rows[0] && genres.rows[0].label) || '';
  let title = '书房慢读行者';
  let desc = '不追热点、不赶进度，按自己的节奏与好书慢慢相遇。';
  if (count >= 40) {
    title = '高产书海漫游者';
    desc = `一年读完 ${count} 本书，保持着令人羡慕的持续阅读密度。`;
  } else if (fiveStarRate >= 50) {
    title = '温柔共鸣读者';
    desc = '善于在字里行间发现闪光点，好书总能轻易击中你的内心。';
  } else if (topGenre) {
    title = `${topGenre}深耕读者`;
    desc = `这一年把最多的阅读时光留给了「${topGenre}」，偏好清晰而笃定。`;
  }
  return { count, title, desc, badges: topGenre ? [topGenre] : [], axes: [] };
}

function buildReportDetails(movies, days, vocab) {
  const v = vocab || vocabOfSource('douban_movie');
  const isBook = v.mediaType === 'book';
  const rated = movies.filter(movie => movie.rating > 0);
  const ratedCounts = Array(5).fill(0);
  rated.forEach(movie => { ratedCounts[movie.rating - 1] += 1; });
  const ratings = ratedCounts.map((count, index) => ({
    stars: index + 1,
    count,
    percent: rated.length ? Math.round(count * 100 / rated.length) : 0
  })).reverse();
  const highest = (ratings.find(row => row.count) || {}).stars || 0;
  const picks = highest
    ? rated.filter(movie => movie.rating === highest).slice(-6).reverse()
    : movies.slice(-6).reverse();

  const hero = buildHeroThreeActs(movies, picks, v);
  const gallery = hero.slice(0, 3);

  const genres = breakdown(movies, movie => Array.isArray(movie.genres) ? movie.genres : []);
  const regions = breakdown(movies, movie => Array.isArray(movie.countries) ? movie.countries : [], 6);
  const eras = breakdown(movies, movie => {
    const year = Number(movie.year);
    return Number.isInteger(year) && year >= 1880 && year <= YEAR + 1 ? [Math.floor(year / 10) * 10] : [];
  }, 5);

  const calendar = calendarStats(days);
  const clock = buildClockStats(movies);
  const seasons = buildSeasons(movies);
  const monthlyHighlights = buildMonthlyHighlights(movies);
  const taste = buildTasteInsights(movies);
  const moments = buildCinemaAwards(movies, calendar, taste, v);
  const movieByKey = new Map(movies.map(m => [m.key, m]));
  const momentMovies = Array.from(new Set(moments.map(item => movieByKey.get(item.movieKey)).filter(Boolean)));
  const posterHighlights = buildPosterHighlights(moments, movies, genres, regions);

  const topEra = eras.rows[0] ? eras.rows[0].label : 0;
  const topGenre = genres.rows[0] ? genres.rows[0].label : '';
  const editorialQuote = buildEditorialQuote({
    count: movies.length,
    fiveStars: ratedCounts[4],
    topGenre,
    topEra,
    countryCount: regions.total,
    vocab: v
  });

  const keywords = [];
  if (topGenre) keywords.push(`${topGenre}偏爱`);
  if (topEra) keywords.push(`${topEra}s 作品`);
  if (regions.total >= 3) keywords.push(isBook ? `${regions.total} 家出版社` : `${regions.total} 国银幕`);
  if (taste.tasteGapLabel) keywords.push(taste.tasteGapLabel);

  const estimatedHours = movies.length * (isBook ? 6 : 2);
  const avgDaysPerMovie = movies.length > 0 ? Math.max(1, Math.round(365 / movies.length)) : 0;
  const fiveStarRate = rated.length > 0 ? Math.round(ratedCounts[4] * 100 / rated.length) : 0;

  const {
    resonanceCandidates: _rc,
    hiddenGemCandidates: _hgc,
    contrarianLoveCandidates: _clc,
    contrarianCoolCandidates: _ccc,
    ...tastePublic
  } = taste;

  return {
    ...calendar,
    ...clock,
    ...tastePublic,
    estimatedHours,
    durationDisplay: `约 ${estimatedHours}h`,
    avgDaysPerMovie,
    fiveStarRate,
    genres,
    regions,
    eras,
    topEra,
    topEraLabel: eraPoeticName(topEra),
    ratings,
    ratedCount: rated.length,
    fiveStars: ratedCounts[4],
    pickTitle: highest === 5 ? '年度五星私藏' : highest ? '年度最高分片单' : '最近标记的作品',
    pickCount: highest ? ratedCounts[highest - 1] : movies.length,
    picks,
    hero,
    gallery,
    momentMovies,
    seasons,
    monthlyHighlights,
    moments,
    posterHighlights,
    editorialQuote,
    keywords: keywords.slice(0, 4)
  };
}

function buildDoubanAnnualReview(records, options = {}) {
  const sourceId = (options && options.source) || 'douban_movie';
  const vocab = vocabOfSource(sourceId);
  const byId = new Map();
  for (const item of records || []) {
    if (!item || !item.doubanId || typeof item.date !== 'string' || !item.date.startsWith(YEAR + '-')) continue;
    const id = String(item.doubanId);
    const previous = byId.get(id);
    if (previous && previous.markedAt > item.markedAt) continue;
    const score = Number(item.userRating != null ? item.userRating : item.rating);
    byId.set(id, { ...item, key: id, rating: Number.isInteger(score) && score >= 1 && score <= 5 ? score : 0 });
  }
  const movies = [...byId.values()].sort((a, b) =>
    a.date.localeCompare(b.date) || String(a.markedAt || '').localeCompare(String(b.markedAt || '')) || a.key.localeCompare(b.key)
  );
  const days = new Map();
  for (const movie of movies) {
    if (!days.has(movie.date)) days.set(movie.date, { date: movie.date, entries: [] });
    days.get(movie.date).entries.push({ meta: movie });
  }
  const details = buildReportDetails(movies, days, vocab);
  const persona = vocab.mediaType === 'book'
    ? buildBookPersona(movies, details.genres, details.fiveStarRate)
    : evaluatePersona(movies, { minFilms: 1, observedOnly: true });
  const summary = buildAnnualSummary({ year: YEAR, movieDays: [...days.values()], persona });
  const pages = [];
  for (let i = 0; i < movies.length; i += POSTER_PAGE_SIZE) pages.push(movies.slice(i, i + POSTER_PAGE_SIZE));
  return { movies, summary, persona, pages, details, vocab };
}

function dailyDaysToAnnualRecords(days, mediaType = 'movie') {
  const out = [];
  for (const day of Array.isArray(days) ? days : []) {
    const date = String((day && day.date) || '');
    if (!date.startsWith(YEAR + '-')) continue;
    const entries = Array.isArray(day.entries) ? day.entries : [];
    entries.forEach((en, idx) => {
      const m = (en && en.meta) || {};
      if (!m.title) return;
      const id = String(m.doubanId || m.bookId || `${mediaType}_${date}_${idx}_${m.title}`);
      const ts = Number(en.ts) || Date.parse(date + 'T12:00:00+08:00');
      const yearMatch = String(m.year || m.pubdate || '').match(/(?:18|19|20)\d\d/);
      const parseArr = val => Array.isArray(val) ? val.filter(Boolean) : (typeof val === 'string' ? val.split(/[\/、,，\s]+/).filter(Boolean) : []);
      out.push({
        doubanId: id,
        mediaType,
        title: String(m.title),
        date,
        markedAt: new Date(ts).toISOString(),
        poster: m.poster || m.originalPoster || m.cover || '',
        year: yearMatch ? Number(yearMatch[0]) : 0,
        author: m.author || m.director || '',
        genres: parseArr(m.genres || m.tags || m.category),
        countries: parseArr(m.countries || m.country || m.publisher),
        ratingCount: Number(m.ratingCount) || 0,
        doubanRating: Number(m.doubanRating || m.ratingValue) || 0,
        userRating: Number(m.rating) || 0
      });
    });
  }
  return out;
}

function buildWereadAnnualReview(snapshot) {
  const vocab = vocabOfSource('weread');
  const rawRecords = Array.isArray(snapshot && snapshot.records) ? snapshot.records : [];
  const movies = rawRecords.map((r, idx) => ({
    ...r,
    key: String(r.doubanId || ('wr_' + idx)),
    rating: Number(r.userRating) || 0
  }));

  const monthlySec = Array.isArray(snapshot && snapshot.monthlySeconds) && snapshot.monthlySeconds.length === 12
    ? snapshot.monthlySeconds
    : Array(12).fill(0);
  // Display monthly bars in hours (rounded) for WeRead
  const monthlyHours = monthlySec.map(sec => Math.round((Number(sec) || 0) / 3600 * 10) / 10);
  const maxMonthVal = Math.max(1, ...monthlyHours);
  let busiestMonth = 1;
  let busiestMonthCount = 0;
  monthlyHours.forEach((h, i) => {
    if (h > busiestMonthCount) {
      busiestMonthCount = Math.round(h);
      busiestMonth = i + 1;
    }
  });
  const monthlyMovieBars = monthlyHours.map((h, i) => ({
    month: i + 1,
    count: Math.round(h),
    heightPct: h > 0 ? Math.max(12, Math.round(h * 100 / maxMonthVal)) : 4
  }));

  const totalReadSec = Number(snapshot && snapshot.totalReadTimeSec) || 0;
  const readDays = Number(snapshot && snapshot.readDays) || 0;
  const totalHours = Math.round(totalReadSec / 3600);
  const durationDisplay = totalReadSec > 0 ? formatDurationCN(totalReadSec) : `约 ${movies.length * 6}h`;

  const categories = Array.isArray(snapshot && snapshot.categories) ? snapshot.categories : [];
  const maxCat = Math.max(1, ...categories.map(c => c.count || 1));
  const genres = {
    covered: categories.reduce((s, c) => s + (c.count || 0), 0),
    total: categories.length,
    rows: categories.map(c => ({
      label: c.label,
      count: c.count || 1,
      percent: Math.round((c.count || 1) * 100 / maxCat)
    }))
  };

  const authors = Array.isArray(snapshot && snapshot.authors) ? snapshot.authors : [];
  const regions = {
    covered: authors.length,
    total: authors.length,
    rows: authors.map(a => ({ label: a.name, count: a.count || 1, percent: 100 }))
  };

  const longest = movies.slice().sort((a, b) => (b.readTimeSec || 0) - (a.readTimeSec || 0));
  const heroRoles = ['阅读最久', '深度精读', '年度伴读'];
  const hero = longest.slice(0, 3).map((m, idx) => ({ ...m, roleLabel: heroRoles[idx] || '年度印象' }));

  const moments = [];
  if (longest[0] && longest[0].readTimeSec > 0) {
    moments.push({
      id: 'longest',
      movieKey: longest[0].key,
      movieTitle: longest[0].title,
      tag: '年度最久精读',
      kicker: formatDurationCN(longest[0].readTimeSec),
      headline: `《${longest[0].title}》`,
      note: longest[0].author ? `作者：${longest[0].author}，是你今年投入阅读时间最多的一本书。` : '今年投入阅读时间最多的一本书。'
    });
  }
  if (authors[0]) {
    moments.push({
      id: 'author',
      movieKey: (longest[1] && longest[1].key) || (longest[0] && longest[0].key) || '',
      movieTitle: authors[0].name,
      tag: '年度偏爱作者',
      kicker: authors[0].readTimeText || `读过 ${authors[0].count} 本`,
      headline: authors[0].name,
      note: `今年共读了 TA 的 ${authors[0].count} 本作品，是最常陪伴你的文字声音。`
    });
  }
  if (categories[0]) {
    moments.push({
      id: 'category',
      movieKey: (longest[2] && longest[2].key) || '',
      movieTitle: categories[0].label,
      tag: '最深耕领域',
      kicker: categories[0].readingTimeSec ? formatDurationCN(categories[0].readingTimeSec) : `${categories[0].count} 本`,
      headline: categories[0].label,
      note: `在「${categories[0].label}」分类下共阅读 ${categories[0].count || 1} 本书。`
    });
  }
  if (snapshot && snapshot.preferTimeWord) {
    moments.push({
      id: 'habit',
      movieKey: '',
      movieTitle: '',
      tag: '专属阅读习惯',
      kicker: `${readDays} 天有效阅读`,
      headline: snapshot.preferTimeWord,
      note: `日均阅读 ${formatDurationCN(snapshot.dayAverageReadTimeSec || 0)}，全年累计 ${durationDisplay}。`
    });
  }

  const seasonDefs = [
    { key: 'spring', name: '春', monthsLabel: '3–5月', count: Math.round(monthlyHours[2] + monthlyHours[3] + monthlyHours[4]) },
    { key: 'summer', name: '夏', monthsLabel: '6–8月', count: Math.round(monthlyHours[5] + monthlyHours[6] + monthlyHours[7]) },
    { key: 'autumn', name: '秋', monthsLabel: '9–11月', count: Math.round(monthlyHours[8] + monthlyHours[9] + monthlyHours[10]) },
    { key: 'winter', name: '冬', monthsLabel: '12·1–2月', count: Math.round(monthlyHours[11] + monthlyHours[0] + monthlyHours[1]) }
  ];
  const sMax = Math.max(1, ...seasonDefs.map(s => s.count));
  const sSum = Math.max(1, seasonDefs.reduce((a, b) => a + b.count, 0));
  const seasons = seasonDefs.map(s => ({
    ...s,
    percent: Math.round(s.count * 100 / sSum),
    barPct: s.count > 0 ? Math.max(10, Math.round(s.count * 100 / sMax)) : 0
  }));

  const finishedCount = movies.filter(m => m.finishReading).length;
  const noteStat = (snapshot && snapshot.readStat || []).find(s => /笔记/.test(s.stat));
  const persona = {
    count: movies.length,
    title: totalHours >= 200 ? '书海沉浸学者' : totalHours >= 80 ? '长期主义读者' : '纸页慢读行者',
    desc: `2026 年在微信读书累计阅读 ${durationDisplay}，有效阅读 ${readDays} 天${snapshot && snapshot.preferTimeWord ? '，' + snapshot.preferTimeWord : ''}。`,
    badges: categories.slice(0, 3).map(c => c.label),
    axes: []
  };

  const editorialQuote = `2026 年在微信读书累计阅读 ${durationDisplay}，坚持了 ${readDays} 天${categories[0] ? `，最常沉浸在「${categories[0].label}」的世界里` : ''}。`;
  const keywords = [];
  if (categories[0]) keywords.push(`${categories[0].label}偏爱`);
  if (snapshot && snapshot.preferTimeWord) keywords.push(snapshot.preferTimeWord);
  if (noteStat) keywords.push(`笔记 ${noteStat.counts}`);

  const summary = {
    year: YEAR,
    hasData: movies.length > 0 || totalReadSec > 0,
    movieCount: movies.length,
    activeDays: readDays,
    avgMovieRating: '—',
    busiestMonth,
    busiestMonthCount,
    monthlyMovieBars
  };

  const details = {
    maxStreak: 0,
    weekendDays: 0,
    dominantBand: (snapshot && snapshot.preferTimeWord) || '',
    estimatedHours: totalHours || movies.length * 6,
    durationDisplay,
    avgDaysPerMovie: movies.length > 0 ? Math.max(1, Math.round(365 / movies.length)) : 0,
    fiveStars: finishedCount,
    fiveStarRate: movies.length > 0 ? Math.round(finishedCount * 100 / movies.length) : 0,
    yearRangeText: noteStat ? noteStat.counts : `${(snapshot && snapshot.shelfTotal) || movies.length} 本书架`,
    newReleasesCount: finishedCount,
    classicCount: movies.length - finishedCount,
    isWeread: true,
    rhythmUnit: 'h',
    genres,
    regions,
    eras: { covered: 0, total: 0, rows: [] },
    ratings: [5, 4, 3, 2, 1].map(stars => ({ stars, count: 0, percent: 0 })),
    ratedCount: 0,
    hero,
    gallery: hero,
    picks: hero,
    momentMovies: hero,
    seasons,
    monthlyHighlights: monthlyMovieBars.map(b => ({ month: b.month, count: b.count, leadTitle: '' })),
    moments,
    posterHighlights: moments.slice(0, 3).map(m => ({ label: m.tag, value: `${m.headline}（${m.kicker}）` })),
    editorialQuote,
    keywords: keywords.slice(0, 4)
  };

  const pages = [];
  for (let i = 0; i < movies.length; i += POSTER_PAGE_SIZE) pages.push(movies.slice(i, i + POSTER_PAGE_SIZE));
  return { movies, summary, persona, pages, details, vocab };
}

module.exports = {
  YEAR,
  POSTER_PAGE_SIZE,
  SOURCES,
  vocabOfSource,
  buildDoubanAnnualReview,
  dailyDaysToAnnualRecords,
  buildWereadAnnualReview
};
