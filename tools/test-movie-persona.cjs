const test = require('node:test');
const assert = require('node:assert/strict');
const { MIN_FILMS, evaluatePersona, buildTasteVector, computeCompatibility } = require('../utils/moviePersona.js');

function makeFilm(i, overrides = {}) {
  return {
    doubanId: String(1000000 + i),
    title: `测试电影${i}`,
    year: 1995 + (i % 10),
    ratingCount: 30000,
    doubanRating: 8.5,
    genres: ['剧情', '文艺'],
    countries: ['法国'],
    userRating: 3.5,
    ...overrides
  };
}

test('persona stays locked below 30 films and reports exact remaining count', () => {
  const res = evaluatePersona(Array.from({ length: 18 }, (_, i) => makeFilm(i)));
  assert.equal(res.unlocked, false);
  assert.equal(res.count, 18);
  assert.equal(res.minFilms, MIN_FILMS);
  assert.equal(res.remaining, 12);
});

test('persona computes 4 axes and 24-tag title when user has ratings', () => {
  // 35 部老片、小众、文艺、打分偏严苛
  const films = Array.from({ length: 35 }, (_, i) => makeFilm(i, {
    year: 1985 + (i % 15),
    ratingCount: 15000 + i * 500,
    doubanRating: 8.8,
    userRating: 3.5,
    genres: ['剧情', '艺术']
  }));
  const res = evaluatePersona(films);
  assert.equal(res.unlocked, true);
  assert.equal(res.hasStrictness, true);
  assert.equal(res.axes.length, 4);
  assert.equal(res.badges.length, 2);
  assert.ok(res.title && res.desc);
  assert.ok(res.tasteVector && Object.keys(res.tasteVector).length > 0);
});

test('persona falls back cleanly to 3 axes when personal ratings are absent', () => {
  const films = Array.from({ length: 32 }, (_, i) => makeFilm(i, {
    year: 2018 + (i % 6),
    ratingCount: 1200000,
    genres: ['科幻', '动作'],
    countries: ['美国'],
    userRating: 0
  }));
  const res = evaluatePersona(films);
  assert.equal(res.unlocked, true);
  assert.equal(res.hasStrictness, false);
  assert.equal(res.axes.length, 3);
  assert.ok(!res.axes.some(a => a.key === 'strictness'));
  assert.ok(res.topGenres.includes('科幻'));
});

test('compatibility distinguishes twin tastes from opposite tastes and lists shared films', () => {
  const arthouse = Array.from({ length: 30 }, (_, i) => makeFilm(i, {
    year: 1978 + (i % 20),
    ratingCount: 20000,
    genres: ['剧情', '爱情'],
    countries: ['法国']
  }));
  const blockbuster = Array.from({ length: 30 }, (_, i) => makeFilm(100 + i, {
    year: 2019 + (i % 5),
    ratingCount: 1500000,
    genres: ['动作', '科幻', '冒险'],
    countries: ['美国']
  }));
  // 加入 3 部共同看过的电影
  blockbuster[0] = { ...arthouse[0] };
  blockbuster[1] = { ...arthouse[1] };
  blockbuster[2] = { ...arthouse[2] };

  const vecArt = buildTasteVector(arthouse);
  const vecBlock = buildTasteVector(blockbuster);

  const twin = computeCompatibility(vecArt, vecArt, arthouse, arthouse);
  const diff = computeCompatibility(vecArt, vecBlock, arthouse, blockbuster);

  assert.ok(twin.score >= 90, `identical taste should score >= 90, got ${twin.score}`);
  assert.equal(twin.tier, '灵魂影伴');
  assert.ok(twin.score - diff.score >= 25, `twin (${twin.score}) should strongly outscore opposite (${diff.score})`);
  assert.equal(diff.sharedCount, 3);
  assert.deepEqual(diff.sharedTitles, ['测试电影0', '测试电影1', '测试电影2']);
});
