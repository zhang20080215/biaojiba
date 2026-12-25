// 去广告会员 —— 虚拟支付（个人主体·道具直购）购买页
//
// 接入指引 4.3：https://developers.weixin.qq.com/miniprogram/dev/platform-capabilities/business-capabilities/virtual-payment/person
//
// 一条主线：wx.login 拿 code → 云函数 xpayCreateOrder 出签名后的 payData →
//          wx.requestVirtualPayment 拉起支付 → **不论成败都调一次 xpayQueryOrder 兜底**。
//
// ⚠ payData 原样透传，一个字段都别动 —— signData 是被签过名的字符串，
//   前端解析再拼回去，空格或键序变了签名就废了。
// ⚠ success 回调不是发货依据（用户付完钱直接杀进程就丢了），真正发货在
//   云函数 xpayNotify（发货推送）和 xpayQueryOrder（兜底查单）。这里查一刀只是
//   为了让用户当场就看到「已开通」，查不到也不代表没买成——推送随后会补。

const adConfig = require('../../utils/adConfig.js');
const xpayProducts = require('../../utils/xpayProducts.js');
const vipEntryGate = require('../../utils/vipEntryGate.js');
const { awaitOpenid } = require('../../utils/openidWaiter.js');
const { trackVip, msgTag } = require('../../utils/track.js');

/**
 * 把 requestVirtualPayment 的 errMsg 翻译成用户能据以行动的一句话。
 *
 * 原来一律弹「支付未完成」—— 用户不知道是自己的问题、网络问题还是 bug，
 * 只会反复点或者来投诉。而 iOS 未开通这一条尤其要说清楚：**用户怎么试都不会成功**，
 * 唯一的出路是换台安卓机，不告诉他就是让他白折腾。
 *
 * ⚠ 匹配的是 errMsg 里的关键词而不是错误码：虚拟支付这条链路的错误码在指引里没有列表，
 *   而文案是微信直接给的中文。文案哪天改了，兜底那句仍然成立，不会更糟。
 */
function payFailHint(errMsg) {
    const m = String(errMsg || '');
    // 取消有中英两种文案（不同版本 / 不同端不一样），都当用户主动取消处理
    if (/cancel|取消/i.test(m)) return '';
    // 沙箱拒付：当前微信号不是 MP 后台配的沙箱测试用户。测试期正常；
    // 但**线上**若出现这个标签（vip 埋点 result=fail_..._payment_illegal_in_sandbox），
    // 意思只有一个 —— 云函数的 XPAY_ENV 忘了切回 0，所有真实用户都在往沙箱下单
    if (/ILLEGAL_IN_SANDBOX/i.test(m)) return '支付暂时不可用，请稍后再试';
    if (/iOS|苹果|Apple/i.test(m) && /未开启|未开通|not.*(open|enable)/i.test(m)) {
        return 'iOS 端暂未开放购买，请在安卓手机上开通';
    }
    if (/未开启|未开通/.test(m)) return '支付功能暂未开放，请稍后再试';
    if (/版本/.test(m)) return '请将微信更新至最新版后再试';
    if (/余额|不足/.test(m)) return '支付未完成';
    return '支付未完成';
}

/** iOS 端要求微信 ≥ 8.0.68（指引 4.3） */
function checkIosVersion() {
    let platform = '';
    let version = '';
    try {
        // getSystemInfoSync 已被拆分，新接口拿不到就退回旧的
        const base = wx.getAppBaseInfo ? wx.getAppBaseInfo() : null;
        const dev = wx.getDeviceInfo ? wx.getDeviceInfo() : null;
        platform = (dev && dev.platform) || '';
        version = (base && base.version) || '';
        if (!platform || !version) {
            const sys = wx.getSystemInfoSync();
            platform = platform || sys.platform;
            version = version || sys.version;
        }
    } catch (e) {
        return true;   // 判不出就别拦，真不支持微信自己会报错
    }

    if (platform !== 'ios') return true;
    const cur = String(version).split('.').map(Number);
    const base = [8, 0, 68];
    for (let i = 0; i < 3; i++) {
        if ((cur[i] || 0) > base[i]) return true;
        if ((cur[i] || 0) < base[i]) {
            wx.showModal({ title: '提示', content: '请将微信更新至最新版后再进行支付', showCancel: false });
            return false;
        }
    }
    return true;
}

/** wx.login 取 code，云函数用它换 sessionKey 算用户态签名 */
function login() {
    return new Promise((resolve, reject) => {
        wx.login({
            success: r => (r && r.code) ? resolve(r.code) : reject(new Error('登录失败')),
            fail: () => reject(new Error('登录失败'))
        });
    });
}

function callFn(name, data) {
    return wx.cloud.callFunction({ name, data }).then(res => (res && res.result) || null);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const DAY_MS = 86400000;

/** 时间戳 → 'YYYY-MM-DD'（本机时区；服务端已把到期时间对齐到北京时间当天 23:59:59） */
function fmtDate(ts) {
    const d = new Date(ts);
    const p = n => (n < 10 ? '0' : '') + n;
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

/**
 * 到期日翻牌：把 'YYYY-MM-DD' 拆成格子，数字格带一个 0~9 两轮的竖条（20 行），
 * 用 translateY 把目标数字滚到窗口里。两轮是为了**永远向上翻**：
 * 目标比当前小（9→0）时滚到第二轮里的同一个数字，视觉上仍是从下往上。
 * 动画结束后 _settleRoll 再把位置无动画地归回第一轮，下次还能继续向上。
 * @param {string} dateStr
 * @param {Array} prev 上一组格子（有就从它的位置往上滚；没有就直接摆在目标位）
 */
function buildDateCells(dateStr, prev) {
    return String(dateStr).split('').map((ch, i) => {
        const digit = /\d/.test(ch);
        if (!digit) return { ch: ch, digit: false, pos: 0 };
        const t = Number(ch);
        const p = prev && prev[i] && prev[i].digit ? (prev[i].pos % 10) : null;
        let pos = t;
        if (p !== null && t < p) pos = t + 10;   // 比当前小：绕到第二轮，继续向上
        return { ch: ch, digit: true, pos: pos };
    });
}

Page({
    data: {
        skus: [],
        selected: '',
        isVip: false,
        // 已开通且没有到期日 = 不限期。这类人**没有任何可买的东西**：
        // xpayCreateOrder 会直接拒（发货侧对「不限期 + 买时长」是跳过的），
        // 所以套餐区和购买按钮整个换掉，别给一个点下去只会报错的按钮
        isLifetime: false,
        expireText: '',
        // 到期日翻牌：格子数组 + 是否带过渡动画（首屏摆好不动，续费后才滚）
        dateCells: [],
        rolling: false,
        // 开通/续费成功的横幅：{ title, sub, delta }；null 不显示
        success: null,
        paying: false,
        // 支付流程当前在哪一步，给按钮文案用：'' | 'order' | 'pay' | 'confirm'
        step: '',
        // 接口不存在（基础库过老 / 未开通虚拟支付）时把按钮换成提示，别让用户点了没反应
        supported: true,
        // 服务端一档都没配（道具 ID 还是占位符）时，别给一个点不动的按钮
        soldOut: false,
        // soldOut 时显示的原因。灰度关着和道具没配是两回事，别混成一句话
        soldOutText: '套餐正在配置中，稍后再来看看。',
        // 我的会员码（= openid），data 里只放截断展示串，完整串存实例字段 this._memberCode
        memberCodeShort: '',
        // 跟随全局主题（'' 樱花粉 | 'theme-gold' | 'theme-green' | 'theme-sand'）
        themeClass: ''
    },

    _readThemeClass() {
        try {
            const app = getApp();
            if (app && app.globalData && app.globalData.theme != null) return app.globalData.theme;
        } catch (e) {}
        try {
            const saved = wx.getStorageSync('appTheme');
            if (saved != null) return saved;
        } catch (e) {}
        return 'theme-green';
    },

    onLoad(options) {
        // 入口来源（hero/card/panel/poster/upsell/share），没带就是深链或历史栈。
        // 存在 this 上而不是 data 里：后面每一步埋点都要带，但页面不渲染它
        this._from = String((options && options.from) || 'direct').slice(0, 16);
        trackVip('open', { from: this._from });
        // 先用本地文案副本画首屏：云函数是异步的，等它页面会空一下
        const skus = xpayProducts.listForView();
        this.setData({
            skus: skus,
            selected: (skus.find(s => s.best) || skus[0] || {}).sku || '',
            supported: typeof wx.requestVirtualPayment === 'function',
            themeClass: this._readThemeClass()
        });
        this._syncVip();
        this._loadPrices();
        this._checkGate();
    },

    onShow() {
        const cls = this._readThemeClass();
        if (cls !== this.data.themeClass) this.setData({ themeClass: cls });
    },

    /**
     * 灰度开关判定。分类页那两个入口关掉后本页仍可达（深链、分享卡片、返回历史栈），
     * 所以页面自己也要判一道，否则「关闭后不可见」只关掉了看得见的那部分。
     * ⚠ 只挡购买，不挡查看：已经是会员的人要能进来看有效期。
     */
    _checkGate() {
        awaitOpenid(this, 3000).then((openid) => {
            if (this._destroyed) return;
            if (openid) {
                this._memberCode = openid;
                this.setData({ memberCodeShort: openid.slice(0, 6) + '…' + openid.slice(-6) });
                this._syncVip();
            }
            if (vipEntryGate.isVisible(openid)) return;
            if (adConfig.isAdFree()) return;
            this.setData({ skus: [], selected: '', soldOut: true, soldOutText: '会员功能暂未开放。' });
        }).catch(() => { /* 判不出就维持现状 */ });
    },

    onCopyMemberCode() {
        if (!this._memberCode) {
            wx.showToast({ title: '正在获取，请稍后重试', icon: 'none' });
            awaitOpenid(this, 3000).then((openid) => {
                if (!openid || this._destroyed) return;
                this._memberCode = openid;
                this.setData({ memberCodeShort: openid.slice(0, 6) + '…' + openid.slice(-6) });
            }).catch(() => {});
            return;
        }
        wx.setClipboardData({ data: this._memberCode });
    },

    onUnload() {
        this._destroyed = true;
        if (this._settleTimer) clearTimeout(this._settleTimer);
        if (this._successTimer) clearTimeout(this._successTimer);
    },

    /**
     * 开通/续费成功的反馈：横幅 + 到期日翻牌 + 震动。
     * @param {number|null} prevExpire 购买前的到期时间戳（非会员 null）
     * @param {boolean} wasVip 购买前是不是会员
     */
    _celebrate(prevExpire, wasVip) {
        const expireAt = adConfig.getVipExpireAt();
        const lifetime = adConfig.isAdFree() && !expireAt;
        let title, sub, delta = '';
        if (lifetime) {
            title = wasVip ? '已升级为不限期会员' : '开通成功';
            sub = '不设到期日，本小程序服务期间一直有效';
        } else if (wasVip && prevExpire) {
            const days = Math.round((expireAt - prevExpire) / DAY_MS);
            title = '续费成功';
            sub = '有效期延长至 ' + fmtDate(expireAt);
            delta = days > 0 ? '+' + days + ' 天' : '';
        } else {
            title = '开通成功';
            sub = '有效期至 ' + fmtDate(expireAt) + '，广告位已关闭';
        }
        try { wx.vibrateShort({ type: 'medium' }); } catch (e) { /* ignore */ }
        this.setData({ success: { title, sub, delta } });
        if (this._successTimer) clearTimeout(this._successTimer);
        this._successTimer = setTimeout(() => { if (!this._destroyed) this.setData({ success: null }); }, 3600);
        // 翻牌：续费从旧到期日翻，首购从今天翻
        this._syncVip({ rollFrom: wasVip ? prevExpire : null });
        wx.pageScrollTo({ scrollTop: 0, duration: 200 });
    },

    onDismissSuccess() {
        if (this._successTimer) clearTimeout(this._successTimer);
        this.setData({ success: null });
    },

    /**
     * 拉服务端的权威价格来校正首屏。
     * 价格要参与 paySig 签名、必须与后台道具逐分相等，权威在云函数那份；
     * 本地副本只负责让首屏不空。
     * ⚠ 失败一律维持本地副本 —— 网络抖一下就把购买页清空，比显示一个可能过时的价糟得多。
     */
    _loadPrices() {
        callFn('xpayCreateOrder', { action: 'list' }).then(r => {
            if (this._destroyed) return;
            if (!r || !r.success || !Array.isArray(r.products)) return;
            // 灰度已经把页面关了就别再被价格拉起来 —— 两个异步谁先回来不一定
            if (this.data.soldOut && this.data.soldOutText.indexOf('暂未开放') !== -1) return;
            const skus = xpayProducts.mergeForView(r.products);
            const cur = this.data.selected;
            this.setData({
                skus: skus,
                soldOut: !skus.length,
                selected: skus.some(s => s.sku === cur)
                    ? cur
                    : ((skus.find(s => s.best) || skus[0] || {}).sku || '')
            });
        }).catch(() => { /* 维持本地副本 */ });
    },

    onShow() {
        // 从别处开通（比如另一台设备）回来也能刷新（VIP 页显式传 force=true 绕过 10 分钟热启节流）
        adConfig.refreshAdFree(true).then(() => this._syncVip());
    },

    /**
     * 把 adFree 的判定同步到页面。
     * @param {{rollFrom?: number|null}} [opts] rollFrom = 旧到期时间戳：给了就从它翻到新日期
     *   （续费用）；给 null 从今天翻到到期日（首购）；不给 opts 就直接摆好不动（首屏 / onShow 刷新）
     */
    _syncVip(opts) {
        const isVip = adConfig.isAdFree();
        const expireAt = adConfig.getVipExpireAt();
        const lifetime = isVip && !expireAt;
        const patch = { isVip: isVip, isLifetime: lifetime, expireText: lifetime ? '不限期有效' : '' };

        if (isVip && expireAt) {
            const target = fmtDate(expireAt);
            const wantRoll = !!(opts && Object.prototype.hasOwnProperty.call(opts, 'rollFrom'));
            if (wantRoll) {
                // 起点：旧到期日（续费）或今天（首购）。先无动画摆到起点，下一帧再滚到目标
                const fromStr = fmtDate(opts.rollFrom || Date.now());
                const fromCells = buildDateCells(fromStr, null);
                this.setData(Object.assign({ dateCells: fromCells, rolling: false }, patch));
                setTimeout(() => {
                    if (this._destroyed) return;
                    this.setData({ dateCells: buildDateCells(target, fromCells), rolling: true });
                    // 动画结束后归位到第一轮（无动画），下次续费还能继续向上翻
                    this._settleTimer = setTimeout(() => this._settleRoll(target), 1400);
                }, 60);
                return;
            }
            patch.dateCells = buildDateCells(target, null);
            patch.rolling = false;
        } else {
            patch.dateCells = [];
        }
        this.setData(patch);
    },

    _settleRoll(target) {
        if (this._destroyed) return;
        this.setData({ rolling: false, dateCells: buildDateCells(target, null) });
    },

    onPickSku(e) {
        if (this.data.paying) return;
        this.setData({ selected: e.currentTarget.dataset.sku });
    },

    async onBuy() {
        if (this.data.paying) return;
        // 不限期会员没有可买的：这里不该被点到（按钮已经换掉了），
        // 兜住「页面是开通之前打开的、开通后没重新进」这种情况
        if (this.data.isLifetime) {
            wx.showToast({ title: '你已开通不限期会员', icon: 'none' });
            return;
        }
        if (!this.data.supported) {
            wx.showModal({ title: '暂不可用', content: '请将微信更新至最新版后再试', showCancel: false });
            return;
        }
        if (this.data.soldOut) {
            wx.showToast({ title: this.data.soldOutText, icon: 'none' });
            return;
        }
        if (!this.data.selected) return;
        if (!checkIosVersion()) return;

        // 购买前的状态，成功后用来算「延长了几天」和决定翻牌起点
        const wasVip = adConfig.isAdFree();
        const prevExpire = adConfig.getVipExpireAt();

        this.setData({ paying: true, step: 'order', success: null });
        wx.showLoading({ title: '正在创建订单', mask: true });

        // 埋点公共字段：整条漏斗每一步都带上入口和套餐，后台才能按入口/套餐拆转化率
        const sku = this.data.selected;
        const tv = { from: this._from, sku: sku };
        trackVip('pay_start', tv);

        let outTradeNo = '';
        let paidOk = false;
        // 用户在支付面板上主动取消：不查单、不 loading，什么都不用做
        let cancelled = false;
        try {
            const code = await login();
            const r = await callFn('xpayCreateOrder', { sku: sku, code: code });
            wx.hideLoading();
            if (!r || !r.success || !r.payData) {
                this.setData({ paying: false, step: '' });
                trackVip('order_fail', Object.assign({ result: msgTag((r && r.error) || 'no_paydata') }, tv));
                wx.showModal({ title: '下单失败', content: (r && r.error) || '暂时无法创建订单，请稍后再试', showCancel: false, confirmText: '知道了' });
                return;
            }
            outTradeNo = r.outTradeNo;
            this.setData({ step: 'pay' });

            paidOk = await new Promise(resolve => {
                wx.requestVirtualPayment(Object.assign({}, r.payData, {
                    success: () => {
                        trackVip('pay_result', Object.assign({ result: 'success' }, tv));
                        resolve(true);
                    },
                    fail: (err) => {
                        // 用户主动取消不报错，其它失败按原因给一句能据以行动的话
                        const msg = (err && (err.errMsg || err.errmsg)) || '';
                        const hint = payFailHint(msg);
                        cancelled = !hint;
                        // cancel 单列：它不是故障，混进 fail_ 会把失败率虚高一截
                        trackVip('pay_result', Object.assign({ result: hint ? 'fail_' + msgTag(msg) : 'cancel' }, tv));
                        if (hint) {
                            console.warn('[vip] requestVirtualPayment 失败', msg);
                            // 「iOS 未开放」这类是死路，用 modal 让用户一定看到；
                            // 其余可重试的用 toast，不打断
                            if (/iOS/.test(hint)) {
                                wx.showModal({ title: '暂不可用', content: hint, showCancel: false, confirmText: '知道了' });
                            } else {
                                wx.showToast({ title: hint, icon: 'none' });
                            }
                        }
                        resolve(false);
                    }
                }));
            });
        } catch (err) {
            wx.hideLoading();
            this.setData({ paying: false, step: '' });
            // 走到这里 = login 失败或云函数调用本身抛了（网络/超时），不是服务端拒单
            trackVip('order_fail', Object.assign({ result: 'throw_' + msgTag(err && err.message) }, tv));
            wx.showModal({ title: '下单失败', content: (err && err.message) || '网络异常，请稍后再试', showCancel: false, confirmText: '知道了' });
            return;
        }

        // 用户自己取消的：那条 created 单留在 xpay_orders 里由扫单收尾（30 分钟内每 5 分钟查一次，
        // 之后每小时一次，24 小时后标 expired），这里不用再让他看一个「正在确认订单」的 loading
        if (cancelled) {
            this.setData({ paying: false, step: '' });
            return;
        }

        // 兜底查单：success 回调会丢，fail 也可能其实付成功了（网络抖动），所以两种都查一次。
        // 付成功的路径要让用户**看得见进度**：「支付成功，正在开通」比一个通用 loading 踏实得多
        this.setData({ step: 'confirm' });
        wx.showLoading({ title: paidOk ? '支付成功，正在开通' : '正在确认订单', mask: true });
        let opened = false;
        try {
            const code2 = await login();
            const q = await callFn('xpayQueryOrder', { outTradeNo: outTradeNo, code: code2 });
            if (q && q.success && (q.delivered || q.already)) {
                // delivered = 查单直接发的货（推送还没到），already = 推送已经先一步发过了。
                // 两者比例就是「发货推送有多可靠」—— 记进 result 里
                trackVip('delivered', Object.assign({ result: q.already ? 'notify' : 'query' }, tv));
                await adConfig.refreshAdFree(true);
                opened = true;
            } else if (paidOk) {
                // 付了但这一刀没确认到（微信侧状态还没落、推送在路上）：多等几秒再刷，
                // 别让付了钱的人看到一个没有任何反馈的页面
                for (let i = 0; i < 4 && !opened; i++) {
                    await sleep(1500);
                    if (this._destroyed) break;
                    await adConfig.refreshAdFree(true);
                    const now = adConfig.getVipExpireAt();
                    opened = adConfig.isAdFree() && (!wasVip || now !== prevExpire);
                }
                if (opened) trackVip('delivered', Object.assign({ result: 'late' }, tv));
            }
        } catch (e) { /* 下面按 opened 分支处理 */ }
        wx.hideLoading();
        this.setData({ paying: false, step: '' });
        if (this._destroyed) return;

        if (opened) {
            this._celebrate(prevExpire, wasVip);
        } else if (paidOk) {
            wx.showModal({
                title: '支付成功，正在开通',
                content: '会员会在几分钟内自动生效，届时会有提示；也可以稍后回到本页查看。',
                showCancel: false, confirmText: '知道了'
            });
        }
    },

    onBack() {
        const pages = getCurrentPages();
        if (pages.length > 1) wx.navigateBack();
        else wx.switchTab({ url: '/pages/category/category', fail: () => wx.reLaunch({ url: '/pages/category/category' }) });
    },

    onShareAppMessage() {
        return { title: '标记吧 · Pro 会员', path: '/pages/vip/index?from=share' };
    }
});
