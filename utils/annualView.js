// 年份仅在标题以独立四位年份开头时单独排版，保留用户自定义的其他标题。
function annualHeading(title = '') {
  const match = /^(\d{4})\s+(.+)$/.exec(title);
  return match ? { year: match[1], name: match[2] } : { year: '', name: title };
}

const AWARDS = [
  '年度最爱', '最感动', '最惊喜', '最失望', '最遗憾',
  '最治愈', '最心动', '最心碎', '最震撼', '最有共鸣',
  '最紧张', '最解压', '笑得最开心', '哭得最凶', '最意难平',
  '最想重看', '最想分享', '最想走进的世界', '最舍不得散场', '后劲最大',
].map((name, index) => ({ id: `award-${index + 1}`, name }));

function awardIdsOf(movie) {
  if (Array.isArray(movie.awardIds)) return movie.awardIds;
  return movie.awardId ? [movie.awardId] : [];
}

function annualAwards(movie) {
  if (movie.awardNames && movie.awardNames.length) return movie.awardNames;
  const titles = (movie.noteTitle || '').split(/\r?\n/).filter(Boolean);
  const ids = awardIdsOf(movie);
  const chosen = AWARDS.filter(award => ids.includes(award.id));
  return [...new Set([...titles, ...chosen.map(award => award.name)])];
}

// 列表和封面按奖项排版，标记、文案和部数仍以原电影为准。
function annualEntries(movies) {
  const rows = [];
  for (const movie of movies) {
    const names = annualAwards(movie);
    const positions = movie.awardPositions || [];
    const ids = awardIdsOf(movie);
    (names.length ? names : ['']).forEach((name, index) => {
      rows.push({
        ...movie,
        rowKey: JSON.stringify([movie._id, index]),
        awardPosition: positions[index] ?? Infinity,
        awardNames: name ? [name] : [],
        noteTitle: name,
        ...(positions.length ? { awardId: ids[index], awardIds: [ids[index]] } : {}),
      });
    });
  }
  rows.sort((a, b) => a.awardPosition - b.awardPosition);
  return rows.map(({ awardPosition, ...row }, i) => ({ ...row, awardNumber: String(i + 1).padStart(2, '0') }));
}

function setAnnualNavigation(api) {
  if (api.setNavigationBarColor) {
    api.setNavigationBarColor({ frontColor: '#000000', backgroundColor: '#EFF5FA', animation: { duration: 0 } });
  }
}

// 仅记住本机展示偏好，不改影单、日常标记或影片原文。
function readAnnualVisibility(api, listId) {
  const saved = listId && api.getStorageSync && api.getStorageSync('annual_visibility:' + listId);
  return { rating: saved?.rating !== false, review: saved?.review !== false };
}

function toggleAnnualVisibility(api, listId, current, key) {
  if (key !== 'rating' && key !== 'review') return current;
  const next = { ...current, [key]: !current[key] };
  if (listId && api.setStorageSync) {
    try {
      api.setStorageSync('annual_visibility:' + listId, next);
    } catch (err) {
      api.showToast({ title: '当前页已切换，设置未保存', icon: 'none' });
    }
  }
  return next;
}

module.exports = { readAnnualVisibility, toggleAnnualVisibility, AWARDS, awardIdsOf, annualHeading, annualAwards, annualEntries, setAnnualNavigation };
