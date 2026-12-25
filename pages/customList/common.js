// 自建影单 / 书单三个页面（index 入口 / edit 管理 / add 添加）共用的小工具。
// 清单本身由云函数 customList 存取（集合 custom_lists），展示与标记复用通用榜单页：
//   影单 → pages/genericList/list/list?theme=customMovie&listId=xxx
//   书单 → pages/genericBookList/list/list?theme=customBook&listId=xxx
const { AWARDS, awardIdsOf, annualHeading, annualAwards, setAnnualNavigation } = require('../../utils/annualView.js');
const catalog = require('../../utils/themeCatalog.js');
const {
  MAX_ITEMS, TITLE_MAX, DESC_MAX, NOTE_TITLE_MAX, NOTE_DESC_MAX, NOTE_REVIEW_MAX,
  normalizeNoteRating, callLocalAnnualList,
} = require('../../utils/localAnnualList.js');

const TYPE_META = {
  movie: {
    noun: '影单', unit: '部', item: '电影', verb: '片名',
    theme: 'customMovie',
    listPage: '/pages/genericList/list/list',
    brand: '#526631', soft: '#EEF2E5',
    searchFn: 'searchMovieByTitle',
  },
  book: {
    noun: '书单', unit: '本', item: '图书', verb: '书名',
    theme: 'customBook',
    listPage: '/pages/genericBookList/list/list',
    brand: '#8A5A3C', soft: '#F5ECE4',
    searchFn: 'searchBookByTitle',
  },
};

async function callList(action, data) {
  if (action !== 'mine') {
    const local = await callLocalAnnualList(action, data);
    if (local) return local;
  }
  const res = await wx.cloud.callFunction({ name: 'customList', data: { action, ...(data || {}) } });
  const result = res && res.result;
  if (!result || !result.success) {
    const err = new Error((result && result.error) || '网络异常，请重试');
    err.code = result && result.code;
    throw err;
  }
  if (action === 'mine') {
    const local = await callLocalAnnualList(action);
    if (local) return { ...result, lists: [local, ...(result.lists || [])] };
  }
  return result;
}

function listUrl(list) {
  const meta = TYPE_META[list.type];
  const annual = list.type === 'movie' && list.format === 'annual';
  const page = annual ? '/pages/genericList/annual/annual' : meta.listPage;
  return `${page}?theme=${meta.theme}&listId=${list._id}&title=${encodeURIComponent(list.title || '')}${annual ? '&format=annual' : ''}`;
}

const CARD_META = [
  { key: 'movie', type: 'movie', format: 'standard', label: '标准影单' },
  { key: 'annual', type: 'movie', format: 'annual', label: '个人年度影单' },
  { key: 'book', type: 'book', format: 'standard', label: '书单' },
];

const imageCacheManager = require('../../utils/imageCacheManager.js');

function formatCustomCover(url) {
  if (!url) return '';
  if (typeof url === 'string' && url.startsWith('cloud://')) {
    return (typeof imageCacheManager.resolveExternalCoverUrl === 'function' && imageCacheManager.resolveExternalCoverUrl(url, 'list', 240)) || url;
  }
  return imageCacheManager.getThumbnailUrl(url, 'list');
}

// 独立入口共用。旧影单没有 format，按标准影单显示。
function buildCards(lists, quota) {
  return CARD_META.map(({ key, type, format, label }) => {
    const meta = TYPE_META[type];
    const mine = (lists || []).filter(l => l.type === type && (l.format || 'standard') === format);
    const rawList = mine[0] || null;
    const list = rawList && Array.isArray(rawList.covers)
      ? { ...rawList, covers: rawList.covers.map(formatCustomCover) }
      : rawList;
    return {
      key, type, format, label,
      noun: meta.noun,
      unit: meta.unit,
      item: meta.item,
      brand: meta.brand,
      soft: meta.soft,
      list,
      canCreate: mine.length < ((quota && quota[key]) || 1),
    };
  });
}

// 创建 / 修改「名称 + 说明语」都走表单页 info（showModal 只能放一个输入框）
function promptCreate(type, format) {
  if (!TYPE_META[type]) return;
  wx.navigateTo({ url: `/pages/customList/info/info?type=${type}${format === 'annual' ? '&format=annual' : ''}` });
}

function infoUrl(list) {
  const q = v => encodeURIComponent(v || '');
  return `/pages/customList/info/info?listId=${list._id}&type=${list.type}&title=${q(list.title)}&description=${q(list.description)}${list.format === 'annual' ? '&format=annual' : ''}`;
}

// 编辑过清单后，通知已打开的列表页 onShow 时重拉（按 listId 各记一份，影单书单互不覆盖；
// 列表页那头的读取见 dataLoader.consumeCustomListDirty）
function markDirty(listId) {
  const app = getApp();
  if (!app || !app.globalData || !listId) return;
  app.globalData.customListDirty = { ...(app.globalData.customListDirty || {}), [listId]: true };
}

// 条目副信息行：年份 · 第一位导演/作者 · 豆瓣分
function subLine(item, type) {
  const parts = [];
  if (item.year) parts.push(String(item.year).slice(0, 4));
  const who = type === 'book' ? item.author : item.director;
  if (who) parts.push(String(who).split(/[、/]/)[0].trim());
  const rating = Number(item.rating);
  if (rating > 0 && rating <= 10) parts.push(`豆瓣 ${item.rating}`);
  return parts.join(' · ');
}

// 「从榜单添加」可选的来源：分类目录里走通用影单/书单页的榜单 + 豆瓣电影 TOP250
const MOVIE_PAGE_RE = /^\/pages\/genericList\/list\/list\?theme=(\w+)/;
const BOOK_PAGE_RE = /^\/pages\/genericBookList\/list\/list\?theme=(\w+)/;

function rankingSources(type) {
  const out = [];
  catalog.forEach(row => {
    const url = row.url || '';
    if (row.hidden) return;
    if (type === 'movie') {
      if (url.indexOf('/pages/douban/list/list') === 0) out.unshift({ theme: 'douban', title: row.title, orderDirection: 'asc' });
      const m = url.match(MOVIE_PAGE_RE);
      if (m) out.push({ theme: m[1], title: row.title });
    } else {
      const m = url.match(BOOK_PAGE_RE);
      if (m) out.push({ theme: m[1], title: row.title });
    }
  });
  return out;
}

// 榜单条目 → 清单条目快照（字段白名单在云函数里再过一遍）
function snapshotFromRanking(m, theme, type, markSource) {
  const base = {
    _id: String(m._id),
    title: m.title || m.name || '',
    year: m.year || '',
    cover: m.cover || m.coverUrl || m.originalCover || m.bangumiCover || '',
    // 豆瓣读书 TOP250 的条目没有 doubanId 字段，_id 本身就是豆瓣 subject id
    doubanId: m.doubanId || (theme === 'douban_books' ? String(m._id) : ''),
    ratingCount: m.ratingCount || 0,
    from: theme,
  };
  if (type === 'book') {
    return { ...base, author: m.author || '', publisher: m.publisher || '', rating: m.rating, markSource };
  }
  // IMDb 榜的 rating 是 IMDb 分，清单统一标「豆瓣」，不带过来
  return { ...base, rating: theme === 'imdb' ? 0 : m.rating, director: m.director || '', country: m.country || '' };
}

function snapshotFromSearch(c, type) {
  const base = {
    title: c.title || '',
    year: c.year || '',
    cover: c.posterUrl || c.cover || '',
    doubanId: String(c.doubanId || ''),
    rating: c.rating || 0,
    ratingCount: c.ratingCount || 0,
    from: 'search',
  };
  return type === 'book'
    ? { ...base, author: c.author || '', publisher: c.publisher || '' }
    : { ...base, director: c.director || '' };
}

function snapshotFromDaily(movie) {
  const doubanId = String(movie.doubanId || '');
  const douban = movie.platformRatings.find(rating => rating.label === '豆瓣');
  return {
    _id: doubanId ? `cm_${doubanId}` : `daily_${movie.date}_${movie.ts}`,
    title: movie.title,
    year: movie.year,
    cover: movie.poster,
    doubanId,
    director: movie.director,
    rating: (douban && Number(douban.value)) || 0,
    noteRating: normalizeNoteRating(movie.rating),
    noteReview: movie.note,
    from: 'daily',
  };
}

module.exports = {
  MAX_ITEMS, TITLE_MAX, DESC_MAX, NOTE_TITLE_MAX, NOTE_DESC_MAX, NOTE_REVIEW_MAX, normalizeNoteRating,
  AWARDS, awardIdsOf, annualHeading, annualAwards, setAnnualNavigation,
  TYPE_META, callList, listUrl, buildCards, promptCreate, infoUrl, markDirty, subLine, rankingSources,
  snapshotFromRanking, snapshotFromSearch, snapshotFromDaily,
};
