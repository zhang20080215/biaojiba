// 年度片单独立选色。票纸上的文字和星级始终按浅底配色。
const { palette } = require('../../utils/poster/layouts/rangeTheme');
const { cn, mono } = require('../../utils/poster/tokens');
const { wrapLines, ellipsis } = require('../../utils/poster/text');

const colors = [
  ['pinkBlue', '粉蓝', ['#FCE7EB', '#F1EFF9', '#DAF0FB'], '#2D354E', '#AD5665', '243,157,136', '#B58048'],
  ['cloud', '云白', ['#FCFDFE', '#F2F6FB', '#E2EBF4'], '#24344B', '#476781', '145,183,218', '#987443'],
  ['greenMist', '青瓷', ['#F0F7F4', '#E0F0EB', '#D0E7E3'], '#233F3B', '#347566', '110,193,163', '#568675'],
  ['mist', '暮紫', ['#F6F0FC', '#E9E6F7', '#D6E2F1'], '#383452', '#736192', '182,147,226', '#8771A4'],
  ['sunset', '日落', ['#FDE5E0', '#FAEDE4', '#F8E1CC'], '#4A3031', '#A85343', '245,147,108', '#B86946'],
  ['olive', '午夜', ['#1E344F', '#16253E', '#0E192E'], '#ECF4FF', '#A3CCEB', '156,203,248', '#E7C58F', true],
  ['night', '暗房', ['#29292F', '#1B1B20', '#101014'], '#F3F2F0', '#E4BE90', '244,202,149', '#E4BE90', true]
];

const themes = colors.map(([id, name, bg, ink, accent, beam, star, deep = false]) => ({
  ...palette({ id, name, bg, ink, accent, beam, deep, hole: bg[0],
    beamA: deep ? [.28, .045] : [.39, .065], shadow: deep ? '0,0,0' : '57,61,84',
    paper: '#FFFEFC', paperInk: deep ? '#252C38' : ink }),
  annual: true, star, paperStar: deep ? '#A97E45' : star, n: (weight, size) => mono(Math.max(600, weight), size),
  drawCaption, sign
}));

// 先按单行测量，长片名才缩小并换行。限制在固定字框内，不挤动下方星级。
function drawCaption(ctx, title, x, mid, width, height, size, align = 'center') {
  ctx.save();
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  const measure = str => ctx.measureText(str).width;
  ctx.font = this.f(500 + this.fw, size);
  if (measure(title) > width) {
    size = Math.floor(Math.min(size * .9, height / 2.3));
    ctx.font = this.f(500 + this.fw, size);
  }
  const lines = wrapLines(title, width, 2, measure);
  let used = 0;
  lines.forEach((line, i) => {
    const label = ellipsis(line, width, measure);
    used = Math.max(used, measure(label));
    ctx.fillText(label, x, mid + (i - (lines.length - 1) / 2) * size * 1.14);
  });
  ctx.restore();
  return used;
}

function sign(ctx, x, y, scale = 1, color = this.wm) {
  ctx.save();
  ctx.font = cn(400, Math.round(22 * scale));
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText('标记吧 · 小程序制作', x, y);
  ctx.restore();
}

module.exports = {
  options: themes.map(({ id, name, ink, bg }) => ({ id, name, ink, swatch: `linear-gradient(135deg, ${bg.join(', ')})` })),
  get: id => themes.find(p => p.id === id) || themes[0]
};
