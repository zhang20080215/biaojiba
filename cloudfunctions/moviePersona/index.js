// 云函数：moviePersona —— 观影人格计算、快照存储与好友合拍度对比
//
// 集合 movie_personas（_id = openid）：
//   { _id: openid, shareId, nickname, avatarUrl, persona, tasteVector, films: [{doubanId, title}], count, updatedAt }
//
// action:
//   compute { nickname, avatarUrl } —— 从 Marks + DailyLogs(movie) 聚合已看影片，补齐 movie_facts 元数据，计算并保存快照
//   get                             —— 读取当前用户的已存快照（无则返回 exists: false）
//   compare { shareId }             —— 读取好友快照；若当前用户也有快照，同时计算实时好友合拍度与共同看过片单
const cloud = require('wx-server-sdk');
const unifiedMarks = require('./unifiedMarks');
const crypto = require('crypto');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const _ = db.command;

const PERSONA_COL = 'movie_personas';
const MAX_LIMIT = 100;
const MIN_FILMS = 30;
const MIN_RATED = 10;

const GENRE_POP_SET = new Set(['动作', '科幻', '悬疑', '惊悚', '犯罪', '冒险', '奇幻', '恐怖', '灾难', '武侠']);
const BASELINES = {
  obscurity:  { mid: 5.55, spread: 0.45 },
  strictness: { mid: -0.30, spread: 0.65 },
  era:        { mid: 0.45, spread: 0.22 },
  genre:      { mid: 0.48, spread: 0.16 }
};
const POLES = {
  obscurity_high:  { id: 'obscurity_high',  axis: 'obscurity',  label: '冷门掘金' },
  obscurity_low:   { id: 'obscurity_low',   axis: 'obscurity',  label: '大众共振' },
  strictness_high: { id: 'strictness_high', axis: 'strictness', label: '毒舌鉴片' },
  strictness_low:  { id: 'strictness_low',  axis: 'strictness', label: '五星慈善家' },
  era_high:        { id: 'era_high',        axis: 'era',        label: '胶片怀旧' },
  era_low:         { id: 'era_low',         axis: 'era',        label: '当代追新' },
  genre_high:      { id: 'genre_high',      axis: 'genre',      label: '类型片控' },
  genre_low:       { id: 'genre_low',       axis: 'genre',      label: '文艺漫游' }
};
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
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const parseList = val => Array.isArray(val) ? val.map(x => String(x || '').trim()).filter(Boolean)
  : typeof val === 'string' ? val.split(/[\/、,，\s]+/).map(s => s.trim()).filter(Boolean) : [];
const parseYear = val => { const m = String(val || '').match(/(19|20)\d{2}/); return m ? Number(m[0]) : 0; };
const decadeBucket = y => !y ? '' : y < 1980 ? 'pre80' : y < 1990 ? '1980s' : y < 2000 ? '1990s' : y < 2010 ? '2000s' : y < 2020 ? '2010s' : '2020s';
const formatVotes = n => !n || n <= 0 ? '—' : n >= 10000 ? (n / 10000).toFixed(1) + '万' : String(Math.round(n));

function buildTasteVector(films) {
  const vec = {};
  if (!films.length) return vec;
  const n = films.length;
  const add = (k, w) => { vec[k] = (vec[k] || 0) + w; };
  films.forEach(f => {
    const genres = parseList(f.genres);
    if (genres.length) genres.slice(0, 3).forEach(g => add('g:' + g, 1 / genres.length));
    const dec = decadeBucket(parseYear(f.year));
    if (dec) add('d:' + dec, 0.8);
    const countries = parseList(f.countries || f.country);
    if (countries.length) add('c:' + countries[0], 0.6);
    const rc = Number(f.ratingCount) || 0;
    if (rc > 0) {
      const lg = Math.log10(rc);
      add('o:' + (lg < 4.7 ? 'niche' : lg < 5.5 ? 'mid' : lg < 6.0 ? 'hot' : 'blockbuster'), 0.7);
    }
  });
  Object.keys(vec).forEach(k => { vec[k] = Number((vec[k] / n).toFixed(4)); });
  return vec;
}

function evaluatePersona(films) {
  const count = films.length;
  if (count < MIN_FILMS) return { unlocked: false, count, minFilms: MIN_FILMS, remaining: Math.max(0, MIN_FILMS - count) };
  const logVotes = films.map(f => Number(f.ratingCount) || 0).filter(v => v > 0).map(v => Math.log10(v));
  const medLogVotes = logVotes.length ? median(logVotes) : BASELINES.obscurity.mid;
  const zObscurity = (BASELINES.obscurity.mid - medLogVotes) / BASELINES.obscurity.spread;

  const diffs = films.filter(f => Number(f.userRating) > 0 && Number(f.doubanRating || f.rating) > 0)
    .map(f => Number(f.userRating) * 2 - Number(f.doubanRating || f.rating));
  const hasStrictness = diffs.length >= MIN_RATED;
  const meanDiff = hasStrictness ? diffs.reduce((a, b) => a + b, 0) / diffs.length : 0;
  const zStrictness = hasStrictness ? (BASELINES.strictness.mid - meanDiff) / BASELINES.strictness.spread : 0;

  const years = films.map(f => parseYear(f.year)).filter(y => y > 0);
  const pre2010Ratio = years.length ? years.filter(y => y < 2010).length / years.length : BASELINES.era.mid;
  const zEra = (pre2010Ratio - BASELINES.era.mid) / BASELINES.era.spread;

  const withGenre = films.filter(f => parseList(f.genres).length > 0);
  const genreRatio = withGenre.length ? withGenre.filter(f => parseList(f.genres).some(g => GENRE_POP_SET.has(g))).length / withGenre.length : BASELINES.genre.mid;
  const zGenre = (genreRatio - BASELINES.genre.mid) / BASELINES.genre.spread;

  const candidates = [
    { axis: 'obscurity', z: zObscurity, pole: zObscurity >= 0 ? POLES.obscurity_high : POLES.obscurity_low },
    { axis: 'era', z: zEra, pole: zEra >= 0 ? POLES.era_high : POLES.era_low },
    { axis: 'genre', z: zGenre, pole: zGenre >= 0 ? POLES.genre_high : POLES.genre_low }
  ];
  if (hasStrictness) candidates.push({ axis: 'strictness', z: zStrictness, pole: zStrictness >= 0 ? POLES.strictness_high : POLES.strictness_low });
  candidates.sort((a, b) => Math.abs(b.z) - Math.abs(a.z));

  const top2 = candidates.slice(0, 2);
  const pairKey = [top2[0].pole.id, top2[1].pole.id].sort().join('+');
  const pairInfo = PAIR_TITLES[pairKey] || { title: top2[0].pole.label + ' · ' + top2[1].pole.label, desc: '你的观影坐标独一无二。' };

  const genreCounts = {}, decCounts = {};
  films.forEach(f => {
    parseList(f.genres).forEach(g => { genreCounts[g] = (genreCounts[g] || 0) + 1; });
    const d = decadeBucket(parseYear(f.year));
    if (d) decCounts[d] = (decCounts[d] || 0) + 1;
  });
  const topGenres = Object.keys(genreCounts).sort((a, b) => genreCounts[b] - genreCounts[a]).slice(0, 3);
  const topDecade = Object.keys(decCounts).sort((a, b) => decCounts[b] - decCounts[a])[0] || '';
  const toPct = z => Math.round(clamp(50 + z * 22, 8, 92));
  const axes = [
    { key: 'obscurity', name: '冷门度', leftLabel: '大众热映', rightLabel: '小众冷门', percent: toPct(zObscurity), valueText: logVotes.length ? `中位评价 ${formatVotes(Math.pow(10, medLogVotes))} 人` : '样本不足' },
    { key: 'era', name: '年代感', leftLabel: '当代追新', rightLabel: '胶片怀旧', percent: toPct(zEra), valueText: `2010 年前占 ${Math.round(pre2010Ratio * 100)}%` },
    { key: 'genre', name: '类型偏好', leftLabel: '文艺剧情', rightLabel: '类型大片', percent: toPct(zGenre), valueText: `类型片占 ${Math.round(genreRatio * 100)}%` }
  ];
  if (hasStrictness) {
    axes.splice(1, 0, { key: 'strictness', name: '严苛度', leftLabel: '宽容五星', rightLabel: '毒舌严苛', percent: toPct(zStrictness), valueText: `平均比豆瓣${meanDiff >= 0 ? '高' : '低'} ${Math.abs(meanDiff).toFixed(2)} 分` });
  }
  return { unlocked: true, count, ratedCount: diffs.length, hasStrictness, pairKey, title: pairInfo.title, desc: pairInfo.desc, badges: [top2[0].pole.label, top2[1].pole.label], topGenres, topDecade, axes, tasteVector: buildTasteVector(films) };
}

function computeCompatibility(vecA, vecB, filmsA = [], filmsB = []) {
  const a = vecA || {}, b = vecB || {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  let dot = 0, normA = 0, normB = 0;
  keys.forEach(k => {
    const va = Number(a[k]) || 0, vb = Number(b[k]) || 0;
    dot += va * vb; normA += va * va; normB += vb * vb;
  });
  const cosine = (normA > 0 && normB > 0) ? dot / (Math.sqrt(normA) * Math.sqrt(normB)) : 0;
  const mapA = new Map();
  (filmsA || []).forEach(f => { const k = f.doubanId ? `db:${f.doubanId}` : (f.title ? `t:${f.title}` : ''); if (k) mapA.set(k, f.title || ''); });
  const sharedTitles = [], seenShared = new Set();
  (filmsB || []).forEach(f => {
    const k = f.doubanId ? `db:${f.doubanId}` : (f.title ? `t:${f.title}` : '');
    if (k && mapA.has(k) && !seenShared.has(k)) { seenShared.add(k); sharedTitles.push(f.title || mapA.get(k)); }
  });
  const score = Math.round(clamp((cosine - 0.35) / 0.60 * 64 + 35, 35, 99));
  let tier = '平行宇宙', tierDesc = '你们的片单各成一派，互相安利能打开新世界';
  if (score >= 86) { tier = '灵魂影伴'; tierDesc = '审美高度同频，闭眼互相推荐都不会踩雷'; }
  else if (score >= 72) { tier = '黄金片友'; tierDesc = '口味很合拍，约一场电影准能聊到散场'; }
  else if (score >= 56) { tier = '互补搭子'; tierDesc = '有共同语言，也各有私藏的宝藏片单'; }
  return { score, cosine: Number(cosine.toFixed(4)), tier, tierDesc, sharedCount: sharedTitles.length, sharedTitles: sharedTitles.slice(0, 12) };
}

async function readAll(query, maxPages = 12) {
  const out = [];
  for (let i = 0; i < maxPages; i++) {
    const res = await query.skip(i * MAX_LIMIT).limit(MAX_LIMIT).get();
    const rows = (res && res.data) || [];
    out.push(...rows);
    if (rows.length < MAX_LIMIT) break;
  }
  return out;
}

async function ensureCollection() {
  try { await db.createCollection(PERSONA_COL); } catch (e) { /* 已存在 */ }
}

function makeShareId(openid) {
  return crypto.createHash('sha256').update('persona:' + openid).digest('hex').slice(0, 12);
}

async function collectUserFilms(openid) {
  const byKey = new Map();
  const markIds = [];
  const doubanIds = new Set();

  // 1. 每日电影（含个人评分）
  try {
    const logs = await readAll(db.collection('DailyLogs').where({ openid, theme: 'movie' }).field({ entries: true }));
    logs.forEach(day => {
      (day.entries || []).forEach(en => {
        const m = en.meta || {};
        const dbId = String(m.doubanId || '').replace(/\D/g, '');
        const key = dbId ? `db:${dbId}` : (m.title ? `t:${m.title}` : '');
        if (!key) return;
        if (dbId) doubanIds.add(dbId);
        const cur = byKey.get(key) || { doubanId: dbId, title: m.title || '', year: m.year || '', ratingCount: 0, doubanRating: 0, genres: [], countries: [], userRating: 0 };
        if (Number(m.rating) > 0) cur.userRating = Number(m.rating);
        if (m.platform && m.platform.douban && Number(m.platform.douban) > 0) cur.doubanRating = Number(m.platform.douban);
        byKey.set(key, cur);
      });
    });
  } catch (e) { console.warn('[moviePersona] read DailyLogs failed', e.message); }

  // 2. 榜单已看标记（命中灰度/已迁移用户走 user_movie_marks 含 legacy 兜底，否则读旧 Marks）
  try {
    const { mode, userDoc } = await unifiedMarks.resolveUserAuthority(db, openid);
    if (mode === 'unified') {
      const migratedDoc = await unifiedMarks.ensureUserMigrated(db, openid, userDoc);
      Object.keys(migratedDoc.marks || {}).forEach(gid => {
        const entry = migratedDoc.marks[gid];
        if (entry && unifiedMarks.decodeStatus(entry.s) === 'watched') doubanIds.add(String(gid));
      });
      Object.keys(migratedDoc.legacy || {}).forEach(rawKey => {
        const entry = migratedDoc.legacy[rawKey];
        if (entry && unifiedMarks.decodeStatus(entry.s) === 'watched') {
          const mid = unifiedMarks.decodeLegacyKey(rawKey);
          if (mid && !unifiedMarks.isNonMovieId(mid)) markIds.push(mid);
        }
      });
    } else {
      const marks = await readAll(db.collection('Marks').where({ openid, status: 'watched' }).field({ movieId: true }));
      marks.forEach(m => {
        const id = String(m.movieId || '');
        if (!id || /^(scenic5a_|museum_|province_|city_)/.test(id)) return;
        markIds.push(id);
      });
    }
  } catch (e) { console.warn('[moviePersona] read Marks failed', e.message); }

  // 3. 批量从 movie_facts 回填元数据（通过 movieIds 命中榜单标记，通过 _id 命中每日电影）
  const factDocs = [];
  for (let i = 0; i < markIds.length; i += 50) {
    const chunk = markIds.slice(i, i + 50);
    try {
      const res = await db.collection('movie_facts').where({ movieIds: _.in(chunk) })
        .field({ _id: true, title: true, year: true, rating: true, ratingCount: true, genres: true, countries: true, subtype: true })
        .limit(100).get();
      if (res && res.data) factDocs.push(...res.data);
    } catch (e) { /* 忽略单片失败 */ }
  }
  const missingDbIds = Array.from(doubanIds).filter(id => !factDocs.some(f => String(f._id) === id));
  for (let i = 0; i < missingDbIds.length; i += 50) {
    const chunk = missingDbIds.slice(i, i + 50);
    try {
      const res = await db.collection('movie_facts').where({ _id: _.in(chunk) })
        .field({ _id: true, title: true, year: true, rating: true, ratingCount: true, genres: true, countries: true, subtype: true })
        .limit(100).get();
      if (res && res.data) factDocs.push(...res.data);
    } catch (e) {}
  }

  factDocs.forEach(f => {
    if (f.subtype === 'tv') return;
    const dbId = String(f._id);
    const key = `db:${dbId}`;
    const cur = byKey.get(key) || { doubanId: dbId, title: f.title || '', year: f.year || '', userRating: 0 };
    cur.title = cur.title || f.title || '';
    cur.year = cur.year || f.year || '';
    cur.doubanRating = Number(f.rating) || cur.doubanRating || 0;
    cur.ratingCount = Number(f.ratingCount) || cur.ratingCount || 0;
    cur.genres = f.genres || cur.genres || [];
    cur.countries = f.countries || cur.countries || [];
    byKey.set(key, cur);
  });

  return Array.from(byKey.values());
}

exports.main = async (event = {}) => {
  const { OPENID } = cloud.getWXContext();
  const action = event.action || 'get';

  try {
    if (action === 'get') {
      if (!OPENID) return { success: false, error: '未获取到用户身份' };
      try {
        const res = await db.collection(PERSONA_COL).doc(OPENID).get();
        if (res && res.data) return { success: true, exists: true, snapshot: res.data };
      } catch (e) {}
      return { success: true, exists: false };
    }

    if (action === 'compute') {
      if (!OPENID) return { success: false, error: '未获取到用户身份' };
      const films = await collectUserFilms(OPENID);
      const result = evaluatePersona(films);
      if (!result.unlocked) {
        return { success: true, unlocked: false, count: result.count, minFilms: result.minFilms, remaining: result.remaining };
      }
      await ensureCollection();
      const shareId = makeShareId(OPENID);
      const { tasteVector, ...personaView } = result;
      const snapshot = {
        shareId,
        nickname: String(event.nickname || '').trim().slice(0, 24) || '标记吧影迷',
        avatarUrl: String(event.avatarUrl || '').trim().slice(0, 300),
        persona: personaView,
        tasteVector,
        films: films.slice(0, 500).map(f => ({ doubanId: f.doubanId || '', title: f.title || '' })),
        count: result.count,
        updatedAt: Date.now()
      };
      await db.collection(PERSONA_COL).doc(OPENID).set({ data: snapshot });
      return { success: true, unlocked: true, snapshot };
    }

    if (action === 'compare') {
      const targetShareId = String(event.shareId || '').trim();
      if (!targetShareId) return { success: false, error: '缺少好友分享 ID' };
      let friendDoc = null;
      try {
        const res = await db.collection(PERSONA_COL).where({ shareId: targetShareId }).limit(1).get();
        friendDoc = res && res.data && res.data[0];
      } catch (e) {}
      if (!friendDoc) return { success: false, code: 'NOT_FOUND', error: '好友的观影人格不存在或尚未生成' };

      const friendPublic = {
        shareId: friendDoc.shareId,
        nickname: friendDoc.nickname || '标记吧影迷',
        avatarUrl: friendDoc.avatarUrl || '',
        persona: friendDoc.persona,
        count: friendDoc.count,
        isSelf: !!OPENID && friendDoc._id === OPENID
      };

      let myDoc = null;
      if (OPENID && friendDoc._id !== OPENID) {
        try {
          const r = await db.collection(PERSONA_COL).doc(OPENID).get();
          myDoc = r && r.data;
        } catch (e) {}
      }

      const compatibility = myDoc
        ? computeCompatibility(myDoc.tasteVector, friendDoc.tasteVector, myDoc.films, friendDoc.films)
        : null;

      return {
        success: true,
        friend: friendPublic,
        mySnapshot: myDoc ? { shareId: myDoc.shareId, nickname: myDoc.nickname, avatarUrl: myDoc.avatarUrl, persona: myDoc.persona, count: myDoc.count } : null,
        compatibility
      };
    }

    return { success: false, error: `未知 action: ${action}` };
  } catch (err) {
    console.error('[moviePersona] error:', err);
    return { success: false, error: err.message || '服务繁忙，请稍后再试' };
  }
};
