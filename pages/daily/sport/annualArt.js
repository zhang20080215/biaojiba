// 矢量插画按海报分辨率直接绘制，切换配色无需下载素材。
function drawStopwatch(ctx, x, y, scale, ink, face, accent) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.rotate(.24);
  ctx.fillStyle = ink;
  ctx.fillRect(-24, -239, 48, 85);
  ctx.fillRect(-57, -256, 114, 44);
  ctx.save();
  ctx.rotate(.81);
  ctx.fillRect(-28, -225, 56, 62);
  ctx.restore();
  const disc = (r, color) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
  };
  disc(196, ink);
  disc(166, face);
  for (let i = 0; i < 60; i++) {
    ctx.fillStyle = ink;
    if (i % 5 === 0) ctx.fillRect(-6, -153, 12, 31);
    else if (scale > .5) ctx.fillRect(-2, -153, 4, 14);
    ctx.rotate(Math.PI / 30);
  }
  ctx.rotate(.58);
  ctx.fillStyle = accent;
  ctx.fillRect(-10, -130, 20, 172);
  disc(23, ink);
  disc(9, face);
  ctx.restore();
}

module.exports = { drawStopwatch };
