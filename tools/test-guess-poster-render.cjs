const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process'),vm=require('vm'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');const compiler='D:/Program Files (x86)/Tencent/wechatdev/resources/app.asar.unpacked/node_modules/wcc-exec';
const output=path.join(os.tmpdir(),'poster-guess-compiled.js');
for(const [binary,args] of [['wcc.exe',['-o',output,'pages/guess/poster/index.wxml']],['wcsc.exe',['-o',output+'.css','pages/guess/poster/index.wxss']]]){const r=cp.spawnSync(path.join(compiler,binary),args,{cwd:root,encoding:'utf8',windowsHide:true});if(r.error||r.status)throw r.error||new Error(r.stderr||r.stdout);}
const sandbox={window:{},console};vm.createContext(sandbox);vm.runInContext(fs.readFileSync(output,'utf8'),sandbox);
const render=sandbox.$gwx('pages/guess/poster/index.wxml');
const flatten=n=>typeof n==='object'&&n?[n,...(n.children||[]).flatMap(flatten)]:[];
for(const length of [2,4,16])for(const finished of [false,true]){const tree=render({loading:false,error:'',length,date:'2026-11-21',score:90,timeText:'1:25',cover:'cloud://test/a.jpg',revealed:[2],revealCredits:0,hintCredits:1,hintCells:Array.from({length},(_,i)=>({index:i,ch:i===0?'字':'',known:i===0})),tiles:Array.from({length:6},(_,i)=>({index:i,open:i===2||finished})),cells:Array.from({length},(_,i)=>({index:i,ch:'字',locked:i===0})),finished,showRank:true,rows:[{rank:1,name:'影迷 #1234',score:90,timeText:'1:25',me:true}]});const nodes=flatten(tree);assert.equal(nodes.filter(n=>/^spotlight(?: |$)/.test(n.attr?.class||'')).length,finished?0:1);assert.equal(nodes.filter(n=>/^cell(?: |$)/.test(n.attr?.class||'')).length,0);assert.equal(nodes.filter(n=>n.tag==='wx-input').length,finished?0:1);}
const spotsTree=render({loading:false,error:'',length:4,date:'2026-11-21',score:100,timeText:'0:18',cover:'cloud://test/a.jpg',title:'霸王别姬',director:'陈凯歌',year:'1993',finished:true,showSpots:true,spotsLoading:false,spotTotal:3,spotPoints:[{key:'1',x:40,y:50,size:26,count:1,me:false}],mySpot:{x:42,y:48,size:26}});
const spotsNodes=flatten(spotsTree);
const spotsJson=JSON.stringify(spotsTree);
assert.equal(spotsNodes.filter(n=>n.tag==='wx-image'&&n.attr?.src==='cloud://test/a.jpg').length,1,'only one poster image is rendered');
assert.equal(spotsNodes.filter(n=>n.attr?.class==='spots-overlay').length,1,'spots overlay renders directly inside poster');
assert.equal(spotsNodes.filter(n=>n.attr?.class==='spots-ring').length,1,'renders individual player circles instead of glow dots');
assert.equal(spotsNodes.filter(n=>n.attr?.class==='spots-dot').length,0,'no glow dots rendered');
assert.equal(spotsNodes.filter(n=>n.attr?.class==='spots-bar').length,1,'spots toggle sits directly below poster');
const spotHints = nodes => nodes.filter(n => /\bspots-hint\b/.test(n.attr?.class || ''));
assert.deepEqual(spotHints(spotsNodes).map(n => n.attr.class.split(' ')[0]), ['spots-topbar', 'spots-legend']);
assert.equal(spotHints(flatten(render({ loading: false, finished: true, showSpots: true, spotsLoading: true }))).length, 0,
  'the hint timer starts after the spots data is ready');
assert.equal(spotsNodes.filter(n=>/\bnav\b/.test(n.attr?.class||'')).length,2,'top prev/next day nav buttons render');
assert.ok(spotsJson.includes('陈凯歌') && spotsJson.includes('1993') && !spotsJson.includes('今日谜底') && !spotsJson.includes('一眼定格'));
const unfinishedTree=render({loading:false,error:'',length:4,date:'2026-11-21',score:100,timeText:'0:10',cover:'cloud://test/a.jpg',finished:true,allFinished:false,rows:[{rank:1,name:'影迷 #1',score:100,timeText:'0:10',me:false}]});
assert.equal(flatten(unfinishedTree).filter(n=>n.attr?.class==='rank-toggle'||n.attr?.class==='rank').length,0,'leaderboard stays hidden until all 3 puzzles are solved');
const allDoneTree=render({loading:false,error:'',length:4,date:'2026-11-21',score:100,timeText:'0:45',cover:'cloud://test/a.jpg',finished:true,allFinished:true,rows:[{rank:1,name:'影迷 #1',score:300,timeText:'0:45',me:true}]});
assert.equal(flatten(allDoneTree).filter(n=>n.attr?.class==='rank').length,1,'leaderboard renders directly when all 3 puzzles are solved');
assert.equal(flatten(allDoneTree).filter(n=>n.attr?.class==='rank-toggle').length,0,'no collapse toggle on leaderboard');
for(const state of [{loading:true},{loading:false,error:'离线'},{loading:false,imageFailed:true,tiles:[],cells:[]}])assert(render(state));
console.log('WXML/WXSS compiled; 2/4/16-character, solved, in-poster spots, offline and image-failure views render');
