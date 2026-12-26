// 云函数：syncMarkAcrossThemes —— 统一电影标记写入入口（含 P0 全部加固）
//
// - 已入组 / 已迁移用户（mode === 'unified'）且为电影条目：
//     先 ensureUserMigrated，再 1 次原子更新 user_movie_marks.doc(openid)（_.set 整项替换清旧 imp），
//     全榜单按 doubanId 自动同步，0 次 movie_alias 扩散！
// - 未入组用户（mode === 'legacy'）：
//     完整保留原 movie_alias 跨榜扩散路径，灰度 0% 时 100% 等价基线行为（P0-01）。
// - 非电影条目（游戏/景区/博物馆/省市）：只写原 Marks 单条。

const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const _ = db.command;
const unifiedMarks = require('./unifiedMarks');

const ALIAS_COLLECTION = 'movie_alias';
const MAX_SIBLINGS = 40;
const QUERY_LIMIT = 500;

async function resolveDoubanId(movieId, explicitDoubanId) {
  if (unifiedMarks.isValidDoubanId(explicitDoubanId)) return String(explicitDoubanId).trim();
  const fromId = unifiedMarks.doubanIdFromLegacyMovieId(movieId);
  if (fromId) return fromId;
  const idMap = await unifiedMarks.getMovieIdToDoubanIdMap(db);
  return (idMap && idMap[String(movieId)]) || '';
}

async function runLegacyAliasSync(openid, movieId, status, clearing) {
  let siblings = [];
  if (!unifiedMarks.isNonMovieId(movieId)) {
    try {
      const res = await db.collection(ALIAS_COLLECTION).doc(movieId).get();
      siblings = ((res && res.data && res.data.siblings) || []).slice(0, MAX_SIBLINGS);
    } catch (err) {
      siblings = [];
    }
  }
  const targets = [movieId].concat(siblings.filter((sid) => sid !== movieId));

  const existingRes = await db.collection('Marks')
    .where({ openid, movieId: _.in(targets) })
    .limit(QUERY_LIMIT)
    .get();
  const existingMap = {};
  (existingRes.data || []).forEach((m) => {
    const prev = existingMap[m.movieId];
    if (!prev || new Date(m.marked_at) > new Date(prev.marked_at)) existingMap[m.movieId] = m;
  });

  const now = new Date().toISOString();
  const tasks = [];
  targets.forEach((sid) => {
    const existing = existingMap[sid];
    const push = (fn) => tasks.push({ sid, fn });
    if (clearing) {
      if (existing) {
        push(() => db.collection('Marks').where({ openid, movieId: sid }).remove());
      }
      return;
    }
    if (existing) {
      if (existing.status === status) return;
      // 手动改标同步摘除旧导入归属字段，避免日后迁移或撤销误删手动修改（修复 R7）
      const clearImp = { importId: _.remove(), importStatus: _.remove(), prevStatus: _.remove(), prevMarkedAt: _.remove() };
      push(() => db.collection('Marks').doc(existing._id).update({ data: { status, marked_at: now, ...clearImp } }));
    } else {
      push(() => db.collection('Marks').add({ data: { movieId: sid, openid, status, marked_at: now } }));
    }
  });

  const BATCH = 20;
  let done = 0;
  let self = true;
  for (let i = 0; i < tasks.length; i += BATCH) {
    const res = await Promise.all(
      tasks.slice(i, i + BATCH).map((t) =>
        t.fn().then(() => 1).catch((err) => {
          console.error('[syncMarkAcrossThemes] 写入失败', (err && err.errMsg) || err);
          if (t.sid === movieId) self = false;
          return 0;
        })
      )
    );
    done += res.reduce((a, b) => a + b, 0);
  }
  return { success: true, self, unified: false, synced: done, candidates: targets.length };
}

exports.main = async (event) => {
  const wxContext = cloud.getWXContext();
  const openid = wxContext.OPENID;
  const movieId = event && event.movieId;
  const hasStatus = event && Object.prototype.hasOwnProperty.call(event, 'status');
  const status = hasStatus ? event.status : undefined;
  const explicitDoubanId = event && event.doubanId;

  if (!openid || !movieId || !hasStatus) return { success: false, self: false, error: '参数不完整' };

  const parsed = unifiedMarks.parseMarkAction(status);
  if (!parsed.valid) return { success: false, self: false, error: '不支持的标记状态' };

  try {
    if (!unifiedMarks.isNonMovieId(movieId)) {
      const { mode, userDoc } = await unifiedMarks.resolveUserAuthority(db, openid);
      if (mode === 'unified') {
        await unifiedMarks.ensureUserMigrated(db, openid, userDoc);
        const gid = await resolveDoubanId(movieId, explicitDoubanId);
        await unifiedMarks.upsertUserMovieMarks(db, _, openid, [
          gid
            ? { doubanId: gid, legacyMovieId: movieId, status: parsed.normalized }
            : { legacyMovieId: movieId, status: parsed.normalized },
        ]);
        return { success: true, self: true, unified: true, doubanId: gid, synced: 1, candidates: 1 };
      }
    }

    return await runLegacyAliasSync(openid, movieId, parsed.normalized, parsed.clearing);
  } catch (err) {
    console.error('[syncMarkAcrossThemes] 失败:', err);
    return { success: false, self: false, error: err.message };
  }
};
