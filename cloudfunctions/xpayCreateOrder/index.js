// 云函数：xpayCreateOrder —— 虚拟支付下单（个人主体·道具直购）
//
// 接入指引：https://developers.weixin.qq.com/miniprogram/dev/platform-capabilities/business-capabilities/virtual-payment/person
// 对应指引里的「4.4.3 服务端接口清单 · POST /pay/order」：生成 outTradeNo + signData + paySig，
// 连同用户态签名 signature 一起返回给前端，前端原样丢给 wx.requestVirtualPayment。
//
// ⚠ 三条铁律，改代码前先读：
// 1) **signData 是一个字符串，不是对象。** 签名签的是这个字符串，前端传给微信的也必须是
//    同一个字符串，中间任何一次 JSON.parse→stringify 都可能改动空格或键序，签名当场作废。
//    所以这里生成一次、签一次、原样返回，前端只做透传。
// 2) **价格和道具 ID 以服务端 PRODUCTS 表为准**，前端只传 sku。让前端传价格 = 让用户自己定价。
//    表里的 productId / goodsPrice 必须和 MP 后台「虚拟支付 → 道具管理」里那条一模一样。
// 3) **成功回调不是发货依据。** 发货只认发货推送（xpayNotify）和兜底查单（xpayQueryOrder），
//    这里只把订单登记成 created。用户付完钱直接杀进程是常态。
//
// 环境变量（云开发控制台 → 云函数 → 配置 → 环境变量）：
//   WX_APP_SECRET   小程序 AppSecret（换 sessionKey 用，MP 后台 → 开发管理 → 开发设置）
//   XPAY_OFFER_ID   OfferID（虚拟支付 → 基本配置）
//   XPAY_APP_KEY    现网 AppKey（虚拟支付 → 基本配置）
//   WX_APP_ID       可选，不配就用下面的常量
// ⚠ AppSecret 和 AppKey 绝不能进代码库、绝不下发前端。AppID 不是密钥
//   （project.config.json 里本来就有），所以给个常量兜底，少一项要配的东西。
const cloud = require('wx-server-sdk');
const crypto = require('crypto');
const axios = require('axios');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const ORDERS = 'xpay_orders';

// 小程序 AppID。不是密钥，环境变量没配就用它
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
// 道具直购模式，指引 4.3 写死
const MODE = 'short_series_goods';
const CURRENCY = 'CNY';

/**
 * 商品表 —— **服务端唯一权威**。
 * ⚠ 这张表在 xpayCreateOrder / xpayNotify / xpayQueryOrder 三个云函数里各有一份
 *   （云函数各自独立部署，没法共享模块）：**改一处，改三处**。前端 utils/xpayProducts.js
 *   只是展示副本，改价必须以这里为准。
 * ⚠ productId 要填 MP 后台「虚拟支付 → 道具管理」里创建并**已发布**的道具 ID；
 *   goodsPrice 单位是**分**，必须和后台那条道具的价格一致，否则微信会拒单。
 * ⚠ 不限期套餐用 lifetime:true 标记、**不写 days**：发货时写 expireAt = null，
 *   getVipStatus 就是拿「expireAt 为空」当永久的。别给它编一个 days（比如 36500），
 *   那样到期日会真的落在 2126 年，前端还会显示一个荒唐的到期时间。
 * ⚠ **没有月卡**：9 元月卡客单最低、纠纷率最高，而且会分流不限期那档，
 *   工具类小程序的月卡续费率也撑不起来。天卡是 2026-09-20 加的，同样的顾虑同样成立。
 */
const PRODUCTS = {
    // 天卡 1 元：真实售卖（2026-09-20 用户拍板）。顺带也是验链路的最小真单。
    // ⚠ 它会分流年卡/不限期 —— 上线后看 vip 埋点里 sku 的分布再决定留不留。
    vip_day: { productId: 'vip_day', goodsPrice: 100, days: 1, title: '去广告会员 · 天卡' },
    vip_year: { productId: 'vip_year', goodsPrice: 4990, days: 365, title: '去广告会员 · 年卡' },
    vip_forever: {
        productId: 'vip_forever', goodsPrice: 6880, lifetime: true, title: '去广告会员 · 不限期'
        // ── 划线价 / 角标（暂不启用）──
        // 加上 originalPriceFen: 9800 + tagText: '早鸟价' 就会在购买页画出「~~¥98.00~~」。
        // 这两个字段是**纯展示**、不参与签名，放在服务端是为了改完重新部署就生效、不用发版。
        //
        // ⚠ 现在刻意留空：促销的终止条件还没定。《禁止价格欺诈行为的规定》认的「原价」是
        //   促销前七日内的最低成交价，而这个商品从没按 98 卖过 —— 所以 98 只能作为
        //   「促销结束后要恢复的价」出现，且**必须真的恢复**。没有终止条件的优惠 =
        //   98 永远不会兑现 = 那条划线价是虚构的。
        //   定了限时/限量之后再把这两个字段填回来，同时把结束后涨价这件事排进日程。
    }
};

/**
 * 给购买页用的套餐列表。**只回「合同事实」**：价格、时长、是否不限期、道具配没配。
 * 文案（月卡/年卡这种短标题、副标题、「更划算」标记）留在前端 utils/xpayProducts.js，
 * 云函数不该管展示。
 *
 * 为什么价格要从这里下发：goodsPrice 参与 paySig 签名、必须与后台道具逐分相等，
 * 权威只能在服务端这一份；前端那份写错了不会拒单，只会让用户看到的价和实付不一致 ——
 * 静默且伤人，所以干脆不让它当真。
 *
 * ⚠ productId 不下发：客户端用不到，也没必要让它知道后台道具的编号。
 */
function listForClient() {
    return Object.keys(PRODUCTS).map(function (sku) {
        const p = PRODUCTS[sku];
        return {
            sku: sku,
            title: p.title,
            priceFen: p.goodsPrice,
            // 划线价：没有就回 null，前端据此决定画不画那道删除线
            originalPriceFen: p.originalPriceFen || null,
            tagText: p.tagText || '',
            days: p.days || null,
            lifetime: !!p.lifetime,
            // 道具 ID 还没填的档位标出来，前端直接不展示 —— 展示了用户点下去
            // 也只会拿到「商品尚未配置」，白折损一次购买意愿
            configured: !!(p.productId && p.productId.indexOf('TODO_') !== 0)
        };
    });
}

/**
 * 业务单号。指引要求：唯一、8~32 字符、不能以下划线开头。
 * 用 36 进制时间戳打头保证单调、后缀随机防同毫秒撞车，长度约 16 位。
 */
function makeOutTradeNo() {
    const ts = Date.now().toString(36).toUpperCase();
    let rnd = '';
    const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    for (let i = 0; i < 6; i++) rnd += CHARS[Math.floor(Math.random() * CHARS.length)];
    return 'T' + ts + rnd;
}

/**
 * 支付签名 paySig：HMAC-SHA256(appKey, uri + '&' + post_body)。
 * C 端下单的 uri 是**固定字符串** `requestVirtualPayment`（不是路径、不带斜杠），
 * 只有服务端 /xpay/* 接口才用真实路径。指引 4.5。
 */
function calcPaySig(uri, postBody, appKey) {
    return crypto.createHmac('sha256', appKey).update(uri + '&' + postBody, 'utf8').digest('hex');
}

/** 用户态签名 signature：HMAC-SHA256(sessionKey, post_body)。指引 4.5。 */
function calcSignature(postBody, sessionKey) {
    return crypto.createHmac('sha256', sessionKey).update(postBody, 'utf8').digest('hex');
}

/**
 * 拿 sessionKey。云函数能免鉴权拿到 OPENID，但**拿不到 sessionKey**，
 * 只能用前端 wx.login() 的 code 换（auth.code2Session，要 AppSecret）。
 * code 一次性、5 分钟过期，所以前端是「每次下单前现登录」，这里不做缓存。
 */
async function code2Session(code) {
    const appid = process.env.WX_APP_ID || APP_ID;
    const secret = process.env.WX_APP_SECRET;
    if (!secret) throw new Error('缺少环境变量 WX_APP_SECRET');

    const res = await axios.get('https://api.weixin.qq.com/sns/jscode2session', {
        params: { appid, secret, js_code: code, grant_type: 'authorization_code' },
        timeout: 10000
    });
    const d = res.data || {};
    if (!d.session_key || !d.openid) {
        throw new Error('code2Session 失败: ' + (d.errmsg || JSON.stringify(d)));
    }
    return { sessionKey: d.session_key, openid: d.openid };
}

exports.main = async (event) => {
    // 只读套餐列表：不落单、不需要 code、也不需要身份 —— 放在身份校验之前，
    // 免得 openid 取不到时购买页连价格都显示不出来
    if (event && event.action === 'list') {
        return { success: true, products: listForClient() };
    }

    const { OPENID } = cloud.getWXContext();
    if (!OPENID) return { success: false, error: '获取用户身份失败' };

    const sku = String((event && event.sku) || '').trim();
    const product = PRODUCTS[sku];
    if (!product) return { success: false, error: '商品不存在' };
    if (!product.productId || product.productId.indexOf('TODO_') === 0) {
        return { success: false, error: '商品尚未配置（productId 未填）' };
    }

    // 已是不限期会员就别让他付钱了：发货侧对「不限期 + 买时长」是直接跳过的
    // （续期只会把永久改成有限期），钱照收货不发，那是最难收拾的一种事故。
    // 查表失败不拦截 —— 宁可极小概率多卖一单（可人工退），也不要因为一次网络抖动挡住所有购买。
    try {
        const vipRes = await db.collection('vip_users').doc(OPENID).get();
        const vip = vipRes && vipRes.data;
        const active = vip && (vip.status === undefined || vip.status === null || vip.status === 'active');
        const raw = vip && vip.expireAt;
        if (active && (raw === null || raw === undefined || raw === '')) {
            return { success: false, error: '你已开通不限期会员，无需再次购买' };
        }
    } catch (e) { /* 没记录 / 查不到：正常往下走 */ }

    // 数量固定 1：会员是按时长叠加的，买 3 份月卡不如直接买年卡，
    // 放开数量只会让「买了 3 份该给几天」这种问题渗进发货逻辑
    const buyQuantity = 1;

    const offerId = process.env.XPAY_OFFER_ID;
    let appKey;
    try { appKey = resolveAppKey(); } catch (err) { return { success: false, error: err.message }; }
    if (!offerId || !appKey) return { success: false, error: '服务端未配置 XPAY_OFFER_ID / XPAY_APP_KEY' };

    const code = String((event && event.code) || '').trim();
    if (!code) return { success: false, error: '缺少登录 code' };

    let sessionKey;
    try {
        const s = await code2Session(code);
        // code 换出来的 openid 必须和调用方一致，否则就是拿别人的 code 来下单
        if (s.openid !== OPENID) return { success: false, error: '登录态与调用方不一致' };
        sessionKey = s.sessionKey;
    } catch (err) {
        console.error('[xpayCreateOrder] code2Session 失败:', err && err.message);
        return { success: false, error: '登录态获取失败，请重试' };
    }

    const outTradeNo = makeOutTradeNo();

    // ⚠ 键序即签名内容的一部分：这里的字面量顺序就是最终字符串的顺序，别调整、别改成动态拼装
    const signData = JSON.stringify({
        offerId: offerId,
        buyQuantity: buyQuantity,
        env: ENV,
        currencyType: CURRENCY,
        productId: product.productId,
        goodsPrice: product.goodsPrice,
        outTradeNo: outTradeNo,
        attach: sku
    });

    const paySig = calcPaySig('requestVirtualPayment', signData, appKey);
    const signature = calcSignature(signData, sessionKey);

    // 先落单再返回：发货推送到达时要能按 outTradeNo 查到「这单卖的是什么、该给几天」。
    // 万一这里写失败就别让用户付款了——付了钱查不到订单比下单失败难收拾得多。
    try {
        await db.collection(ORDERS).add({
            data: {
                _id: outTradeNo,
                openid: OPENID,
                sku: sku,
                productId: product.productId,
                goodsPrice: product.goodsPrice,
                buyQuantity: buyQuantity,
                // 不限期单没有 days，落 null 而不是 undefined（云数据库不收 undefined）
                days: product.days || null,
                lifetime: !!product.lifetime,
                title: product.title,
                status: 'created',
                createdAt: db.serverDate()
            }
        });
    } catch (err) {
        if (err.errCode === -502005 || /not exist/i.test(err.errMsg || err.message || '')) {
            try {
                await db.createCollection(ORDERS);
                await db.collection(ORDERS).add({
                    data: {
                        _id: outTradeNo, openid: OPENID, sku: sku, productId: product.productId,
                        goodsPrice: product.goodsPrice, buyQuantity: buyQuantity,
                        days: product.days || null, lifetime: !!product.lifetime,
                        title: product.title, status: 'created', createdAt: db.serverDate()
                    }
                });
            } catch (retryErr) {
                console.error('[xpayCreateOrder] 建集合重试失败:', retryErr);
                return { success: false, error: '下单失败，请重试' };
            }
        } else {
            console.error('[xpayCreateOrder] 落单失败:', err);
            return { success: false, error: '下单失败，请重试' };
        }
    }

    return {
        success: true,
        outTradeNo: outTradeNo,
        // 前端把 payData 整个展开丢给 wx.requestVirtualPayment，一个字都别改
        payData: {
            signData: signData,
            mode: MODE,
            paySig: paySig,
            signature: signature
        }
    };
};
