const markTimeline = require('../../../utils/markTimeline');
import DataLoader from '../../../utils/dataLoader';
import imageCacheManager from '../../../utils/imageCacheManager';
var adConfig = require('../../../utils/adConfig');
var { trackMark, trackShare } = require('../../../utils/track.js');
var adManager = require('../../../utils/adManager');
var grayBucket = require('../../../utils/grayBucket');
var subscribeConfig = require('../../../utils/subscribeConfig');
var userStore = require('../../../utils/userStore.js');
var markSync = require('../../../utils/markSync.js');

const SUBSCRIBE_BUCKET_PERCENT = 0; // 临时关闭订阅入口（access_token 链路问题待排查），代码完整保留，恢复时改回 100

Page({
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
        isBatchEditing: false,
        selectedMovieIds: [],
        loading: false,
        showAuthModal: false,
        customToast: '',
        customToastVisible: false,
        firstGuideDismissed: false,
        diaryTipVisible: false,
        diaryTipTitle: '',
        markSheetVisible: false,
        markSheetId: '',
        markSheetStatus: '',
        showSharePicker: false,
        subscribeBucketIn: false,
        doubanImportIn: false,
        tempAvatar: '',
        tempNickname: '',
        themeClass: '',
        statusBarHeight: 20,
        headerPadTop: 0,
        menuBtnHeight: 32,
        stickyTop: 0,
        navHeight: 64,
        navSolid: false,
        // 广告相关
        infeedSlots: {},
        adUnitIds: {
            movielist_infeed: adConfig.getAdUnitId('movielist_infeed') || '',
        },
    },

    onLoad() {
        if (!wx.cloud) {
            wx.showToast({ title: '请升级基础库', icon: 'none' });
            return;
        }
        // 沉浸式导航：导航条高度 = 胶囊底 + 胶囊与状态栏的间距（与微信原生导航同高），返回钮与胶囊同尺寸、同一行
        const savedTheme = getApp().globalData.theme || '';
        let statusBarHeight = 20, menuBtn = null;
        try { statusBarHeight = wx.getWindowInfo().statusBarHeight || 20; } catch (e) {}
        try { menuBtn = wx.getMenuButtonBoundingClientRect(); } catch (e) {}
        const valid = menuBtn && menuBtn.height > 0 && menuBtn.top >= statusBarHeight;
        const menuBtnHeight = valid ? menuBtn.height : 32;
        const navHeight = valid ? menuBtn.bottom + (menuBtn.top - statusBarHeight) : statusBarHeight + 44;
        this._navSolid = false;
        this.setData({
            statusBarHeight,
            headerPadTop: navHeight,
            menuBtnHeight,
            navHeight,
            stickyTop: navHeight,
            navSolid: false,
            themeClass: savedTheme
        });
        this.checkLoginStatus();
        this._onGrayConfig = () => this.checkLoginStatus();
        adConfig.onRemoteApplied(this._onGrayConfig);
        this.loadAllMovies();
        this.initAds();
        this.setNavBarColor(savedTheme);
    },

    // 下拉刷新 - 强制绕过缓存
    async onPullDownRefresh() {
        await this.loadAllMovies(true);
        wx.stopPullDownRefresh();
    },

    onShow() {
        this._timelineGroup = null;
        const currentTheme = getApp().globalData.theme || '';
        if (this.data.themeClass !== currentTheme) {
            this.setData({ themeClass: currentTheme });
        }
        this.checkLoginStatus();
        this.setNavBarColor(currentTheme);
        // 从豆瓣导入页回来：标记变了，重拉一次
        const app = getApp();
        if (app.globalData.doubanImportDirty && this.data.allMovies.length) {
            app.globalData.doubanImportDirty = false;
            this.loadUserMarks();
        }
    },

    onOpenDoubanImport() {
        // 导入的标记要落到登录用户名下、回来后列表才读得到：未登录先引导登录（和订阅 / 分享同一套提示）
        if (!this.hasLogin()) {
            wx.showToast({ title: '请先完成登录', icon: 'none' });
            this.onGetUserProfile();
            return;
        }
        wx.navigateTo({ url: '/pages/doubanImport/index' });
    },

    // 沉浸式导航下只决定状态栏文字颜色：四套头图都是浅色、标题用深色，状态栏统一黑字
    setNavBarColor() {
        wx.setNavigationBarColor({ frontColor: '#000000', backgroundColor: '#ffffff', animation: { duration: 0 } });
    },

    // 滚过头图上半部分后导航变实底并显示标题；只在状态翻转时 setData，避免滚动时频繁渲染
    onPageScroll(e) {
        const solid = e.scrollTop > 60;
        if (solid === this._navSolid) return;
        this._navSolid = solid;
        this.setData({ navSolid: solid });
    },

    // 有上一页就返回；从分享卡片 / 扫码直接打开时没有上一页，回首页
    onNavBack() {
        if (getCurrentPages().length > 1) wx.navigateBack();
        else this.onBackHome();
    },

    onUnload() {
        if (this._toastTimer) clearTimeout(this._toastTimer);
        if (this._diaryTipTimer) clearTimeout(this._diaryTipTimer);
        if (this._onGrayConfig) adConfig.offRemoteApplied(this._onGrayConfig);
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

    // 「从豆瓣导入」入口灰度：本地默认 0，放量走云端 app_config.grayRollout.douban_import。
    // 未登录用户也按设备 openid 判（app 启动时就拉了 openid，不依赖登录资料），点击时再引导登录
    inDoubanImportGray(openid) {
        // 全量（100）不需要 openid：一进页面就显示，不等设备 openid 拉回来
        if (adConfig.getGrayPercentage('douban_import') >= 100) return true;
        return !!openid && (adConfig.isForcedIntoGray('douban_import', openid)
            || grayBucket.isInBucket(openid, adConfig.getGrayPercentage('douban_import')));
    },

    checkLoginStatus() {
        const userInfo = this.getStoredUserInfo();
        if (userInfo) {
            const openid = userInfo._openid || '';
            this.setData({
                userInfo,
                openid,
                pendingOpenid: '',
                subscribeBucketIn: grayBucket.isInBucket(openid, SUBSCRIBE_BUCKET_PERCENT),
                doubanImportIn: this.inDoubanImportGray(openid)
            });
        } else {
            const deviceOpenid = (getApp().globalData && getApp().globalData.openid) || '';
            this.setData({ userInfo: null, openid: '', subscribeBucketIn: false, doubanImportIn: this.inDoubanImportGray(deviceOpenid) });
        }
    },

    onTapSubscribeNewEntry() {
        this._requestSubscribe('top250NewEntry');
    },

    onTapSubscribeRankChange() {
        this._requestSubscribe('top250RankChange');
    },

    _requestSubscribe(templateKey) {
        if (!this.hasLogin()) {
            wx.showToast({ title: '请先完成登录', icon: 'none' });
            this.onGetUserProfile();
            return;
        }
        const templateId = subscribeConfig.getTemplateId(templateKey);
        if (!templateId) {
            wx.showToast({ title: '功能即将开放', icon: 'none' });
            return;
        }
        wx.requestSubscribeMessage({
            tmplIds: [templateId],
            success: (res) => {
                if (res[templateId] !== 'accept') {
                    wx.showToast({ title: '已取消', icon: 'none' });
                    return;
                }
                wx.cloud.callFunction({
                    name: 'subscribeMessage',
                    data: { topic: templateKey, theme: 'douban', templateId, accepted: true }
                }).then((cloudRes) => {
                    const ok = cloudRes && cloudRes.result && cloudRes.result.success;
                    wx.showToast({
                        title: ok ? '已开启提醒' : '开启失败',
                        icon: ok ? 'success' : 'none'
                    });
                }).catch(() => {
                    wx.showToast({ title: '网络异常，稍后重试', icon: 'none' });
                });
            },
            fail: () => {
                wx.showToast({ title: '订阅未开启', icon: 'none' });
            }
        });
    },

    onShareTap() {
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
                    wx.navigateTo({
                        url: `/pages/douban/share/share?type=${type}`,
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
            const { movies, marks } = await DataLoader.loadMoviesData('douban', openid, forceRefresh);

            const allMovies = movies.map(m => ({
                ...m,
                _id: String(m._id),
                // thumbCover：优先取 originalCover（原始 douban URL）转缩略图，cover 保留用于海报生成
                thumbCover: imageCacheManager.getThumbnailUrl(m.originalCover || m.coverUrl || m.cover, 'list')
            }));
            this.data.allMovies = allMovies;
            this.data.allCount = allMovies.length;

            const { markStatusMap, markDateMap, markRecordIdMap, watchedIds, wishIds, stats } = DataLoader.processMarks(marks, allMovies);

            this.setData({
                markStatusMap, markDateMap, markRecordIdMap, watchedIds, wishIds,
                watchedCount: stats.watched, wishCount: stats.wish,
                unwatchedCount: stats.unwatched, allCount: allMovies.length,
                ...this.buildWatchedProgress(stats.watched, allMovies.length),
                allMovies, movies: allMovies
            }, () => {
                this.updateFilteredMovies();
                wx.hideNavigationBarLoading();
            });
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
                ...this.buildWatchedProgress(0, 0)
            });
            wx.showToast({ title: '暂无数据或加载失败', icon: 'none' });
            wx.hideNavigationBarLoading();
        }
    },

    // ─── 仅刷新标记（登录后调用，不重复拉取电影列表）───
    async loadUserMarks() {
        const openid = this.getActiveOpenid();
        if (!openid) return;
        wx.showNavigationBarLoading();
        try {
            const { marks } = await DataLoader.loadMoviesData('douban', openid, false);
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

    updateFilteredMovies() {
        const { allMovies, markStatusMap, activeTab } = this.data;
        let movies = [];
        if (activeTab === 0) movies = allMovies;
        else if (activeTab === 1) movies = allMovies.filter(m => markStatusMap[m._id] === 'watched');
        else if (activeTab === 2) movies = allMovies.filter(m => markStatusMap[m._id] === 'wish');
        else if (activeTab === 3) movies = allMovies.filter(m => !markStatusMap[m._id]);
        movies = movies.map(movie => ({ ...movie, checked: this.data.selectedMovieIds.includes(String(movie._id)) }));
        this.setData({ movies });
    },

    onTabChange(e) {
        const idx = Number(e.currentTarget.dataset.idx);
        this.setData({ activeTab: idx, isBatchEditing: false, selectedMovieIds: [] }, this.updateFilteredMovies);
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
        const movieId = String(e.currentTarget.dataset.id);
        const type = e.currentTarget.dataset.type;
        if (!movieId || !type) { wx.showToast({ title: '数据不完整', icon: 'none' }); return; }
        this.setMark(movieId, type);
    },

    // 点击已标记的标签 → 打开纠正弹窗（已看/想看/没看过）
    onOpenMarkSheet(e) {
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
        const status = e.currentTarget.dataset.status || '';
        const movieId = this.data.markSheetId;
        this.setData({ markSheetVisible: false });
        if (movieId) this.setMark(movieId, status);
    },

    onCloseMarkSheet() { this.setData({ markSheetVisible: false }); },

    // 统一标记入口：targetStatus 为 'watched'|'wish'|''（''=没看过=取消标记）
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
        if (currentStatus === targetStatus) return;

        trackMark('douban', targetStatus || 'unmark', 'single', 1); // 埋点：单标记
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

        if (!targetStatus) {
            this.clearSingleMarkLocally(movieId);
            this.showCustomToast('已取消标记');
            // 取消标记一律按 (id, openid) 删**全部**匹配记录，不走 doc(existingRecordId) 只删一条。
            // 历史上 batchUpdateMarks/batchUpdateBookMarks 的 _.in 没分片、被 .get() 默认 100 条上限
            // 静默截断，给批量标过 100+ 条的用户造出过重复记录。只删一条的话旧记录留在库里，下次
            // 加载又被读回来 —— 表现就是「取消不掉、标记复活，状态还可能变回旧的」。删全部顺手把
            // 这些历史重复清干净，且不需要单独跑清理脚本。
            const persist = markSync.save(movieId, '');
            persist.then(() => {
                markTimeline.record(this, 'douban', 'unmark', [movieId]);
                // 跨榜单同步：其他榜单里的同一部电影也一并取消。fire-and-forget，
                // 失败不影响本次取消（详见 utils/markSync.js）
                markSync.sync(movieId, '');
            }).catch(err => {
                console.error('取消标记失败:', err);
                this.restoreSingleMarkLocally(movieId, snapshot);
                wx.showToast({ title: '取消失败，请重试', icon: 'none' });
            }).finally(() => { delete this._pendingMarkMap[movieId]; });
            return;
        }

        const prevWatchedCount = this.data.watchedCount || 0;
        const now = new Date().toISOString();
        this.applySingleMarkLocally(movieId, targetStatus, now, existingRecordId);
        this.showCustomToast(targetStatus === 'watched' ? '✓ 已标记为已看' : '✓ 已标记为想看');
        if (targetStatus === 'watched') {
            this._afterSingleWatched(movieId, prevWatchedCount);
        }

        // 改已有标记走云函数：这条可能是云函数写的，小程序端改不动（见 utils/markSync.js）
        const persist = existingRecordId
            ? markSync.save(movieId, targetStatus)
            : db.collection('Marks').add({ data: { movieId, openid, status: targetStatus, marked_at: now } });

        persist.then(res => {
            markTimeline.record(this, 'douban', targetStatus, [movieId]);
            // 跨榜单同步：其他榜单里的同一部电影设成同一状态
            markSync.sync(movieId, targetStatus);
            if (!existingRecordId && res && res._id) {
                this.setData({ markRecordIdMap: { ...this.data.markRecordIdMap, [movieId]: res._id } });
            }
        }).catch(err => {
            console.error('标记失败:', err);
            this.restoreSingleMarkLocally(movieId, snapshot);
            wx.showToast({ title: '标记失败，请重试', icon: 'none' });
        }).finally(() => {
            delete this._pendingMarkMap[movieId];
        });
    },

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
            wx.showToast({ title: '请选择电影', icon: 'none' }); return;
        }
        this.batchUpdateMarks(this.data.selectedMovieIds, 'watched');
    },

    onBatchWish() {
        if (this.data.selectedMovieIds.length === 0) {
            wx.showToast({ title: '请选择电影', icon: 'none' }); return;
        }
        this.batchUpdateMarks(this.data.selectedMovieIds, 'wish');
    },

    onBatchUnwatch() {
        if (this.data.selectedMovieIds.length === 0) {
            wx.showToast({ title: '请选择电影', icon: 'none' }); return;
        }
        // 批量取消会经 movie_alias 扩散到其他榜单里的同一部影片——误点一次的代价从「毁掉当前榜单」
        // 变成「毁掉全部榜单」，而且没有撤销。批量标记是加法不用拦，取消必须二次确认。
        const ids = this.data.selectedMovieIds;
        wx.showModal({
            title: '确认取消标记',
            content: '将取消 ' + ids.length + ' 部影片的标记，其他榜单中的同一部影片也会一并取消，且无法撤销。',
            confirmText: '确认取消',
            confirmColor: '#E64340',
            success: (res) => { if (res.confirm) this.batchUpdateMarks(ids, 'unwatched'); }
        });
    },

    // ─── 批量标记：一次云函数调用代替 N*2 次直接 DB 操作 ───
    batchUpdateMarks(movieIds, status) {
        const openid = this.getActiveOpenid();
        if (!openid) { wx.showToast({ title: '请先登录', icon: 'none' }); return; }

        trackMark('douban', status, 'batch', movieIds.length); // 埋点：批量标记
        wx.showLoading({ title: '批量更新中...' });
        wx.cloud.callFunction({
            name: 'batchUpdateMarks',
            data: { movieIds, status, openid },
            success: res => {
                wx.hideLoading();
                const savedIds = res.result && (res.result.succeededIds || (res.result.success ? movieIds : [])) || [];
                if (savedIds.length) markTimeline.record(this, 'douban', status, savedIds, 'batch');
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
        if (movie && movie.originalCover && movie.cover !== movie.originalCover) {
            this.updateMovieImage(movieId, movie.originalCover);
        } else {
            this.updateMovieImage(movieId, 'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMzAwIiBoZWlnaHQ9IjQ1MCIgdmlld0JveD0iMCAwIDMwMCA0NTAiIGZpbGw9Im5vbmUiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+CjxyZWN0IHdpZHRoPSIzMDAiIGhlaWdodD0iNDUwIiBmaWxsPSIjRjVGNUY1Ii8+CjxwYXRoIGQ9Ik0xNTAgMjAwTDEyMCAyNTBMMTUwIDMwMEwyMDAgMjUwTDE1MCAyMDBaIiBmaWxsPSIjQ0NDQ0NDIi8+Cjx0ZXh0IHg9IjE1MCIgeT0iMzUwIiB0ZXh0LWFuY2hvcj0ibWlkZGxlIiBmaWxsPSIjOTk5OTk5IiBmb250LXNpemU9IjE0Ij7lm77niYfmlrDpl7vnpL7kvJ08L3RleHQ+Cjwvc3ZnPgo=');
        }
    },

    // 只对命中的下标做定点 setData，避免把 250 条电影数组整体回传给视图层
    updateMovieImage(movieId, imageUrl) {
        const targetId = String(movieId);
        const updates = {};
        const mIdx = this.data.movies.findIndex(m => String(m._id) === targetId);
        if (mIdx >= 0) {
            updates[`movies[${mIdx}].cover`] = imageUrl;
            updates[`movies[${mIdx}].thumbCover`] = imageUrl;
        }
        const aIdx = this.data.allMovies.findIndex(m => String(m._id) === targetId);
        if (aIdx >= 0) {
            updates[`allMovies[${aIdx}].cover`] = imageUrl;
            updates[`allMovies[${aIdx}].thumbCover`] = imageUrl;
        }
        if (Object.keys(updates).length) this.setData(updates);
    },

    onDismissFirstGuide() {
        this.setData({ firstGuideDismissed: true });
    },

    _afterSingleWatched(movieId, prevWatchedCount) {
        const movie = (this.data.allMovies || []).find(m => String(m._id) === String(movieId));
        const nextWatched = prevWatchedCount + 1;
        // 新客首次标满 5 部：给一次轻量成就弹窗，引导生成第一张海报
        if (prevWatchedCount < 5 && nextWatched >= 5) {
            let done = false;
            try { done = !!wx.getStorageSync('doubanFirst5Done'); } catch (e) {}
            if (!done) {
                try { wx.setStorageSync('doubanFirst5Done', 1); } catch (e) {}
                setTimeout(() => {
                    wx.showModal({
                        title: '🎉 已标记 5 部经典电影',
                        content: '已经可以生成你的第一张豆瓣 TOP250 观影海报啦，去看看效果吧？',
                        confirmText: '生成海报',
                        cancelText: '继续标记',
                        success: (res) => { if (res.confirm) this.onShareTap(); }
                    });
                }, 400);
                return;
            }
        }
        // 榜单联动每日电影：底部轻量条引导顺手记入今日观影日记（5 秒自动收起，不阻挡滚动）
        if (movie && movie.title) {
            this._diaryTipMovie = movie;
            if (this._diaryTipTimer) clearTimeout(this._diaryTipTimer);
            this.setData({ diaryTipVisible: true, diaryTipTitle: movie.title });
            this._diaryTipTimer = setTimeout(() => {
                this.setData({ diaryTipVisible: false });
            }, 5000);
        }
    },

    onCloseDiaryTip() {
        if (this._diaryTipTimer) clearTimeout(this._diaryTipTimer);
        this.setData({ diaryTipVisible: false });
    },

    onGoDailyMovieAdd() {
        const movie = this._diaryTipMovie;
        this.onCloseDiaryTip();
        if (!movie) return;
        const app = getApp();
        app.globalData.dailyMoviePrefill = {
            doubanId: String(movie.doubanId || movie._id || '').replace(/\D/g, ''),
            title: movie.title || '',
            year: movie.year || '',
            director: movie.director || '',
            posterUrl: movie.cover || movie.originalCover || '',
            rating: movie.rating || 0
        };
        wx.navigateTo({ url: '/pages/daily/movie/add' });
    },

    onShareAppMessage() {
        trackShare('douban', 'appmsg', this.route);
        const n = this.data.watchedCount || 0;
        return {
            title: n > 0 ? `我看过豆瓣电影 TOP250 里的 ${n} 部，你看过几部？` : '豆瓣电影TOP250 - 记录你的观影旅程',
            path: '/pages/douban/list/list'
        };
    },

    onShareTimeline() {
        trackShare('douban', 'timeline', this.route);
        const n = this.data.watchedCount || 0;
        return { title: n > 0 ? `我看过豆瓣电影 TOP250 里的 ${n} 部，你看过几部？` : '豆瓣电影TOP250 - 记录你的观影旅程', query: '' };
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
