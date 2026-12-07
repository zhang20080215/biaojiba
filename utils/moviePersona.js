/**
 * 观影人格 + 好友合拍度纯算法模块（前后端共用口径）
 * 严格遵循 docs/观影人格-可行性验证.md 结论：
 *   1. 不做硬 16 型，改用「偏离人群最远的两个特征」组合标签（共 24 种）
 *   2. 解锁门槛 30 部；无个人评分（或 < 10 部）自动走 3 轴分型路径
 *   3. 合拍度用口味向量（类型、年代、国家、冷门度）余弦相似度，共同片作展示
 */

const MIN_FILMS = 30;
const MIN_RATED = 10;

const GENRE_POP_SET = new Set(['动作', '科幻', '悬疑', '惊悚', '犯罪', '冒险', '奇幻', '恐怖', '灾难', '武侠']);

// 经每日电影样本校准的四轴基线（中位数 & 离散尺度）
const BASELINES = {
  obscurity:  { mid: 5.55, spread: 0.45 }, // log10(ratingCount)，越小越冷门
  strictness: { mid: -0.30, spread: 0.65 }, // mean(personal*2 - douban)，越小越严苛
  era:        { mid: 0.45, spread: 0.22 }, // 2010 年前影片占比，越大越复古
  genre:      { mid: 0.48, spread: 0.16 }  // 类型片占比，越大越偏类型片
};

const POLES = {
  obscurity_high:  { id: 'obscurity_high',  axis: 'obscurity',  label: '冷门掘金', short: '冷门派' },
  obscurity_low:   { id: 'obscurity_low',   axis: 'obscurity',  label: '大众共振', short: '热映派' },
  strictness_high: { id: 'strictness_high', axis: 'strictness', label: '毒舌鉴片', short: '严苛派' },
  strictness_low:  { id: 'strictness_low',  axis: 'strictness', label: '五星慈善家', short: '宽容派' },
  era_high:        { id: 'era_high',        axis: 'era',        label: '胶片怀旧', short: '复古派' },
  era_low:         { id: 'era_low',         axis: 'era',        label: '当代追新', short: '追新派' },
  genre_high:      { id: 'genre_high',      axis: 'genre',      label: '类型片控', short: '类型派' },
  genre_low:       { id: 'genre_low',       axis: 'genre',      label: '文艺漫游', short: '文艺派' }
};

// 24 种双特征组合称号（键按字典序排序，确保无序对唯一命中）
const PAIR_TITLES = {
  'era_high+obscurity_high':       { title: '胶片考古学家', desc: '偏爱尘封的老片与小众佳作，银幕是你的时光机。' },
  'era_low+obscurity_high':        { title: '先锋影展猎手', desc: '总能在当代新片里挖出还没火起来的宝藏。' },
  'genre_high+obscurity_high':     { title: '暗夜邪典收藏家', desc: '不满足于主流爽片，偏爱冷门硬核的类型奇观。' },
  'genre_low+obscurity_high':      { title: '深夜文艺独行者', desc: '越安静、越小众的作者电影，越能击中你的内心。' },
  'obscurity_high+strictness_high':{ title: '孤傲影评人', desc: '品味挑剔且眼光独到，轻易不给五星。' },
  'obscurity_high+strictness_low': { title: '宝藏片单布道者', desc: '总能发掘冷门好片，也乐于给它们献上掌声。' },
  'era_high+obscurity_low':        { title: '影史经典守望者', desc: '高分老片百看不厌，影史传奇你如数家珍。' },
  'era_low+obscurity_low':         { title: '院线风向标', desc: '紧跟当下最热新片，永不缺席每一次大众讨论。' },
  'genre_high+obscurity_low':      { title: '大银幕狂热者', desc: '视听奇观与高燃剧情，是你走进影院的最佳理由。' },
  'genre_low+obscurity_low':       { title: '人间故事观察家', desc: '偏爱口碑上乘的现实与情感佳作，共情力满分。' },
  'obscurity_low+strictness_high': { title: '爆款质检员', desc: '越是人人夸的热门大片，你越要冷静挑一挑刺。' },
  'obscurity_low+strictness_low':  { title: '快乐观影人', desc: '看电影图的就是痛快与感动，好片绝不吝啬好评。' },
  'era_high+strictness_high':      { title: '黄金时代审片官', desc: '见过影史最好的年代，对当下的作品自然标准更高。' },
  'era_high+strictness_low':       { title: '温柔怀旧派', desc: '旧时光的滤镜自带魔力，老电影总能轻易打动你。' },
  'era_low+strictness_high':       { title: '当代锋利观察者', desc: '阅新片无数，却始终保持清醒的审美判断。' },
  'era_low+strictness_low':        { title: '新片捧场王', desc: '对每一部新鲜上映的作品都怀抱善意与期待。' },
  'genre_high+strictness_high':    { title: '硬核逻辑控', desc: '痴迷悬疑科幻与节奏张力，但绝不容忍剧情漏洞。' },
  'genre_high+strictness_low':     { title: '肾上腺素捕手', desc: '只要场面够燃、脑洞够大，就是一场完美的银幕冒险。' },
  'genre_low+strictness_high':     { title: '作者美学挑剔者', desc: '钟情艺术表达，对镜头语言与余韵要求极高。' },
  'genre_low+strictness_low':      { title: '银幕造梦诗意人', desc: '沉浸在缓慢而细腻的故事里，享受每一帧温柔。' },
  'era_high+genre_high':           { title: '经典类型片专家', desc: '从老牌警匪到经典科幻，你熟悉每一段银幕传奇。' },
  'era_high+genre_low':            { title: '复古文艺漫步者', desc: '偏爱上个世纪的慢节奏与胶片质感，自带松弛感。' },
  'era_low+genre_high':            { title: '次世代视效玩家', desc: '热爱当代工业大片与高概念爽片，追求极致沉浸。' },
  'era_low+genre_low':             { title: '当代生活记录者', desc: '关注当下时代的情绪与细腻叙事，观影即照镜子。' }
};

function median(arr) {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function parseList(val) {
  if (Array.isArray(val)) return val.map(x => String(x || '').trim()).filter(Boolean);
  if (typeof val === 'string') return val.split(/[\/、,，\s]+/).map(s => s.trim()).filter(Boolean);
  return [];
}

function parseYear(val) {
  const m = String(val || '').match(/(19|20)\d{2}/);
  return m ? Number(m[0]) : 0;
}

function decadeBucket(year) {
  if (!year) return '';
  if (year < 1980) return 'pre80';
  if (year < 1990) return '1980s';
  if (year < 2000) return '1990s';
  if (year < 2010) return '2000s';
  if (year < 2020) return '2010s';
  return '2020s';
}

function formatVotes(n) {
  if (!n || n <= 0) return '—';
  if (n >= 10000) return (n / 10000).toFixed(1) + '万';
  return String(Math.round(n));
}

/**
 * 构建用于好友合拍度计算的稀疏口味向量（类型 + 年代 + 国家 + 冷门度分档）
 */
function buildTasteVector(films) {
  const vec = {};
  const list = Array.isArray(films) ? films : [];
  if (!list.length) return vec;
  const n = list.length;
  const add = (key, w) => { vec[key] = (vec[key] || 0) + w; };

  list.forEach(f => {
    const genres = parseList(f.genres);
    if (genres.length) {
      const w = 1 / genres.length;
      genres.slice(0, 3).forEach(g => add('g:' + g, w));
    }
    const dec = decadeBucket(parseYear(f.year));
    if (dec) add('d:' + dec, 0.8);
    const countries = parseList(f.countries || f.country);
    if (countries.length) add('c:' + countries[0], 0.6);
    const rc = Number(f.ratingCount) || 0;
    if (rc > 0) {
      const lg = Math.log10(rc);
      const bucket = lg < 4.7 ? 'niche' : lg < 5.5 ? 'mid' : lg < 6.0 ? 'hot' : 'blockbuster';
      add('o:' + bucket, 0.7);
    }
  });

  // 归一化为占比
  Object.keys(vec).forEach(k => { vec[k] = Number((vec[k] / n).toFixed(4)); });
  return vec;
}

/**
 * 评估单个用户的观影人格
 * @param {Array<Object>} films 去重后的已看电影数组
 */
function evaluatePersona(films, { minFilms = MIN_FILMS, observedOnly = false } = {}) {
  const list = Array.isArray(films) ? films : [];
  const count = list.length;
  if (count < minFilms) {
    return {
      unlocked: false,
      count,
      minFilms,
      remaining: Math.max(0, minFilms - count)
    };
  }

  // 1. 冷门度（log10(ratingCount) 中位数；越小越冷门 → z 越大）
  const logVotes = list.map(f => Number(f.ratingCount) || 0).filter(v => v > 0).map(v => Math.log10(v));
  const medLogVotes = logVotes.length ? median(logVotes) : BASELINES.obscurity.mid;
  const zObscurity = (BASELINES.obscurity.mid - medLogVotes) / BASELINES.obscurity.spread;

  // 2. 严苛度（个人评分*2 - 豆瓣分均值；越小越严苛 → z 越大）
  const diffs = list
    .filter(f => Number(f.userRating) > 0 && Number(f.doubanRating || f.rating) > 0)
    .map(f => Number(f.userRating) * 2 - Number(f.doubanRating || f.rating));
  const hasStrictness = diffs.length >= MIN_RATED;
  const meanDiff = hasStrictness ? diffs.reduce((a, b) => a + b, 0) / diffs.length : 0;
  const zStrictness = hasStrictness ? (BASELINES.strictness.mid - meanDiff) / BASELINES.strictness.spread : 0;

  // 3. 年代感（2010 年前占比；越大越复古 → z 越大）
  const years = list.map(f => parseYear(f.year)).filter(y => y > 0);
  const pre2010Ratio = years.length ? years.filter(y => y < 2010).length / years.length : BASELINES.era.mid;
  const zEra = (pre2010Ratio - BASELINES.era.mid) / BASELINES.era.spread;

  // 4. 类型片偏好（类型片占比；越大越偏类型片 → z 越大）
  const withGenre = list.filter(f => parseList(f.genres).length > 0);
  const genreRatio = withGenre.length
    ? withGenre.filter(f => parseList(f.genres).some(g => GENRE_POP_SET.has(g))).length / withGenre.length
    : BASELINES.genre.mid;
  const zGenre = (genreRatio - BASELINES.genre.mid) / BASELINES.genre.spread;

  // 选出偏离人群最远的两个特征
  const candidates = [
    { axis: 'obscurity', z: zObscurity, pole: zObscurity >= 0 ? POLES.obscurity_high : POLES.obscurity_low },
    { axis: 'era',       z: zEra,       pole: zEra >= 0 ? POLES.era_high : POLES.era_low },
    { axis: 'genre',     z: zGenre,     pole: zGenre >= 0 ? POLES.genre_high : POLES.genre_low }
  ].filter(({ axis }) => !observedOnly || {
    obscurity: logVotes.length,
    era: years.length,
    genre: withGenre.length
  }[axis]);
  if (hasStrictness) {
    candidates.push({ axis: 'strictness', z: zStrictness, pole: zStrictness >= 0 ? POLES.strictness_high : POLES.strictness_low });
  }
  candidates.sort((a, b) => Math.abs(b.z) - Math.abs(a.z));

  const top2 = candidates.slice(0, 2);
  const badges = top2.map(t => t.pole.label);
  const pairKey = top2.map(t => t.pole.id).sort().join('+');
  const pairInfo = PAIR_TITLES[pairKey] || {
    title: badges.join(' · ') || '年度观影记录者',
    desc: badges.length ? '根据有资料的作品分析你的观影偏好。' : '已汇总观影记录，作品资料暂不足以判断观影偏好。'
  };

  // 统计最爱类型 & 最爱年代
  const genreCounts = {};
  const decCounts = {};
  list.forEach(f => {
    parseList(f.genres).forEach(g => { genreCounts[g] = (genreCounts[g] || 0) + 1; });
    const d = decadeBucket(parseYear(f.year));
    if (d) decCounts[d] = (decCounts[d] || 0) + 1;
  });
  const topGenres = Object.keys(genreCounts).sort((a, b) => genreCounts[b] - genreCounts[a]).slice(0, 3);
  const topDecade = Object.keys(decCounts).sort((a, b) => decCounts[b] - decCounts[a])[0] || '';

  const toPct = z => Math.round(clamp(50 + z * 22, 8, 92));
  const axes = [
    {
      key: 'obscurity',
      name: '冷门度',
      leftLabel: '大众热映',
      rightLabel: '小众冷门',
      percent: toPct(zObscurity),
      valueText: logVotes.length ? `中位评价 ${formatVotes(Math.pow(10, medLogVotes))} 人` : '样本不足'
    },
    {
      key: 'era',
      name: '年代感',
      leftLabel: '当代追新',
      rightLabel: '胶片怀旧',
      percent: toPct(zEra),
      valueText: `2010 年前占 ${Math.round(pre2010Ratio * 100)}%`
    },
    {
      key: 'genre',
      name: '类型偏好',
      leftLabel: '文艺剧情',
      rightLabel: '类型大片',
      percent: toPct(zGenre),
      valueText: `类型片占 ${Math.round(genreRatio * 100)}%`
    }
  ];
  if (hasStrictness) {
    const sign = meanDiff >= 0 ? '高' : '低';
    axes.splice(1, 0, {
      key: 'strictness',
      name: '严苛度',
      leftLabel: '宽容五星',
      rightLabel: '毒舌严苛',
      percent: toPct(zStrictness),
      valueText: `平均比豆瓣${sign} ${Math.abs(meanDiff).toFixed(2)} 分`
    });
  }

  return {
    unlocked: true,
    count,
    ratedCount: diffs.length,
    hasStrictness,
    pairKey,
    title: pairInfo.title,
    desc: pairInfo.desc,
    badges,
    topGenres,
    topDecade,
    axes: observedOnly ? axes.filter(axis => candidates.some(candidate => candidate.axis === axis.key)) : axes,
    tasteVector: buildTasteVector(list)
  };
}

/**
 * 计算两位用户的观影合拍度（基于口味向量余弦相似度，辅以共同看过影片展示）
 */
function computeCompatibility(vecA, vecB, filmsA = [], filmsB = []) {
  const a = vecA || {};
  const b = vecB || {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  let dot = 0, normA = 0, normB = 0;
  keys.forEach(k => {
    const va = Number(a[k]) || 0;
    const vb = Number(b[k]) || 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  });
  const cosine = (normA > 0 && normB > 0) ? dot / (Math.sqrt(normA) * Math.sqrt(normB)) : 0;

  // 共同看过的电影（按 doubanId 或标准化片名匹配）
  const mapA = new Map();
  (filmsA || []).forEach(f => {
    const k = f.doubanId ? `db:${f.doubanId}` : (f.title ? `t:${f.title}` : '');
    if (k) mapA.set(k, f.title || '');
  });
  const sharedTitles = [];
  const seenShared = new Set();
  (filmsB || []).forEach(f => {
    const k = f.doubanId ? `db:${f.doubanId}` : (f.title ? `t:${f.title}` : '');
    if (k && mapA.has(k) && !seenShared.has(k)) {
      seenShared.add(k);
      sharedTitles.push(f.title || mapA.get(k));
    }
  });

  // 口味向量余弦通常落在 0.45~0.98，拉伸到直观的 35~99%
  const rawScore = Math.round(clamp((cosine - 0.35) / 0.60 * 64 + 35, 35, 99));
  let tier = '平行宇宙', tierDesc = '你们的片单各成一派，互相安利能打开新世界';
  if (rawScore >= 86) {
    tier = '灵魂影伴';
    tierDesc = '审美高度同频，闭眼互相推荐都不会踩雷';
  } else if (rawScore >= 72) {
    tier = '黄金片友';
    tierDesc = '口味很合拍，约一场电影准能聊到散场';
  } else if (rawScore >= 56) {
    tier = '互补搭子';
    tierDesc = '有共同语言，也各有私藏的宝藏片单';
  }

  return {
    score: rawScore,
    cosine: Number(cosine.toFixed(4)),
    tier,
    tierDesc,
    sharedCount: sharedTitles.length,
    sharedTitles: sharedTitles.slice(0, 12)
  };
}

module.exports = {
  MIN_FILMS,
  MIN_RATED,
  evaluatePersona,
  buildTasteVector,
  computeCompatibility
};
