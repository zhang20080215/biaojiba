const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('node:assert/strict'), cp = require('child_process'), os = require('os');
const fixture = require('./navigation-fixture.cjs');
const root = path.resolve(__dirname, '..');
const compilerRoot = process.env.WECHAT_COMPILER_DIR || 'D:/Program Files (x86)/Tencent/wechatdev/resources/app.asar.unpacked/node_modules/wcc-exec';
const output = path.join(os.tmpdir(), 'xiaobiaoji-navigation-' + process.pid + '.js');
const cssOutput = output + '.css';
const routes = ['category/category','discover/index','records/index','profile/index'];
function compile(binary, args) {
  const r = cp.spawnSync(path.join(compilerRoot,binary), args, { cwd:root, encoding:'utf8', windowsHide:true });
  if (r.error || r.status !== 0) throw r.error || new Error(r.stderr || r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
}
function nodes(tree) { return typeof tree === 'object' && tree ? [tree].concat((tree.children || []).flatMap(nodes)) : []; }
async function main() {
  compile('wcc.exe', ['-o',output, ...routes.map(p => 'pages/' + p + '.wxml'), 'templates/hub.wxml','templates/hub-overlays.wxml']);
  compile('wcsc.exe', ['-o',cssOutput, ...routes.map(p => 'pages/' + p + '.wxss'), 'styles/hub.wxss','styles/annual.wxss','styles/hub-icons.wxss','styles/hub-legacy.wxss','styles/theme.wxss','app.wxss']);
  const errors = [], sandbox = { window: {}, console: { log: e => errors.push(e), warn: e => errors.push(e) } };
  vm.createContext(sandbox); vm.runInContext(fs.readFileSync(output,'utf8'),sandbox);
  for (const [index,kind] of ['home','discover','records','profile'].entries()) {
    for (const options of [{}, { partial:true }, { theme:'' }, { theme:'theme-gold' }, { theme:'theme-sand' }, { offline:true, empty:true }]) {
      const f = fixture(kind,options); f.page.onLoad(); f.page.onShow(); await new Promise(resolve => setImmediate(resolve));
      const render = sandbox.$gwx('pages/' + routes[index] + '.wxml');
      const tree = render(f.page.data);
      const all = nodes(tree);
      // 记录页左上角标题压在沉浸式海报上（rx-hero-brand），其余三页是普通标题栏（hub-brand）
      assert.ok(all.some(n => n.attr && n.attr.class === (kind === 'records' ? 'rx-hero-brand' : 'hub-brand')), kind + ' title');
      if (kind === 'home') {
        assert.ok(!all.some(n => n.attr?.class === 'hub-annual-source'));
        const annual = nodes(render({ ...f.page.data, showAnnualBanner: true }));
        for (const state of [all, annual]) {
          const awards = state.filter(n => n.attr?.['data-module'] === 'annualList');
          assert.equal(awards.length, 1);
          assert.equal(awards[0].attr.bindtap, 'onOpenAnnualList');
          assert.ok(nodes(awards[0]).some(n => n.attr?.class === 'hub-annual-action'));
        }
        assert.ok(annual.some(n => n.attr?.class === 'hub-annual-main' && n.attr.bindtap === 'onOpenAnnualReport'));
        const sources = annual.filter(n => n.attr?.class === 'hub-annual-source');
        assert.deepEqual(sources.map(n => n.attr['data-source']), ['douban_movie', 'douban_book', 'weread', 'daily_movie', 'daily_read']);
        assert.ok(sources.every(n => n.attr.bindtap === 'onOpenAnnualReport'));
        assert.equal(all.filter(n => n.attr && n.attr.class === 'hub-card exposure-card').length, options.offline ? 10 : 0, 'offline fallback renders card grid');
        const allRows = all.filter(n => n.attr && n.attr.class === 'hub-popular-row exposure-card');
        const popular = allRows.filter(n => n.attr['data-module'] === 'popular');
        const latest = allRows.filter(n => n.attr['data-module'] === 'new');
        assert.equal(popular.length, options.offline ? 0 : options.partial ? 12 : 10, 'partial rankings retain two unranked entrances');
        assert.equal(latest.length, 6, 'newThemes renders 6 rows in 2x3 horizontal columns');
        for (const domainId of ['awards', 'tv', 'anime', 'reading', 'travel']) {
          assert.ok(allRows.some(n => n.attr['data-module'] === 'domain_' + domainId), 'home renders domain shelf: ' + domainId);
        }
        const awardIds = allRows.filter(n => n.attr['data-module'] === 'domain_awards').map(n => n.attr['data-id']);
        assert.ok(awardIds.includes('oscar_movies') && awardIds.includes('palme_dor_movies'), 'awards shelf includes Oscar and Palme dOr');
        assert.ok(!awardIds.includes('douban_movies') && !awardIds.includes('imdb_movies'), 'awards shelf excludes non-award general movie rankings');
        f.page.onSelectAwardFilter({ currentTarget: { dataset: { id: 'cannes' } } });
        const cannesIds = nodes(render(f.page.data)).filter(n => n.attr && n.attr['data-module'] === 'domain_awards').map(n => n.attr['data-id']);
        assert.deepEqual(cannesIds, ['palme_dor_movies'], 'selecting 戛纳 filters awards shelf to Palme dOr');
        f.page.onSelectAwardFilter({ currentTarget: { dataset: { id: 'all' } } });
        // 首页中段原生广告位：插在「影展与奖项」和「剧集」之间，加载完成加 ready，失败隐藏
        f.page.setData({ showNativeAd: true, nativeAdReady: false, 'adUnitIds.category_native': 'adunit-mid' });
        let midStr = JSON.stringify(render(f.page.data));
        assert.ok(midStr.indexOf('影展与奖项') < midStr.indexOf('hub-mid-ad') && midStr.indexOf('hub-mid-ad') < midStr.indexOf('"剧集"'), 'category_native sits between 影展与奖项 and 剧集');
        assert.ok(!midStr.includes('hub-mid-ad-ready'), 'no ready class before load');
        f.page.onNativeAdLoad();
        assert.ok(JSON.stringify(render(f.page.data)).includes('hub-mid-ad-ready'), 'adds ready class on load');
        f.page.onNativeAdError();
        assert.ok(!JSON.stringify(render(f.page.data)).includes('hub-mid-ad'), 'hides mid ad on error');
        if (!options.offline) {
          f.page.onSwitchHotTab({ currentTarget: { dataset: { tab: 'recent' } } });
          const switchedPopular = nodes(render(f.page.data)).filter(n => n.attr && n.attr.class === 'hub-popular-row exposure-card' && n.attr['data-module'] === 'popular');
          assert.equal(switchedPopular.length, 6, 'switching TOP to 最近热门 renders 6 ranked rows');
          f.page.onSwitchHotTab({ currentTarget: { dataset: { tab: 'total' } } });
        }
        if (options.partial) {
          assert.ok(popular.some(n=>n.attr['data-id']==='douban_movies'));
          assert.ok(popular.some(n=>n.attr['data-id']==='imdb_movies'));
          assert.ok(JSON.stringify(tree).includes('人数暂未更新'));
        }
        // 搜索下方 tips 条：紧跟搜索行；未生效 = 文案 + 「看视频」按钮，生效中 = 只剩到期提示
        f.page.setData({showAdFreeTip:true, adFreePassUntilText:''});
        let tn = nodes(render(f.page.data));
        const searchIdx = tn.findIndex(n => n.attr && n.attr.class === 'hub-hero-search-row');
        const tipIdx = tn.findIndex(n => n.attr && (n.attr.class || '').startsWith('hub-adfree-tip'));
        assert.ok(searchIdx >= 0 && tipIdx > searchIdx, 'tip sits right under the search row');
        assert.ok(tn.slice(searchIdx + 1, tipIdx).every(n => searchIdx < tipIdx && !(n.attr && (n.attr.class || '').startsWith('hub-section'))));
        let tipText = JSON.stringify(tn[tipIdx]);
        assert.ok(tipText.includes('看一次广告，30 分钟无页面广告') && tipText.includes('onWatchAdFreeVideo'));
        const helpOf = node => (node.children || []).filter(c => c.attr && c.attr.class === 'hub-adfree-help');
        assert.equal(helpOf(tn[tipIdx]).length, 1, 'question mark in the offer state');
        assert.equal(helpOf(tn[tipIdx])[0].attr.bindtap, 'onAdFreeHelp');
        const kids = tn[tipIdx].children.map(c => c.attr && c.attr.class);
        assert.ok(kids.indexOf('hub-adfree-help') < kids.indexOf('hub-adfree-btn'), 'question mark sits before the 看视频 button');
        f.page.setData({adFreePassUntilText:'14:32'});
        tn = nodes(render(f.page.data)); tipText = JSON.stringify(tn.find(n => n.attr && (n.attr.class || '').startsWith('hub-adfree-tip')));
        assert.ok(tipText.includes('页面广告已关闭至 14:32') && !tipText.includes('onWatchAdFreeVideo'));
        assert.equal(helpOf(tn.find(n => n.attr && (n.attr.class || '').startsWith('hub-adfree-tip'))).length, 1, 'question mark while the pass runs');
        f.page.setData({showAdFreeTip:false, adFreePassUntilText:''});
        assert.ok(!nodes(render(f.page.data)).some(n => n.attr && (n.attr.class || '').startsWith('hub-adfree-tip')));
        const rendered = JSON.stringify(tree);
        assert.ok(!rendered.includes('hub-flagship'), 'returning users do not see Douban flagship card above daily');
        f.page.setData({ showFlagship: true });
        const newUserRendered = JSON.stringify(render(f.page.data));
        assert.ok(newUserRendered.includes('hub-flagship') && newUserRendered.includes('影迷必标'), 'new users see Douban TOP250 flagship card at top');
        assert.ok(newUserRendered.indexOf('hub-flagship') < newUserRendered.indexOf('每日标记'));
        f.page.setData({ showFlagship: false });
        assert.ok(rendered.indexOf('每日标记') < rendered.indexOf(options.offline ? '精选榜单' : '榜单标记TOP'));
        assert.ok(rendered.indexOf(options.offline ? '精选榜单' : '榜单标记TOP') < rendered.indexOf('最新上线'));
        assert.ok(rendered.includes('hub-games-strip'), 'games are collapsed into a compact 3-col strip');
        assert.ok(rendered.includes('hub-daily') && !rendered.includes('hub-daily-duo') && !rendered.includes('hub-daily-pills') && rendered.includes('每日电影') && rendered.includes('每日读书') && rendered.includes('每日运动') && rendered.includes('每日喝水') && rendered.includes('每日步数') && rendered.includes('每日早睡'), 'daily check-ins render in the 4-col icon grid without subtitles');
        assert.ok(rendered.includes('全部打卡'), 'daily section links to full daily check-in list in discover');
        assert.ok(!rendered.includes('儿童生长发育评估'), 'child growth is hidden');
        assert.ok(rendered.includes('许愿来自'));
        assert.ok(!rendered.includes('探索这份清单'));
        assert.ok(!rendered.includes('继续标记'));
        assert.ok(!all.some(n => n.attr && n.attr.class === 'hub-eyebrow'), 'home has no subtitle');
        const covers = all.filter(n => n.attr && ['hub-cover', 'hub-popular-cover'].includes(n.attr.class));
        const wishes = all.filter(n => n.attr && n.attr.class === 'hub-wish-from');
        assert.equal(covers.flatMap(nodes).filter(n => n.attr && n.attr.class === 'hub-wish-from').length, wishes.length, 'all wish attribution lives on the cover');
        for (const card of all.filter(n => n.attr && ['hub-card exposure-card', 'hub-popular-row exposure-card'].includes(n.attr.class))) {
          const titles = nodes(card).filter(n => n.attr && n.attr.class === 'hub-title-scroll');
          assert.equal(titles.length, 1, 'every list title has its own horizontal scroll container');
          assert.equal(titles[0].tag, 'wx-scroll-view');
        }
      }
      if (kind === 'profile' && !options.offline) assert.ok(JSON.stringify(tree).includes('已看 32 / 250'));
      if (kind === 'records' && !options.empty) assert.ok(JSON.stringify(tree).includes('看过《肖申克的救赎》，想看《霸王别姬》'));
      if (kind === 'records') {
        const openTree = JSON.stringify(render(f.page.data));
        assert.ok(openTree.includes('rx-hero-bg') && openTree.includes('rx-hero-shuffle') && openTree.includes('rx-profile-avatar') && !openTree.includes('rx-hero-date') && !openTree.includes('rx-me') && openTree.includes('journal-timeline') && (options.empty || (openTree.includes('journal-axis-node') && openTree.includes('journal-card-foot'))) && !openTree.includes('journal-summary-card') && !openTree.includes('moments-cover') && !openTree.includes('朋友圈'), 'open records: poster hero with shuffle + left-aligned circular avatar + side-rail timeline');
        const locked = fixture('records', { ...options, recordsLocked: true }); locked.page.onLoad(); locked.page.onShow(); await new Promise(resolve => setImmediate(resolve));
        const lockedTree = JSON.stringify(render(locked.page.data));
        assert.ok(lockedTree.includes('records-mask'), 'locked records shows the gray mask');
        assert.ok(lockedTree.includes('按时间轴翻阅') && lockedTree.includes('属于你的标记手账'), 'locked records shows the slogan');
        assert.ok(!lockedTree.includes('朋友圈'), 'locked records never mentions Moments');
        assert.ok(lockedTree.includes('期待上线'), 'locked records shows the wish-like button');
        assert.ok(lockedTree.includes('肖申克的救赎'), 'locked records keeps the demo feed underneath');
        assert.ok(!openTree.includes('records-mask'), 'open records has no mask');
        // 第 5 条广告位：不足 4 条不挂，满 4 条后挂在第 4 条记录之后（第 5 槽位），加载完成加 is-ready，失败隐藏
        if (!options.empty && !options.offline) {
          const origRows = f.page.data.timelineRows;
          f.page.setData({ showRecordsAd: true, recordsAdReady: false, 'adUnitIds.records_infeed_native': 'adunit-records' });
          assert.equal(nodes(render(f.page.data)).filter(n => n.tag === 'wx-ad-custom').length, 0, 'under 4 rows: no records ad');
          const fiveRows = [0, 1, 2, 3, 4].map(i => ({ ...origRows[0], id: 'r_' + i }));
          f.page.setData({ timelineRows: fiveRows });
          let entries = nodes(render(f.page.data)).filter(n => n.attr && (n.attr.class || '').includes('journal-entry'));
          assert.equal(entries.length, 6, '5 records + 1 ad entry');
          assert.ok((entries[4].attr.class || '').includes('journal-ad-entry'), 'ad sits at the 5th slot (after 4th record)');
          assert.equal(nodes(entries[4]).find(n => n.tag === 'wx-ad-custom').attr.unitId, 'adunit-records');
          f.page.onRecordsAdLoad();
          assert.ok(nodes(render(f.page.data)).some(n => n.attr && (n.attr.class || '').includes('journal-ad-entry is-ready')));
          f.page.onRecordsAdError();
          assert.equal(nodes(render(f.page.data)).filter(n => n.tag === 'wx-ad-custom').length, 0, 'error hides records ad');
          f.page.setData({ timelineRows: origRows });
        }
        if (process.env.HUB_PREVIEW_DIR && !options.offline) {
          // 预览：带一次点赞迸发，页面加载时动画播放一遍
          locked.page.onWishLike(); locked.page.onWishLike(); locked.page.onWishLike();
          fs.mkdirSync(process.env.HUB_PREVIEW_DIR,{recursive:true});
          fs.writeFileSync(path.join(process.env.HUB_PREVIEW_DIR,'records-locked-' + (options.theme || (options.theme === '' ? 'theme-pink' : 'theme-green')) + '.json'),JSON.stringify(render(locked.page.data)));
        }
      }
      if (kind === 'discover') {
        f.page.onDiscoverSection({currentTarget:{dataset:{section:'daily'}}});
        const dailyTree = render(f.page.data);
        assert.equal(nodes(dailyTree).filter(n => n.attr && n.attr.class === 'hub-daily-card').length,require('../utils/themeCatalog').filter(t => t.category === 'daily' && !t.hidden).length);
        assert.equal(nodes(dailyTree).filter(n => n.attr && n.attr.class === 'hub-card exposure-card').length,0);
        if (process.env.HUB_PREVIEW_DIR && !options.offline) {
          fs.mkdirSync(process.env.HUB_PREVIEW_DIR,{recursive:true});
          fs.writeFileSync(path.join(process.env.HUB_PREVIEW_DIR,'discover-daily-' + (options.theme || (options.theme === '' ? 'theme-pink' : 'theme-green')) + '.json'),JSON.stringify(dailyTree));
        }
        // 标签下广告：独立卡片紧跟在标签后面，渲染出来之前不描边，失败后整块消失
        f.page.setData({discoverSection:'lists', showDiscoverAd:true, discoverAdReady:false, 'adUnitIds.discover_tab_native':'adunit-tab'});
        let adNodes = nodes(render(f.page.data));
        const tabsIndex = adNodes.findIndex(n => n.attr && n.attr.class === 'hub-major-tabs');
        const adIndex = adNodes.findIndex(n => n.attr && (n.attr.class || '').startsWith('hub-tab-ad'));
        assert.ok(tabsIndex >= 0 && adIndex > tabsIndex, 'ad follows the section tabs');
        assert.equal(adNodes[adIndex].attr.class.trim(), 'hub-tab-ad');
        assert.ok(adNodes.slice(tabsIndex + 1, adIndex).every(n => n.tag !== 'wx-view' || n.attr['data-section']), 'nothing sits between the tab line and the ad');
        assert.equal(adNodes[adIndex].children[0].tag, 'wx-ad-custom'); assert.equal(adNodes[adIndex].children[0].attr.unitId, 'adunit-tab');
        f.page.setData({discoverAdReady:true});
        adNodes = nodes(render(f.page.data));
        assert.ok(adNodes.some(n => n.attr && n.attr.class === 'hub-tab-ad hub-tab-ad-ready'));
        f.page.setData({showDiscoverAd:false, discoverAdReady:false});
        adNodes = nodes(render(f.page.data));
        assert.ok(!adNodes.some(n => n.attr && (n.attr.class || '').startsWith('hub-tab-ad')));
        assert.ok(adNodes.some(n => n.attr && n.attr.class === 'hub-major-tabs'), 'tabs markup does not change with the ad');
        // 自定义分区：仅展示标准影单与书单（不含个人年度影单入口）
        f.page.setData({discoverSection:'custom', customState:'loading'});
        assert.equal(nodes(render(f.page.data)).filter(n => (n.attr?.class || '').split(' ').includes('hub-custom-card')).length,2);
        const { buildCards } = require('../pages/customList/common.js');
        f.page.setData({customState:'ready', customCards:buildCards([
          {_id:'l1',type:'movie',title:'周末片单',description:'周末窝在家里看',count:3,covers:['cloud://a.jpg','cloud://b.jpg']}
        ]).filter(c => c.format !== 'annual')});
        const customTree = render(f.page.data), customNodes = nodes(customTree), customText = JSON.stringify(customTree);
        assert.equal(customNodes.filter(n => (n.attr?.class || '').split(' ').includes('hub-custom-card')).length,2);
        assert.equal(customNodes.filter(n => n.attr?.class === 'hub-custom-card annual-page').length,0);
        assert.equal(customNodes.filter(n => n.attr && n.attr.class === 'hub-custom-cover').length,2);
        assert.ok(customText.includes('周末片单') && customText.includes('周末窝在家里看') && customText.includes('创建书单') && customText.includes('管理影单'));
        assert.ok(customText.includes('标准影单') && !customText.includes('创建个人年度影单'));
        assert.ok(!customNodes.some(n => n.attr?.bindtap === 'onCustomCreate' && n.attr['data-key'] === 'annual'));
        assert.equal(customNodes.filter(n => n.attr && n.attr.class === 'hub-muted hub-custom-desc').length,1);
        assert.equal(customNodes.filter(n => n.attr && n.attr.class === 'hub-search').length,0);
        f.page.setData({customState:'error', customError:'网络异常，请重试'});
        assert.ok(JSON.stringify(render(f.page.data)).includes('重新加载'));
        assert.equal(nodes(render(f.page.data)).filter(n => (n.attr?.class || '').split(' ').includes('hub-custom-card')).length,0);
        f.page.setData({discoverSection:'lists'});
      }
      if (kind === 'profile') {
        // 头像卡下广告：紧跟头像卡、在「我的主题」前（「我的」里已没有影单·书单入口）；渲染出来才加 ready（占位 + 描边）
        f.page.setData({showProfileAd:true, profileAdReady:false, 'adUnitIds.profile_top_native':'adunit-profile'});
        let pn = nodes(render(f.page.data));
        const cardIdx = pn.findIndex(n => n.attr && n.attr.class === 'hub-profile');
        const adIdx = pn.findIndex(n => n.attr && (n.attr.class || '').startsWith('hub-profile-ad'));
        const menuIdx = pn.findIndex(n => n.attr && n.attr.class === 'hub-section-top hub-section');
        assert.ok(!JSON.stringify(render(f.page.data)).includes('我的影单 · 书单'), 'profile no longer links to custom lists');
        assert.ok(cardIdx >= 0 && cardIdx < adIdx && adIdx < menuIdx, 'ad sits between the avatar card and 我的主题');
        assert.equal(pn[adIdx].attr.class.trim(), 'hub-profile-ad');
        assert.equal(pn[adIdx].children[0].tag, 'wx-ad-custom'); assert.equal(pn[adIdx].children[0].attr.unitId, 'adunit-profile');
        f.page.setData({profileAdReady:true});
        assert.ok(nodes(render(f.page.data)).some(n => n.attr && n.attr.class === 'hub-profile-ad hub-profile-ad-ready'));
        f.page.setData({showProfileAd:false, profileAdReady:false});
        assert.ok(!nodes(render(f.page.data)).some(n => n.attr && (n.attr.class || '').startsWith('hub-profile-ad')));
      }
      for (const node of all.filter(n => n.attr && (n.attr.class || '').includes('modal-overlay'))) assert.equal(node.attr.hidden, true);
      // Optional inspectable HTML is derived from the actual compiler tree, using fixture data.
      if (process.env.HUB_PREVIEW_DIR && !options.offline) {
        const out = process.env.HUB_PREVIEW_DIR; fs.mkdirSync(out,{recursive:true});
        const theme = options.theme == null ? 'theme-green' : options.theme;
        fs.writeFileSync(path.join(out,kind + '-' + (theme || 'theme-pink') + '.json'),JSON.stringify(tree));
        if (options.theme == null) fs.writeFileSync(path.join(out,kind + '.json'),JSON.stringify(tree));
        if (options.theme == null) {
          if (kind === 'profile') {
            f.page.setData({userInfo:{nickName:'把每一个普通的日子都认真收藏起来的读书人'}, personalThemes:f.page.data.personalThemes.map(t=>({...t,title:'这是一份很长很长的主题名称 · '+t.title}))});
            fs.writeFileSync(path.join(out,kind+'-stress-theme-green.json'),JSON.stringify(render(f.page.data)));
          }
          if (kind === 'records') {
            f.page.setData({timelineRows:[],timelineOffline:false,timelineLoading:false});
            fs.writeFileSync(path.join(out,kind+'-empty-theme-green.json'),JSON.stringify(render(f.page.data)));
          }
          if (kind === 'discover') {
            f.page.setData({discoverSection:'lists',viewMode:'list'});
            fs.writeFileSync(path.join(out,kind+'-list-theme-green.json'),JSON.stringify(render(f.page.data)));
          }
        }
      }
      f.page.onUnload();
      console.log('PASS compiled render:',kind, options.offline ? '(offline / empty)' : '(' + (options.theme == null ? 'theme-green' : options.theme || 'theme-pink') + ')');
    }
  }
  assert.deepEqual(errors,[], 'WXML runtime warnings/errors');
}
main().catch(e => { console.error(e); process.exitCode=1; }).finally(() => { for (const p of [output,cssOutput]) if(fs.existsSync(p)) fs.unlinkSync(p); });
