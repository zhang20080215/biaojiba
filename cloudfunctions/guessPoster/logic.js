// Pure rules: keep answer-bearing data on the server.
const START_SCORE = 100;
const HELP_COST = 10;
const WRONG_COST = 5;
const MIN_VOTES = 100000;
const DAILY_SLOTS = 3;
const MAX_PAST_DAYS = 3;
const normalize = title => Array.from(String(title || '').normalize('NFKC').toUpperCase()).filter(ch => /[\p{L}\p{N}]/u.test(ch)).join('');
const today = (now = Date.now()) => new Date(now + 8 * 3600000).toISOString().slice(0, 10);
const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
function hash(text) {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}
function eligible(movie) {
  const word = normalize(movie.title);
  return Array.isArray(movie.memberOf) && movie.memberOf.some(theme => typeof theme === 'string' && theme.trim().length > 0) &&
    movie.subtype !== 'tv' && movie.subtype !== '电视剧' && /^cloud:\/\//.test(movie.cover || '') &&
    /^[\p{Script=Han}A-Z0-9]{2,16}$/u.test(word) && /\p{Script=Han}/u.test(word) && Number(movie.ratingCount) >= MIN_VOTES;
}
function choose(pool, date, slot = 1) {
  const sorted = pool.filter(eligible).sort((a, b) => hash(a._id) - hash(b._id) || a._id.localeCompare(b._id));
  if (!sorted.length) throw new Error('题库暂无符合榜单及热度要求的云海报，请检查 movie_facts');
  const day = Math.floor(Date.parse(date + 'T00:00:00Z') / 86400000);
  const s = Math.max(1, Number(slot) || 1) - 1;
  return sorted[(day * DAILY_SLOTS + s) % sorted.length];
}
function initial(now) {
  return { score: START_SCORE, revealed: [], hints: {}, revealCredits: 1, hintCredits: 1, enhanced: false, enhanceCount: 0, enhanceCredits: 1,
    wrongCount: 0, finished: false, createdAt: now, updatedAt: now, usedSeconds: 0, requests: [] };
}
function apply(record, puzzle, action, data, now, random = Math.random) {
  const r = JSON.parse(JSON.stringify(record));
  const word = Array.from(puzzle.word);
  if (r.finished) throw new Error('今天已经答对啦');
  if (action === 'reveal') {
    const tile = data.tile;
    if (!Number.isInteger(tile) || tile < 0 || tile > 5) throw new Error('请选择一块海报');
    if (r.revealed.includes(tile)) throw new Error('这块已经揭开');
    if (r.revealCredits < 1) throw new Error('揭图次数不足');
    r.revealCredits--; r.revealed.push(tile); r.score = Math.max(0, r.score - HELP_COST);
  } else if (action === 'hint') {
    const unknown = word.map((_, i) => i).filter(i => r.hints[i] == null);
    const index = unknown[Math.floor(random() * unknown.length)];
    if (Object.keys(r.hints).length >= word.length - 1) throw new Error('最后一个字留给你来猜');
    if (r.hintCredits < 1) throw new Error('提示次数不足');
    r.hintCredits--; r.hints[index] = word[index]; r.score = Math.max(0, r.score - HELP_COST);
  } else if (action === 'enhance') {
    const count = r.enhanceCount == null ? (r.enhanced ? 1 : 0) : r.enhanceCount;
    const credits = r.enhanceCredits == null ? (count ? 0 : 1) : r.enhanceCredits;
    if (count >= 10) throw new Error('光圈已放到最大');
    if (credits < 1) throw new Error('增大光圈次数不足');
    r.enhanceCount = count + 1; r.enhanceCredits = credits - 1; r.enhanced = true;
    r.score = Math.max(0, r.score - HELP_COST);
  } else if (action === 'answer') {
    const answer = normalize(data.answer);
    if (Array.from(answer).length !== word.length) throw new Error('请填满片名格子');
    if (answer === puzzle.word) {
      if (data.spot) {
        const { x, y } = data.spot;
        if (![x, y].every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100)) throw new Error('无效圆圈位置');
        const size = Math.min(86, 26 + 6 * (r.enhanceCount == null ? (r.enhanced ? 1 : 0) : r.enhanceCount));
        r.finalSpot = { x: Math.round(Math.max(size / 2, Math.min(100 - size / 2, x)) * 100) / 100,
          y: Math.round(Math.max(size / 3, Math.min(100 - size / 3, y)) * 100) / 100, size };
      }
      r.finished = true; r.finishedAt = now;
      r.usedSeconds = Math.max(1, Math.ceil((r.activeMs || 0) / 1000));
      r.reward = null;
    } else { r.wrongCount++; r.score = Math.max(0, r.score - WRONG_COST); }
  } else throw new Error('未知操作');
  r.updatedAt = now;
  return r;
}
function publicState(record, puzzle, now) {
  return { date: puzzle.date, cover: puzzle.cover, length: Array.from(puzzle.word).length,
    enhanceCount: record.enhanceCount == null ? (record.enhanced ? 1 : 0) : record.enhanceCount,
    enhanceCredits: record.enhanceCredits == null ? (record.enhanced ? 0 : 1) : record.enhanceCredits,
    spotSize: Math.min(86, 26 + 6 * (record.enhanceCount == null ? (record.enhanced ? 1 : 0) : record.enhanceCount)),
    enhanced: !!record.enhanced, score: record.score, revealed: record.revealed, hints: record.hints,
    revealCredits: record.revealCredits, hintCredits: record.hintCredits,
    wrongCount: record.wrongCount, finished: record.finished,
    activeMs: record.activeMs || 0,
    elapsed: record.finished ? record.usedSeconds : Math.floor((record.activeMs || 0) / 1000),
    ...(record.finished ? { title: puzzle.title, director: puzzle.director || '', year: puzzle.year } : {}) };
}
module.exports = { START_SCORE, HELP_COST, WRONG_COST, DAILY_SLOTS, MAX_PAST_DAYS, normalize, today, dayDiff, hash, eligible, choose, initial, apply, publicState };
