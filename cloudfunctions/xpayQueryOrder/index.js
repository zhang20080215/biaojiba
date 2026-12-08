// 云函数：xpayQueryOrder —— 虚拟支付兜底查单 + 补发货
//
// 接入指引 4.4.2：https://developers.weixin.qq.com/miniprogram/dev/platform-capabilities/business-capabilities/virtual-payment/person
// 对应指引里的「POST /pay/query」。
//
// 存在的理由只有一个：**发货推送会丢**（用户付完钱立刻杀掉微信、推送通道抖动、
// xpayNotify 自己抛错），而 wx.requestVirtualPayment 的 success 回调同样会丢，
// 所以两头都不能当发货依据。
//
// ⚠ isPaid() 判不出「已支付」时是「一律不发货」，会**静默卡住**而不是报错，
//   所以开卖前要单独验通一次（docs/虚拟支付接入.md 第四节有「不用真单也能先验」的步骤）。
//
// 两种入口：
//   1. 前端调：{ outTradeNo, code } —— 支付流程结束（不论成功与否）时补一刀，用户当场就能拿到货
//   2. 定时器：每 5 分钟扫一遍「下单超过 2 分钟还没发货」的单子（config.json 里的 timer）
//
// ── /xpay/query_order 的调用细节 ──
// 接入指引只写了「POST /xpay/query_order（带 pay_sig 签名）」和请求体三个字段，
// 没给完整 URL、没给返回结构（服务端接口文档页在本机取不到），所以是按微信开放接口的
// 通例实现的：api.weixin.qq.com + access_token / pay_sig 放查询参数。
//
// ✅ **2026-09-06 用 probe 坐实了请求侧**：拿一个不存在的订单号打过去，回的是
//    { errcode: 268490002, errmsg: '数据不存在' } —— URL 对、access_token 有效、
//    **pay_sig 被接受**（签名错会拒在校验上，走不到查订单这步）、请求体格式也对。
//
// ✅ **2026-09-20 用现网 1 元真单坐实了「已支付」返回结构**（见 isPaid 注释）：
//    order.status = 3、paid_fee/paid_time 有值、left_fee = 未退款余额。
//    旧版 isPaid 只认 SUCCESS/PAID 这类字符串枚举，对 3 回的是 null —— 也就是说在这之前
//    兜底查单从来没真正发过货，全靠推送。
const cloud = require('wx-server-sdk');
const https = require('https');
const crypto = require('crypto');
const axios = require('axios');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const _ = db.command;
const ORDERS = 'xpay_orders';
const VIP = 'vip_users';
const CONFIG = 'xpay_config';

// 小程序 AppID。不是密钥，环境变量没配就用它（与 xpayCreateOrder 同源）
const APP_ID = 'wx52ad9bb6303e6af1';

// 环境标识：0=现网，1=沙箱。指引里给的是写死 0。
//
// 做成环境变量而不是常量，是为了**跑测试单时不用改代码**：改代码意味着测完要记得改回来，
// 而忘了改回来的后果是所有真实订单都进沙箱、没有一分钱真正到账，还完全看不出异常
// （沙箱会照常返回成功、照常发货）。默认 0，云函数配置里不配就是现网。
//
// ⚠ 切沙箱要**同时**把 XPAY_APP_KEY 换成沙箱 AppKey（虚拟支付 → 基本配置里那两个 Key
//   是分开的），只改 env 不换 Key 会被拒签。xpayCreateOrder 和 xpayQueryOrder 两个函数
//   都要一起切，只切一个会出现「下单进了沙箱、查单查现网」这种查不到的局面。
const ENV = Number(process.env.XPAY_ENV) === 1 ? 1 : 0;
/**
 * 取 AppKey。现网和沙箱是**两个不同的 Key**（虚拟支付 → 基本配置里分开给），
 * 各自常驻一个环境变量，切环境只改 XPAY_ENV 一个值 ——
 * 不要用一个变量来回覆盖：覆盖的风险不在切过去，在切回来时把现网 Key 粘错一个字符，
 * 那时的表现是「下单失败」，跟「Key 错了」看起来毫无关系。
 *
 * ⚠ XPAY_ENV=1 但没配沙箱 Key 时**直接报错，不回退到现网 Key** ——
 *   回退只会拿现网 Key 去签沙箱请求，换来一个跟「环境配错了」八竿子打不着的签名错误。
 */
function resolveAppKey() {
    if (ENV === 1) {
        const k = process.env.XPAY_APP_KEY_SANDBOX;
        if (!k) throw new Error('XPAY_ENV=1（沙箱）但没配 XPAY_APP_KEY_SANDBOX');
        return k;
    }
    return process.env.XPAY_APP_KEY;
}
const DAY_MS = 86400000;
const QUERY_URI = '/xpay/query_order';
const API_HOST = 'https://api.weixin.qq.com';

// 扫单窗口：太新的还在支付中（别急着查），太旧的用户早走了（留给人工对账）
const SWEEP_MIN_AGE_MS = 2 * 60 * 1000;
const SWEEP_MAX_AGE_MS = 24 * 3600 * 1000;
const SWEEP_LIMIT = 50;
// 未付单的退避：下单 30 分钟内每次扫单都查（付了钱推送又丢的人要尽快拿到货），
// 之后每小时查一次就够 —— 绝大多数「created 停着不动」的单是用户在支付面板上取消了，
// 每张取消单在 24 小时里查 288 次 query_order 纯属浪费配额
const SWEEP_HOT_AGE_MS = 30 * 60 * 1000;
const SWEEP_COLD_INTERVAL_MS = 55 * 60 * 1000;

/**
 * 商品表副本，只在订单文档缺失时兜底。
 * ⚠ 与 xpayCreateOrder / xpayNotify 三份同源：**改一处，改三处**。
 */
const PRODUCTS_BY_PRODUCT_ID = {
    // ⚠ 键是**道具 ID**，不是 sku —— 这两个后台恰好起了同名，别因此把它当成 sku 表。
    //   换道具时改的是键名，值里的 sku 不用动。
    vip_day: { sku: 'vip_day', days: 1, title: '去广告会员 · 天卡' },
    vip_year: { sku: 'vip_year', days: 365, title: '去广告会员 · 年卡' },
    vip_forever: { sku: 'vip_forever', lifetime: true, title: '去广告会员 · 不限期' }
};

/** 支付签名。B 端接口的 uri 是**真实路径**（带斜杠），跟 C 端下单的固定串不一样。指引 4.5 */
function calcPaySig(uri, postBody, appKey) {
    return crypto.createHmac('sha256', appKey).update(uri + '&' + postBody, 'utf8').digest('hex');
}

function calcSignature(postBody, sessionKey) {
    return crypto.createHmac('sha256', sessionKey).update(postBody, 'utf8').digest('hex');
}

/**
 * access_token。缓存在 xpay_config/access_token，提前 5 分钟续期。
 * ⚠ 全局唯一：微信一个 AppID 同时只认一个有效 token，别在别处再拉一份。
 */
async function getAccessToken() {
    const appid = process.env.WX_APP_ID || APP_ID;
    const secret = process.env.WX_APP_SECRET;
    if (!secret) throw new Error('缺少环境变量 WX_APP_SECRET');

    const now = Date.now();
    try {
        const res = await db.collection(CONFIG).doc('access_token').get();
        const doc = res && res.data;
        if (doc && doc.token && doc.expireAt > now + 5 * 60 * 1000) return doc.token;
    } catch (e) { /* 没缓存就现拉 */ }

    const r = await axios.get(API_HOST + '/cgi-bin/token', {
        params: { grant_type: 'client_credential', appid: appid, secret: secret },
        timeout: 10000
    });
    const d = r.data || {};
    if (!d.access_token) throw new Error('取 access_token 失败: ' + (d.errmsg || JSON.stringify(d)));

    const expireAt = now + (Number(d.expires_in) || 7200) * 1000;
    try {
        await db.collection(CONFIG).doc('access_token').set({ data: { token: d.access_token, expireAt: expireAt } });
    } catch (e) {
        try {
            await db.createCollection(CONFIG);
            await db.collection(CONFIG).doc('access_token').set({ data: { token: d.access_token, expireAt: expireAt } });
        } catch (e2) { console.warn('[xpayQueryOrder] token 缓存写入失败，本次照常使用:', e2 && e2.message); }
    }
    return d.access_token;
}

/**
 * 这条返回算不算「已支付」。
 *
 * ✅ 2026-09-20 用现网 1 元真单坐实了返回结构（probe 单 TMU9ZSRQYRZ157V）：
 *   { errcode: 0, order: { order_id, status: 3, order_fee: 100, paid_fee: 100, paid_time: 1789919421,
 *     left_fee: 100, wx_order_id: 'VPO…', wxpay_order_id, sett_state: 4, biz_meta: '{"attach":"vip_day"}', … } }
 *   status 的枚举微信没给文档，只知道 **3 = 已支付**；其它值不猜。
 *   兜底看钱：paid_fee > 0 且 paid_time > 0 就是付过了；left_fee 是未退款余额，
 *   已退款的单它会归零 —— 那种单不能再发货（退款推送没到、订单还停在 created 时会撞上）。
 *   未支付的单预期是 paid_fee = 0 / paid_time = 0。
 * ⚠ 三个字段一个都没有时回 null = 不发货，绝不猜着发。
 * @returns {boolean|null} true=已支付 false=未支付/已退款 null=看不懂
 */
function isPaid(data) {
    if (!data || typeof data !== 'object') return null;
    if (data.errcode !== undefined && data.errcode !== 0) return false;

    const order = data.order;
    if (!order || typeof order !== 'object') return null;

    if (Number(order.status) === 3) {
        // 已支付但全额退掉了：left_fee 归零。没有 left_fee 字段就信 status
        if (order.left_fee !== undefined && Number(order.left_fee) <= 0) return false;
        return true;
    }
    const paidFee = order.paid_fee !== undefined ? Number(order.paid_fee) : NaN;
    const paidTime = order.paid_time !== undefined ? Number(order.paid_time) : NaN;
    if (isNaN(paidFee) && isNaN(paidTime)) return null;
    if (paidFee > 0 && paidTime > 0) {
        if (order.left_fee !== undefined && Number(order.left_fee) <= 0) return false;
        return true;
    }
    return false;
}

/** 调一次 /xpay/query_order */
async function queryOrder(openid, outTradeNo, sessionKey) {
    const appKey = resolveAppKey();
    if (!appKey) throw new Error('缺少环境变量 XPAY_APP_KEY');

    // post_body 必须与真正发出去的字节一致，所以先定字符串再签名、再原样发送
    const postBody = JSON.stringify({ openid: openid, env: ENV, order_id: outTradeNo });
    const params = {
        access_token: await getAccessToken(),
        pay_sig: calcPaySig(QUERY_URI, postBody, appKey)
    };
    // 用户态签名只有前端带 code 进来时才算得出；指引 4.4.2 只要求 pay_sig
    if (sessionKey) params.signature = calcSignature(postBody, sessionKey);

    const res = await axios.post(API_HOST + QUERY_URI, postBody, {
        params: params,
        headers: { 'Content-Type': 'application/json' },
        timeout: 10000,
        transformRequest: [d => d]   // 别让 axios 再 stringify 一次，签的就是这串字节
    });
    console.log('[xpayQueryOrder] query_order 返回', outTradeNo, JSON.stringify(res.data));
    return res.data;
}

// ── 以下发货逻辑与 xpayNotify 同源：改一处，改两处 ──

/**
 * 北京时间当天 23:59:59.999 的时间戳。
 * 时长类套餐的到期时间一律对齐到当天结束：天卡 00:18 买的，到期是**第二天 23:59:59**
 * 而不是第二天 00:18 —— 用户理解的「一天」是日历上的一天，不是 24 小时；
 * 前端也只显示到日期，显示「有效期至 09-22」却在 09-22 凌晨失效会被当成 bug。
 * 续期从已对齐的到期日加整天，结果仍然对齐，不会漂。云函数跑在 UTC，所以要手动加 8 小时。
 */
function endOfDayCN(ts) {
    const CN_OFFSET = 8 * 3600 * 1000;
    const dayIdx = Math.floor((ts + CN_OFFSET) / DAY_MS);
    return (dayIdx + 1) * DAY_MS - CN_OFFSET - 1;
}

/**
 * 发货：给 vip_users 续时长，或者置为不限期。
 * @param {{days?:number, lifetime?:boolean}} grant 二选一：买了几天 / 不限期
 *
 * 续期而不是覆盖 —— 还没到期就再买一次，是从**原到期日**往后加，不是从今天重新算。
 * ⚠ 不限期写的就是 expireAt: null —— getVipStatus 拿「expireAt 为空」当永久。
 *   反过来说，**时长单绝不能写 null**，那等于白送永久。
 */
async function grantVip(openid, grant, order) {
    const lifetime = !!(grant && grant.lifetime);
    const days = Number(grant && grant.days) || 0;
    if (!lifetime && !days) throw new Error('grantVip: 既不是不限期单也没有天数');

    const now = Date.now();
    let base = now;
    try {
        const res = await db.collection(VIP).doc(openid).get();
        const doc = res && res.data;
        if (doc && (doc.status === undefined || doc.status === null || doc.status === 'active')) {
            const raw = doc.expireAt;
            if (raw === null || raw === undefined || raw === '') {
                // 已经是不限期会员。买时长的单直接跳过（续期只会把永久改成有限期，
                // 下单侧已经拦了，这里兜住并发与补发货的漏网）；不限期单照发，重复发是幂等的
                if (!lifetime) return { skipped: 'lifetime' };
            } else {
                let cur = null;
                if (raw instanceof Date) cur = raw.getTime();
                else if (typeof raw === 'number') cur = raw;
                else if (typeof raw === 'string' && raw) cur = Date.parse(raw);
                if (cur && cur > base) base = cur;
            }
        }
    } catch (err) {
        const msg = (err && (err.errMsg || err.message)) || '';
        if (!/not exist|not.*found|-501001|-502005/i.test(msg)) throw err;
    }

    const patch = {
        openid: openid, status: 'active',
        plan: lifetime ? 'lifetime' : ((order && order.sku) || 'paid'),
        expireAt: lifetime ? null : new Date(endOfDayCN(base + days * DAY_MS)),
        lastOrderNo: (order && order._id) || '',
        channel: 'xpay', updatedAt: db.serverDate()
    };
    // ⚠ 对**不存在的文档** doc(id).update() 不抛错，只回 stats.updated = 0 ——
    //   2026-09-21 现网真单就是这样丢的：update 静默无效、add 从没跑到、上层却收到「发货成功」。
    //   所以不能拿「抛错」当「不存在」的信号，要看 updated 计数；再用 add 建，
    //   add 撞上 _id 已存在（并发下另一路刚建好）就回头再 update 一次。
    const upd = await db.collection(VIP).doc(openid).update({ data: patch });
    const updated = upd && upd.stats ? Number(upd.stats.updated) : 0;
    if (updated !== 1) {
        const fresh = { data: Object.assign({ _id: openid, grantedAt: db.serverDate() }, patch) };
        try {
            await db.collection(VIP).add(fresh);
        } catch (addErr) {
            const msg = (addErr && (addErr.errMsg || addErr.message)) || '';
            if (addErr && addErr.errCode === -502005 || /collection.*not exist/i.test(msg)) {
                await db.createCollection(VIP);
                await db.collection(VIP).add(fresh);
            } else if (/already exist|duplicate|-502001/i.test(msg)) {
                const again = await db.collection(VIP).doc(openid).update({ data: patch });
                if (!again.stats || Number(again.stats.updated) !== 1) throw new Error('grantVip: 写入 vip_users 失败 ' + openid);
            } else {
                throw addErr;
            }
        }
    }
    return lifetime ? { lifetime: true } : { expireAt: patch.expireAt.getTime() };
}

/** 幂等发货：只有把订单从 created/paid 原子改成 delivered 的那一次才真的发 */
async function deliverOrder(order) {
    const upd = await db.collection(ORDERS).where({
        _id: order._id, status: _.in(['created', 'paid', 'expired'])   // expired = 出了扫单窗口的未付单；万一它其实付了，照发
    }).update({ data: { status: 'delivered', deliveredAt: db.serverDate(), deliveredBy: 'query' } });

    if (!upd.stats || upd.stats.updated !== 1) return { delivered: false, reason: 'already' };

    const fb = PRODUCTS_BY_PRODUCT_ID[order.productId] || {};
    const lifetime = order.lifetime === true || fb.lifetime === true;
    const days = Number(order.days) || fb.days;
    // ⚠ 不限期单没有天数，别拿「没天数」当失败条件
    if (!lifetime && !days) throw new Error('无法确定发货时长: ' + order._id);
    const grant = lifetime ? { lifetime: true } : { days: days * (Number(order.buyQuantity) || 1) };
    const r = await grantVip(order.openid, grant, order);
    console.log('[xpayQueryOrder] 兜底发货完成', order._id, order.openid, lifetime ? 'lifetime' : days);
    await sendBarkDeliver(order, fb, lifetime, r);
    return { delivered: true, lifetime: lifetime, days: lifetime ? null : days };
}

/** 兜底成单 Bark 提醒（读取环境变量 BARK_URL；失败静默，绝不影响查单与发货） */
function sendBarkDeliver(order, fb, lifetime, grantRes) {
    const raw = String(process.env.BARK_URL || '').trim().replace(/\/+$/, '');
    if (!raw) return Promise.resolve();
    const fen = Number(order.goodsPrice) || Number(order.priceFen) || 0;
    const priceText = fen > 0 ? ' · ¥' + (fen / 100).toFixed(2) : '';
    let expireLine = lifetime ? '到期：不限期' : '';
    if (!lifetime && grantRes && grantRes.expireAt) {
        const d = new Date(grantRes.expireAt + 8 * 3600 * 1000);
        expireLine = '到期：' + d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
    }
    const id = String(order.openid || '');
    const masked = id.length > 10 ? id.slice(0, 6) + '…' + id.slice(-4) : id;
    const body = [order.title || fb.title || order.sku || 'Pro 会员', expireLine, '用户：' + masked, '单号：' + order._id, '通道：查单兜底'].filter(Boolean).join('\n');
    return new Promise((resolve) => {
        try {
            const u = new URL(raw);
            const payload = JSON.stringify({ title: '标记吧 Pro 新订单' + priceText, body: body, group: '标记吧Pro' });
            const req = https.request({
                hostname: u.hostname,
                port: u.port || 443,
                path: u.pathname + u.search,
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Content-Length': Buffer.byteLength(payload)
                },
                timeout: 3000
            }, (res) => { res.resume(); res.on('end', resolve); });
            req.on('timeout', () => { req.destroy(); resolve(); });
            req.on('error', (err) => { console.warn('[xpayQueryOrder] Bark 推送失败:', err && err.message); resolve(); });
            req.write(payload);
            req.end();
        } catch (err) {
            console.warn('[xpayQueryOrder] Bark 参数异常:', err && err.message);
            resolve();
        }
    });
}

/** 查一单，已支付就发货 */
async function checkAndDeliver(order, sessionKey) {
    let data;
    try {
        data = await queryOrder(order.openid, order._id, sessionKey);
    } catch (err) {
        console.warn('[xpayQueryOrder] 查单失败', order._id, err && err.message);
        return { outTradeNo: order._id, error: (err && err.message) || 'query_failed' };
    }
    const paid = isPaid(data);
    if (paid !== true) {
        return { outTradeNo: order._id, paid: paid, delivered: false };
    }
    try {
        const r = await deliverOrder(order);
        return Object.assign({ outTradeNo: order._id, paid: true }, r);
    } catch (err) {
        console.error('[xpayQueryOrder] 发货失败', order._id, err && err.message);
        return { outTradeNo: order._id, paid: true, delivered: false, error: err && err.message };
    }
}

function toMs(v) {
    if (v instanceof Date) return v.getTime();
    if (typeof v === 'number') return v;
    if (typeof v === 'string' && v) { const t = Date.parse(v); return isNaN(t) ? 0 : t; }
    return 0;
}

/**
 * 出了 24 小时窗口还停在 created 的单标成 expired：不再被扫，表里也一眼能看出哪些是取消/未付。
 * ⚠ 只封存 created，不碰 paid —— paid 是「查到已付但发货抛错」的中间态，那种要人看。
 */
async function expireStale(now) {
    try {
        const r = await db.collection(ORDERS).where({
            status: 'created',
            createdAt: _.lt(new Date(now - SWEEP_MAX_AGE_MS))
        }).update({ data: { status: 'expired', expiredAt: db.serverDate() } });
        return (r && r.stats && r.stats.updated) || 0;
    } catch (e) {
        console.warn('[xpayQueryOrder] 封存过期单失败', e && e.message);
        return 0;
    }
}

/** 定时扫单：把窗口内还没发货的单子挨个查一遍（未付单按年龄退避） */
async function sweep() {
    const now = Date.now();
    const expired = await expireStale(now);
    const res = await db.collection(ORDERS).where({
        status: _.in(['created', 'paid']),
        createdAt: _.gte(new Date(now - SWEEP_MAX_AGE_MS)).and(_.lte(new Date(now - SWEEP_MIN_AGE_MS)))
    }).limit(SWEEP_LIMIT).get();

    const all = res.data || [];
    // 冷单（超过 30 分钟）距上次查询不足 55 分钟就跳过；热单每次都查
    const orders = all.filter(o => {
        const age = now - toMs(o.createdAt);
        if (age <= SWEEP_HOT_AGE_MS) return true;
        const last = toMs(o.lastCheckedAt);
        return !last || now - last >= SWEEP_COLD_INTERVAL_MS;
    });
    if (!orders.length) return { success: true, scanned: 0, skipped: all.length, expired: expired, results: [] };

    const results = [];
    for (const o of orders) {
        const r = await checkAndDeliver(o, null);
        results.push(r);
        // 没发货的记一笔「查过了」，退避靠它；发了货的 status 已变，不用记
        if (!r.delivered) {
            try {
                await db.collection(ORDERS).doc(o._id).update({
                    data: { lastCheckedAt: db.serverDate(), checkCount: _.inc(1) }
                });
            } catch (e) { /* 记不上就下次多查一遍，无害 */ }
        }
    }
    console.log('[xpayQueryOrder] 扫单完成', orders.length, '跳过', all.length - orders.length, '封存', expired, JSON.stringify(results));
    return { success: true, scanned: orders.length, skipped: all.length - orders.length, expired: expired, results: results };
}

async function code2SessionKey(code) {
    const appid = process.env.WX_APP_ID || APP_ID;
    const secret = process.env.WX_APP_SECRET;
    if (!secret || !code) return null;
    try {
        const res = await axios.get(API_HOST + '/sns/jscode2session', {
            params: { appid, secret, js_code: code, grant_type: 'authorization_code' },
            timeout: 10000
        });
        return (res.data && res.data.session_key) || null;
    } catch (e) {
        console.warn('[xpayQueryOrder] code2Session 失败，改用只带 pay_sig 的查单:', e && e.message);
        return null;
    }
}

exports.main = async (event) => {
    // ── probe：只打一次 /xpay/query_order，看微信到底回什么，**绝不发货** ──
    // 这个接口的 URL 和返回结构在指引里都没写（服务端接口文档页取不到内容），
    // 是按微信开放接口的通例猜的，而 isPaid() 判不出「已支付」时是一律不发货 ——
    // 会静默卡住而不是报错。所以开卖前必须先确认这条路通，用真实返回把字段名坐实。
    //
    // 为什么不用「往 xpay_orders 插假单 + 触发扫单」那条路：sweep 的 createdAt 条件是
    // 跟 Date 对象比大小，而控制台 JSON 编辑器很容易把日期存成字符串，那样一条都扫不到，
    // 看起来就像函数坏了。probe 完全绕开数据库。
    //
    // 用法（云函数控制台 → 测试）：
    //   { "probe": { "outTradeNo": "PROBE_0001", "openid": "<你的 openid>" } }
    // ⚠ openid **必填**，且必须是本 AppID 下的真实用户（分类页设置面板「我的会员码」）：
    //   2026-09-19 实测传占位符回 268490001「openid错误」——微信先校验 openid 再查单，
    //   到不了「数据不存在」那一步，签名有没有被接受就没坐实。不给默认值：默认成谁的都是坑。
    // 订单号随便填一个不存在的，预期就是微信回 268490002「数据不存在」——那正说明链路是通的。
    if (event && event.probe) {
        const pr = event.probe || {};
        if (!pr.openid) {
            return { success: false, probe: true, error: 'probe.openid 必填：本 AppID 下的真实 openid，否则微信回 268490001 openid错误，验不到签名' };
        }
        const probeOpenid = String(pr.openid);
        const probeOrderNo = String(pr.outTradeNo || 'PROBE_0001');
        try {
            const data = await queryOrder(probeOpenid, probeOrderNo, null);
            return {
                success: true, probe: true,
                url: API_HOST + QUERY_URI,
                raw: data,
                // isPaid 对这个不存在的订单应该回 false 或 null，回 true 就说明判定太松了
                isPaidVerdict: isPaid(data)
            };
        } catch (err) {
            const resp = err && err.response;
            return {
                success: false, probe: true,
                url: API_HOST + QUERY_URI,
                error: (err && err.message) || 'unknown',
                httpStatus: resp && resp.status,
                httpBody: resp && resp.data
            };
        }
    }

    // 定时器事件。微信云定时器有两套封装，两套都要认（fetchMovies 那次就是只认旧版，
    // 新运行时上线后定时器被守卫拦死、movies 表停更）：
    //   旧版：{ TriggerName, Time }   新版（node18）：{ Message, Type: 'Timer', tcbContext, userInfo }
    const isTimer = !!(event && (
        (typeof event.TriggerName === 'string' && event.TriggerName.length > 0) || event.Type === 'Timer'
    ));
    if (isTimer) {
        try { return await sweep(); } catch (err) {
            console.error('[xpayQueryOrder] 扫单异常:', err);
            return { success: false, error: err.message };
        }
    }

    const { OPENID } = cloud.getWXContext();
    if (!OPENID) return { success: false, error: '获取用户身份失败' };

    const outTradeNo = String((event && event.outTradeNo) || '').trim();
    if (!outTradeNo) return { success: false, error: '缺少 outTradeNo' };

    let order;
    try {
        const res = await db.collection(ORDERS).doc(outTradeNo).get();
        order = res && res.data;
    } catch (e) {
        return { success: false, error: '订单不存在' };
    }
    // 只能查自己的单
    if (!order || order.openid !== OPENID) return { success: false, error: '订单不存在' };
    if (order.status === 'delivered') return { success: true, delivered: true, already: true };
    if (order.status === 'refunded') return { success: true, delivered: false, refunded: true };

    const sessionKey = await code2SessionKey(String((event && event.code) || '').trim());
    const r = await checkAndDeliver(order, sessionKey);
    return Object.assign({ success: true }, r);
};
