const { awaitOpenid } = require('./openidWaiter.js');

// 与项目现有的会员购买自测白名单使用同一个账号。
const PREVIEW_OPENID = 'ozCMC7vB3JQinqbeqyXzY_7TwSMo';

function currentOpenid() {
  const app = typeof getApp === 'function' ? getApp() : null;
  return (app && app.globalData && app.globalData.openid) || '';
}

function isPreviewAccount(openid = currentOpenid()) {
  return openid === PREVIEW_OPENID;
}

async function awaitPreviewAccount() {
  const openid = currentOpenid();
  if (openid || typeof getApp !== 'function') return isPreviewAccount(openid);
  return isPreviewAccount(await awaitOpenid(null, 3000));
}

module.exports = { isPreviewAccount, awaitPreviewAccount };
