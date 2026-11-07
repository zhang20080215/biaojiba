// 生成 maugham.params.json：名单改 maugham.source.json，再跑 node tools/maugham-seed/build.cjs
const fs = require('fs');
const path = require('path');
const src = JSON.parse(fs.readFileSync(path.join(__dirname, 'maugham.source.json'), 'utf8'));
const sorted = [...src].sort((a, b) => b.ratingCount - a.ratingCount);
const ids = new Set(sorted.map(b => b.doubanId));
if (ids.size !== sorted.length) throw new Error('doubanId 重复');
const bookList = sorted.map((b, i) => ({
  rank: i + 1,
  year: b.year,
  title: b.title,
  author: '毛姆',
  doubanId: b.doubanId,
  group: b.group
}));
fs.writeFileSync(path.join(__dirname, 'maugham.params.json'),
  JSON.stringify({ theme: 'maugham', idStrategy: 'rank', autoContinue: true, skipValidation: true, bookList }, null, 2) + '\n');
console.log(bookList.length, '条');
