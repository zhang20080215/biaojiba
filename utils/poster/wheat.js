// 与 images/annual-wheat.svg 同一枝麦穗。每组两段三次曲线，绘制时沿文字中心镜像。
const WHEAT = [
  [20, 37, 8, 31, 4, 19, 10, 5, 5, 18, 9, 29, 20, 35],
  [8, 11, 7, 6, 10, 2, 15, 0, 15, 5, 12, 10, 8, 11],
  [7, 18, 2, 16, 1, 11, 2, 7, 6, 9, 8, 13, 7, 18],
  [7, 20, 8, 14, 11, 12, 15, 11, 15, 16, 12, 19, 7, 20],
  [9, 25, 3, 24, 0, 20, 0, 16, 5, 17, 8, 20, 9, 25],
  [10, 27, 9, 22, 12, 18, 16, 17, 17, 22, 14, 25, 10, 27],
  [14, 32, 8, 33, 3, 30, 2, 26, 8, 26, 12, 28, 14, 32],
  [16, 33, 13, 29, 14, 24, 18, 22, 20, 26, 19, 31, 16, 33],
];

function wheat(ctx, x, cy, size, direction, color) {
  ctx.save();
  ctx.translate(x, cy);
  ctx.scale(direction * size / 28, size / 28);
  ctx.translate(0, -19);
  ctx.fillStyle = color;
  for (const [sx, sy, a, b, c, d, ex, ey, e, f, g, h, tx, ty] of WHEAT) {
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.bezierCurveTo(a, b, c, d, ex, ey);
    ctx.bezierCurveTo(e, f, g, h, tx, ty);
    ctx.fill();
  }
  ctx.restore();
}

module.exports = wheat;
