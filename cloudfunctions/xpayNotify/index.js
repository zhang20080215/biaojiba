// 云函数：xpayNotify —— 接收虚拟支付的发货推送 / 退款推送，**这里才是发货的唯一正路**
//
// 接入指引 4.4.1：https://developers.weixin.qq.com/miniprogram/dev/platform-capabilities/business-capabilities/virtual-payment/person
// 对应指引里的「POST /pay/notify」。
//
// 配置在哪：**云开发控制台 → 设置 → 其他设置 → 消息推送 →「添加消息推送」**，
//   消息类型 event + 事件类型 xpay_goods_deliver_notify / xpay_refund_notify（两条）
//   + 环境 cloud1-3gn3wryx716919c6 + 云函数 xpayNotify。
//
// ⚠ 别走指引写的「填一个 HTTPS URL」那条路——本项目没有自建服务器，只能用云开发的
//   HTTP 网关垫一层，而本环境是「微信体验版」免费环境**不支持 HTTP 网关**，配不了。
//   消息推送的云函数模式是免鉴权直投云函数，事件类型列表里就有整族 xpay_*，
//   免费环境下这是唯一走得通的接法。虚拟支付 → 基本配置里那个填 URL 的框留空。
//   （commit 485d512 记的「不是消息推送」说的是**填 URL 的那个入口**，别被它带偏。）
//
// event 有两种形态，本函数都认（见 extractMessage / ok）：
//   A. 消息推送云函数模式（**本项目走这条**）、或手工重放一条推送做测试：
//      消息就是 event 本身，返回对象
//   B. HTTP 网关（升级套餐后才可能用到）：消息在 event.body（XML 或 JSON 字符串，
//      可能被 base64），返回 XML 字符串
//
// ⚠ 幂等是硬要求：同一笔订单的推送会重发。指引说以平台单号 wx_order_id
//   （推送里的 WeChatPayInfo.MchOrderNo）去重；这里用「订单文档的状态跳变」来实现——
//   update 带 status 条件，MongoDB 单文档更新是原子的，重复推送第二次 updated 会是 0。
//   光查一次再写是不行的：两条推送并发进来会双双查到「未发货」，然后发两次。
//
// ⚠ 发货必须**幂等且可重放**：xpayQueryOrder 的查单会调同一套发货逻辑。
//   这套逻辑在两个云函数里各一份（云函数不共享模块）：**改一处，改两处**。
const cloud = require('wx-server-sdk');
const https = require('https');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

/** 成单/退款实时提醒（Bark）。地址放环境变量 BARK_URL，不进代码库；失败静默，绝不影响发货 */
function sendBark(title, body) {
    const raw = String(process.env.BARK_URL || '').trim().replace(/\/+$/, '');
    if (!raw) return Promise.resolve();
    return new Promise((resolve) => {
        try {
            const u = new URL(raw);
            const payload = JSON.stringify({ title: String(title || ''), body: String(body || ''), group: '标记吧Pro' });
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
            req.on('error', (err) => { console.warn('[xpayNotify] Bark 推送失败:', err && err.message); resolve(); });
            req.write(payload);
            req.end();
        } catch (err) {
            console.warn('[xpayNotify] Bark 参数异常:', err && err.message);
            resolve();
        }
    });
}

function fmtDateCN(ts) {
    const d = new Date(ts + 8 * 3600 * 1000);
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
}

function maskOpenid(id) {
    const s = String(id || '');
    return s.length > 10 ? s.slice(0, 6) + '…' + s.slice(-4) : s;
}

const db = cloud.database();
const _ = db.command;
const ORDERS = 'xpay_orders';
const VIP = 'vip_users';
// 发货去重表：一条平台单号一条记录，_id 就是 wx_order_id，靠主键冲突挡重复推送
const DELIVERIES = 'xpay_deliveries';

/**
 * 商品表副本，只在「订单文档丢了」时兜底用（正常路径按 outTradeNo 读订单里的 days）。
 * ⚠ 与 xpayCreateOrder / xpayQueryOrder 三份同源：**改一处，改三处**。
 */
const PRODUCTS_BY_PRODUCT_ID = {
    // ⚠ 键是**道具 ID**，不是 sku —— 这两个后台恰好起了同名，别因此把它当成 sku 表。
    //   换道具时改的是键名，值里的 sku 不用动。
    vip_day: { sku: 'vip_day', days: 1, title: '去广告会员 · 天卡' },
    vip_year: { sku: 'vip_year', days: 365, title: '去广告会员 · 年卡' },
    vip_forever: { sku: 'vip_forever', lifetime: true, title: '去广告会员 · 不限期' }
};

const DAY_MS = 86400000;

/** 从 XML 里抠一个标签的值，CDATA 与否都认。推送里 GoodsInfo/WeChatPayInfo 是嵌套的，
 *  但我们要的标签名在全文里唯一，所以不必真的解析 XML。 */
function xmlTag(xml, name) {
    const m = new RegExp('<' + name + '>\\s*(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?\\s*</' + name + '>').exec(xml);
    return m ? m[1].trim() : '';
}

/** 大小写/下划线都可能，挨个试 */
function pick(obj, names) {
    if (!obj || typeof obj !== 'object') return undefined;
    for (const n of names) {
        if (obj[n] !== undefined && obj[n] !== null && obj[n] !== '') return obj[n];
    }
    return undefined;
}

/**
 * 把 event 归一成 { event, openid, outTradeNo, wxOrderId, productId, quantity, isHttp }。
 * 云开发模式给对象，HTTP 模式给 event.body 字符串（XML 或 JSON）。
 */
function extractMessage(event) {
    let src = event;
    let isHttp = false;

    if (event && typeof event.body === 'string' && event.body) {
        isHttp = true;
        // HTTP 访问服务在某些 content-type 下会把 body base64 掉，不解就是一坨乱码，
        // 而且解不出字段时下面每一步都「看起来正常」，只是什么都没发出去
        const body = event.isBase64Encoded
            ? Buffer.from(event.body, 'base64').toString('utf8')
            : event.body;
        if (body.trim().charAt(0) === '<') {
            return {
                isHttp: true,
                event: xmlTag(body, 'Event'),
                openid: xmlTag(body, 'OpenId') || xmlTag(body, 'OpenID') || xmlTag(body, 'FromUserName'),
                outTradeNo: xmlTag(body, 'OutTradeNo'),
                wxOrderId: xmlTag(body, 'MchOrderNo') || xmlTag(body, 'WeChatPayInfo'),
                productId: xmlTag(body, 'ProductId'),
                quantity: Number(xmlTag(body, 'Quantity') || 1) || 1
            };
        }
        try { src = JSON.parse(body); } catch (e) { src = {}; }
    }

    const payInfo = pick(src, ['WeChatPayInfo', 'wechat_pay_info', 'weChatPayInfo']) || {};
    const goods = pick(src, ['GoodsInfo', 'goods_info', 'goodsInfo']) || {};

    return {
        isHttp: isHttp,
        event: String(pick(src, ['Event', 'event']) || ''),
        openid: String(pick(src, ['OpenId', 'OpenID', 'openid', 'FromUserName']) || ''),
        outTradeNo: String(pick(src, ['OutTradeNo', 'out_trade_no', 'outTradeNo']) || ''),
        wxOrderId: String(pick(payInfo, ['MchOrderNo', 'mch_order_no', 'mchOrderNo'])
            || pick(src, ['WxOrderId', 'wx_order_id', 'MchOrderNo']) || ''),
        productId: String(pick(goods, ['ProductId', 'product_id', 'productId'])
            || pick(src, ['ProductId', 'product_id']) || ''),
        quantity: Number(pick(goods, ['Quantity', 'quantity']) || pick(src, ['Quantity', 'quantity']) || 1) || 1
    };
}

/** 成功响应。云开发模式回对象，HTTP 模式回 XML（指引 4.4.1 给的就是这一串） */
function ok(isHttp) {
    return isHttp
        ? '<xml><ErrCode>0</ErrCode><ErrMsg><![CDATA[success]]></ErrMsg></xml>'
        : { ErrCode: 0, ErrMsg: 'success' };
}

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
        // 查不到 = 新会员，base 就是现在
    }

    const patch = {
        openid: openid,
        // 退款撤销过又买回来的人，这一行把 revoked 盖掉
        status: 'active',
        plan: lifetime ? 'lifetime' : ((order && order.sku) || 'paid'),
        expireAt: lifetime ? null : new Date(endOfDayCN(base + days * DAY_MS)),
        lastOrderNo: (order && order._id) || '',
        channel: 'xpay',
        updatedAt: db.serverDate()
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

/**
 * 发一笔货。幂等：靠订单状态的原子跳变，重复调用第二次会走 already 分支。
 * @param {object} msg extractMessage 的结果
 */
async function deliver(msg) {
    const outTradeNo = msg.outTradeNo;
    if (!outTradeNo) throw new Error('推送里没有 OutTradeNo');

    // 第一道闸：按**平台单号 wx_order_id** 去重，这是指引 4.4.1 点名的口径。
    // 用「插入一条 _id 为 wx_order_id 的记录」来实现——主键冲突由数据库保证，
    // 比先查后写可靠（并发的两条推送会双双查到「没发过」）。
    if (msg.wxOrderId) {
        try {
            await db.collection(DELIVERIES).add({
                data: { _id: msg.wxOrderId, outTradeNo: outTradeNo, openid: msg.openid, at: db.serverDate() }
            });
        } catch (err) {
            const m = (err && (err.errMsg || err.message)) || '';
            if (err.errCode === -502005 || /not exist/i.test(m)) {
                await db.createCollection(DELIVERIES);
                await db.collection(DELIVERIES).add({
                    data: { _id: msg.wxOrderId, outTradeNo: outTradeNo, openid: msg.openid, at: db.serverDate() }
                });
            } else {
                // 主键已存在 = 这笔平台单已经发过货了
                console.log('[xpayNotify] 重复推送，已发过货:', msg.wxOrderId, outTradeNo);
                return { delivered: false, reason: 'already' };
            }
        }
    }

    // 第二道闸：只有把 created/paid 改成 delivered 的那一次调用才真正发货。
    // 兜底查单那条路拿不到 wx_order_id，只有这道闸兜着，所以两道都得留
    const upd = await db.collection(ORDERS).where({
        _id: outTradeNo,
        status: _.in(['created', 'paid', 'expired'])   // expired 见 xpayQueryOrder 的 expireStale：窗口外的未付单，付了照发
    }).update({
        data: {
            status: 'delivered',
            wxOrderId: msg.wxOrderId || '',
            deliveredAt: db.serverDate()
        }
    });

    if (!upd.stats || upd.stats.updated !== 1) {
        // 要么已经发过（重复推送，正常），要么订单丢了（异常，得补一条）
        const exist = await db.collection(ORDERS).where({ _id: outTradeNo }).count();
        if (exist.total > 0) return { delivered: false, reason: 'already' };

        const fallback = PRODUCTS_BY_PRODUCT_ID[msg.productId];
        if (!fallback) throw new Error('订单不存在且 productId 未登记: ' + msg.productId);
        await db.collection(ORDERS).add({
            data: {
                _id: outTradeNo, openid: msg.openid, sku: fallback.sku, productId: msg.productId,
                days: fallback.days || null, lifetime: !!fallback.lifetime,
                title: fallback.title, buyQuantity: msg.quantity,
                status: 'delivered', wxOrderId: msg.wxOrderId || '',
                createdAt: db.serverDate(), deliveredAt: db.serverDate(),
                note: '订单文档缺失，由推送补建'
            }
        });
    }

    const orderRes = await db.collection(ORDERS).doc(outTradeNo).get();
    const order = (orderRes && orderRes.data) || {};
    const fb = PRODUCTS_BY_PRODUCT_ID[order.productId || msg.productId] || {};
    const lifetime = order.lifetime === true || fb.lifetime === true;
    const days = Number(order.days) || fb.days;
    // ⚠ 不限期单本来就没有天数，别再拿「没天数」当失败条件，否则它一律发不出去
    if (!lifetime && !days) throw new Error('无法确定发货时长: ' + outTradeNo);

    const openid = order.openid || msg.openid;
    if (!openid) throw new Error('无法确定发货对象: ' + outTradeNo);

    const grant = lifetime ? { lifetime: true } : { days: days * (Number(msg.quantity) || 1) };
    const r = await grantVip(openid, grant, order);
    console.log('[xpayNotify] 发货完成', outTradeNo, openid, lifetime ? 'lifetime' : days, JSON.stringify(r));
    const fen = Number(order.goodsPrice) || Number(order.priceFen) || 0;
    const priceText = fen > 0 ? ' · ¥' + (fen / 100).toFixed(2) : '';
    const expireLine = lifetime ? '到期：不限期' : (r && r.expireAt ? '到期：' + fmtDateCN(r.expireAt) : '');
    await sendBark(
        '标记吧 Pro 新订单' + priceText,
        [order.title || fb.title || order.sku || 'Pro 会员', expireLine, '用户：' + maskOpenid(openid), '单号：' + outTradeNo, '通道：微信推送'].filter(Boolean).join('\n')
    );
    return { delivered: true, lifetime: lifetime, days: lifetime ? null : days };
}

/** 退款：把订单标掉，并把这笔货对应的时长扣回去 */
async function handleRefund(msg) {
    const outTradeNo = msg.outTradeNo;
    if (!outTradeNo) return { refunded: false, reason: 'no_order' };

    const upd = await db.collection(ORDERS).where({
        _id: outTradeNo,
        status: _.neq('refunded')
    }).update({ data: { status: 'refunded', refundedAt: db.serverDate() } });
    if (!upd.stats || upd.stats.updated !== 1) return { refunded: false, reason: 'already' };

    const orderRes = await db.collection(ORDERS).doc(outTradeNo).get();
    const order = (orderRes && orderRes.data) || {};
    const openid = order.openid || msg.openid;
    if (!openid) return { refunded: true, revoked: false };

    // 不限期单退款：没有到期日可扣，只能整条撤销。
    // ⚠ 这是一刀切 —— 这个人若还有别的没退款的时长单，会被一起撤掉。
    //   不限期单退款极少，宁可事后人工补回，也不要留一个「退了款还永久免广告」的洞。
    if (order.lifetime === true) {
        try {
            await db.collection(VIP).doc(openid).update({
                data: {
                    status: 'revoked',
                    revokedReason: 'refund:' + outTradeNo,
                    updatedAt: db.serverDate()
                }
            });
        } catch (err) {
            console.warn('[xpayNotify] 不限期单退款撤销失败:', err && err.message);
            return { refunded: true, revoked: false };
        }
        await sendBark(
            '标记吧 Pro 退款通知',
            [order.title || order.sku || '不限期会员', '用户：' + maskOpenid(openid), '单号：' + outTradeNo, '状态：已撤销不限期权益'].join('\n')
        );
        return { refunded: true, revoked: true, lifetime: true };
    }

    const days = Number(order.days) || 0;
    if (!days) return { refunded: true, revoked: false };

    // 扣回时长：扣完还没过期就继续当会员，扣成过去时间就自然失效。
    // 不直接改 status —— 用户可能同时还有别的没退款的订单在身上
    try {
        const res = await db.collection(VIP).doc(openid).get();
        const doc = (res && res.data) || {};
        const raw = doc.expireAt;
        if (raw === null || raw === undefined || raw === '') return { refunded: true, revoked: false, reason: 'lifetime' };
        let cur = raw instanceof Date ? raw.getTime() : (typeof raw === 'number' ? raw : Date.parse(raw));
        if (!cur || isNaN(cur)) return { refunded: true, revoked: false };
        await db.collection(VIP).doc(openid).update({
            data: { expireAt: new Date(cur - days * DAY_MS), updatedAt: db.serverDate() }
        });
    } catch (err) {
        console.warn('[xpayNotify] 退款回收时长失败:', err && err.message);
        return { refunded: true, revoked: false };
    }
    await sendBark(
        '标记吧 Pro 退款通知',
        [order.title || order.sku || 'Pro 会员', '用户：' + maskOpenid(openid), '单号：' + outTradeNo, '状态：已扣回 ' + days + ' 天'].join('\n')
    );
    return { refunded: true, revoked: true };
}

exports.main = async (event) => {
    const msg = extractMessage(event);
    console.log('[xpayNotify] 收到推送', JSON.stringify(msg));

    try {
        if (msg.event === 'xpay_goods_deliver_notify') {
            await deliver(msg);
        } else if (msg.event === 'xpay_refund_notify') {
            await handleRefund(msg);
        } else {
            // 其它消息（比如微信的接口配置校验、别的业务推送）一律回成功，
            // 回错会让微信认为推送地址不可用，进而把整条推送通道停掉
            console.log('[xpayNotify] 忽略非虚拟支付事件:', msg.event);
        }
    } catch (err) {
        // ⚠ 出错也要回 success。回失败微信会重推，但我们这边的失败多半是代码/数据问题，
        //   重推解决不了，反而可能把通道打挂。失败留日志，靠 xpayQueryOrder 的定时兜底补发。
        console.error('[xpayNotify] 处理失败（已记录，等兜底查单补发）:', msg.outTradeNo, err && err.message);
    }

    return ok(msg.isHttp);
};
