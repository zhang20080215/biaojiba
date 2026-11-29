const test = require('node:test');
const assert = require('node:assert/strict');
const { buildAnnualSummary } = require('../utils/annualReport.js');

test('empty year produces hasData=false and zero counters', () => {
  const r = buildAnnualSummary({ year: 2026, movieDays: [], readDays: [] });
  assert.equal(r.hasData, false);
  assert.equal(r.movieCount, 0);
  assert.equal(r.bookCount, 0);
  assert.equal(r.activeDays, 0);
  assert.equal(r.monthlyMovieBars.length, 12);
});

test('aggregates 2026 movies and books, deduplicates repeats, finds peak month and top mood', () => {
  const movieDays = [
    { date: '2025-12-30', entries: [{ meta: { doubanId: '999', title: '去年片', rating: 5, mood: 'love' } }] },
    { date: '2026-03-10', entries: [{ meta: { doubanId: '1', title: '肖申克的救赎', rating: 5, mood: 'touched' } }] },
    { date: '2026-08-02', entries: [
      { meta: { doubanId: '2', title: '霸王别姬', rating: 5, mood: 'touched' } },
      { meta: { doubanId: '3', title: '千与千寻', rating: 4.5, mood: 'healing' } }
    ] },
    { date: '2026-08-15', entries: [
      { meta: { doubanId: '2', title: '霸王别姬', rating: 4, mood: 'touched' } }, // 同片重看应去重且保留最高分 5
      { meta: { doubanId: '4', title: '盗梦空间', rating: 4, mood: 'cool' } }
    ] }
  ];
  const readDays = [
    { date: '2026-08-02', entries: [{ meta: { doubanId: 'jj_101', title: '天官赐福', rating: 5, source: 'jjwxc' } }] },
    { date: '2026-11-11', entries: [{ meta: { doubanId: 'b_202', title: '红楼梦', rating: 4.5, source: 'douban' } }] }
  ];

  const r = buildAnnualSummary({
    year: 2026,
    movieDays,
    readDays,
    persona: { title: '胶片考古学家', badges: ['胶片怀旧', '冷门掘金'] }
  });

  assert.equal(r.hasData, true);
  assert.equal(r.movieCount, 4);
  assert.equal(r.bookCount, 2);
  assert.equal(r.jjwxcCount, 1);
  assert.equal(r.activeDays, 4); // 03-10, 08-02 (shared), 08-15, 11-11
  assert.equal(r.busiestMonth, 8);
  assert.equal(r.busiestMonthCount, 3);
  assert.equal(r.topMoodLabel, '😢 泪目');
  assert.equal(r.topMovies.length, 3);
  assert.equal(r.topMovies[0].rating, 5);
  assert.equal(r.topBooks.length, 2);
  assert.equal(r.personaTitle, '胶片考古学家');
});
