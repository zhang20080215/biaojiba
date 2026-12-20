const { mapLimit } = require('../../utils/posterCovers');

const BATCH_SIZE = 8; // 云函数 annualCovers 每次最多 8 个、必须来自同一页
const pendingByReview = new WeakMap();
const ready = m => (m.poster || '').startsWith('cloud://');

// 详情页还在给海报墙补图时，用户可能已打开特刊。只共享同一份报告正在进行的请求。
async function resolveAnnualCovers(page, movies, call) {
  if (!page._needsDoubanCovers || !page._review) return;
  const review = page._review;
  const version = page._reviewVersion;
  const media = page.data.source === 'douban_book' ? { mediaType: 'book' } : {};
  const pending = pendingByReview.get(review) || new Map();
  pendingByReview.set(review, pending);
  const grouped = new Map();
  for (const m of movies) {
    if (ready(m) || m.sourcePage == null) continue;
    if (!grouped.has(m.sourcePage)) grouped.set(m.sourcePage, []);
    grouped.get(m.sourcePage).push(m);
  }
  const batches = [];
  for (const [index, records] of grouped) {
    for (let i = 0; i < records.length; i += BATCH_SIZE) {
      batches.push({ index, items: records.slice(i, i + BATCH_SIZE) });
    }
  }
  await mapLimit(batches, 2, async ({ index, items }) => {
    const ids = [...new Set(items.filter(m => !ready(m) && !pending.has(m.doubanId)).map(m => m.doubanId))];
    if (ids.length) {
      const request = call('annualCovers', { ...media, version, index, ids })
        .then(res => res.covers || {}).catch(() => ({}))
        .finally(() => ids.forEach(id => pending.delete(id)));
      ids.forEach(id => pending.set(id, request));
    }
    await Promise.all(items.map(async m => {
      if (ready(m)) return;
      const covers = await pending.get(m.doubanId);
      if (covers && covers[m.doubanId]) m.poster = covers[m.doubanId];
    }));
  }, () => page._destroyed || page._review !== review);
}

module.exports = { resolveAnnualCovers };
