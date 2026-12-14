const { discardUnusedCovers, prepareAnnualCovers } = require('./annualCoverFiles.js');

const STORAGE_KEY = 'preview_annual_movie_list';
const BACKUP_KEY = 'annual_list_before_conflict';
const changeId = () => Date.now() + '-' + Math.random().toString(36).slice(2);
let checkedAt = 0;

function syncLabel(list) {
  if (list.syncIssue === 'CONFLICT') return '版本冲突';
  if (list.syncIssue === 'INVALID') return '数据异常，未同步';
  if (list.pendingChange || !list.cloudRev) return '待同步';
  return list.syncIssue ? '离线副本' : '已同步';
}

async function request(data) {
  const { result } = await wx.cloud.callFunction({ name: 'syncAnnualList', data });
  if (!result?.success || !Number.isInteger(result.rev)) {
    const error = new Error(result?.code === 'CONFLICT' ? '影单已在其它设备修改，请刷新' : '年度影单同步失败，请重试');
    error.code = result?.code;
    throw error;
  }
  return result;
}

// 不上传本机文件、临时图及页面状态。只同步影片信息和可复用的原始封面引用。
function snapshot(list) {
  const { _id, title, description, awards } = list;
  const items = list.items.map(movie => {
    const { _id, title, year, doubanId, from, rating, ratingCount, director, country,
      awardId, awardIds, noteTitle, noteRating, noteReview, noteDescription } = movie;
    const source = movie.annualCoverSource || movie.cover || '';
    const cover = /^(cloud|https?):\/\//.test(source) && !/^https?:\/\/(tmp|usr)\//.test(source) ? source : '';
    return { _id, title, year, doubanId, from, rating, ratingCount, director, country, cover,
      awardId, awardIds, noteTitle, noteRating, noteReview, noteDescription };
  });
  return { _id, title, description, awards, items };
}

function store(list) {
  if (list) wx.setStorageSync(STORAGE_KEY, list);
  else wx.removeStorageSync(STORAGE_KEY);
  return list;
}

function adopt(previous, remote) {
  const list = store(remote.list ? { ...remote.list, cloudRev: remote.rev } : null);
  discardUnusedCovers(previous?.items || [], list?.items || []);
  if (list) prepareAnnualCovers(list.items).catch(() => {});
  return list;
}

async function save(list, retry = false) {
  const pending = store({ ...list, pendingChange: (retry && list.pendingChange) || changeId() });
  if (pending.syncIssue === 'CONFLICT') return pending;
  try {
    const { rev } = await request({ action: 'save', rev: pending.cloudRev || 0,
      changeId: pending.pendingChange, list: snapshot(pending) });
    checkedAt = Date.now();
    return store({ ...pending, cloudRev: rev, pendingChange: '', syncIssue: '' });
  } catch (err) {
    const syncIssue = ['CONFLICT', 'INVALID'].includes(err.code) ? err.code : 'OFFLINE';
    return store({ ...pending, syncIssue });
  }
}

async function refresh(local, force = false) {
  if (local && (!local.cloudRev || local.pendingChange)) {
    const saved = await save(local, true);
    if (saved.cloudRev || saved.syncIssue !== 'CONFLICT') return saved;
    // 两台设备首次迁移时，空影单可能先到。只对第一版空记录自动处理，
    // 已编辑过的云端版本、双方都有电影、云端已删除的情况均保留冲突。
    let remote;
    try { remote = await request({ action: 'load' }); } catch (_) { return saved; }
    if (!remote.list) return saved;
    if (saved.items.length && !remote.list.items.length && remote.rev === 1) {
      wx.setStorageSync('annual_empty_before_migration', remote.list);
      return save({ ...saved, cloudRev: remote.rev, syncIssue: '' });
    }
    if (!saved.items.length && remote.list.items.length) {
      wx.setStorageSync('annual_empty_before_migration', saved);
      return adopt(saved, remote);
    }
    return saved;
  }
  // 列表、管理和海报连续读取时复用刚刚确认过的版本。
  if (local && !force && Date.now() - checkedAt < 15000) return local;
  let remote;
  try {
    remote = await request({ action: 'load' });
  } catch (err) {
    if (!local) throw err;
    return store({ ...local, syncIssue: 'OFFLINE' });
  }
  checkedAt = Date.now();
  // 云端版本倒退或集合被重建时，不用空记录覆盖设备上的有效副本。
  if (local && remote.rev < local.cloudRev) {
    return store({ ...local, pendingChange: changeId(), syncIssue: 'CONFLICT' });
  }
  if (local && local.cloudRev === remote.rev) return local.syncIssue ? store({ ...local, syncIssue: '' }) : local;
  if (!local && !remote.list) return null;
  return adopt(local, remote);
}

async function create(list) {
  const remote = await request({ action: 'load' });
  if (remote.list) {
    adopt(null, remote);
    throw new Error('已有个人年度影单，已从云端恢复');
  }
  return save({ ...list, cloudRev: remote.rev });
}

async function remove(list) {
  if (list.syncIssue === 'CONFLICT') throw new Error('请先解决版本冲突');
  const current = list.pendingChange || !list.cloudRev ? await save(list, true) : list;
  if (current.pendingChange) throw new Error('请先同步影单再删除');
  await request({ action: 'remove', listId: current._id, rev: current.cloudRev, changeId: changeId() });
  store(null);
  discardUnusedCovers(current.items, []);
}

async function resolve(list, choice, rev) {
  if (list.syncIssue !== 'CONFLICT') throw new Error('影单已更新，请刷新');
  const remote = await request({ action: 'load' });
  if (!choice) return { rev: remote.rev, title: remote.list?.title, count: remote.list?.items.length };
  if (rev !== remote.rev) throw new Error('云端影单已变化，请重新选择');
  if (choice === 'cloud') {
    wx.setStorageSync(BACKUP_KEY, list);
    adopt(list, remote);
  } else if (choice === 'device') {
    if (remote.list) wx.setStorageSync(BACKUP_KEY, remote.list);
    const updated = await save({ ...list, cloudRev: rev, syncIssue: '' });
    if (updated.pendingChange) throw new Error('尚未同步，请稍后重试');
  } else throw new Error('未知同步选项');
  return { success: true };
}

module.exports = { STORAGE_KEY, syncLabel, refresh, save, create, remove, resolve };
