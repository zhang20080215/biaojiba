const { AWARDS, awardIdsOf } = require('./annualView.js');
const { awaitPreviewAccount } = require('./previewAccount.js');
const { cachedCover, prepareAnnualCovers, discardUnusedCovers } = require('./annualCoverFiles.js');
const sync = require('./annualListSync.js');

const MAX_ITEMS = 200;
const TITLE_MAX = 20;
const DESC_MAX = 40;
const NOTE_TITLE_MAX = 24;
const NOTE_DESC_MAX = 500;
const NOTE_REVIEW_MAX = 500;
const STORAGE_KEY = sync.STORAGE_KEY;
const ID_PREFIX = 'local-annual-';
const ANNUAL_MAX_ITEMS = AWARDS.length;

const isLocalAnnualList = id => typeof id === 'string' && id.indexOf(ID_PREFIX) === 0;
const clip = (text, limit) => String(text || '').trim().slice(0, limit);

function normalizeNoteRating(value) {
  const rating = Number(value);
  return Number.isFinite(rating) && rating >= 0 && rating <= 5 ? Math.round(rating * 2) / 2 : 0;
}

function initializeAwards({ _id, title, description }) {
  return {
    _id, title, description,
    personalAwardsInitialized: true,
    awards: AWARDS.map(award => ({ ...award })),
    items: [],
  };
}

function summary(list) {
  return {
    _id: list._id,
    type: 'movie',
    format: 'annual',
    local: true,
    syncLabel: sync.syncLabel(list),
    isOwner: true,
    isPublic: false,
    title: list.title,
    description: list.description,
    count: list.items.length,
    max: ANNUAL_MAX_ITEMS,
    covers: list.items.slice(0, 4).map(item => cachedCover(item) || item.cover).filter(Boolean),
  };
}

function newMovie(item, awardId) {
  const doubanId = String(item.doubanId || '');
  const id = String(item._id || (doubanId ? `cm_${doubanId}` : ''));
  if (!id || !item.title) return null;
  return {
    ...item,
    awardIds: awardId ? [awardId] : [],
    _id: id,
    doubanId,
    awardId,
    noteTitle: '',
    noteDescription: '',
    noteRating: item.from === 'daily' ? normalizeNoteRating(item.noteRating) : 0,
    noteReview: item.from === 'daily' ? clip(item.noteReview, NOTE_REVIEW_MAX) : '',
  };
}

function addItems(list, incoming) {
  const { items, awards } = list;
  const ids = new Set(items.map(item => item._id));
  const doubanIds = new Set(items.map(item => item.doubanId).filter(Boolean).map(String));
  const used = new Set(items.flatMap(awardIdsOf));
  const available = awards.filter(award => !used.has(award.id));
  const addedIds = [];
  const addedDoubanIds = [];
  let skipped = 0;
  let overflow = 0;
  for (const item of (incoming || [])) {
    const award = available[addedIds.length];
    const movie = newMovie(item, award && award.id);
    if (!movie) continue;
    const { _id: id, doubanId } = movie;
    if (ids.has(id) || (doubanId && doubanIds.has(doubanId))) {
      skipped++;
      continue;
    }
    if (items.length >= ANNUAL_MAX_ITEMS || !award) {
      overflow++;
      continue;
    }
    ids.add(id);
    if (doubanId) {
      doubanIds.add(doubanId);
      addedDoubanIds.push(doubanId);
    }
    items.push(movie);
    addedIds.push(id);
  }
  return { added: addedIds.length, addedIds, addedDoubanIds, skipped, overflow, count: items.length, max: ANNUAL_MAX_ITEMS };
}

function withAwardIds(item, awardIds) {
  return { ...item, awardIds, awardId: awardIds[0] || '' };
}

// 一部电影只保存一份文案，清空最后一个奖项时才删除电影。
function detachAward(items, index, id) {
  const movie = items[index];
  const remaining = awardIdsOf(movie).filter(value => value !== id);
  if (!remaining.length) items.splice(index, 1);
  else items[index] = withAwardIds(movie, remaining);
}

function assignMovie(list, award, incoming) {
  const movie = incoming && newMovie(incoming, award.id);
  if (!movie) throw new Error('请选择一部电影');
  const { items } = list;
  const current = items.findIndex(item => awardIdsOf(item).includes(award.id));
  const existing = items.find(item => item._id === movie._id ||
    (movie.doubanId && String(item.doubanId || '') === movie.doubanId));
  if (existing && awardIdsOf(existing).includes(award.id)) return;
  if (current >= 0 && !existing && awardIdsOf(items[current]).length === 1) {
    items[current] = movie;
    return;
  }
  if (current >= 0) detachAward(items, current, award.id);
  if (existing) {
    items[items.indexOf(existing)] = withAwardIds(existing, [...awardIdsOf(existing), award.id]);
    return;
  }
  if (items.length >= ANNUAL_MAX_ITEMS) throw new Error(`影单已达 ${ANNUAL_MAX_ITEMS} 部上限`);
  const positions = new Map(list.awards.map((entry, index) => [entry.id, index]));
  const next = items.findIndex(item => !positions.has(item.awardId) || positions.get(item.awardId) > positions.get(award.id));
  items.splice(next < 0 ? items.length : next, 0, movie);
}

// 同一台设备串行读改写，避免启动同步的回执覆盖刚完成的编辑。
let queue = Promise.resolve();
async function callLocalAnnualList(action, data = {}) {
  const localId = isLocalAnnualList(data.listId);
  const create = action === 'create' && data.type === 'movie' && data.format === 'annual';
  if (!localId && !create && action !== 'mine') return;
  const task = queue.then(async () => {
    if (!(await awaitPreviewAccount())) {
      if (localId) throw new Error('这份影单仅创建者可见');
      return;
    }
    return handleAnnualList(action, data);
  });
  queue = task.catch(() => {});
  return task;
}

async function handleAnnualList(action, data) {
  let stored = wx.getStorageSync(STORAGE_KEY);
  if (action === 'create') {
    if (stored) throw new Error('已有个人年度影单');
    const list = initializeAwards({
      _id: ID_PREFIX + Date.now(),
      title: clip(data.title, TITLE_MAX) || `${new Date().getFullYear()} 个人年度影单`,
      description: clip(data.description, DESC_MAX),
    });
    const saved = await sync.create(list);
    return { success: true, listId: saved._id, list: summary(saved) };
  }

  if (action === 'mine' || action === 'get') {
    if (!stored || stored.personalAwardsInitialized) {
      stored = await sync.refresh(stored, action === 'mine');
    }
  }
  if (action === 'mine' && !stored) return;
  if (!stored || !isLocalAnnualList(stored._id) || (action !== 'mine' && stored._id !== data.listId)) {
    throw new Error('个人年度影单不存在');
  }

  // 兼容最初没有个人奖项的预览版，先保留旧数据。
  let list = stored;
  if (!stored.personalAwardsInitialized) {
    wx.setStorageSync('annual_list_before_awards', stored);
    list = await sync.save(initializeAwards(stored));
  }
  if (action === 'mine') return summary(list);
  if (action === 'resolveAnnualSync') return sync.resolve(list, data.choice, data.rev);
  const items = list.items;
  const findAward = id => list.awards.find(award => award.id === id);
  if (action === 'get') {
    const movies = items.map((item, i) => {
      const awardIds = awardIdsOf(item);
      const assigned = awardIds.map(findAward).filter(Boolean);
      const awardNames = assigned.map(entry => entry.name);
      const awardPositions = assigned.map(entry => list.awards.indexOf(entry));
      const local = cachedCover(item);
      return { ...item, ...(local ? { cover: local, annualCoverSource: item.cover } : {}), awardIds, awardNames, awardPositions,
        noteTitle: awardNames[0] || item.noteTitle, rank: i + 1 };
    });
    return { success: true, list: { ...summary(list), awards: list.awards }, movies, marks: [] };
  }
  if (action === 'remove') {
    await sync.remove(list);
    return { success: true };
  }

  const previous = items.slice();
  let result = {};
  switch (action) {
    case 'rename':
      list.title = clip(data.title, TITLE_MAX);
      if (!list.title) throw new Error('影单名称不能为空');
      if (typeof data.description === 'string') list.description = clip(data.description, DESC_MAX);
      break;
    case 'addItems':
      result = addItems(list, data.items);
      break;
    case 'moveAward': {
      const from = list.awards.findIndex(award => award.id === data.awardId);
      const to = data.toIndex;
      if (from < 0 || !Number.isInteger(to) || to < 0 || to >= list.awards.length) {
        throw new Error('奖项顺序已变更，请刷新后再试');
      }
      list = { ...list, awards: list.awards.slice(), items: items.slice() };
      const [award] = list.awards.splice(from, 1);
      list.awards.splice(to, 0, award);
      break;
    }
    case 'renameAward':
    case 'assignAward': {
      const award = findAward(data.awardId);
      if (!award) throw new Error('这个奖项不存在');
      if (action === 'renameAward') {
        const name = clip(data.name, NOTE_TITLE_MAX);
        if (!name) throw new Error('奖项名称不能为空');
        award.name = name;
      } else {
        assignMovie(list, award, data.movie);
      }
      break;
    }
    case 'clearAward': {
      const index = items.findIndex(item => item._id === data.id && awardIdsOf(item).includes(data.awardId));
      if (!findAward(data.awardId) || index < 0) throw new Error('奖项已变更，请刷新后再试');
      detachAward(items, index, data.awardId);
      result.count = items.length;
      break;
    }
    case 'removeItems': {
      const ids = new Set(data.ids || []);
      list.items = items.filter(item => !ids.has(item._id));
      result.count = list.items.length;
      break;
    }
    case 'updateItemNote':
    case 'moveItem': {
      const index = items.findIndex(item => item._id === data.id);
      if (index < 0) throw new Error('这部电影已不在影单中');
      if (action === 'updateItemNote') {
        const updated = {
          ...items[index],
          noteTitle: clip(data.noteTitle, NOTE_TITLE_MAX),
          noteDescription: clip(data.noteDescription, NOTE_DESC_MAX),
        };
        if (Array.isArray(data.awardIds)) {
          const ids = [...new Set(data.awardIds)];
          if (!ids.length || ids.some(id => !findAward(id))) throw new Error('请至少选择一个有效奖项');
          const taken = new Set(items.filter(item => item._id !== data.id).flatMap(awardIdsOf));
          if (ids.some(id => taken.has(id))) throw new Error('奖项已被其他电影选用，请重新选择');
          updated.awardIds = ids;
          updated.awardId = ids[0];
        } else {
          const award = findAward(updated.awardId);
          if (award) {
            if (!updated.noteTitle) throw new Error('奖项名称不能为空');
            award.name = updated.noteTitle;
          }
        }
        if (data.noteRating != null) updated.noteRating = normalizeNoteRating(data.noteRating);
        if (typeof data.noteReview === 'string') updated.noteReview = clip(data.noteReview, NOTE_REVIEW_MAX);
        items[index] = updated;
      } else {
        const to = Number.isInteger(data.toIndex) ? data.toIndex : { top: 0, up: index - 1, down: index + 1 }[data.to];
        if (Number.isInteger(to) && to >= 0 && to < items.length && to !== index) {
          const [item] = items.splice(index, 1);
          items.splice(to, 0, item);
        }
      }
      break;
    }
    default:
      throw new Error('本机影单不支持此操作');
  }
  // 按首个获奖位置同步不重复展示的版式。文案仍属于电影，奖项改名与排序互不影响。
  if (['moveAward', 'assignAward', 'clearAward', 'addItems'].includes(action) ||
      (action === 'updateItemNote' && Array.isArray(data.awardIds))) {
    const order = new Map(list.awards.map((award, index) => [award.id, index]));
    const position = movie => Math.min(order.size, ...awardIdsOf(movie).map(id => order.get(id) ?? order.size));
    list.items.sort((a, b) => position(a) - position(b));
  }
  const saving = sync.save(list);
  let preparing;
  if (['assignAward', 'addItems', 'clearAward', 'removeItems'].includes(action)) {
    discardUnusedCovers(previous, list.items);
    const added = action === 'assignAward'
      ? list.items.filter(item => awardIdsOf(item).includes(data.awardId))
      : list.items.filter(item => (result.addedIds || []).includes(item._id));
    if (added.length) preparing = prepareAnnualCovers(added);
  }
  const [saved] = await Promise.all([saving, preparing]);
  return { success: true, syncLabel: sync.syncLabel(saved), ...result };
}

async function syncExistingAnnualList() {
  const stored = wx.getStorageSync(STORAGE_KEY);
  if (!stored?.personalAwardsInitialized || (!stored.items.length && !stored.pendingChange && !stored.cloudRev)) return;
  const result = await callLocalAnnualList('mine');
  if (stored.cloudRev || !result) return;
  const title = result.syncLabel === '已同步' ? result.count + ' 部电影已同步' :
    result.syncLabel === '版本冲突' ? '请在管理页选择影单版本' : '影单已保留，等待同步';
  wx.showToast({ title, icon: 'none', duration: 2400 });
}

module.exports = {
  MAX_ITEMS, ANNUAL_MAX_ITEMS, TITLE_MAX, DESC_MAX, NOTE_TITLE_MAX, NOTE_DESC_MAX, NOTE_REVIEW_MAX,
  normalizeNoteRating, isLocalAnnualList, callLocalAnnualList, syncExistingAnnualList,
};
