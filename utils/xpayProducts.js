// utils/xpayProducts.js
// 虚拟支付商品表 —— **文案在这里，价格以服务端为准**。
//
// ── 为什么价格不能只写在这一份 ──
// 下单时 goodsPrice 要塞进 signData 一起发给微信，而整串 signData 要用 AppKey 算 paySig。
// 价格是**被签名的请求参数**，所以服务端非知道它不可（指引 4.3 / 4.5），
// 而且它必须与 MP 后台那条道具的价格**逐分相等**，否则微信直接拒单。
// 于是权威只能是 cloudfunctions/xpayCreateOrder 里的 PRODUCTS，这里是拿来渲染首屏的兜底副本。
//
// 页面的做法：先用本地这份画首屏（云函数是异步的，等它页面就空着），
// 拿到 xpayCreateOrder 的 { action: 'list' } 之后用 mergeForView 校正价格。
// 所以**本地这份价格过时不会导致实付不符**（实付永远按服务端签名的那个数），
// 最坏只是首屏闪一下旧价 —— 但既然会闪，改价时还是顺手把这里也改了。
//
// ⚠ title / subtitle / best 是纯展示，故意留在前端：云函数不该管文案。
//   服务端只回「合同事实」——价格、时长、是否不限期、道具配没配。

/**
 * @typedef {Object} Sku
 * @property {string} sku        业务 id，下单时传给云函数的就是它
 * @property {string} title
 * @property {string} subtitle
 * @property {number} priceFen   单价（分）；权威在服务端，这里是首屏兜底
 * @property {number} [originalPriceFen] 划线价（分）；早鸟结束后要恢复的价，纯展示
 * @property {string} [tagText]  左上角角标文字；不填而 best=true 时显示「更划算」
 * @property {number} [days]     时长（天）；不限期套餐没有这个字段
 * @property {boolean} [lifetime] 不限期套餐（不设到期日）
 * @property {boolean} [best]    标一个「更划算」
 */

/**
 * ⚠ **刻意没有月卡**：9 元客单最低、纠纷率最高，还会分流不限期那档。
 *   天卡（1 元）是 2026-09-20 加的，同样的顾虑同样成立 —— 看 vip 埋点里 sku 分布再定去留。
 * ⚠ best 挂在不限期那档 —— 它才是要卖的，年卡是用来做锚的。挂错等于替锚拉票。
 * ⚠ 措辞用「不限期」不用「终身」：终身指人的一生，是兑现不了的承诺；
 *   不限期的边界是「本小程序提供服务期间」，购买须知里写死了。这是承诺范围的实质收窄，
 *   不是改个说法，别又改回去。
 */
/** @type {Sku[]} */
const SKUS = [
    { sku: 'vip_day', title: '天卡', subtitle: '1 天会员，先试试', priceFen: 100, days: 1 },
    { sku: 'vip_year', title: '年卡', subtitle: '365 天会员', priceFen: 4990, days: 365 },
    // 划线价（originalPriceFen）+ 角标（tagText）暂不启用，原因见 xpayCreateOrder 的 PRODUCTS。
    // 要开的话两边一起填，服务端那份才是生效的那份
    { sku: 'vip_forever', title: '不限期', subtitle: '一次买断，不设到期日', priceFen: 6880, lifetime: true, best: true }
];

/** 分 → 「¥9.00」 */
function yuan(fen) {
    return '¥' + (Number(fen || 0) / 100).toFixed(2);
}

/** 补上展示派生字段（价格文案、划线价、折月价、角标） */
function decorate(s) {
    const priceFen = Number(s.priceFen) || 0;
    const days = Number(s.days) || 0;
    // 划线价只在**确实高于**现价时才画，等于或低于就是没在打折，画了是误导
    const origFen = Number(s.originalPriceFen) || 0;
    const showOrig = origFen > priceFen;
    return Object.assign({}, s, {
        priceFen: priceFen,
        priceText: yuan(priceFen),
        originalPriceText: showOrig ? yuan(origFen) : '',
        tagText: s.tagText || (s.best ? '更划算' : ''),
        // 年卡折算到月，给用户一个可比的口径。不限期没有 days，也没有可比的月单价，
        // 硬折算只会得出一个假的「约 X 元/月」
        perMonthText: (!s.lifetime && days >= 300) ? yuan(Math.round(priceFen / 12)) + '/月' : ''
    });
}

/** 首屏用：纯本地副本 */
function listForView() {
    return SKUS.map(decorate);
}

/**
 * 用云函数返回的权威数据校正本地文案，得到最终展示列表。
 *
 * @param {Array<{sku,priceFen,days,lifetime,configured,title}>} serverProducts
 *        xpayCreateOrder 的 { action: 'list' } 返回值
 * @returns {Array} 可直接 setData 的列表；服务端没给有效数据时退回本地副本
 *
 * ⚠ 以**服务端的档位集合**为准而不是本地的：服务端加了一档、本地还没发版时，
 *   新档位照样能卖（文案退化成服务端的 title）；服务端下掉一档，本地也立刻不再展示。
 * ⚠ configured === false 的档位直接滤掉 —— 道具 ID 还没填，展示了用户点下去
 *   只会拿到「商品尚未配置」，白折损一次购买意愿。
 */
function mergeForView(serverProducts) {
    if (!Array.isArray(serverProducts) || !serverProducts.length) return listForView();

    const local = {};
    SKUS.forEach(s => { local[s.sku] = s; });

    const list = serverProducts
        .filter(p => p && p.sku && p.configured !== false)
        .map(p => {
            const l = local[p.sku] || {};
            const lifetime = (p.lifetime !== undefined) ? !!p.lifetime : !!l.lifetime;
            const days = Number(p.days) || Number(l.days) || 0;
            return decorate({
                sku: p.sku,
                title: l.title || p.title || '',
                subtitle: l.subtitle || (lifetime ? '不设到期日' : (days ? days + ' 天会员' : '')),
                priceFen: Number(p.priceFen) || Number(l.priceFen) || 0,
                // 划线价与角标以服务端为准：早鸟结束时只改云函数、不发版就能撤掉。
                // 服务端明确回 null 就当撤销 —— 不能 || 回本地那份，否则永远撤不掉
                originalPriceFen: (p.originalPriceFen !== undefined) ? p.originalPriceFen : l.originalPriceFen,
                tagText: (p.tagText !== undefined) ? p.tagText : l.tagText,
                days: days || undefined,
                lifetime: lifetime,
                best: !!l.best
            });
        });

    // 服务端把档位全滤没了（比如两个道具 ID 都还没填）：如实返回空，
    // 让页面去显示「暂未开放」，而不是退回本地副本给用户一个点不动的按钮
    return list;
}

module.exports = { SKUS, yuan, listForView, mergeForView };
