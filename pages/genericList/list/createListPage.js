const { annualHeading, annualEntries, readAnnualVisibility, toggleAnnualVisibility, setAnnualNavigation } = require('../../../utils/annualView.js');
const markTimeline = require('../../../utils/markTimeline');
const DataLoader = require('../../../utils/dataLoader');
const imageCacheManager = require('../../../utils/imageCacheManager');
var adConfig = require('../../../utils/adConfig');
var { trackMark, trackShare } = require('../../../utils/track.js');
var adManager = require('../../../utils/adManager');
var userStore = require('../../../utils/userStore.js');
var { THEME_CONFIG, getThemeConfig } = require('../../../utils/genericThemeConfig.js');
var themeRegistryLoader = require('../../../utils/themeRegistryLoader.js');
var { formatVotes, formatBoxOffice } = require('../../../utils/movieFormat.js');
var markSync = require('../../../utils/markSync.js');
const { isLocalAnnualList, MAX_ITEMS } = require('../../../utils/localAnnualList.js');
const { prepareAnnualCovers } = require('../../../utils/annualCoverFiles.js');
var vipEntryGate = require('../../../utils/vipEntryGate.js');

// 通用榜单页：走 enrichThemeMovies/generic_theme_movies 流水线的新主题、以及迁移过来的老主题共用这一套页面，
// 通过 ?theme=xxx 区分（同 pages/daily/index 靠 ?theme= 复用一套页面的思路）。
// 排序方向按主题不同（新到旧连续编号的 asc，rank 本身是历史届数的 desc），见 cfg.orderDirection。
// 自建影单（theme=customMovie）另带 listId，见 pages/customList；查询参数统一由 DataLoader.queryOptions 生成。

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

module.exports = (immersive = false) => ({
    data: {
        userInfo: null,
        openid: '',
        pendingOpenid: '',
        allMovies: [],
        movies: [],
        markStatusMap: {},
        markDateMap: {},
        markRecordIdMap: {},
        watchedIds: [],
        wishIds: [],
        watchedCount: 0,
        wishCount: 0,
        unwatchedCount: 0,
        allCount: 0,
        watchedProgressPercent: 0,
        watchedProgressText: '0%',
        watchedProgressWidth: '0%',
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
        selectedMovieIds: [],
        loading: false,
        showAuthModal: false,
        customToast: '',
        customToastVisible: false,
        markSheetVisible: false,   // 标记纠正弹窗
        markSheetId: '',
        markSheetStatus: '',
        showSharePicker: false,
        tempAvatar: '',
        tempNickname: '',
        theme: '',
        cfg: {},
        vocab: {
            watched: '已看',
            wish: '想看',
            unwatched: '未看',
            none: '没看过',
            noun: '电影',
            unit: '部',
            posterBtn: '生成观影海报',
            posterWallDesc: '已看电影封面拼成海报墙',
            textCardDesc: '全部电影标记状态一览',
            shareSuffix: '标记你的观影清单'
        },
        listId: '',        // 自建影单 id（cfg.custom 时才有）
        listMaxItems: MAX_ITEMS,
        annualList: immersive,
        immersive,
        annualTitle: {},
        annualVisibility: { rating: true, review: true },
        localList: false,
        isOwner: false,    // 自建影单是否本人的（决定是否露出「编辑影单」）
        listMissing: false,
        headerPadTop: 0,
        menuBtnHeight: 32,
        awardCount: 0,
        // 广告相关
        infeedSlots: {},
        adUnitIds: {
            movielist_infeed: adConfig.getAdUnitId('movielist_infeed') || '',
        },
    },

    onLoad(options = {}) {
        if (!immersive && options.theme === 'customMovie' && options.listId && (options.format === 'annual' || isLocalAnnualList(options.listId))) {
            wx.redirectTo({ url: '/pages/genericList/annual/annual?theme=customMovie&format=annual&listId=' + encodeURIComponent(options.listId) });
            return;
        }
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
        const annualList = !!listId && (immersive || options.format === 'annual' || isLocalAnnualList(listId));
        // 自建影单只有本人可见（customList.get 拒绝非本人），右上角转发 / 朋友圈一并关掉
        if (cfg.custom && wx.hideShareMenu) wx.hideShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
        if (cfg.custom && options && options.title) cfg.title = decodeURIComponent(options.title);
        if (annualList) cfg.slogan = '';
        const menu = (immersive && wx.getMenuButtonBoundingClientRect()) || {};
        const isGame = cfg.category === 'videogame' || cfg.vocab === 'game';
        const vocab = isGame ? {
            watched: '已玩',
            wish: '想玩',
            unwatched: '未玩',
            none: '没玩过',
            noun: '游戏',
            unit: '款',
            posterBtn: '生成游戏海报',
            posterWallDesc: '已玩游戏封面拼成海报墙',
            textCardDesc: '全部游戏标记状态一览',
            shareSuffix: '标记你的游戏清单'
        } : this.data.vocab;
        this.setData({
            headerPadTop: immersive ? menu.top || wx.getWindowInfo().statusBarHeight + 6 : 0,
            menuBtnHeight: immersive ? menu.height || 32 : 0,
            theme,
            cfg,
            vocab,
            listId,
            annualList,
            annualTitle: annualList ? annualHeading(cfg.title) : {},
            localList: isLocalAnnualList(listId)
        });
        wx.setNavigationBarTitle({ title: annualList ? '个人年度影单' : cfg.title });
        this.checkLoginStatus();
        // 通用主题 listVersion 恒为 null，缓存不会自动失效，进页面强制拉最新；
        // 老主题（IMDb/票房榜，cfg.useCache）榜单几乎不变，沿用 24h 本地缓存
        this.loadAllMovies(!cfg.useCache);
        this.initAds();
        this.setNavBarColor();
    },

    // 下拉刷新 - 强制绕过缓存
    async onPullDownRefresh() {
        await this.loadAllMovies(true);
        wx.stopPullDownRefresh();
    },

    onShow() {
        this._timelineGroup = null;
        this.checkLoginStatus();
        this.setNavBarColor();
        if (this.data.annualList) {
            this.setData({ annualVisibility: readAnnualVisibility(wx, this.data.listId) });
        }
        // 从编辑页回来：清单内容变了就重拉
        if (DataLoader.consumeCustomListDirty(this.data.listId)) this.loadAllMovies(true);
    },

    onAnnualVisibilityTap(e) {
        const { listId, annualVisibility } = this.data;
        this.setData({ annualVisibility: toggleAnnualVisibility(wx, listId, annualVisibility, e.currentTarget.dataset.key) });
    },

    onEditList() {
        wx.navigateTo({ url: `/pages/customList/edit/edit?listId=${this.data.listId}` });
    },

    onAddToList() {
        if (this.data.localList) {
            this.onEditList();
            return;
        }
        wx.navigateTo({ url: `/pages/customList/add/add?listId=${this.data.listId}&type=movie` });
    },

    // 自建影单：云函数回的清单元信息覆盖兜底标题，用户写了说明语就替掉主题 slogan
    applyListMeta(meta) {
        if (!meta) return;
        const annualList = meta.format === 'annual';
        const cfg = {
            ...this.data.cfg,
            title: meta.title || this.data.cfg.title,
            slogan: annualList ? meta.description || '' : meta.description || this._defaultSlogan || this.data.cfg.slogan
        };
        const isPublic = !!meta.isPublic;
        this.setData({
            ...(annualList ? { annualVisibility: readAnnualVisibility(wx, this.data.listId) } : {}),
            cfg, annualList, annualTitle: annualList ? annualHeading(cfg.title) : {},
            listMaxItems: meta.max || MAX_ITEMS, localList: !!meta.local,
            isOwner: !!meta.isOwner, isPublic, listMissing: false
        });
        if (cfg.custom && isPublic && wx.showShareMenu) {
            wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
        } else if (cfg.custom && !isPublic && wx.hideShareMenu) {
            wx.hideShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
        }
        wx.setNavigationBarTitle({ title: annualList ? '个人年度影单' : cfg.title });
        this.setNavBarColor();
    },

    // 将导航栏背景色与 hero 配色对齐，消除 hairline 对比度
    setNavBarColor() {
        if (this.data.annualList) return setAnnualNavigation(wx);
        const bg = (this.data.cfg && this.data.cfg.brandPrimary) || '#3B4252';
        wx.setNavigationBarColor({ frontColor: '#ffffff', backgroundColor: bg, animation: { duration: 0 } });
    },

    onUnload() {
        if (this._toastTimer) clearTimeout(this._toastTimer);
    },

    onBackHome() {
        wx.switchTab({ url: '/pages/category/category' });
    },

    onAnnualBack() {
        if (getCurrentPages().length > 1) wx.navigateBack();
        else this.onBackHome();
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

    buildWatchedProgress(watchedCount = 0, allCount = 0) {
        const safeWatchedCount = Math.max(0, Number(watchedCount) || 0);
        const safeAllCount = Math.max(0, Number(allCount) || 0);
        const watchedProgressPercent = safeAllCount > 0
            ? Math.min(100, Math.round((safeWatchedCount / safeAllCount) * 100))
            : 0;

        return {
            watchedProgressPercent,
            watchedProgressText: `${watchedProgressPercent}%`,
            watchedProgressWidth: `${watchedProgressPercent}%`
        };
    },

    refreshMoviesAfterMarkChange() {
        if (this.data.activeTab === 0) return;
        this.updateFilteredMovies();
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
        if (!vipEntryGate.ensureProListAccess(this, '生成专属海报')) return;
        if (!this.data.localList && !this.hasLogin()) {
            wx.showToast({ title: '请先完成登录', icon: 'none' });
            this.onGetUserProfile();
            return;
        }
        if (this.data.annualList) {
            this.openShare('annual');
            return;
        }
        this.setData({ showSharePicker: true });
    },

    onCloseSharePicker() {
        this.setData({ showSharePicker: false });
    },

    onSharePickerTouchMove() {},

    onShareTypeSelect(e) {
        this.openShare(e.currentTarget.dataset.type);
    },

    openShare(type) {
        if (this._navigatingToShare) return;
        this._navigatingToShare = true;

        this.setData({ showSharePicker: false }, () => {
            wx.nextTick(() => {
                adManager.showInterstitial('share_interstitial').then(() => {
                    const listQuery = this.data.listId ? `&listId=${this.data.listId}&title=${encodeURIComponent(this.data.cfg.title)}` : '';
                    wx.navigateTo({
                        url: `/pages/genericList/share/share?type=${type}&theme=${this.data.theme}${listQuery}`,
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
    async loadAllMovies(forceRefresh = false) {
        wx.showNavigationBarLoading();
        try {
            const openid = this.getActiveOpenid() || null;
            const { movies, marks, meta } = await DataLoader.loadMoviesData(this.data.theme, openid, forceRefresh, DataLoader.queryOptions(this.data.cfg, this.data.listId));
            this.applyListMeta(meta);
            // 老影单在浏览时补齐，不阻塞首屏。海报页复用同一批任务。
            if (meta && meta.local && meta.format === 'annual') prepareAnnualCovers(movies);

            const cfg = this.data.cfg;
            const editionField = cfg.editionField || 'edition';
            const hasYearRail = !!(cfg.yearRail || this.data.theme === 'doubanAnnualMovies');
            const allMovies = movies.map(m => {
                // 信息行按数据实际有什么就显示什么，不跟 cfg.showEdition 强绑定——
                // 有些主题设计上不显示"第X届"（如 rank 榜单类），但豆瓣详情可能已经把导演/国家自动补上了，
                // 这部分数据只要存在就该露出来，不能因为该主题不显示届数就整行隐藏
                const metaParts = [];
                const facets = extractAnnualFacets(m, editionField);
                const editionValue = m[editionField];
                if (hasYearRail) {
                    const fullLabel = facets.category
                        ? (facets.year ? `${facets.year} ${facets.category}` : facets.category)
                        : (facets.year ? `${facets.year}年` : facets.editionStr);
                    if (fullLabel) {
                        metaParts.push({ type: 'edition', text: fullLabel, shortText: facets.category || '' });
                    }
                } else if (cfg.showEdition && editionValue != null && String(editionValue).trim() !== '') {
                    const editionStr = String(editionValue).trim();
                    const editionLabel = /^\d+$/.test(editionStr) ? `第${editionStr}届` : editionStr;
                    const hasYearAlready = m.year && editionLabel.includes(String(m.year));
                    metaParts.push({ type: 'edition', text: (m.year && !hasYearAlready) ? `${editionLabel} · ${m.year}年` : editionLabel });
                }
                // 获奖人（表演奖如最佳男/女主角：奖颁给演员本人，名单里带 winner 字段）——
                // 放在导演之前突出显示；其它主题没有 winner，不渲染
                if (m.winner) {
                    metaParts.push({ type: 'winner', text: m.winner });
                }
                if (m.director) {
                    // 剧集类主题（豆瓣详情常挂 4~8 位导演）只保留第一位，避免信息行被整串导演撑爆
                    const director = cfg.firstDirectorOnly
                        ? String(m.director).split('、')[0].trim()
                        : m.director;
                    if (director) metaParts.push({ type: 'director', text: director });
                }
                const countryTags = (m.country || '').split('、').map(s => s.trim()).filter(Boolean);
                if (countryTags.length) {
                    metaParts.push({ type: 'country', tags: countryTags });
                }
                // 评分人数：ratingCount 是做 arthouse 时才加进 fetchDoubanDetail 的，
                // 更早灌库的主题库里没这个字段，所以是「有就显示」而非固定占位。
                // 想让老主题也有，逐个跑 { theme, backfillRatings: true, autoContinue: true } 即可。
                // IMDb 榜的评分人数字段叫 voteCount
                const votes = formatVotes(m.ratingCount || m.voteCount);
                // 评分后追加的小胶囊（年份 / 上映日期 / 票房），按 cfg.extraChips 顺序，取不到值的不渲染
                const chips = (cfg.extraChips || []).map(kind => {
                    if (kind === 'year') return !this.data.annualList && !hasYearRail && m.year ? { type: 'year', text: String(m.year) } : null;
                    if (kind === 'releaseDate') return m.releaseDate ? { type: 'releaseDate', text: String(m.releaseDate) } : null;
                    if (kind === 'boxOffice') {
                        const text = m.boxOfficeText || formatBoxOffice(m.boxOffice);
                        return text ? { type: 'boxOffice', text } : null;
                    }
                    return null;
                }).filter(Boolean);
                return {
                    ...m,
                    rowKey: String(m._id),
                    _id: String(m._id),
                    _annualYear: facets.year,
                    _annualCategory: facets.category,
                    metaParts,
                    chips,
                    ratingVotesText: votes ? `${votes}人评` : '',
                    // thumbCover：优先取 originalCover（原始 douban URL）转缩略图，cover 保留用于海报生成
                    thumbCover: imageCacheManager.getThumbnailUrl(m.cover || m.coverUrl || m.originalCover || m.bangumiCover, 'list')
                };
            });
            this.data.allMovies = allMovies;
            this.data.allCount = allMovies.length;
            const { categoryTabs, yearTabs } = hasYearRail
                ? buildYearRailFacets(allMovies, this.data.activeCategory)
                : { categoryTabs: [], yearTabs: [] };
            this.data.hasYearRail = hasYearRail;

            const { markStatusMap, markDateMap, markRecordIdMap, watchedIds, wishIds, stats } = DataLoader.processMarks(marks, allMovies);

            this.setData({
                markStatusMap, markDateMap, markRecordIdMap, watchedIds, wishIds,
                watchedCount: stats.watched, wishCount: stats.wish,
                unwatchedCount: stats.unwatched, allCount: allMovies.length,
                hasYearRail, categoryTabs, yearTabs, yearPageLimit: 60,
                ...this.buildWatchedProgress(stats.watched, allMovies.length),
                awardCount: this.data.localList ? allMovies.reduce((n, movie) => n + (movie.awardNames || []).length, 0) : 0,
                movies: this.filteredMovies(allMovies, markStatusMap)
            }, () => wx.hideNavigationBarLoading());
        } catch (err) {
            console.error('加载电影/标记数据失败:', err);
            this.setData({
                allMovies: [],
                movies: [],
                markStatusMap: {},
                markDateMap: {},
                markRecordIdMap: {},
                watchedCount: 0,
                wishCount: 0,
                unwatchedCount: 0,
                allCount: 0,
                ...this.buildWatchedProgress(0, 0),
                listMissing: !!this.data.listId
            });
            wx.showToast({ title: this.data.listId ? '影单不存在或仅本人可见' : '暂无数据或加载失败', icon: 'none' });
            wx.hideNavigationBarLoading();
        }
    },

    // ─── 仅刷新标记（登录后调用，不重复拉取电影列表）───
    async loadUserMarks() {
        const openid = this.getActiveOpenid();
        if (!openid) return;
        wx.showNavigationBarLoading();
        try {
            const { marks } = await DataLoader.loadMoviesData(this.data.theme, openid, false, DataLoader.queryOptions(this.data.cfg, this.data.listId));
            const { markStatusMap, markDateMap, markRecordIdMap, watchedIds, wishIds, stats } = DataLoader.processMarks(marks, this.data.allMovies);
            this.setData({
                markStatusMap, markDateMap, markRecordIdMap, watchedIds, wishIds,
                watchedCount: stats.watched, wishCount: stats.wish, unwatchedCount: stats.unwatched,
                ...this.buildWatchedProgress(stats.watched, this.data.allMovies.length)
            }, () => {
                this.updateFilteredMovies();
                wx.hideNavigationBarLoading();
            });
        } catch (err) {
            console.error('刷新标记失败:', err);
            wx.hideNavigationBarLoading();
        }
    },

    filteredMovies(allMovies, markStatusMap) {
        const { activeTab, hasYearRail, activeCategory, activeYear, yearPageLimit } = this.data;
        let movies = [];
        if (activeTab === 0) movies = allMovies;
        else if (activeTab === 1) movies = allMovies.filter(m => markStatusMap[m._id] === 'watched');
        else if (activeTab === 2) movies = allMovies.filter(m => markStatusMap[m._id] === 'wish');
        else if (activeTab === 3) movies = allMovies.filter(m => !markStatusMap[m._id]);
        if (hasYearRail) {
            if (activeCategory) movies = movies.filter(m => m._annualCategory === activeCategory);
            if (activeYear) movies = movies.filter(m => m._annualYear === activeYear);
            this._yearFilteredTotal = movies.length;
            const limit = yearPageLimit || 60;
            if (movies.length > limit) movies = movies.slice(0, limit);
        }
        if (this.data.annualList) movies = annualEntries(movies);
        return movies.map(movie => {
            let metaParts = movie.metaParts;
            if (hasYearRail && activeYear && Array.isArray(metaParts)) {
                metaParts = metaParts
                    .map(p => (p.type === 'edition' ? (p.shortText ? { ...p, text: p.shortText } : null) : p))
                    .filter(Boolean);
            }
            return { ...movie, metaParts, checked: this.data.selectedMovieIds.includes(String(movie._id)) };
        });
    },

    updateFilteredMovies() {
        this.setData({ movies: this.filteredMovies(this.data.allMovies, this.data.markStatusMap) });
    },

    onLoadMoreYearList() {
        if (!this.data.hasYearRail) return;
        const cur = this.data.yearPageLimit || 60;
        if (this._yearFilteredTotal && cur >= this._yearFilteredTotal) return;
        this.data.yearPageLimit = cur + 60;
        this.setData({ yearPageLimit: this.data.yearPageLimit, movies: this.filteredMovies(this.data.allMovies, this.data.markStatusMap) });
    },

    onTabChange(e) {
        const idx = Number(e.currentTarget.dataset.idx);
        this.data.yearPageLimit = 60;
        this.setData({ activeTab: idx, yearPageLimit: 60, isBatchEditing: false, selectedMovieIds: [] }, this.updateFilteredMovies);
    },

    onYearTap(e) {
        const year = String(e.currentTarget.dataset.year || '');
        if (year === this.data.activeYear) return;
        this.data.yearPageLimit = 60;
        this.setData({
            activeYear: year,
            yearPageLimit: 60,
            isBatchEditing: false,
            selectedMovieIds: [],
            listScrollTop: 0,
        }, this.updateFilteredMovies);
    },

    onCategoryTap(e) {
        const category = String(e.currentTarget.dataset.category || '');
        if (category === this.data.activeCategory) return;
        const { yearTabs } = buildYearRailFacets(this.data.allMovies || [], category);
        const keepYear = !this.data.activeYear || yearTabs.some(t => t.value === this.data.activeYear);
        this.data.yearPageLimit = 60;
        this.setData({
            activeCategory: category,
            activeYear: keepYear ? this.data.activeYear : '',
            yearTabs,
            yearPageLimit: 60,
            isBatchEditing: false,
            selectedMovieIds: [],
            listScrollTop: 0,
        }, this.updateFilteredMovies);
    },

    recalculateMarkStats(markStatusMap) {
        let watchedCount = 0;
        let wishCount = 0;
        const allCount = this.data.allMovies.length;

        Object.keys(markStatusMap).forEach(movieId => {
            const status = markStatusMap[movieId];
            if (status === 'watched') watchedCount++;
            else if (status === 'wish') wishCount++;
        });

        return {
            watchedCount,
            wishCount,
            unwatchedCount: Math.max(0, allCount - watchedCount - wishCount),
            watchedIds: Object.keys(markStatusMap).filter(movieId => markStatusMap[movieId] === 'watched'),
            wishIds: Object.keys(markStatusMap).filter(movieId => markStatusMap[movieId] === 'wish')
        };
    },

    applyBatchMarksLocally(movieIds, status) {
        const markStatusMap = { ...this.data.markStatusMap };
        const markDateMap = { ...this.data.markDateMap };
        const now = this.formatMarkDate(new Date().toISOString());

        movieIds.forEach(movieId => {
            const normalizedMovieId = String(movieId);
            if (status === 'unwatched') {
                delete markStatusMap[normalizedMovieId];
                delete markDateMap[normalizedMovieId];
            } else {
                markStatusMap[normalizedMovieId] = status;
                markDateMap[normalizedMovieId] = now;
            }
        });

        const { watchedCount, wishCount, unwatchedCount, watchedIds, wishIds } = this.recalculateMarkStats(markStatusMap);

        this.setData({
            markStatusMap,
            markDateMap,
            watchedIds,
            wishIds,
            watchedCount,
            wishCount,
            unwatchedCount,
            ...this.buildWatchedProgress(watchedCount, this.data.allMovies.length),
            isBatchEditing: false,
            selectedMovieIds: []
        }, () => {
            this.updateFilteredMovies();
        });
    },

    applySingleMarkLocally(movieId, status, markedAt, recordId) {
        const markStatusMap = { ...this.data.markStatusMap };
        const markDateMap = { ...this.data.markDateMap };
        const markRecordIdMap = { ...this.data.markRecordIdMap };
        const oldStatus = markStatusMap[movieId];

        markStatusMap[movieId] = status;
        markDateMap[movieId] = this.formatMarkDate(markedAt);
        if (recordId) {
            markRecordIdMap[movieId] = recordId;
        }

        let { watchedCount, wishCount, unwatchedCount } = this.data;
        if (oldStatus === 'watched') watchedCount--;
        else if (oldStatus === 'wish') wishCount--;
        else unwatchedCount--;

        if (status === 'watched') watchedCount++;
        else if (status === 'wish') wishCount++;

        const nextData = {
            markStatusMap,
            markDateMap,
            markRecordIdMap,
            watchedCount,
            wishCount,
            unwatchedCount,
            ...this.buildWatchedProgress(watchedCount, this.data.allMovies.length)
        };

        if (this.data.activeTab === 0) {
            this.setData(nextData);
            return;
        }

        this.setData(nextData, () => {
            this.refreshMoviesAfterMarkChange();
        });
    },

    restoreSingleMarkLocally(movieId, snapshot) {
        const markStatusMap = { ...this.data.markStatusMap };
        const markDateMap = { ...this.data.markDateMap };
        const markRecordIdMap = { ...this.data.markRecordIdMap };

        if (snapshot.status) markStatusMap[movieId] = snapshot.status;
        else delete markStatusMap[movieId];

        if (snapshot.date) markDateMap[movieId] = snapshot.date;
        else delete markDateMap[movieId];

        if (snapshot.recordId) markRecordIdMap[movieId] = snapshot.recordId;
        else delete markRecordIdMap[movieId];

        const { watchedCount, wishCount, unwatchedCount } = this.recalculateMarkStats(markStatusMap);
        const nextData = {
            markStatusMap,
            markDateMap,
            markRecordIdMap,
            watchedCount,
            wishCount,
            unwatchedCount,
            ...this.buildWatchedProgress(watchedCount, this.data.allMovies.length)
        };

        if (this.data.activeTab === 0) {
            this.setData(nextData);
            return;
        }

        this.setData(nextData, () => {
            this.refreshMoviesAfterMarkChange();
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

    // 未标记时的快捷按钮（想看/已看）
    onMarkTap(e) {
        if (!vipEntryGate.ensureProListAccess(this, '标记观影进度')) return;
        const movieId = String(e.currentTarget.dataset.id);
        const type = e.currentTarget.dataset.type;
        if (!movieId || !type) { wx.showToast({ title: '数据不完整', icon: 'none' }); return; }
        this.setMark(movieId, type);
    },

    // 点击已标记的标签 → 打开纠正弹窗（已看/想看/没看过）
    onOpenMarkSheet(e) {
        if (!vipEntryGate.ensureProListAccess(this, '修改标记状态')) return;
        if (!this.getActiveOpenid()) {
            wx.showModal({
                title: '提示', content: '请登录后再进行标记', confirmText: '去登录',
                success: (res) => { if (res.confirm) this.onGetUserProfile(); }
            });
            return;
        }
        const movieId = String(e.currentTarget.dataset.id);
        if (!movieId) return;
        this.setData({ markSheetVisible: true, markSheetId: movieId, markSheetStatus: this.data.markStatusMap[movieId] || '' });
    },

    onMarkSheetPick(e) {
        const status = e.currentTarget.dataset.status || '';   // 'watched' | 'wish' | ''(没看过)
        const movieId = this.data.markSheetId;
        this.setData({ markSheetVisible: false });
        if (movieId) this.setMark(movieId, status);
    },

    onCloseMarkSheet() { this.setData({ markSheetVisible: false }); },

    // 统一标记入口：targetStatus 为 'watched'|'wish'|''（''=没看过=取消标记）。乐观更新 + 写 Marks
    setMark(movieId, targetStatus) {
        const openid = this.getActiveOpenid();
        if (!openid) {
            wx.showModal({
                title: '提示', content: '请登录后再进行标记', confirmText: '去登录',
                success: (res) => { if (res.confirm) this.onGetUserProfile(); }
            });
            return;
        }
        movieId = String(movieId);
        if (!movieId) return;
        const currentStatus = this.data.markStatusMap[movieId] || '';
        if (currentStatus === targetStatus) return;   // 无变化

        trackMark(this.data.theme, targetStatus || 'unmark', 'single', 1); // 埋点：单标记
        if (!this._pendingMarkMap) this._pendingMarkMap = {};
        if (this._pendingMarkMap[movieId]) return;

        const snapshot = {
            status: currentStatus,
            date: this.data.markDateMap[movieId] || '',
            recordId: this.data.markRecordIdMap[movieId] || ''
        };
        const db = wx.cloud.database();
        const existingRecordId = this.data.markRecordIdMap[movieId];
        this._pendingMarkMap[movieId] = true;

        const targetMovie = (this.data.allMovies || []).find(m => m._id === movieId);
        const doubanId = (targetMovie && targetMovie.doubanId) ? String(targetMovie.doubanId) : '';

        // 没看过 → 取消标记
        if (!targetStatus) {
            this.clearSingleMarkLocally(movieId);
            this.showCustomToast('已取消标记');
            const persist = markSync.save(movieId, '', doubanId);
            persist.then(() => {
                markTimeline.record(this, this.data.theme, 'unmark', [movieId]);
            }).catch(err => {
                console.error('取消标记失败:', err);
                this.restoreSingleMarkLocally(movieId, snapshot);
                wx.showToast({ title: '取消失败，请重试', icon: 'none' });
            }).finally(() => { delete this._pendingMarkMap[movieId]; });
            return;
        }

        // 设为 / 切换到 targetStatus
        const now = new Date().toISOString();
        this.applySingleMarkLocally(movieId, targetStatus, now, existingRecordId);
        const v = this.data.vocab;
        this.showCustomToast(targetStatus === 'watched' ? `✓ 已标记为${v.watched}` : `✓ 已标记为${v.wish}`);

        // 全部电影单条写入统一等待 markSync.save，不再直写 Marks 或重复补发 sync（修复 P0-04）
        const isGameTheme = this.data.cfg && (this.data.cfg.category === 'videogame' || this.data.cfg.vocab === 'game');
        const useCloudSave = !isGameTheme || !!existingRecordId;
        const persist = useCloudSave
            ? markSync.save(movieId, targetStatus, doubanId)
            : db.collection('Marks').add({ data: { movieId, openid, status: targetStatus, marked_at: now } });

        persist.then(res => {
            markTimeline.record(this, this.data.theme, targetStatus, [movieId]);
            if (!useCloudSave) markSync.sync(movieId, targetStatus, doubanId);
            const recId = (res && res._id) || (res && res.doubanId ? 'umm_' + res.doubanId : '');
            if (!existingRecordId && recId) {
                this.setData({ markRecordIdMap: { ...this.data.markRecordIdMap, [movieId]: recId } });
            }
        }).catch(err => {
            console.error('标记失败:', err);
            this.restoreSingleMarkLocally(movieId, snapshot);
            wx.showToast({ title: '标记失败，请重试', icon: 'none' });
        }).finally(() => {
            delete this._pendingMarkMap[movieId];
        });
    },

    // 本地清除单个标记（取消标记用）
    clearSingleMarkLocally(movieId) {
        const markStatusMap = { ...this.data.markStatusMap };
        const markDateMap = { ...this.data.markDateMap };
        const markRecordIdMap = { ...this.data.markRecordIdMap };
        delete markStatusMap[movieId];
        delete markDateMap[movieId];
        delete markRecordIdMap[movieId];

        const { watchedCount, wishCount, unwatchedCount } = this.recalculateMarkStats(markStatusMap);
        const nextData = {
            markStatusMap, markDateMap, markRecordIdMap,
            watchedCount, wishCount, unwatchedCount,
            ...this.buildWatchedProgress(watchedCount, this.data.allMovies.length)
        };
        if (this.data.activeTab === 0) this.setData(nextData);
        else this.setData(nextData, () => this.refreshMoviesAfterMarkChange());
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
        if (!vipEntryGate.ensureProListAccess(this, '批量标记观影进度')) return;
        if (!this.hasLogin()) { this.onGetUserProfile(); return; }
        this.setData({ isBatchEditing: true, selectedMovieIds: [] });
        this.updateFilteredMovies();
    },

    onCancelBatchEdit() {
        this.setData({ isBatchEditing: false, selectedMovieIds: [] });
        this.updateFilteredMovies();
    },

    onMovieCheck(e) {
        const movieId = e.currentTarget.dataset.movieId;
        if (movieId === undefined || movieId === null) return;

        let selectedMovieIds = this.data.selectedMovieIds;
        const index = selectedMovieIds.indexOf(movieId);
        let checked;
        if (index > -1) {
            selectedMovieIds.splice(index, 1);
            checked = false;
        } else {
            selectedMovieIds = [...selectedMovieIds, movieId];
            checked = true;
        }

        const updatedMovies = this.data.movies.map(movie => {
            if (String(movie._id) === String(movieId)) return { ...movie, checked };
            return movie;
        });
        this.setData({ selectedMovieIds, movies: updatedMovies });
    },

    onBatchWatch() {
        if (this.data.selectedMovieIds.length === 0) {
            wx.showToast({ title: `请选择${this.data.vocab.noun}`, icon: 'none' }); return;
        }
        this.batchUpdateMarks(this.data.selectedMovieIds, 'watched');
    },

    onBatchWish() {
        if (this.data.selectedMovieIds.length === 0) {
            wx.showToast({ title: `请选择${this.data.vocab.noun}`, icon: 'none' }); return;
        }
        this.batchUpdateMarks(this.data.selectedMovieIds, 'wish');
    },

    onBatchUnwatch() {
        if (this.data.selectedMovieIds.length === 0) {
            wx.showToast({ title: `请选择${this.data.vocab.noun}`, icon: 'none' }); return;
        }
        // 批量取消会经 movie_alias 扩散到其他榜单里的同一部影片——误点一次的代价从「毁掉当前榜单」
        // 变成「毁掉全部榜单」，而且没有撤销。批量标记是加法不用拦，取消必须二次确认。
        const ids = this.data.selectedMovieIds;
        const v = this.data.vocab;
        wx.showModal({
            title: '确认取消标记',
            content: `将取消 ${ids.length} ${v.unit}${v.noun}的标记，其他榜单中的同一项也会一并取消，且无法撤销。`,
            confirmText: '确认取消',
            confirmColor: '#E64340',
            success: (res) => { if (res.confirm) this.batchUpdateMarks(ids, 'unwatched'); }
        });
    },

    // ─── 批量标记：一次云函数调用代替 N*2 次直接 DB 操作 ───
    batchUpdateMarks(movieIds, status) {
        const openid = this.getActiveOpenid();
        if (!openid) { wx.showToast({ title: '请先登录', icon: 'none' }); return; }

        trackMark(this.data.theme, status, 'batch', movieIds.length); // 埋点：批量标记
        wx.showLoading({ title: '批量更新中...' });
        wx.cloud.callFunction({
            name: 'batchUpdateMarks',
            data: { movieIds, status, openid },
            success: res => {
                wx.hideLoading();
                const savedIds = res.result && (res.result.succeededIds || (res.result.success ? movieIds : [])) || [];
                if (savedIds.length) markTimeline.record(this, this.data.theme, status, savedIds, 'batch');
                if (res.result && res.result.success) {
                    this.applyBatchMarksLocally(movieIds, status);
                    wx.showToast({ title: '批量标记成功', icon: 'success' });
                    setTimeout(() => { this.loadUserMarks(); }, 300);
                } else {
                    wx.showToast({ title: '部分标记失败，正在刷新', icon: 'none' });
                    // 云函数已把「写成功条数」如实报回来，这里不能只弹个提示就完事：本地状态没跟着改，
                    // 用户看到的仍是旧的。重新拉一次标记，让显示收敛到云端真实状态。
                    setTimeout(() => { this.loadUserMarks(); }, 300);
                }
            },
            fail: err => {
                wx.hideLoading();
                console.error('批量标记云函数失败:', err);
                wx.showToast({ title: '网络错误，请重试', icon: 'none' });
            }
        });
    },

    onImageError(e) {
        const movieId = e.currentTarget.dataset.movieId;
        if (movieId) {
            this.tryFallbackImage(movieId);
        }
    },

    tryFallbackImage(movieId) {
        const movie = this.data.movies.find(m => String(m._id) === String(movieId));
        if (!movie) return;
        const placeholder = 'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMzAwIiBoZWlnaHQ9IjQ1MCIgdmlld0JveD0iMCAwIDMwMCA0NTAiIGZpbGw9Im5vbmUiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+CjxyZWN0IHdpZHRoPSIzMDAiIGhlaWdodD0iNDUwIiBmaWxsPSIjRjVGNUY1Ii8+CjxwYXRoIGQ9Ik0xNTAgMjAwTDEyMCAyNTBMMTUwIDMwMEwyMDAgMjUwTDE1MCAyMDBaIiBmaWxsPSIjQ0NDQ0NDIi8+Cjx0ZXh0IHg9IjE1MCIgeT0iMzUwIiB0ZXh0LWFuY2hvcj0ibWlkZGxlIiBmaWxsPSIjOTk5OTk5IiBmb250LXNpemU9IjE0Ij7lm77niYfmlrDpl7vnpL7kvJ08L3RleHQ+Cjwvc3ZnPgo=';
        const nextUrl = imageCacheManager.nextFallbackUrl(movie, movie.thumbCover || movie.cover, placeholder);
        if (nextUrl) this.updateMovieImage(movieId, nextUrl);
    },

    // 只更新展示字段 thumbCover，保留原始 cover（cloud://）不被污染，供海报/时间轴等复用
    updateMovieImage(movieId, imageUrl) {
        const targetId = String(movieId);
        const updates = {};
        this.data.movies.forEach((movie, mIdx) => {
            if (String(movie._id) !== targetId) return;
            updates[`movies[${mIdx}].thumbCover`] = imageUrl;
        });
        const aIdx = this.data.allMovies.findIndex(m => String(m._id) === targetId);
        if (aIdx >= 0) {
            updates[`allMovies[${aIdx}].thumbCover`] = imageUrl;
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
            title: `${this.data.cfg.title} - ${this.data.vocab.shareSuffix}`,
            path: `/pages/genericList/${this.data.annualList ? 'annual/annual' : 'list/list'}?${this.shareQuery()}`
        };
    },

    onShareTimeline() {
        trackShare(this.data.theme, 'timeline', this.route);
        if (this.data.cfg.custom && !this.data.isPublic) return { title: '标记吧', query: '' };
        return { title: `${this.data.cfg.title} - ${this.data.vocab.shareSuffix}`, query: this.shareQuery() };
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
