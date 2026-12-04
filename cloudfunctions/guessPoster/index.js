const cloud = require('wx-server-sdk');
const crypto = require('crypto');
const rules = require('./logic');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;
const PUZZLES = 'guess_puzzles';
const RECORDS = 'guess_records';
const MODE = 'poster';
const one = res => Array.isArray(res && res.data) ? res.data[0] : res && res.data;
async function read(ref) {
  try { return one(await ref.get()) || null; } catch (e) {
    if (/not exist|does not exist|不存在/i.test(e.message || e.errMsg || '')) return null;
    throw e;
  }
}
const puzzleKeyOf = puzzle => crypto.createHash('sha256').update(JSON.stringify(['spotlight-v1', puzzle.date, puzzle.word, puzzle.cover])).digest('hex');
const slotDocId = (openid, mode, date, slot) => (slot === 1 ? openid + '_' + mode + '_' + date : openid + '_' + mode + '_' + date + '_' + slot);
const slotPuzzleId = (date, slot) => (slot === 1 ? MODE + '_' + date : MODE + '_' + date + '_' + slot);
async function loadPool() {
  const pool = [];
  for (let offset = 0; ; offset += 100) {
    const res = await db.collection('movie_facts').field({ title: true, year: true, director: true, directors: true, cover: true, subtype: true, ratingCount: true, memberOf: true }).skip(offset).limit(100).get();
    pool.push(...res.data);
    if (res.data.length < 100) break;
  }
  return pool;
}
function buildPuzzle(movie, date, s) {
  const director = Array.isArray(movie.directors) ? movie.directors.filter(Boolean).slice(0, 2).join(' / ') : (movie.director || '');
  return { mode: MODE, date, slot: s, word: rules.normalize(movie.title), title: movie.title, director, year: movie.year || '', cover: movie.cover };
}
async function commitPuzzle(puzzleId, puzzle) {
  return db.runTransaction(async tx => {
    const target = tx.collection(PUZZLES).doc(puzzleId);
    const existing = await read(target);
    if (existing) return existing;
    await target.set({ data: puzzle });
    return puzzle;
  });
}
async function ensureDailyPuzzles(date) {
  const slots = Array.from({ length: rules.DAILY_SLOTS }, (_, i) => i + 1);
  const existing = await Promise.all(slots.map(s => read(db.collection(PUZZLES).doc(slotPuzzleId(date, s)))));
  if (existing.every(Boolean)) return existing;
  const pool = await loadPool();
  return Promise.all(slots.map((s, idx) => {
    if (existing[idx]) return existing[idx];
    const movie = rules.choose(pool, date, s);
    return commitPuzzle(slotPuzzleId(date, s), buildPuzzle(movie, date, s));
  }));
}
async function puzzleFor(date, slot = 1) {
  const s = Math.max(1, Math.min(rules.DAILY_SLOTS, Number(slot) || 1));
  const puzzleId = slotPuzzleId(date, s);
  const ref = db.collection(PUZZLES).doc(puzzleId);
  const saved = await read(ref);
  if (saved) return saved;
  const pool = await loadPool();
  const movie = rules.choose(pool, date, s);
  // Every caller adopts the first committed daily puzzle, even if the pool changed meanwhile.
  return commitPuzzle(puzzleId, buildPuzzle(movie, date, s));
}
// 与电影填词（submitGuess）保持一致：昵称脱敏 + 云存储头像转临时链接，未设资料的兜底为「影迷 #四位数」
function maskNickname(n) {
  const s = Array.from(String(n || '').trim());
  if (!s.length) return '';
  if (s.length <= 2) return s[0] + '*';
  return s[0] + '*'.repeat(Math.min(s.length - 2, 3)) + s[s.length - 1];
}
async function profilesOf(openids) {
  const out = new Map();
  const ids = Array.from(new Set(openids.filter(Boolean)));
  if (!ids.length) return out;
  try {
    const res = await db.collection('users').where({ openid: _.in(ids) })
      .field({ openid: true, nickname: true, avatarUrl: true }).limit(100).get();
    ((res && res.data) || []).forEach(u => {
      if (!out.has(u.openid)) out.set(u.openid, { name: maskNickname(u.nickname), avatar: u.avatarUrl || '' });
    });
    const fileIds = Array.from(out.values()).map(p => p.avatar).filter(a => /^cloud:\/\//.test(a));
    if (fileIds.length && typeof cloud.getTempFileURL === 'function') {
      const t = await cloud.getTempFileURL({ fileList: fileIds });
      const urlOf = new Map(((t && t.fileList) || []).map(f => [f.fileID, f.tempFileURL || '']));
      out.forEach(p => { if (/^cloud:\/\//.test(p.avatar)) p.avatar = urlOf.get(p.avatar) || ''; });
    }
  } catch (e) {
    console.warn('[guessPoster] 读排行榜头像昵称失败（照旧显示影迷编号）:', e && (e.errMsg || e.message));
  }
  return out;
}
async function leaderboard(date, openid) {
  const byUser = new Map();
  const seenIds = new Set();
  for (let offset = 0; ; offset += 100) {
    const res = await db.collection(RECORDS).where({ mode: MODE, date, finished: true }).orderBy('_id', 'asc').skip(offset).limit(100).get();
    for (const r of res.data) {
      if (r._id) {
        if (seenIds.has(r._id)) continue;
        seenIds.add(r._id);
      }
      const cur = byUser.get(r.openid) || { openid: r.openid, score: 0, seconds: 0, solved: 0, finishedAt: 0 };
      cur.score += Number(r.score) || 0;
      cur.seconds += Number(r.usedSeconds) || 0;
      cur.solved += 1;
      cur.finishedAt = Math.max(cur.finishedAt, Number(r.finishedAt) || 0);
      byUser.set(r.openid, cur);
    }
    if (res.data.length < 100) break;
  }
  const list = [...byUser.values()]
    .filter(r => r.solved >= rules.DAILY_SLOTS)
    .sort((a, b) => b.score - a.score || a.seconds - b.seconds || a.finishedAt - b.finishedAt)
    .slice(0, 20);
  const profiles = await profilesOf(list.map(r => r.openid).concat(openid));
  const nameOf = id => (profiles.get(id) && profiles.get(id).name) || ('影迷 #' + String(rules.hash(id) % 10000).padStart(4, '0'));
  const avatarOf = id => (profiles.get(id) && profiles.get(id).avatar) || '';
  return {
    rows: list.map((r, i) => ({
      rank: i + 1,
      name: nameOf(r.openid),
      avatar: avatarOf(r.openid),
      score: r.score,
      seconds: r.seconds,
      solved: r.solved,
      me: r.openid === openid
    })),
    meAvatar: avatarOf(openid)
  };
}
async function readDaySummary(openid, date, currentSlot, currentRecord, dailyPuzzles, now) {
  const slots = Array.from({ length: rules.DAILY_SLOTS }, (_, i) => i + 1);
  const records = await Promise.all(slots.map(s => (
    s === currentSlot && currentRecord
      ? Promise.resolve(currentRecord)
      : read(db.collection(RECORDS).doc(slotDocId(openid, MODE, date, s)))
  )));
  let dayActiveMs = 0;
  const slotStatuses = [];
  const slotStates = dailyPuzzles ? [] : null;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    const p = dailyPuzzles ? dailyPuzzles[i] : null;
    const rawRec = records[i];
    const valid = rawRec && (!p || rawRec.puzzleKey === puzzleKeyOf(p));
    const rec = valid ? rawRec : null;
    const ms = rec ? (rec.finished ? (Number(rec.usedSeconds) || 0) * 1000 : (Number(rec.activeMs) || 0)) : 0;
    dayActiveMs += ms;
    slotStatuses.push({
      slot: s,
      finished: !!(rec && rec.finished),
      score: rec && rec.finished ? rec.score : 0,
      activeMs: ms
    });
    if (slotStates && p) {
      slotStates.push({ ...rules.publicState(rec || rules.initial(now), p, now), slot: s });
    }
  }
  return { slotStatuses, slotStates, dayActiveMs, dayElapsed: Math.floor(dayActiveMs / 1000) };
}
exports.main = async (event = {}) => {
  try {
    const openid = cloud.getWXContext().OPENID;
    if (!openid) return { success: false, error: '请在小程序内打开' };
    const now = Date.now(), todayStr = rules.today(now), action = event.action || 'state';
    let date = todayStr;
    if (event.date) {
      if (typeof event.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(event.date)) {
        return { success: false, error: '无效日期' };
      }
      const diff = rules.dayDiff(event.date, todayStr);
      if (!Number.isFinite(diff) || diff < 0) {
        return { success: false, code: 'DAY_CHANGED', error: '明天的题目还没揭晓' };
      }
      if (diff > rules.MAX_PAST_DAYS) {
        return { success: false, error: '只能回看前 ' + rules.MAX_PAST_DAYS + ' 天的题' };
      }
      date = event.date;
    }
    if (action === 'rank') {
      const board = await leaderboard(date, openid);
      return { success: true, date, today: todayStr, rows: board.rows, meAvatar: board.meAvatar };
    }
    if (event.practiceStep != null) throw new Error('测试切题已下线');
    const rawSlot = event.slot == null ? 1 : Number(event.slot);
    if (!Number.isInteger(rawSlot) || rawSlot < 1 || rawSlot > rules.DAILY_SLOTS) throw new Error('无效题号');
    const slot = rawSlot;
    const mode = MODE;
    const dailyPuzzles = action === 'state' ? await ensureDailyPuzzles(date) : null;
    const puzzle = dailyPuzzles ? dailyPuzzles[slot - 1] : await puzzleFor(date, slot);
    const puzzleKey = puzzleKeyOf(puzzle);
    const id = slotDocId(openid, mode, date, slot);
    if (action === 'spots') {
      const mine = await read(db.collection(RECORDS).doc(id));
      if (!mine || !mine.finished || mine.puzzleKey !== puzzleKey) throw new Error('猜对后可查看大家的位置');
      const where = { mode, date, finished: true, puzzleKey };
      const points = []; let total = 0;
      for (let offset = 0; ; offset += 100) {
        const res = await db.collection(RECORDS).where(where).skip(offset).limit(100).get();
        for (const row of res.data) {
          const spot = row.finalSpot;
          if (!spot || ![spot.x, spot.y].every(v => Number.isFinite(v) && v >= 0 && v <= 100)) continue;
          total++;
          const size = Number.isFinite(spot.size) && spot.size > 0 ? spot.size : 26;
          if (points.length < 120) {
            points.push({ key: 'p' + total, x: spot.x, y: spot.y, size, count: 1, me: row.openid === openid });
          }
        }
        if (res.data.length < 100) break;
      }
      return { success: true, date, total, mine: mine.finalSpot || null, points };
    }
    const result = await db.runTransaction(async tx => {
      const ref = tx.collection(RECORDS).doc(id);
      let record = await read(ref);
      if (!record || record.puzzleKey !== puzzleKey) record = { ...rules.initial(now), openid, mode, date, puzzleKey };
      const requestId = String(event.requestId || '').slice(0, 80);
      if (!['state', 'tick'].includes(action) && !requestId) throw new Error('缺少请求编号');
      // Retries after a lost response must never consume another credit or deduct twice.
      if (requestId && record.requests.includes(requestId)) return { record, ...(action === 'rewardStart' && record.reward ? { ticket: record.reward.ticket } : {}) };
      if (!record.finished && event.timing) {
        const { session, milliseconds } = event.timing;
        if (typeof session !== 'string' || !/^[a-z0-9_]{1,80}$/i.test(session) ||
            !Number.isSafeInteger(milliseconds) || milliseconds < 0 || milliseconds > 86400000) throw new Error('无效计时');
        record.timeSessions = record.timeSessions || {};
        const previous = record.timeSessions[session] || 0;
        record.activeMs = (record.activeMs || 0) + Math.max(0, milliseconds - previous);
        record.timeSessions[session] = Math.max(previous, milliseconds);
      }
      let ticket;
      if (action === 'rewardStart') {
        if (record.finished) throw new Error('今天已经答对啦');
        const kind = event.kind;
        if (!['hint', 'reveal', 'enhance'].includes(kind)) throw new Error('未知奖励');
        if (kind === 'enhance' && record.enhanceCredits == null) record.enhanceCredits = record.enhanced ? 0 : 1;
        const remaining = kind === 'enhance' ? 10 - (record.enhanceCount == null ? (record.enhanced ? 1 : 0) : record.enhanceCount) - record.enhanceCredits : kind === 'reveal' ? 6 - record.revealed.length - record.revealCredits :
          Array.from(puzzle.word).length - 1 - Object.keys(record.hints).length - record.hintCredits;
        if (remaining <= 0) throw new Error('可用次数已足够，无需再看视频');
        ticket = crypto.randomBytes(20).toString('hex');
        record.reward = { ticket, kind, expiresAt: now + 10 * 60000 };
      } else if (action === 'rewardClaim') {
        if (record.finished) throw new Error('今天已经答对啦');
        const reward = record.reward;
        if (!reward || reward.ticket !== event.ticket || now > reward.expiresAt) throw new Error('奖励已领取或过期，请重试');
        const creditKey = reward.kind === 'reveal' ? 'revealCredits' : reward.kind === 'enhance' ? 'enhanceCredits' : 'hintCredits';
        if (record[creditKey] == null) record[creditKey] = record.enhanced ? 0 : 1;
        record[creditKey]++;
        record.reward = null;
      } else if (!['state', 'tick'].includes(action)) record = rules.apply(record, puzzle, action, event, now);
      if (requestId) record.requests = record.requests.concat(requestId).slice(-100);
      record.updatedAt = now;
      // _id is supplied by doc(), never write the SDK-returned _id inside data.
      const { _id, ...data } = record;
      await ref.set({ data });
      return { record, ticket };
    });
    const summary = await readDaySummary(openid, date, slot, result.record, dailyPuzzles, now);
    return {
      success: true,
      ...rules.publicState(result.record, puzzle, now),
      today: todayStr,
      maxPastDays: rules.MAX_PAST_DAYS,
      slot,
      dailySlots: rules.DAILY_SLOTS,
      slotStatuses: summary.slotStatuses,
      ...(summary.slotStates ? { slotStates: summary.slotStates } : {}),
      dayActiveMs: summary.dayActiveMs,
      dayElapsed: summary.dayElapsed,
      ...(result.ticket ? { ticket: result.ticket } : {})
    };
  } catch (e) {
    console.error('guessPoster', e);
    return { success: false, error: e.message || '暂时无法加载，请重试' };
  }
};
