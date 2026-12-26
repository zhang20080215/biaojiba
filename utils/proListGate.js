// utils/proListGate.js - Pro 专属榜单操作拦截（允许非 Pro 浏览，标记/批量标记/生成海报时引导开通 Pro）
const adConfig = require('./adConfig');
const vipEntryGate = require('./vipEntryGate');
const { getCurrentOpenid } = require('./openidWaiter');

/**
 * 校验当前榜单是否需要 Pro 权限；允许执行返回 true，拦截并弹窗引导返回 false。
 * @param {object} page       当前列表页实例（读取 page.data.cfg / page.data.theme）
 * @param {string} actionText 动作说明，如「标记进度」「批量标记」「生成专属海报」
 */
function ensureProListAccess(page, actionText) {
  const cfg = page && page.data && page.data.cfg;
  if (!cfg || cfg.proOnly !== true) return true;
  if (adConfig.isAdFree()) return true;

  const openid = getCurrentOpenid(page);
  const canBuy = vipEntryGate.isVisible(openid);
  const title = cfg.title || '该榜单';
  const action = actionText || '标记进度与生成专属海报';
  const theme = (page && page.data && page.data.theme) || 'pro';

  wx.showModal({
    title: 'Pro 会员专属榜单',
    content: canBuy
      ? `「${title}」支持免费浏览，开通 Pro 会员即可${action}。`
      : `「${title}」为 Pro 会员专属榜单，暂不支持非会员${action}。`,
    confirmText: canBuy ? '去开通 Pro' : '知道了',
    showCancel: canBuy,
    cancelText: '再逛逛',
    success(res) {
      if (res && res.confirm && canBuy) {
        wx.navigateTo({ url: `/pages/vip/index?from=${encodeURIComponent('pro_list_' + theme)}` });
      }
    },
  });
  return false;
}

module.exports = { ensureProListAccess };
