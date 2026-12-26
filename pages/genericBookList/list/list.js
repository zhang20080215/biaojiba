const markTimeline = require('../../../utils/markTimeline');
import DataLoader from '../../../utils/dataLoader';
import imageCacheManager from '../../../utils/imageCacheManager';
var adConfig = require('../../../utils/adConfig');
var { trackMark, trackShare } = require('../../../utils/track.js');
var adManager = require('../../../utils/adManager');
var userStore = require('../../../utils/userStore.js');
var { THEME_CONFIG, getThemeConfig } = require('../../../utils/genericBookThemeConfig.js');
var themeRegistryLoader = require('../../../utils/themeRegistryLoader.js');
var vipEntryGate = require('../../../utils/vipEntryGate.js');

// 通用读书榜单页：走 enrichThemeBooks/generic_theme_books 流水线的新读书主题共用这一套页面，
// 通过 ?theme=xxx 区分（结构镜像 pages/genericList/list/list.js 电影版；标记语义/BookMarks 写入
// 部分镜像 pages/doubanBooks/list/list.js —— 'read'/'wish'/'unread'，取消标记要删记录）。
// 自建书单（theme=customBook）另带 listId，见 pages/customList；查询参数统一由 DataLoader.queryOptions 生成。

function extractAnnualFacets(item, editionField) {
    const editionStr = item && item[editionField] != null ? String(item[editionField]).trim() : '';
    const mYear = /^(\d{4})\b/.exec(editionStr);
    const year = (item && item.annualYear != null && String(item.annualYear).trim())
        || (mYear ? mYear[1] : '')
        || (item && item.year != null ? String(item.year).trim() : '');
    const category = mYear ? editionStr.slice(mYear[0].length).trim() : '';
    return { year, category, editionStr };
}

function buildYearRailFacets(items, activeCategory) {
    const catSeen = [];
    for (let i = 0; i < items.length; i++) {
        const cat = items[i]._annualCategory;
        if (cat && !catSeen.includes(cat)) catSeen.push(cat);
    }
    const categoryTabs = catSeen.length >= 2
        ? [{ value: '', label: '全部' }].concat(catSeen.map(c => ({ value: c, label: c })))
        : [];
    const scoped = activeCategory ? items.filter(it => it._annualCategory === activeCategory) : items;
    const yearCounts = Object.create(null);
    for (let i = 0; i < scoped.length; i++) {
        const y = scoped[i]._annualYear;
        if (y) yearCounts[y] = (yearCounts[y] || 0) + 1;
    }
    const years = Object.keys(yearCounts).sort((a, b) => Number(b) - Number(a));
    const yearTabs = [{ value: '', label: '全部', count: scoped.length }]
        .concat(years.map(y => ({ value: y, label: y, count: yearCounts[y] })));
    return { categoryTabs, yearTabs };
}

Page({
    data: {
        userInfo: null,
        openid: '',
        pendingOpenid: '',
        allBooks: [],
        books: [],
        markStatusMap: {},
        markDateMap: {},
        markRecordIdMap: {},
        readIds: [],
        wishIds: [],
        readCount: 0,
        wishCount: 0,
        unreadCount: 0,
        allCount: 0,
        readProgressPercent: 0,
        readProgressText: '0%',
        readProgressWidth: '0%',
        activeTab: 0,
        currentFilter: 'all',
        hasYearRail: false,
        yearTabs: [],
        activeYear: '',
        categoryTabs: [],
        activeCategory: '',
        listScrollTop: 0,
        yearPageLimit: 60,
        isBatchEditing: false,
        selectedBookIds: [],
        loading: false,
        showAuthModal: false,
        customToast: '',
        customToastVisible: false,
        markSheetVisible: false,
        markSheetId: '',
        markSheetStatus: '',
        showSharePicker: false,
        tempAvatar: '',
        tempNickname: '',
        theme: '',
        cfg: {},
        listId: '',        // 自建书单 id（cfg.custom 时才有）
        isOwner: false,    // 自建书单是否本人的（决定是否露出「编辑书单」）
        listMissing: false,
        statusBarHeight: 20,
        headerPadTop: 0,
        menuBtnHeight: 32,
        stickyTop: 0,
        // 广告复用电影线 movielist_infeed 槽位
        infeedSlots: {},
        adUnitIds: {
            movielist_infeed: adConfig.getAdUnitId('movielist_infeed') || '',
        },
    },

    onLoad(options) {
        if (!wx.cloud) {
            wx.showToast({ title: '请升级基础库', icon: 'none' });
            return;
        }
        const theme = (options && options.theme) || '';
        // 分享链接冷启动：本地没有这个云端主题时，先拉注册表再按它的标题和配色启动
        if (themeRegistryLoader.needsFetch(theme, THEME_CONFIG)) {
            this.setData({ theme, cfg: { ...getThemeConfig(theme), title: '', slogan: '' } });
            themeRegistryLoader.refresh().then(() => this.bootTheme(options, theme));
            return;
        }
        this.bootTheme(options, theme);
    },

    bootTheme(options, theme) {
        const cfg = getThemeConfig(theme);
        this._defaultSlogan = cfg.slogan;  // 自建清单清空说明语时退回主题 slogan
        const listId = (cfg.custom && options && options.listId) || '';
        // 自建书单只有本人可见（customList.get 拒绝非本人），右上角转发 / 朋友圈一并关掉
        if (cfg.custom && wx.hideShareMenu) wx.hideShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
        if (cfg.custom && options && options.title) cfg.title = decodeURIComponent(options.title);
        this.setData({
            statusBarHeight: 0,
            headerPadTop: 0,
            menuBtnHeight: 0,
            stickyTop: 0,
            theme,
            cfg,
            listId
        });
        wx.setNavigationBarTitle({ title: cfg.title });
        this.checkLoginStatus();
        // 通用主题 listVersion 恒为 null，缓存不会自动失效，进页面强制拉最新；
        // 老主题（豆瓣读书/微信读书，cfg.useCache）数据几乎不变，沿用 24h 本地缓存
        this.loadAllBooks(!cfg.useCache);
        this.initAds();
        this.setNavBarColor();
    },

    async onPullDownRefresh() {
        await this.loadAllBooks(true);
        wx.stopPullDownRefresh();
    },

    onShow() {
        this._timelineGroup = null;
        this.checkLoginStatus();
        this.setNavBarColor();
        // 从编辑页回来：清单内容变了就重拉
        if (DataLoader.consumeCustomListDirty(this.data.listId)) this.loadAllBooks(true);
    },

    onEditList() {
        wx.navigateTo({ url: `/pages/customList/edit/edit?listId=${this.data.listId}` });
    },

    onAddToList() {
        wx.navigateTo({ url: `/pages/customList/add/add?listId=${this.data.listId}&type=book` });
    },

    // 自建书单：云函数回的清单元信息覆盖兜底标题，用户写了说明语就替掉主题 slogan
    applyListMeta(meta) {
        if (!meta) return;
        const cfg = { ...this.data.cfg, title: meta.title || this.data.cfg.title, slogan: meta.description || this._defaultSlogan || this.data.cfg.slogan };
        const isPublic = !!meta.isPublic;
        this.setData({ cfg, isOwner: !!meta.isOwner, isPublic, listMissing: false });
        if (cfg.custom && isPublic && wx.showShareMenu) {
            wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
        }
        wx.setNavigationBarTitle({ title: cfg.title });
    },

    // 书的标记按 source 区分来源：自建书单里从豆瓣读书/微信读书等榜单加进来的书，
    // 沿用条目自带的 markSource，否则那些老页面（按 source 过滤读标记）看不到这次标记
    markSourceFor(bookId) {
        const book = this.data.allBooks.find(b => b._id === String(bookId));
        return (book && book.markSource) || (this.data.cfg && this.data.cfg.source) || 'generic';
    },

    setNavBarColor() {
        const bg = (this.data.cfg && this.data.cfg.brandPrimary) || '#3B4252';
        wx.setNavigationBarColor({ frontColor: '#ffffff', backgroundColor: bg, animation: { duration: 0 } });
    },

    onUnload() {
        if (this._toastTimer) clearTimeout(this._toastTimer);
    },

    onBackHome() {
        wx.switchTab({ url: '/pages/category/category' });
    },

    getStoredUserInfo() {
        const userInfo = userStore.getUserInfo();
        if (!userInfo) return null;
        const openid = userInfo._openid || userInfo.openid || '';
        return openid ? { ...userInfo, _openid: openid, openid } : userInfo;
    },

    getActiveOpenid() {
        const currentUserInfo = this.data.userInfo || {};
        return currentUserInfo._openid || currentUserInfo.openid || this.data.openid || ((this.getStoredUserInfo() || {})._openid) || '';
    },

    hasLogin() {
        return !!this.getActiveOpenid();
    },

    buildReadProgress(readCount = 0, allCount = 0) {
        const safeReadCount = Math.max(0, Number(readCount) || 0);
        const safeAllCount = Math.max(0, Number(allCount) || 0);
        const readProgressPercent = safeAllCount > 0
            ? Math.min(100, Math.round((safeReadCount / safeAllCount) * 100))
            : 0;

        return {
            readProgressPercent,
            readProgressText: `${readProgressPercent}%`,
            readProgressWidth: `${readProgressPercent}%`
        };
    },

    refreshBooksAfterMarkChange() {
        if (this.data.activeTab === 0) return;
        this.updateFilteredBooks();
    },

    checkLoginStatus() {
        const userInfo = this.getStoredUserInfo();
        if (userInfo) {
            this.setData({ userInfo, openid: userInfo._openid || '', pendingOpenid: '' });
        } else {
            this.setData({ userInfo: null, openid: '' });
        }
    },

    onShareTap() {
        if (!vipEntryGate.ensureProListAccess(this, '生成专属书单海报')) return;
        if (!this.hasLogin()) {
            wx.showToast({ title: '请先完成登录', icon: 'none' });
            this.onGetUserProfile();
            return;
        }
        this.setData({ showSharePicker: true });
    },

    onCloseSharePicker() {
        this.setData({ showSharePicker: false });
    },

    onSharePickerTouchMove() {},

    onShareTypeSelect(e) {
        const type = e.currentTarget.dataset.type;
        if (this._navigatingToShare) return;
        this._navigatingToShare = true;

        this.setData({ showSharePicker: false }, () => {
            wx.nextTick(() => {
                adManager.showInterstitial('share_interstitial').then(() => {
                    const listQuery = this.data.listId ? `&listId=${this.data.listId}&title=${encodeURIComponent(this.data.cfg.title)}` : '';
                    wx.navigateTo({
                        url: `/pages/genericBookList/share/share?type=${type}&theme=${this.data.theme}${listQuery}`,
                        complete: () => {
                            this._navigatingToShare = false;
                        }
                    });
                });
            });
        });
    },

    onHeaderLoginClick() {
        if (!this.data.userInfo) {
            this.onGetUserProfile();
        }
    },

    onGetUserProfile() {
        if (this.data.loading) return;
        this.setData({ loading: true });
        wx.showLoading({ title: '准备登录...' });
        wx.cloud.callFunction({
            name: 'getOpenid',
            success: ret => {
                const _openid = ret.result.openid;
                if (!_openid) {
                    wx.hideLoading();
                    this.setData({ loading: false });
                    wx.showToast({ title: '获取openid失败', icon: 'none' });
                    return;
                }
                wx.hideLoading();
                this.setData({
                    loading: false, pendingOpenid: _openid,
                    showAuthModal: true, tempAvatar: '', tempNickname: ''
                });
            },
            fail: err => {
                console.error('获取openid失败:', err);
                wx.hideLoading();
                this.setData({ loading: false });
                wx.showToast({ title: '网络错误，请重试', icon: 'none' });
            }
        });
    },

    onCancelAuth() { this.setData({ showAuthModal: false, pendingOpenid: '' }); },
    onChooseAvatar(e) { this.setData({ tempAvatar: e.detail.avatarUrl }); },
    onNicknameInput(e) { this.setData({ tempNickname: e.detail.value }); },

    async onConfirmAuth() {
        const { tempAvatar, tempNickname } = this.data;
        const openid = this.data.pendingOpenid || this.data.openid;
        if (!openid) {
            wx.showToast({ title: '请先完成登录', icon: 'none' }); return;
        }
        if (!tempAvatar || tempAvatar === '/images/default-avatar.svg') {
            wx.showToast({ title: '请选择头像', icon: 'none' }); return;
        }
        if (!tempNickname || !tempNickname.trim()) {
            wx.showToast({ title: '请输入昵称', icon: 'none' }); return;
        }

        wx.showLoading({ title: '保存中...', mask: true });
        try {
            let finalAvatarUrl = tempAvatar;
            if (tempAvatar.startsWith('wxfile://') || tempAvatar.startsWith('http://tmp/')) {
                const ext = tempAvatar.split('.').pop() || 'png';
                const cloudPath = `avatars/${openid}_${Date.now()}.${ext}`;
                const uploadRes = await wx.cloud.uploadFile({ cloudPath, filePath: tempAvatar });
                finalAvatarUrl = uploadRes.fileID;
            }

            const userInfo = { _openid: openid, nickName: tempNickname, avatarUrl: finalAvatarUrl };
            const db = wx.cloud.database();
            const userRes = await db.collection('users').where({ openid }).get();
            if (userRes.data.length === 0) {
                await db.collection('users').add({
                    data: { openid, nickname: userInfo.nickName, avatarUrl: userInfo.avatarUrl, created_at: new Date(), updated_at: new Date() }
                });
            } else {
                await db.collection('users').doc(userRes.data[0]._id).update({
                    data: { nickname: userInfo.nickName, avatarUrl: userInfo.avatarUrl, updated_at: new Date() }
                });
            }

            userStore.setUserInfo(userInfo);
            this.setData({ userInfo, openid, pendingOpenid: '', showAuthModal: false });
            wx.hideLoading();
            wx.showToast({ title: '登录成功', icon: 'success' });
            this.loadUserMarks();
        } catch (err) {
            console.error('保存用户信息失败:', err);
            wx.hideLoading();
            wx.showToast({ title: '保存失败，请重试', icon: 'none' });
        }
    },

    // ─── 核心：使用聚合云函数 + 本地缓存加载数据 ───
    async loadAllBooks(forceRefresh = false) {
        wx.showNavigationBarLoading();
        try {
            const openid = this.getActiveOpenid() || null;
            const { movies: rawBooks, marks, meta } = await DataLoader.loadMoviesData(this.data.theme, openid, forceRefresh, DataLoader.queryOptions(this.data.cfg, this.data.listId));
            this.applyListMeta(meta);

            const cfg = this.data.cfg;
            const editionField = cfg.editionField || 'edition';
            const hasYearRail = !!(cfg.yearRail || this.data.theme === 'doubanAnnualBooks');
            const allBooks = rawBooks.map(b => {
                const metaParts = [];
                const facets = extractAnnualFacets(b, editionField);
                const editionValue = b[editionField];
                if (hasYearRail) {
                    const isGenericBookCat = !facets.category || facets.category === '年度图书';
                    const fullLabel = isGenericBookCat
                        ? (facets.year ? `${facets.year}年` : facets.editionStr)
                        : (facets.year ? `${facets.year} ${facets.category}` : facets.category);
                    if (fullLabel) {
                        metaParts.push({ type: 'edition', text: fullLabel, shortText: isGenericBookCat ? '' : facets.category });
                    }
                } else if (cfg.showEdition && editionValue != null && String(editionValue).trim() !== '') {
                    const editionStr = String(editionValue).trim();
                    const editionLabel = /^\d+$/.test(editionStr) ? `第${editionStr}届` : editionStr;
                    const hasYearAlready = b.year && editionLabel.includes(String(b.year));
                    metaParts.push({ type: 'edition', text: (b.year && !hasYearAlready) ? `${editionLabel} · ${b.year}年` : editionLabel });
                } else if (cfg.showYear && b.year != null && b.year !== '') {
                    // 按年份评选、无“届”概念的奖项（如纽伯瑞金奖）：只显示年份
                    metaParts.push({ type: 'edition', text: `${b.year}年` });
                }
                if (b.author) {
                    metaParts.push({ type: 'author', text: b.author });
                }
                return {
                    ...b,
                    _id: String(b._id),
                    _annualYear: facets.year,
                    _annualCategory: facets.category,
                    metaParts,
                    thumbCover: imageCacheManager.getThumbnailUrl(b.cover || b.coverUrl || b.originalCover, 'list')
                };
            });
            this.data.allBooks = allBooks;
            this.data.allCount = allBooks.length;
            const { categoryTabs, yearTabs } = hasYearRail
                ? buildYearRailFacets(allBooks, this.data.activeCategory)
                : { categoryTabs: [], yearTabs: [] };
            this.data.hasYearRail = hasYearRail;

            const { markStatusMap, markDateMap, markRecordIdMap, readIds, wishIds, stats } = DataLoader.processBookMarks(marks, allBooks);

            this.setData({
                markStatusMap, markDateMap, markRecordIdMap, readIds, wishIds,
                readCount: stats.read, wishCount: stats.wish,
                unreadCount: stats.unread, allCount: allBooks.length,
                hasYearRail, categoryTabs, yearTabs, yearPageLimit: 60,
                ...this.buildReadProgress(stats.read, allBooks.length),
            }, () => {
                this.updateFilteredBooks();
                wx.hideNavigationBarLoading();
            });
        } catch (err) {
            console.error('加载图书/标记数据失败:', err);
            this.setData({
                allBooks: [],
                books: [],
                markStatusMap: {},
                markDateMap: {},
                markRecordIdMap: {},
                readCount: 0,
                wishCount: 0,
                unreadCount: 0,
                allCount: 0,
                ...this.buildReadProgress(0, 0),
                listMissing: !!this.data.listId
            });
            wx.showToast({ title: this.data.listId ? '书单不存在或仅本人可见' : '暂无数据或加载失败', icon: 'none' });
            wx.hideNavigationBarLoading();
        }
    },

    // ─── 仅刷新标记（登录后调用，不重复拉取图书列表）───
    async loadUserMarks() {
        const openid = this.getActiveOpenid();
        if (!openid) return;
        wx.showNavigationBarLoading();
        try {
            const { marks } = await DataLoader.loadMoviesData(this.data.theme, openid, false, DataLoader.queryOptions(this.data.cfg, this.data.listId));
            const { markStatusMap, markDateMap, markRecordIdMap, readIds, wishIds, stats } = DataLoader.processBookMarks(marks, this.data.allBooks);
            this.setData({
                markStatusMap, markDateMap, markRecordIdMap, readIds, wishIds,
                readCount: stats.read, wishCount: stats.wish, unreadCount: stats.unread,
                ...this.buildReadProgress(stats.read, this.data.allBooks.length)
            }, () => {
                this.updateFilteredBooks();
                wx.hideNavigationBarLoading();
            });
        } catch (err) {
            console.error('刷新标记失败:', err);
            wx.hideNavigationBarLoading();
        }
    },

    updateFilteredBooks() {
        const { allBooks, markStatusMap, activeTab, hasYearRail, activeCategory, activeYear, yearPageLimit } = this.data;
        let books = [];
        if (activeTab === 0) books = allBooks;
        else if (activeTab === 1) books = allBooks.filter(b => markStatusMap[b._id] === 'read');
        else if (activeTab === 2) books = allBooks.filter(b => markStatusMap[b._id] === 'wish');
        else if (activeTab === 3) books = allBooks.filter(b => !markStatusMap[b._id]);
        if (hasYearRail) {
            if (activeCategory) books = books.filter(b => b._annualCategory === activeCategory);
            if (activeYear) books = books.filter(b => b._annualYear === activeYear);
            this._yearFilteredTotal = books.length;
            const limit = yearPageLimit || 60;
            if (books.length > limit) books = books.slice(0, limit);
        }
        books = books.map(book => {
            let metaParts = book.metaParts;
            if (hasYearRail && activeYear && Array.isArray(metaParts)) {
                metaParts = metaParts
                    .map(p => (p.type === 'edition' ? (p.shortText ? { ...p, text: p.shortText } : null) : p))
                    .filter(Boolean);
            }
            return { ...book, metaParts, checked: this.data.selectedBookIds.includes(String(book._id)) };
        });
        this.setData({ books });
    },

    onLoadMoreYearList() {
        if (!this.data.hasYearRail) return;
        const cur = this.data.yearPageLimit || 60;
        if (this._yearFilteredTotal && cur >= this._yearFilteredTotal) return;
        this.data.yearPageLimit = cur + 60;
        this.setData({ yearPageLimit: this.data.yearPageLimit }, this.updateFilteredBooks);
    },

    onTabChange(e) {
        const idx = Number(e.currentTarget.dataset.idx);
        this.data.yearPageLimit = 60;
        this.setData({ activeTab: idx, yearPageLimit: 60, isBatchEditing: false, selectedBookIds: [] }, this.updateFilteredBooks);
    },

    onYearTap(e) {
        const year = String(e.currentTarget.dataset.year || '');
        if (year === this.data.activeYear) return;
        this.data.yearPageLimit = 60;
        this.setData({
            activeYear: year,
            yearPageLimit: 60,
            isBatchEditing: false,
            selectedBookIds: [],
            listScrollTop: 0,
        }, this.updateFilteredBooks);
    },

    onCategoryTap(e) {
        const category = String(e.currentTarget.dataset.category || '');
        if (category === this.data.activeCategory) return;
        const { yearTabs } = buildYearRailFacets(this.data.allBooks || [], category);
        const keepYear = !this.data.activeYear || yearTabs.some(t => t.value === this.data.activeYear);
        this.data.yearPageLimit = 60;
        this.setData({
            activeCategory: category,
            activeYear: keepYear ? this.data.activeYear : '',
            yearTabs,
            yearPageLimit: 60,
            isBatchEditing: false,
            selectedBookIds: [],
            listScrollTop: 0,
        }, this.updateFilteredBooks);
    },

    recalculateMarkStats(markStatusMap) {
        let readCount = 0;
        let wishCount = 0;
        const allCount = this.data.allBooks.length;

        Object.keys(markStatusMap).forEach(bookId => {
            const status = markStatusMap[bookId];
            if (status === 'read') readCount++;
            else if (status === 'wish') wishCount++;
        });

        return {
            readCount,
            wishCount,
            unreadCount: Math.max(0, allCount - readCount - wishCount),
            readIds: Object.keys(markStatusMap).filter(bookId => markStatusMap[bookId] === 'read'),
            wishIds: Object.keys(markStatusMap).filter(bookId => markStatusMap[bookId] === 'wish')
        };
    },

    applyBatchMarksLocally(bookIds, status) {
        const markStatusMap = { ...this.data.markStatusMap };
        const markDateMap = { ...this.data.markDateMap };
        const now = this.formatMarkDate(new Date().toISOString());

        bookIds.forEach(bookId => {
            const normalizedBookId = String(bookId);
            if (status === 'unread') {
                delete markStatusMap[normalizedBookId];
                delete markDateMap[normalizedBookId];
            } else {
                markStatusMap[normalizedBookId] = status;
                markDateMap[normalizedBookId] = now;
            }
        });

        const { readCount, wishCount, unreadCount, readIds, wishIds } = this.recalculateMarkStats(markStatusMap);

        this.setData({
            markStatusMap,
            markDateMap,
            readIds,
            wishIds,
            readCount,
            wishCount,
            unreadCount,
            ...this.buildReadProgress(readCount, this.data.allBooks.length),
            isBatchEditing: false,
            selectedBookIds: []
        }, () => {
            this.updateFilteredBooks();
        });
    },

    applySingleMarkLocally(bookId, status, markedAt, recordId) {
        const markStatusMap = { ...this.data.markStatusMap };
        const markDateMap = { ...this.data.markDateMap };
        const markRecordIdMap = { ...this.data.markRecordIdMap };
        const oldStatus = markStatusMap[bookId];

        markStatusMap[bookId] = status;
        markDateMap[bookId] = this.formatMarkDate(markedAt);
        if (recordId) {
            markRecordIdMap[bookId] = recordId;
        }

        let { readCount, wishCount, unreadCount } = this.data;
        if (oldStatus === 'read') readCount--;
        else if (oldStatus === 'wish') wishCount--;
        else unreadCount--;

        if (status === 'read') readCount++;
        else if (status === 'wish') wishCount++;

        const nextData = {
            markStatusMap,
            markDateMap,
            markRecordIdMap,
            readCount,
            wishCount,
            unreadCount,
            ...this.buildReadProgress(readCount, this.data.allBooks.length)
        };

        if (this.data.activeTab === 0) {
            this.setData(nextData);
            return;
        }

        this.setData(nextData, () => {
            this.refreshBooksAfterMarkChange();
        });
    },

    restoreSingleMarkLocally(bookId, snapshot) {
        const markStatusMap = { ...this.data.markStatusMap };
        const markDateMap = { ...this.data.markDateMap };
        const markRecordIdMap = { ...this.data.markRecordIdMap };

        if (snapshot.status) markStatusMap[bookId] = snapshot.status;
        else delete markStatusMap[bookId];

        if (snapshot.date) markDateMap[bookId] = snapshot.date;
        else delete markDateMap[bookId];

        if (snapshot.recordId) markRecordIdMap[bookId] = snapshot.recordId;
        else delete markRecordIdMap[bookId];

        const { readCount, wishCount, unreadCount } = this.recalculateMarkStats(markStatusMap);
        const nextData = {
            markStatusMap,
            markDateMap,
            markRecordIdMap,
            readCount,
            wishCount,
            unreadCount,
            ...this.buildReadProgress(readCount, this.data.allBooks.length)
        };

        if (this.data.activeTab === 0) {
            this.setData(nextData);
            return;
        }

        this.setData(nextData, () => {
            this.refreshBooksAfterMarkChange();
        });
    },

    onCopyTitle(e) {
        const title = e.currentTarget.dataset.title;
        if (!title) return;
        wx.setClipboardData({
            data: title,
            success: () => {
                wx.showToast({ title: '已复制', icon: 'success', duration: 1500 });
            }
        });
    },

    // 未标记时的快捷按钮（想读/已读）
    onMarkTap(e) {
        if (!vipEntryGate.ensureProListAccess(this, '标记阅读进度')) return;
        const bookId = String(e.currentTarget.dataset.id);
        const type = e.currentTarget.dataset.type;
        if (!bookId || !type) { wx.showToast({ title: '数据不完整', icon: 'none' }); return; }
        this.setMark(bookId, type);
    },

    // 点击已标记的标签 → 打开纠正弹窗（已读/想读/没读过）
    onOpenMarkSheet(e) {
        if (!vipEntryGate.ensureProListAccess(this, '修改标记状态')) return;
        if (!this.getActiveOpenid()) {
            wx.showModal({
                title: '提示', content: '请登录后再进行标记', confirmText: '去登录',
                success: (res) => { if (res.confirm) this.onGetUserProfile(); }
            });
            return;
        }
        const bookId = String(e.currentTarget.dataset.id);
        if (!bookId) return;
        this.setData({ markSheetVisible: true, markSheetId: bookId, markSheetStatus: this.data.markStatusMap[bookId] || '' });
    },

    onMarkSheetPick(e) {
        const status = e.currentTarget.dataset.status || '';   // 'read' | 'wish' | ''(没读过)
        const bookId = this.data.markSheetId;
        this.setData({ markSheetVisible: false });
        if (bookId) this.setMark(bookId, status);
    },

    onCloseMarkSheet() { this.setData({ markSheetVisible: false }); },

    // 走云函数改 / 删一条 BookMarks，等结果，失败 reject
    saveBookMark(bookId, status, openid, source) {
        return wx.cloud.callFunction({
            name: 'batchUpdateBookMarks',
            data: { bookIds: [bookId], status, openid, source }
        }).then(res => {
            const r = (res && res.result) || {};
            if (!r.success) throw new Error(r.error || '标记保存失败');
            return r;
        });
    },

    // 统一标记入口：targetStatus 为 'read'|'wish'|''（''=没读过=取消标记）。乐观更新 + 写 BookMarks
    setMark(bookId, targetStatus) {
        const openid = this.getActiveOpenid();
        if (!openid) {
            wx.showModal({
                title: '提示', content: '请登录后再进行标记', confirmText: '去登录',
                success: (res) => { if (res.confirm) this.onGetUserProfile(); }
            });
            return;
        }
        bookId = String(bookId);
        if (!bookId) return;
        const currentStatus = this.data.markStatusMap[bookId] || '';
        if (currentStatus === targetStatus) return;

        trackMark(this.data.theme, targetStatus || 'unmark', 'single', 1); // 埋点：单标记
        const source = this.markSourceFor(bookId);
        if (!this._pendingMarkMap) this._pendingMarkMap = {};
        if (this._pendingMarkMap[bookId]) return;

        const snapshot = {
            status: currentStatus,
            date: this.data.markDateMap[bookId] || '',
            recordId: this.data.markRecordIdMap[bookId] || ''
        };
        const db = wx.cloud.database();
        const existingRecordId = this.data.markRecordIdMap[bookId];
        this._pendingMarkMap[bookId] = true;

        if (!targetStatus) {
            this.clearSingleMarkLocally(bookId);
            this.showCustomToast('已取消标记');
            // 取消标记一律按 (id, openid) 删**全部**匹配记录，不走 doc(existingRecordId) 只删一条。
            // 历史上 batchUpdateMarks/batchUpdateBookMarks 的 _.in 没分片、被 .get() 默认 100 条上限
            // 静默截断，给批量标过 100+ 条的用户造出过重复记录。只删一条的话旧记录留在库里，下次
            // 加载又被读回来 —— 表现就是「取消不掉、标记复活，状态还可能变回旧的」。删全部顺手把
            // 这些历史重复清干净，且不需要单独跑清理脚本。
            // 云函数写的记录小程序端删不掉（见 utils/markSync.js），先删得动的，再让云函数按 source 收尾
            const persist = db.collection('BookMarks').where({ bookId, openid }).remove()
                .catch(() => {})
                .then(() => this.saveBookMark(bookId, 'unread', openid, source));
            persist.then(() => { markTimeline.record(this, this.data.theme, 'unmark', [bookId]); }).catch(err => {
                console.error('取消标记失败:', err);
                this.restoreSingleMarkLocally(bookId, snapshot);
                wx.showToast({ title: '取消失败，请重试', icon: 'none' });
            }).finally(() => { delete this._pendingMarkMap[bookId]; });
            return;
        }

        const now = new Date().toISOString();
        this.applySingleMarkLocally(bookId, targetStatus, now, existingRecordId);
        this.showCustomToast(targetStatus === 'read' ? '✓ 已标记为已读' : '✓ 已标记为想读');

        // 改已有标记走云函数：这条可能是云函数写的，小程序端改不动（见 utils/markSync.js）
        const persist = existingRecordId
            ? this.saveBookMark(bookId, targetStatus, openid, source)
            : db.collection('BookMarks').add({ data: { bookId, openid, status: targetStatus, marked_at: now, source } });

        persist.then(res => {
            markTimeline.record(this, this.data.theme, targetStatus, [bookId]);
            if (!existingRecordId && res && res._id) {
                this.setData({ markRecordIdMap: { ...this.data.markRecordIdMap, [bookId]: res._id } });
            }
        }).catch(err => {
            console.error('标记失败:', err);
            this.restoreSingleMarkLocally(bookId, snapshot);
            wx.showToast({ title: '标记失败，请重试', icon: 'none' });
        }).finally(() => {
            delete this._pendingMarkMap[bookId];
        });
    },

    clearSingleMarkLocally(bookId) {
        const markStatusMap = { ...this.data.markStatusMap };
        const markDateMap = { ...this.data.markDateMap };
        const markRecordIdMap = { ...this.data.markRecordIdMap };
        delete markStatusMap[bookId];
        delete markDateMap[bookId];
        delete markRecordIdMap[bookId];

        const { readCount, wishCount, unreadCount } = this.recalculateMarkStats(markStatusMap);
        const nextData = {
            markStatusMap, markDateMap, markRecordIdMap,
            readCount, wishCount, unreadCount,
            ...this.buildReadProgress(readCount, this.data.allBooks.length)
        };
        if (this.data.activeTab === 0) this.setData(nextData);
        else this.setData(nextData, () => this.refreshBooksAfterMarkChange());
    },

    showCustomToast(msg) {
        if (this._toastTimer) clearTimeout(this._toastTimer);
        this.setData({ customToast: msg, customToastVisible: true });
        this._toastTimer = setTimeout(() => {
            this.setData({ customToastVisible: false });
        }, 1500);
    },

    formatMarkDate(dateStr) {
        if (!dateStr) return '';
        try {
            const d = new Date(dateStr);
            if (isNaN(d.getTime())) return '';
            return `${d.getMonth() + 1}/${d.getDate()}`;
        } catch (e) { return ''; }
    },

    onStartBatchEdit() {
        if (!vipEntryGate.ensureProListAccess(this, '批量标记阅读进度')) return;
        if (!this.hasLogin()) { this.onGetUserProfile(); return; }
        this.setData({ isBatchEditing: true, selectedBookIds: [] });
        this.updateFilteredBooks();
    },

    onCancelBatchEdit() {
        this.setData({ isBatchEditing: false, selectedBookIds: [] });
        this.updateFilteredBooks();
    },

    onBookCheck(e) {
        const bookId = e.currentTarget.dataset.bookId;
        if (bookId === undefined || bookId === null) return;

        let selectedBookIds = this.data.selectedBookIds;
        const index = selectedBookIds.indexOf(bookId);
        let checked;
        if (index > -1) {
            selectedBookIds.splice(index, 1);
            checked = false;
        } else {
            selectedBookIds = [...selectedBookIds, bookId];
            checked = true;
        }

        const updatedBooks = this.data.books.map(book => {
            if (String(book._id) === String(bookId)) return { ...book, checked };
            return book;
        });
        this.setData({ selectedBookIds, books: updatedBooks });
    },

    onBatchRead() {
        if (this.data.selectedBookIds.length === 0) {
            wx.showToast({ title: '请选择图书', icon: 'none' }); return;
        }
        this.batchUpdateBookMarks(this.data.selectedBookIds, 'read');
    },

    onBatchWish() {
        if (this.data.selectedBookIds.length === 0) {
            wx.showToast({ title: '请选择图书', icon: 'none' }); return;
        }
        this.batchUpdateBookMarks(this.data.selectedBookIds, 'wish');
    },

    onBatchUnread() {
        if (this.data.selectedBookIds.length === 0) {
            wx.showToast({ title: '请选择图书', icon: 'none' }); return;
        }
        this.batchUpdateBookMarks(this.data.selectedBookIds, 'unread');
    },

    // ─── 批量标记：一次云函数调用代替 N*2 次直接 DB 操作 ───
    batchUpdateBookMarks(bookIds, status) {
        const openid = this.getActiveOpenid();
        if (!openid) { wx.showToast({ title: '请先登录', icon: 'none' }); return; }
        // 按 source 分组各调一次（普通书单只有一组；自建书单里的书可能来自不同榜单，见 markSourceFor）
        const groups = {};
        bookIds.forEach(id => {
            const source = this.markSourceFor(id);
            (groups[source] = groups[source] || []).push(id);
        });

        trackMark(this.data.theme, status, 'batch', bookIds.length); // 埋点：批量标记
        wx.showLoading({ title: '批量更新中...' });
        Promise.all(Object.keys(groups).map(source => wx.cloud.callFunction({
            name: 'batchUpdateBookMarks',
            data: { bookIds: groups[source], status, openid, source }
        }).then(res => {
            const r = res.result || {};
            return { success: !!r.success, savedIds: r.succeededIds || (r.success ? groups[source] : []) };
        }))).then(parts => {
            wx.hideLoading();
            const savedIds = parts.reduce((acc, p) => acc.concat(p.savedIds), []);
            if (savedIds.length) markTimeline.record(this, this.data.theme, status, savedIds, 'batch');
            if (parts.every(p => p.success)) {
                this.applyBatchMarksLocally(bookIds, status);
                wx.showToast({ title: '批量标记成功', icon: 'success' });
                setTimeout(() => { this.loadUserMarks(); }, 300);
            } else {
                wx.showToast({ title: '部分标记失败，正在刷新', icon: 'none' });
                // 本地状态没跟着改，用户看到的仍是旧的。重新拉一次标记，让显示收敛到云端真实状态。
                setTimeout(() => { this.loadUserMarks(); }, 300);
            }
        }).catch(err => {
            wx.hideLoading();
            console.error('批量标记云函数失败:', err);
            wx.showToast({ title: '网络错误，请重试', icon: 'none' });
        });
    },

    onImageError(e) {
        const bookId = e.currentTarget.dataset.bookId;
        if (bookId) {
            this.tryFallbackImage(bookId);
        }
    },

    tryFallbackImage(bookId) {
        const book = this.data.books.find(b => String(b._id) === String(bookId));
        if (!book) return;
        const placeholder = 'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMzAwIiBoZWlnaHQ9IjQ1MCIgdmlld0JveD0iMCAwIDMwMCA0NTAiIGZpbGw9Im5vbmUiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+CjxyZWN0IHdpZHRoPSIzMDAiIGhlaWdodD0iNDUwIiBmaWxsPSIjRjVGNUY1Ii8+CjxwYXRoIGQ9Ik0xNTAgMjAwTDEyMCAyNTBMMTUwIDMwMEwyMDAgMjUwTDE1MCAyMDBaIiBmaWxsPSIjQ0NDQ0NDIi8+Cjx0ZXh0IHg9IjE1MCIgeT0iMzUwIiB0ZXh0LWFuY2hvcj0ibWlkZGxlIiBmaWxsPSIjOTk5OTk5IiBmb250LXNpemU9IjE0Ij7lm77niYfmlrDpl7vnpL7kvJ08L3RleHQ+Cjwvc3ZnPgo=';
        const nextUrl = imageCacheManager.nextFallbackUrl(book, book.thumbCover || book.cover, placeholder);
        if (nextUrl) this.updateBookImage(bookId, nextUrl);
    },

    // 只更新展示字段 thumbCover，保留原始 cover（cloud://）不被污染
    updateBookImage(bookId, imageUrl) {
        const targetId = String(bookId);
        const updates = {};
        const bIdx = this.data.books.findIndex(b => String(b._id) === targetId);
        if (bIdx >= 0) {
            updates[`books[${bIdx}].thumbCover`] = imageUrl;
        }
        const aIdx = this.data.allBooks.findIndex(b => String(b._id) === targetId);
        if (aIdx >= 0) {
            updates[`allBooks[${aIdx}].thumbCover`] = imageUrl;
        }
        if (Object.keys(updates).length) this.setData(updates);
    },

    shareQuery() {
        return this.data.listId ? `theme=${this.data.theme}&listId=${this.data.listId}` : `theme=${this.data.theme}`;
    },

    onShareAppMessage() {
        trackShare(this.data.theme, 'appmsg', this.route);
        if (this.data.cfg.custom && !this.data.isPublic) return { title: '标记吧', path: '/pages/category/category' };
        return {
            title: `${this.data.cfg.title} - 记录你的阅读旅程`,
            path: `/pages/genericBookList/list/list?${this.shareQuery()}`
        };
    },

    onShareTimeline() {
        trackShare(this.data.theme, 'timeline', this.route);
        if (this.data.cfg.custom && !this.data.isPublic) return { title: '标记吧', query: '' };
        return { title: `${this.data.cfg.title} - 记录你的阅读旅程`, query: this.shareQuery() };
    },

    // ========== 广告 ==========
    initAds() {
        if (!this.data.adUnitIds.movielist_infeed) return;
        var slots = {};
        for (var pos = 5; pos <= 25; pos += 20) {
            slots[pos] = true;
        }
        this.setData({ infeedSlots: slots });
    },
    onInfeedAdLoad() {},
    onInfeedAdError(e) {
        var pos = e.currentTarget.dataset.position;
        if (pos !== undefined) this.setData({ ['infeedSlots.' + pos]: false });
    }
});
