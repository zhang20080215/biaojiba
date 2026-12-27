/**
 * 会员购买入口的灰度开关（唯一收口点）
 *
 * 关掉之后，**所有卖会员的入口一律不可见**：
 *   - 分类页 hero 区那条细行
 *   - 分类页设置面板里的「去广告会员」行
 *   - 海报页看完激励视频后的转化弹窗（utils/vipUpsell）
 *   - pages/vip 本身（深链、分享卡片、历史栈都能绕过前三个入口，所以页面自己也要判）
 *
 * 复用广告那套灰度机制，不另起一套：
 *   云端 app_config（key: 'ad_config'）→ grayRollout.vip_purchase   数值 0~100
 *                                      → grayForceIn.vip_purchase   openid 白名单
 * 改完用户下次冷启动生效，**不用发版**。
 *
 * ⚠ 本地默认 0 = 谁都看不到。发版后线上先静默，放量完全走云端 ——
 *   跟 daily_movie_banner 一个路子。要自测就把自己的 openid 放进 grayForceIn。
 *
 * ⚠ **拿不到 openid 时返回 false（关着）**，跟广告灰度的「拿不到就不投」一致。
 *   这是开关不是权益：宁可少露一次入口，也不要在开关关着的时候漏出去。
 *
 * ⚠ 这是**前端可见性**开关，不是收款闸门。真要停售得动服务端：把
 *   cloudfunctions/xpayCreateOrder 里 PRODUCTS 的 productId 改回 TODO_ 前缀，
 *   下单会被「商品尚未配置」直接拒，购买页也会把该档滤掉。两者分工别搞混：
 *   这个开关管「看不看得见」，那个管「买不买得成」。
 */

var adConfig = require('./adConfig')
var grayBucket = require('./grayBucket')
var openidWaiter = require('./openidWaiter')

var GATE = 'vip_purchase'

/**
 * 当前用户是否能看到会员购买入口。
 * @param {string} openid 拿不到就传空，返回 false
 */
function isVisible(openid) {
  if (!openid) return false
  // 白名单直通：灰度还是 0 的时候也能真机自测
  if (adConfig.isForcedIntoGray(GATE, openid)) return true
  var percentage = adConfig.getGrayPercentage(GATE)
  if (percentage <= 0) return false
  return grayBucket.isInBucket(openid, percentage)
}

/**
 * 校验 Pro 专属榜单操作权限（允许非 Pro 免费浏览与单条标记，批量标记/生成海报时引导开通 Pro）。
 * 允许执行返回 true，拦截并弹窗引导返回 false。
 */
function ensureProListAccess(page, actionText) {
  var cfg = page && page.data && page.data.cfg
  if (!cfg || cfg.proOnly !== true) return true
  if (adConfig.isAdFree()) return true

  var openid = openidWaiter.getCurrentOpenid(page)
  var canBuy = isVisible(openid)
  var title = cfg.title || '该榜单'
  var action = actionText || '批量标记与生成专属海报'
  var theme = (page && page.data && page.data.theme) || 'pro'

  wx.showModal({
    title: 'Pro 会员专属权益',
    content: canBuy
      ? '「' + title + '」支持免费浏览与单条标记，开通 Pro 会员即可' + action + '。'
      : '「' + title + '」该功能为 Pro 会员专属，暂不支持非会员' + action + '。',
    confirmText: canBuy ? '去开通' : '知道了',
    showCancel: canBuy,
    cancelText: '再逛逛',
    success: function (res) {
      if (res && res.confirm && canBuy) {
        wx.navigateTo({ url: '/pages/vip/index?from=' + encodeURIComponent('pro_list_' + theme) })
      }
    }
  })
  return false
}

module.exports = {
  isVisible: isVisible,
  ensureProListAccess: ensureProListAccess,
  GATE: GATE
}
