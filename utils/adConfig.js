/**
 * 广告配置中心
 * 本地默认配置 + 云端远程覆盖（不发版即可开关广告）
 *
 * 远程配置方式：在云数据库 app_config 集合中添加一条记录：
 * {
 *   key: "ad_config",
 *   enabled: true/false,          // 全局开关
 *   placements: {                  // 可选，按需覆盖单个广告位
 *     category_native: { enabled: false },
 *     share_interstitial: { enabled: false },
 *     ...
 *   },
 *   grayRollout: {                 // 可选，按广告位放量百分比（0~100）
 *     save_image_rewarded: 100,    // ⚠ 必须存**数值**，字符串 "100" 会被静默忽略
 *     daily_movie_banner: 20,
 *   },
 *   grayForceIn: {                 // 可选，白名单 openid 直通灰度（自测用）
 *     daily_movie_banner: ["o..."],
 *   },
 *   forceUpdatePrompt: true,       // 可选，出 P0 时打开：提示用户立即重启用新版
 *   showRecordsTab: true           // 可选，底部「记录」tab 开关；提审期间保持 false，过审上线后改 true
 * }
 *
 * 「记录」真正开放（tab + 真实时间轴，而不是「打磨中」蒙版）走同一套灰度：
 *   grayRollout.records_open   0 = 关，100 = 全员，中间值按 openid 放量
 *   grayForceIn.records_open   ["o..."] 指定 openid 直通（不管百分比和 showRecordsTab），自测 / 小范围先用
 *
 * 灰度只对**接了 adPlacementGate 的展示位**和激励闸门生效；老广告位直接读 getAdUnitId，
 * 不过灰度这一层。
 *
 * ── 会员免广告 ──
 * 与本文件的远程配置**无关**：数据源是 vip_users 集合（云函数 getVipStatus 按 openid 查），
 * 这里只负责拦截。命中后 getPlacement() 直接返回 null，**全部展示类广告位 + 插屏一次性关掉**
 * （28 处 getAdUnitId 调用、adPlacementGate、adManager.showInterstitial 全都经过它）；
 * 激励闸门另在 rewardedSaveGate.isGated() 首行放行。判定逻辑见 utils/adFree.js。
 */

var adFree = require('./adFree')
var adFreePass = require('./adFreePass')
var grayBucket = require('./grayBucket')

// ── 本地默认配置（兜底，云端拉取失败时使用） ──
const adConfig = {
  enabled: true,

  placements: {
    category_native: { unitId: 'adunit-0210c68397d60f88', type: 'native', enabled: true },
    category_banner: { unitId: 'adunit-991294f7567bd2b8', type: 'banner', enabled: false },
    // 首页「最新上线」上方的原生模板位（每日标记与最新上线之间，内容流内、非悬浮）。
    // 暂时复用 category_native 的广告单元；想单独看这个位置的数据，就在流量主后台新建一个
    // 原生模板广告单元，把 id 换到这里。云端 app_config 可单独用 home_top_native.enabled 关停。
    home_top_native: { unitId: 'adunit-0210c68397d60f88', type: 'native', enabled: true },
    // 已关闭：分类页与「我的」页暂不展示原生广告，减少打扰；如需恢复可在云端 app_config 打开
    discover_tab_native: { unitId: 'adunit-0210c68397d60f88', type: 'native', enabled: false },
    profile_top_native: { unitId: 'adunit-0210c68397d60f88', type: 'native', enabled: false },
    // 「记录」页时间轴第 5 条（第 4 条记录之后）的原生模板广告位，云端 app_config 可单独关停
    records_infeed_native: { unitId: 'adunit-0210c68397d60f88', type: 'native', enabled: true },
    // 已下线：40天数据 eCPM 仅 1.27、CTR 0.1%（占 52% 曝光却是垃圾流量），砍掉后整体 eCPM 显著上抬且改善体验
    movielist_infeed: { unitId: 'adunit-72684185bc7251e5', type: 'native', enabled: false },
    // 已下线：10月数据 Banner + 插屏合计仅 17 次曝光、收入 0，清理无效广告位减少打扰
    share_interstitial: { unitId: 'adunit-76c494953122488c', type: 'interstitial', enabled: false },
    share_banner: { unitId: 'adunit-d9b45d20a77f545e', type: 'banner', enabled: false },
    // 每日电影日历页底部（内容流末尾、非悬浮）。该页 08/16~08/21 六天 4656 PV / 1282 UV，
    // 是仅次于分类页的第二大内容页面，此前完全没有广告位。后台广告位名「每日电影-底部Banner」。
    daily_movie_banner: { unitId: 'adunit-999e7d872a4458ba', type: 'banner', enabled: true },
    save_image_rewarded: { unitId: 'adunit-16f5506ef74be138', type: 'rewarded', enabled: true },
    // 首页搜索下方 tips 条：看完一段视频 → 30 分钟不展示页面广告（utils/adFreePass.js；激励位不受影响）。
    // 独立激励单元（2026-10-27 新建）：完播 / 收入可单独看，也不和保存海报那个单元抢同一个 SDK 实例。
    // 云端 adfree_pass_rewarded.enabled 可关停，关停后 tips 条不出现。
    adfree_pass_rewarded: { unitId: 'adunit-32f974192bb5096f', type: 'rewarded', enabled: true },
    // 每日填字：提示次数用完后换一次提示、三颗星扣完后复活一颗。
    // 与保存海报那个位刻意分开：两处的曝光量级和用户心态差很远，共用一个位会把数据搅在一起，
    // 也没法单独关停其中一个。
    guess_extra_rewarded: { unitId: 'adunit-44d18de5a36e9e9b', type: 'rewarded', enabled: true },
    // 已下线：育儿结果页曝光近乎为零（40天仅98次、eCPM 1.02），且该页漏斗本就需减负
    growth_result_native: { unitId: 'adunit-a0fdcfcd4703f705', type: 'native', enabled: false },
    // 已下线：仅在未命中激励门（无 openid）的少数用户触发，价值极低；育儿保存统一走激励视频门
    growth_result_interstitial: { unitId: 'adunit-6028748f3e257f56', type: 'interstitial', enabled: false },
  },

  grayRollout: {
    save_image_rewarded: 100,
    // 会员购买入口的可见性开关。**不是广告位**，借这套灰度机制做总开关而已
    // （收口在 utils/vipEntryGate.js）。本地默认 0 = 线上先静默，
    // 放量改云端 app_config.grayRollout.vip_purchase（存**数值**），不用发版。
    vip_purchase: 0,
    // 每日电影底部 banner：本地默认 0 = 谁都不投。发版后线上先静默，
    // 放量完全走云端 app_config.grayRollout.daily_movie_banner（存**数值**），
    // 改完用户下次冷启动生效，不用发版。
    daily_movie_banner: 0,
    // 豆瓣导入入口（pages/doubanImport）：同样本地默认 0，放量走云端 grayRollout.douban_import。
    // 不只是功能开关，也是对照实验：比较有入口 / 没入口两组新用户的次日、7 日留存和海报保存。
    douban_import: 0,
    // 「记录」真正开放：0 = 关（本地默认）。比 showRecordsTab 多管「页面内容」那一层——showRecordsTab 只管 tab 露不露
    // （页面仍是「打磨中」蒙版）；这里放开后露 tab + 真实时间轴。放开走云端 grayRollout.records_open（存**数值**），
    // 100 = 全员；改完用户下次进入生效，不用发版。本地常量 utils/hubFlags.js 的 recordsOpen 仍可发版强制开放。
    records_open: 0,
  },

  grayForceIn: {
    save_image_rewarded: ['ozCMC7vB3JQinqbeqyXzY_7TwSMo'],
    // 灰度 0 时也能真机自测会员购买流程
    vip_purchase: ['ozCMC7vB3JQinqbeqyXzY_7TwSMo'],
    // 灰度还是 0 的时候也能真机自测：白名单命中直接放行，绕过百分比
    daily_movie_banner: ['ozCMC7vB3JQinqbeqyXzY_7TwSMo'],
    douban_import: ['ozCMC7vB3JQinqbeqyXzY_7TwSMo'],
    // 指定 openid 直通「记录」：不管百分比和 showRecordsTab，该用户就有 tab + 真实时间轴；云端改这个名单会整份替换本地的
    records_open: ['ozCMC7vB3JQinqbeqyXzY_7TwSMo'],
  },

  frequency: {
    interstitialCooldownMs: 60000,
    maxInterstitialsPerSession: 5,
  },

  infeedPositions: [5, 25],

  // 版本更新提示开关。默认 false = 静默，退回微信原本的「下次冷启动自动应用」，
  // 平时零打扰（本项目两三天一个版本，默认弹窗一个月要打扰用户七八次，
  // 而它换来的收益只是提前一次冷启动）。
  // 出 P0 需要快速铺开修复时，把云端 app_config 的 forceUpdatePrompt 改成 true，
  // 用户下次冷启动即弹窗提示立即重启——不用发版。
  forceUpdatePrompt: false,

  // 底部「记录」tab 是否露出（custom-tab-bar 读它）。默认 false：提审包里看不到这个 tab
  // （1.0.56 审核以「记录点击无响应」驳回——那页还是「打磨中」蒙版）。
  // 过审上线后把云端 app_config 的 showRecordsTab 改成 true，用户下次进入即出现，不用发版。
  showRecordsTab: false,
  showDoubanAnnualReview2026: false,
  // 云存储列表缩略图开关：默认 false（继续直用 cloud://），在云开发控制台确认云存储为公开读后，
  // 于 app_config 置为 true 即可让列表/卡片走 HTTPS CDN + imageMogr2 webp 压缩，大幅降低存储流量。
  cloudImageThumb: false,
  // 外部对象存储封面域名（如 https://biaojiba-1360913831.cos.ap-guangzhou.myqcloud.com）：
  // 默认空（继续走微信云存储）。仅新版（带动态上传目录黑名单）识别 cosCoverBase，
  // 避免未更新的旧版误把每日打卡/自建影单封面切去 COS 导致 404；清空即秒回滚。
  cosCoverBase: '',
}

// ── 远程配置缓存 key ──
var CACHE_KEY = 'ad_remote_config'

// 云端那次网络拉取是否已经收口（成功或失败都算）。
// 注意不含「套用了本地缓存」——缓存可能是旧的，事故时正需要最新那份。
var _remoteFetched = false

/**
 * 从云端拉取广告配置并合并到本地
 *
 * stale-while-revalidate：先用本地缓存立即生效（不阻塞启动），再**无条件**异步刷新。
 * 原先是「缓存 1 小时内直接 return 不请求云端」——出事时那 1 小时就是止血延迟的下限，
 * 且杀进程重进也没用。
 *
 * 调用点有两个：App.onLaunch（冷启动）与 **App.onShow（每次进入小程序，冷启热启都算）**。
 * 挂在 onShow 上是为了让「云端改了配置」在用户**下一次进入小程序**就生效，而不是等到
 * 下一次冷启动——热启动（从「最近使用」打开、保活期内切回前台）不触发 onLaunch，
 * 只挂 onLaunch 的话免广告加白可能迟迟不生效。
 *
 * 代价是每次进入多一次数据库读。节流只为吃掉「onLaunch 与 onShow 在冷启动时连着各调
 * 一次」（两者相隔毫秒级），所以取 3 秒就够——取大了会留出一段「刚加白、用户立刻退出
 * 重进却拉不到新配置」的死窗口，那正是这次要解决的问题。
 *
 * @param {boolean} force 跳过节流（手动刷新用）
 */
// 热启动节流 15 分钟：冷启动（进程重启 _lastFetchAt === 0）仍会第一时间拉一次云端最新配置；
// 网络失败仅短退避 30 秒，避免一次网络抖动锁死 15 分钟。
var MIN_FETCH_INTERVAL_MS = 15 * 60 * 1000
var FAIL_BACKOFF_MS = 30 * 1000
var _lastFetchAt = 0
var _fetchInflight = false

function fetchRemoteConfig(force) {
  var now = Date.now()
  if (_fetchInflight && force !== true) return
  if (force !== true && _lastFetchAt && now - _lastFetchAt < MIN_FETCH_INTERVAL_MS) return

  // 1. 有缓存就先套用，保证启动瞬间就有配置可用
  try {
    var cached = wx.getStorageSync(CACHE_KEY)
    if (cached && cached.data) {
      _applyRemoteConfig(cached.data)
    }
  } catch (e) { /* ignore */ }

  // 2. 再从云数据库拉一次最新的覆盖上去
  if (!wx.cloud) return
  var db
  try {
    db = wx.cloud.database()
  } catch (e) {
    _remoteFetched = true
    console.warn('[adConfig] 云数据库不可用，使用本地默认:', e)
    return
  }
  _fetchInflight = true
  db.collection('app_config').where({ key: 'ad_config' }).limit(1).get().then(function (res) {
    _fetchInflight = false
    _lastFetchAt = Date.now()
    if (res.data && res.data.length > 0) {
      var remote = res.data[0]
      _applyRemoteConfig(remote)
      _notifyRemoteApplied()
      // 写入本地缓存
      try {
        wx.setStorageSync(CACHE_KEY, { data: remote, timestamp: Date.now() })
      } catch (e) { /* ignore */ }
    }
    _remoteFetched = true
  }).catch(function (err) {
    _fetchInflight = false
    // 失败短退避 30 秒，不锁死 15 分钟
    _lastFetchAt = Date.now() - MIN_FETCH_INTERVAL_MS + FAIL_BACKOFF_MS
    _remoteFetched = true
    console.warn('[adConfig] 拉取远程配置失败，使用本地默认:', err.errMsg || err)
  })
}

/**
 * 将远程配置合并到 adConfig
 */
function _applyRemoteConfig(remote) {
  // 全局开关
  if (remote.enabled === false) {
    adConfig.enabled = false
  } else if (remote.enabled === true) {
    adConfig.enabled = true
  }

  // 按广告位覆盖 enabled 状态
  if (remote.placements) {
    var keys = Object.keys(remote.placements)
    for (var i = 0; i < keys.length; i++) {
      var name = keys[i]
      if (adConfig.placements[name] && remote.placements[name]) {
        if (remote.placements[name].enabled === false) {
          adConfig.placements[name].enabled = false
        } else if (remote.placements[name].enabled === true) {
          adConfig.placements[name].enabled = true
        }
      }
    }
  }

  // 频控参数覆盖
  if (remote.frequency) {
    if (remote.frequency.interstitialCooldownMs) {
      adConfig.frequency.interstitialCooldownMs = remote.frequency.interstitialCooldownMs
    }
    if (remote.frequency.maxInterstitialsPerSession) {
      adConfig.frequency.maxInterstitialsPerSession = remote.frequency.maxInterstitialsPerSession
    }
  }

  if (remote.grayRollout) {
    var grayKeys = Object.keys(remote.grayRollout)
    for (var j = 0; j < grayKeys.length; j++) {
      var rolloutName = grayKeys[j]
      var percentage = remote.grayRollout[rolloutName]
      if (typeof percentage === 'number' && !isNaN(percentage)) {
        adConfig.grayRollout[rolloutName] = Math.max(0, Math.min(100, percentage))
      }
    }
  }

  // 版本更新提示开关（出 P0 时云端打开，加速修复铺开）
  if (remote.forceUpdatePrompt === true) {
    adConfig.forceUpdatePrompt = true
  } else if (remote.forceUpdatePrompt === false) {
    adConfig.forceUpdatePrompt = false
  }

  if (remote.showRecordsTab === true) {
    adConfig.showRecordsTab = true
  } else if (remote.showRecordsTab === false) {
    adConfig.showRecordsTab = false
  }
  adConfig.showDoubanAnnualReview2026 = remote.showDoubanAnnualReview2026 === true
  if (remote.cloudImageThumb === true) {
    adConfig.cloudImageThumb = true
  } else if (remote.cloudImageThumb === false) {
    adConfig.cloudImageThumb = false
  }
  if (typeof remote.cosCoverBase === 'string') {
    adConfig.cosCoverBase = remote.cosCoverBase.trim().replace(/\/+$/, '')
  } else if (remote.cosCoverBase === null) {
    adConfig.cosCoverBase = ''
  }

  if (remote.grayForceIn) {
    var forceKeys = Object.keys(remote.grayForceIn)
    for (var k = 0; k < forceKeys.length; k++) {
      var forceName = forceKeys[k]
      var list = remote.grayForceIn[forceName]
      if (Array.isArray(list)) {
        adConfig.grayForceIn[forceName] = list.slice()
      }
    }
  }
}

/**
 * 获取广告位配置
 *
 * 免广告白名单命中时全局返回 null——这是所有展示类广告位（banner / 原生 / 信息流）
 * 和插屏的唯一收口点，一处拦住等于 28 个调用点全关。激励视频不经过这里，
 * 由 rewardedSaveGate.isGated() 单独放行。
 */
function getPlacement(placementName) {
  if (adFree.isAdFree()) return null
  if (!adConfig.enabled) return null
  var placement = adConfig.placements[placementName]
  if (!placement || !placement.enabled) return null
  // 看视频换来的 30 分钟：只关「页面广告」（banner / 原生 / 插屏）。激励位照旧——
  // 保存海报 / 填字的激励视频是收入大头（四到五成），通行证要是连它一起关，看 1 次就能连存，
  // 重度保存用户会把这部分吃掉，整个功能就从小赚变成倒亏。
  if (placement.type !== 'rewarded' && adFreePass.isActive()) return null
  return placement
}

/**
 * 获取广告单元 ID
 */
function getAdUnitId(placementName) {
  var placement = getPlacement(placementName)
  return placement ? placement.unitId : null
}

function getGrayPercentage(name) {
  var percentage = adConfig.grayRollout && adConfig.grayRollout[name]
  if (typeof percentage !== 'number' || isNaN(percentage)) return 0
  return Math.max(0, Math.min(100, percentage))
}

function isForcedIntoGray(name, openid) {
  if (!openid) return false
  var list = adConfig.grayForceIn && adConfig.grayForceIn[name]
  if (!Array.isArray(list)) return false
  return list.indexOf(openid) !== -1
}

/** 是否要提示用户立即重启用新版（默认 false=静默，出 P0 时云端打开） */
function shouldPromptUpdate() {
  return adConfig.forceUpdatePrompt === true
}

/**
 * 「记录」对这个用户是否真正开放（tab 露出 + 页面显示真实时间轴）：
 * grayRollout.records_open = 100 全员（不需要 openid）；指定 openid 命中 grayForceIn.records_open；
 * 或 openid 落在 grayRollout.records_open 的百分比内。
 */
function isRecordsOpenFor(openid) {
  var percentage = getGrayPercentage('records_open')
  if (percentage >= 100) return true
  if (!openid || typeof openid !== 'string') return false
  return isForcedIntoGray('records_open', openid) || grayBucket.isInBucket(openid, percentage)
}

/**
 * 底部「记录」tab 是否露出：showRecordsTab（只露 tab，页面仍是蒙版）或「真正开放」（全员 / 白名单）。
 * openid 传当前用户的；还没拿到时传空，只看全员开关，拿到后 notifyOpenidReady 会让 tab 栏重算。
 */
function shouldShowRecordsTab(openid) {
  return adConfig.showRecordsTab === true || isRecordsOpenFor(openid)
}

// 云端配置拉回来后通知已渲染的界面（custom-tab-bar 据此即时增减「记录」tab）
var _remoteListeners = []
function onRemoteApplied(fn) {
  if (typeof fn === 'function' && _remoteListeners.indexOf(fn) === -1) _remoteListeners.push(fn)
}
function offRemoteApplied(fn) {
  var i = _remoteListeners.indexOf(fn)
  if (i !== -1) _remoteListeners.splice(i, 1)
}
function _notifyRemoteApplied() {
  _remoteListeners.slice().forEach(function (fn) {
    try { fn() } catch (e) { /* 单个监听出错不影响其他 */ }
  })
}

/** openid 刚拿到：白名单是按 openid 判的，已渲染的界面（tab 栏、记录页）要据此重算一次 */
function notifyOpenidReady() {
  _notifyRemoteApplied()
}

/** 是否启用云存储列表图 HTTPS CDN + imageMogr2 webp 缩略图（默认 false，需确认云存储公开读后在 app_config 开启） */
function isCloudImageThumbEnabled() {
  return adConfig.cloudImageThumb === true
}

/** 外部对象存储封面基础域名（无尾斜杠；空串表示未启用，继续走微信云存储） */
function getExternalCoverBase() {
  var base = adConfig.cosCoverBase
  return typeof base === 'string' ? base.trim().replace(/\/+$/, '') : ''
}

/** 云端那次网络拉取是否已收口。用于区分「确实关着」和「配置还没到」 */
function isRemoteFetched() {
  return _remoteFetched
}

module.exports = {
  adConfig,
  getPlacement,
  getAdUnitId,
  getGrayPercentage,
  isForcedIntoGray,
  fetchRemoteConfig,
  shouldPromptUpdate,
  shouldShowRecordsTab,
  isRecordsOpenFor,
  isCloudImageThumbEnabled,
  getExternalCoverBase,
  notifyOpenidReady,
  onRemoteApplied,
  offRemoteApplied,
  isRemoteFetched,
  // 会员免广告（实现在 utils/adFree.js，这里转出去省得各处再 require 一个模块）
  isAdFree: adFree.isAdFree,
  getVipExpireAt: adFree.getExpireAt,
  refreshAdFree: adFree.refresh,
  onAdFreeChange: adFree.onChange,
  offAdFreeChange: adFree.offChange,
  // 限时无广告通行证（实现在 utils/adFreePass.js；与会员状态分开，isAdFree 仍只表示会员）
  isAdFreePassActive: adFreePass.isActive,
  getAdFreePassUntil: adFreePass.getUntil,
  grantAdFreePass: adFreePass.grant,
  onAdFreePassChange: adFreePass.onChange,
  offAdFreePassChange: adFreePass.offChange,
}
