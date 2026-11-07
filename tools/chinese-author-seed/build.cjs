// 生成灌库参数：名单改 <主题>.source.json，再跑 node tools/chinese-author-seed/build.cjs
const fs = require('fs');
const path = require('path');

const THEMES = { yuhua: '余华', moyan: '莫言' };

Object.entries(THEMES).forEach(([theme, author]) => {
  const src = JSON.parse(fs.readFileSync(path.join(__dirname, `${theme}.source.json`), 'utf8'));
  const sorted = [...src].sort((a, b) => b.ratingCount - a.ratingCount);
  if (new Set(sorted.map(b => b.doubanId)).size !== sorted.length) throw new Error(`${theme}: doubanId 重复`);
  const bookList = sorted.map((b, i) => ({
    rank: i + 1,
    year: b.year,
    title: b.title,
    author,
    doubanId: b.doubanId,
    group: b.group
  }));
  fs.writeFileSync(path.join(__dirname, `${theme}.params.json`),
    JSON.stringify({ theme, idStrategy: 'rank', autoContinue: true, bookList }, null, 2) + '\n');
  console.log(theme, bookList.length, '条');
});
