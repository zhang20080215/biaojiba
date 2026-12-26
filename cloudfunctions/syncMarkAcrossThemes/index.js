// 云函数：syncMarkAcrossThemes —— 统一电影标记写入入口（方案 A：user_movie_marks，1 人 1 文档）
//
// 电影类（能解析出有效 doubanId）：
//   直接 1 次原子更新 user_movie_marks.doc(openid)，全榜单按 doubanId 自动同步，
//   彻底消灭 movie_alias 查表与 5~15 倍 Marks 扩散写！
// 非电影类（游戏/景区/博物馆/省市等无 doubanId 条目）：
//   仅更新原 Marks 表中的 movieId 单条记录，不扩散。
//
// 入参：{ movieId, status, doubanId? }
//   status: 'watched' | 'wish' —— 设为该状态
//   status: null / '' / 'unwatched' —— 取消标记（删除记录）
// openid 一律从 wxContext 取，不接受前端传参。

const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const _ = db.command;
const unifiedMarks = require('./unifiedMarks');

function isClearStatus(status) {
  return !status || status === 'unwatched' || status === 'unread';
}

async function resolveDoubanId(movieId, explicitDoubanId) {
  if (unifiedMarks.isValidDoubanId(explicitDoubanId)) return String(explicitDoubanId).trim();
  const fromId = unifiedMarks.doubanIdFromLegacyMovieId(movieId);
  if (fromId) return fromId;
  const idMap = await unifiedMarks.getMovieIdToDoubanIdMap(db);
  return (idMap && idMap[String(movieId)]) || '';
}

exports.main = async (event) => {
  const wxContext = cloud.getWXContext();
  const openid = wxContext.OPENID;
  const movieId = event && event.movieId;
  const status = event && event.status;
  const explicitDoubanId = event && event.doubanId;

  if (!openid || !movieId) return { success: false, error: '参数不完整' };

  const clearing = isClearStatus(status);

  try {
    const unifiedEnabled = await unifiedMarks.isUnifiedEnabledFor(db, openid);
    const gid = unifiedEnabled ? await resolveDoubanId(movieId, explicitDoubanId) : '';

    if (unifiedEnabled && (gid || !unifiedMarks.isNonMovieId(movieId))) {
      await unifiedMarks.upsertUserMovieMarks(db, _, openid, [
        gid
          ? { doubanId: gid, status: clearing ? '' : status }
          : { legacyMovieId: movieId, status: clearing ? '' : status },
      ]);

      // 过渡期边界兜底：若该用户尚未完成懒迁移且本次是取消标记，顺手删掉旧 Marks 里这条记录，
      // 防止未迁移前旧行把取消的标记复活。已迁移用户无需触碰旧 Marks。
      if (clearing) {
        try {
          const userDoc = await unifiedMarks.readUserMovieMarks(db, openid);
          if (!userDoc.migrated) {
            await db.collection('Marks').where({ openid, movieId }).remove();
          }
        } catch (e) { /* 忽略非关键清理错误 */ }
      }

      return { success: true, self: true, unified: true, doubanId: gid, synced: 1, candidates: 1 };
    }

    // 非电影条目（游戏/景区/博物馆/省市等无 doubanId）：只维护 Marks 单条
    const existingRes = await db.collection('Marks')
      .where({ openid, movieId })
      .limit(50)
      .get();
    const rows = (existingRes && existingRes.data) || [];
    let existing = null;
    for (let i = 0; i < rows.length; i++) {
      if (!existing || new Date(rows[i].marked_at) > new Date(existing.marked_at)) {
        existing = rows[i];
      }
    }

    const now = new Date().toISOString();
    if (clearing) {
      if (existing) {
        await db.collection('Marks').where({ openid, movieId }).remove();
      }
      return { success: true, self: true, unified: false, synced: existing ? 1 : 0, candidates: 1 };
    }

    if (existing) {
      if (existing.status === status) {
        return { success: true, self: true, unified: false, synced: 0, candidates: 1 };
      }
      await db.collection('Marks').doc(existing._id).update({ data: { status, marked_at: now } });
    } else {
      await db.collection('Marks').add({ data: { movieId, openid, status, marked_at: now } });
    }
    return { success: true, self: true, unified: false, synced: 1, candidates: 1 };
  } catch (err) {
    console.error('[syncMarkAcrossThemes] 失败:', err);
    return { success: false, self: false, error: err.message };
  }
};
