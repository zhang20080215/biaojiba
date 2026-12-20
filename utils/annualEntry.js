// 首页与报告页共用同一份来源、年度及作品去重规则。首页无需加载报告和海报生成器。
const YEAR = 2026;
const SOURCES = [
  { id: 'douban_movie', name: '豆瓣电影', mediaType: 'movie', mode: 'douban' },
  { id: 'douban_book', name: '豆瓣读书', mediaType: 'book', mode: 'douban' },
  { id: 'weread', name: '微信读书', mediaType: 'book', mode: 'weread' },
  { id: 'daily_movie', name: '每日电影', mediaType: 'movie', mode: 'daily' },
  { id: 'daily_read', name: '每日读书', mediaType: 'book', mode: 'daily' }
];

function eachDailyEntry(days, mediaType, visit) {
  for (const day of Array.isArray(days) ? days : []) {
    const date = String((day && day.date) || '');
    if (!date.startsWith(YEAR + '-')) continue;
    const entries = Array.isArray(day.entries) ? day.entries : [];
    entries.forEach((en, idx) => {
      const m = (en && en.meta) || {};
      if (!m.title) return;
      const id = String(m.doubanId || m.bookId || `${mediaType}_${date}_${idx}_${m.title}`);
      visit(id, date, en, m);
    });
  }
}

function dailyCount(days, theme) {
  const ids = new Set();
  eachDailyEntry(days, theme === 'read' ? 'book' : 'movie', id => ids.add(id));
  return ids.size;
}

function card({ movie = 0, read = 0 } = {}, last) {
  const counts = [];
  if (movie) counts.push(movie + ' 部电影');
  if (read) counts.push(read + ' 本书');
  const previous = SOURCES.find(s => s.id === last && (s.mode !== 'daily' || (s.id === 'daily_movie' ? movie : read)));
  const id = previous ? previous.id : movie ? 'daily_movie' : read ? 'daily_read' : 'douban_movie';
  return {
    id,
    action: previous ? '查看我的海报' : '生成海报',
    subtitle: counts.length ? '今年已记录 ' + counts.join(' · ') : '用电影和书，拼出你的这一年'
  };
}

const lastKey = openid => 'annualLastSource:' + YEAR + ':' + openid;
const revision = { movie: 0, read: 0 };
function invalidate(theme) { revision[theme]++; }

module.exports = { YEAR, SOURCES, eachDailyEntry, dailyCount, card, lastKey, revision, invalidate };
