// 个人年度影单独立于历史 custom_lists。每个微信账号一份私有记录。
const cloud = require('wx-server-sdk');
const crypto = require('crypto');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const COLLECTION = 'personal_annual_lists';

function string(value, max, required = false) {
  if (value == null) value = '';
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw Error('INVALID');
  return value;
}

function snapshot(list) {
  if (!list || !/^local-annual-\d+$/.test(string(list._id, 64, true)) ||
      !Array.isArray(list.awards) || list.awards.length !== 20 ||
      !Array.isArray(list.items) || list.items.length > 20) throw Error('INVALID');
  const available = new Set();
  const awards = list.awards.map(({ id, name }) => {
    if (!/^award-([1-9]|1\d|20)$/.test(id) || available.has(id)) throw Error('INVALID');
    available.add(string(id, 12, true));
    return { id, name: string(name, 24, true) };
  });
  const ids = new Set();
  const subjects = new Set();
  const items = list.items.map(item => {
    const id = string(item._id, 200, true);
    const doubanId = string(item.doubanId, 64);
    const awardIds = item.awardIds || (item.awardId ? [item.awardId] : []);
    const noteRating = item.noteRating ?? 0;
    if (ids.has(id) || (doubanId && subjects.has(doubanId)) ||
        !Array.isArray(awardIds) || !awardIds.length || !awardIds.every(key => available.delete(key)) ||
        typeof noteRating !== 'number' || !Number.isInteger(noteRating * 2) || noteRating < 0 || noteRating > 5) {
      throw Error('INVALID');
    }
    ids.add(id);
    if (doubanId) subjects.add(doubanId);
    const cover = string(item.cover, 2048);
    return {
      _id: id, doubanId, title: string(item.title, 512, true),
      year: string(String(item.year || ''), 64), from: string(item.from, 100),
      director: string(item.director, 1024), country: string(item.country, 512),
      rating: Number(item.rating) || 0, ratingCount: Number(item.ratingCount) || 0,
      cover: /^(cloud|https?):\/\//.test(cover) && !/^https?:\/\/(tmp|usr)\//.test(cover) ? cover : '',
      awardIds, awardId: awardIds[0], noteRating,
      noteTitle: string(item.noteTitle, 24), noteDescription: string(item.noteDescription, 500),
      noteReview: string(item.noteReview, 500)
    };
  });
  return {
    _id: list._id, title: string(list.title, 20, true), description: string(list.description, 40),
    personalAwardsInitialized: true, awards, items
  };
}

async function read(id) {
  const query = () => db.collection(COLLECTION).where({ _id: id }).limit(1).get();
  try {
    return (await query()).data[0];
  } catch (err) {
    if (err.errCode !== -502005 && !/collection.*not.exist/i.test(err.message || err.errMsg)) throw err;
    try { await db.createCollection(COLLECTION); } catch (_) { /* 另一个请求可能先建好 */ }
    return (await query()).data[0];
  }
}

exports.main = async (event = {}) => {
  const { OPENID } = cloud.getWXContext();
  if (!OPENID) return { success: false, code: 'NO_USER' };
  const id = crypto.createHash('sha256').update(OPENID).digest('hex').slice(0, 32);
  try {
    const doc = await read(id);
    const rev = doc ? doc.rev : 0;
    if (event.action === 'load') return { success: true, rev, list: doc?.list || null };
    if (!['save', 'remove'].includes(event.action) || typeof event.changeId !== 'string' || !/^[\w-]{10,80}$/.test(event.changeId)) {
      return { success: false, code: 'INVALID' };
    }
    // 已经写入但手机未收到回执，重试直接返回原版本。
    if (doc && event.changeId === doc.changeId) return { success: true, rev };
    if (event.rev !== rev) return { success: false, code: 'CONFLICT' };
    if (event.action === 'remove' && (!doc?.list || doc.list._id !== event.listId)) {
      return { success: false, code: 'CONFLICT' };
    }
    // 删除只保留版本号和请求标识，避免离线设备把已删除的影单重新上传。
    const list = event.action === 'remove' ? null : snapshot(event.list);
    const data = { list, rev: rev + 1, changeId: event.changeId, updatedAt: new Date() };
    if (!doc) {
      // 固定主键 + add，两个设备首次上传不能相互覆盖。
      try {
        await db.collection(COLLECTION).add({ data: { ...data, _id: id } });
      } catch (err) {
        const other = await read(id);
        if (!other) throw err;
        if (other.changeId !== event.changeId) return { success: false, code: 'CONFLICT' };
      }
    } else {
      const res = await db.collection(COLLECTION).where({ _id: id, rev }).update({
        data: { ...data, list: list ? db.command.set(list) : null }
      });
      if (res.stats.updated !== 1) return { success: false, code: 'CONFLICT' };
    }
    return { success: true, rev: data.rev };
  } catch (err) {
    if (err.message === 'INVALID' || err instanceof TypeError) return { success: false, code: 'INVALID' };
    console.error('[syncAnnualList]', err.errCode || err.code || 'DB_ERROR');
    return { success: false, code: 'DB_ERROR' };
  }
};
