// Loads and transpiles the current real player modules; only native, network and store boundaries are mocked.
const fs=require('fs'),vm=require('vm'),assert=require('assert'),path=require('path');
const root=path.resolve(__dirname,'..');
const ts=require(root+'/src/node_modules/typescript');
function load(file,stubs,extra={}){const e={};vm.runInNewContext(ts.transpileModule(fs.readFileSync(root+'/src/src/'+file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,esModuleInterop:true}}).outputText,{exports:e,console,Date,JSON,Promise,setTimeout,clearTimeout,require:n=>{if(!(n in stubs))throw Error('missing '+n);return {__esModule:true,...stubs[n]}},...extra});return e}
const song=id=>({id,source:'wy',name:id,singer:'singer',meta:{}}),flush=()=>new Promise(r=>setImmediate(r));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const last=arr=>arr[arr.length-1];

(async()=>{
 // ---------- core/player/player.ts：URL ABA / retry / switch / stop ----------
 {
  const requests=[],resources=[],state={playMusicInfo:{musicInfo:null},progress:{nowPlayTime:0},isPlay:false,playInfo:{playerListId:'L'},tempPlayList:[],playedList:[]};
  let errorEvents=0,delayNext=0;
  const globals={lx:{gettingUrlId:'',isPlayedStop:false},i18n:{t:x=>x},app_event:{error:()=>errorEvents++,pause(){},lyricUpdated(){},picUpdated(){},setProgress(){}}};
  const noop=()=>{};
  const stubs={
   '@/plugins/player':{isInitialized:()=>true,initial:noop,setPause:noop,setPlay:noop,initTrackInfo:noop,isEmpty:()=>true,setResource:(...v)=>resources.push(v),setStop:async()=>{}},
   '@/core/player/playStatus':{setStatusText:noop},'@/store/player/state':{default:state},'@/store/setting/state':{default:{setting:{}}},
   '@/core/player/playInfo':{getList:()=>[],setMusicInfo:noop,setPlayListId:noop,setPlayMusicInfo:(listId,musicInfo,isTempPlay)=>state.playMusicInfo={listId,musicInfo,isTempPlay}},
   '@/core/player/playedList':{},'@/core/player/tempPlayList':{removeTempPlayList:i=>state.tempPlayList.splice(i,1),clearTempPlayeList:noop},
   '@/core/music':{getMusicUrl:({musicInfo})=>new Promise((resolve,reject)=>requests.push({musicInfo,resolve,reject})),getPicPath:async()=>'',getLyricInfo:async()=>({rawlrcInfo:{}})},
   '@/utils/message':{requestMsg:{tooManyRequests:'too_many_requests',cancelRequest:'cancel_request'}},'@/utils/common':{getRandom:()=>0.05},
   '@/utils/tools':{debounceBackgroundTimer:f=>f,checkIgnoringBatteryOptimization:noop,checkNotificationPermission:noop},
   'react-native-background-timer':{default:{setTimeout:(f,delay)=>{if(delay===5000)delayNext++;return 1},clearTimeout:noop}},'@/config/constant':{LIST_IDS:{}},
   '@/core/list':{},'@/core/dislikeList':{},'./utils':{filterList:async()=>({filteredList:[],playerIndex:-1})}};
  const p=load('core/player/player.ts',stubs,{global:globals});
  const a=song('A'),b=song('B');

  // === URL A->B->A：旧 success 结果（stale finally 不可清新 gettingUrlId，新请求生效） ===
  state.playMusicInfo.musicInfo=a;p.setMusicUrl(a);await flush();
  const rA1=last(requests);
  state.playMusicInfo.musicInfo=b;p.setMusicUrl(b);await flush();
  const rB1=last(requests);
  state.playMusicInfo.musicInfo=a;p.setMusicUrl(a);await flush();
  assert.equal(requests.length,3);
  assert.equal(globals.lx.gettingUrlId,'A_');
  rA1.resolve('old-A-url');await flush();
  assert.equal(resources.length,0);
  assert.equal(globals.lx.gettingUrlId,'A_'); // 旧 finally 不可清新正在进行的 A 请求标记
  rB1.resolve('b-url');await flush();
  assert.equal(resources.length,0);
  assert.equal(globals.lx.gettingUrlId,'A_');
  last(requests).resolve('fresh-A-url');await flush();
  assert.equal(resources.length,1);
  assert.equal(resources[0][1],'fresh-A-url');
  assert.equal(globals.lx.gettingUrlId,''); // 当前一代 finally 才允许清空
  console.log('PASS url ABA: stale success dropped (no setResource, gettingUrlId kept); fresh A installed; only current generation finally clears gettingUrlId');

  // === 旧 failure：无旧 error 事件、无 delay-next、重试不触发生效 ===
  state.playMusicInfo.musicInfo=b;p.setMusicUrl(b);await flush();
  const rB2=last(requests);
  state.playMusicInfo.musicInfo=a;p.setMusicUrl(a);await flush();
  const rA2=last(requests);
  rB2.reject(new Error('boom'));await flush();
  assert.equal(errorEvents,0);assert.equal(delayNext,0);
  assert.equal(globals.lx.gettingUrlId,'A_');
  rA2.resolve('new-a-url');await flush();
  assert.equal(resources.length,2);
  assert.equal(resources[1][1],'new-a-url');
  assert.equal(globals.lx.gettingUrlId,'');
  console.log('PASS url ABA: stale rejection silenced (no error event, no delay-next); fresh request installed');

  // === 429 重试：复活仅限当前一代；被更替后在途重试结果同样无效 ===
  state.playMusicInfo.musicInfo=a;p.setMusicUrl(a);await flush();
  last(requests).reject(new Error('too_many_requests'));await flush();
  assert.equal(globals.lx.gettingUrlId,'A_');
  await sleep(120); // getRandom stub 0.05 => 50ms 后当前一代重试重新取链
  assert.equal(requests.length,7); // 当前一代重试真实完成了一次新取链
  const rRetry=last(requests);
  state.playMusicInfo.musicInfo=b;p.setMusicUrl(b);await flush();
  rRetry.resolve('revived-stale-a');await flush();
  assert.equal(resources.length,2); // 被更替的重试结果不可复活安装
  assert.equal(globals.lx.gettingUrlId,'B_');
  last(requests).resolve('b-url');await flush();
  assert.equal(resources.length,3);
  assert.equal(resources[2][1],'b-url');
  assert.equal(globals.lx.gettingUrlId,'');
  assert.equal(errorEvents,0);
  console.log('PASS 429 retry: current generation re-fetches; superseded retry output never resurrects');

  // 429 延时重试尚未触发时切歌，旧定时器不能再发请求。
  state.playMusicInfo.musicInfo=a;p.setMusicUrl(a);await flush();
  last(requests).reject(new Error('too_many_requests'));await flush();
  state.playMusicInfo.musicInfo=b;p.setMusicUrl(b);await flush();
  const beforeCanceledRetry=requests.length;
  await sleep(120);assert.equal(requests.length,beforeCanceledRetry);
  last(requests).resolve('new-b-after-cancel');await flush();
  console.log('PASS pending delayed retry is canceled by a new generation');

  state.playMusicInfo.musicInfo=a;
  await p.playListById('L','missing');
  await p.playList('L',-1);
  assert.equal(state.playMusicInfo.musicInfo,a);
  console.log('PASS missing selection preserves current track');
  state.musicInfo={id:a.id,pic:''};
  const delayedPlays=[],scheduledStops=[]
  stubs['@/utils/tools'].debounceBackgroundTimer=f=>(...args)=>delayedPlays.push(()=>f(...args))
  stubs['@/core/player/playInfo'].getList=()=>[a,b]
  const core=load('core/player/player.ts',stubs,{global:globals,setTimeout:f=>{scheduledStops.push(f);return scheduledStops.length},clearTimeout(){}})
  state.playMusicInfo.musicInfo=a;globals.lx.gettingUrlId=''
  core.setMusicUrl(a);await flush();const oldA=last(requests),installedBefore=resources.length
  await core.playListById('L','B')
  await core.playListById('L','A')
  oldA.resolve('stale-before-debounce');await flush();assert.equal(resources.length,installedBefore)
  const countBeforeDebounce=requests.length
  delayedPlays.shift()();await flush();assert.equal(requests.length,countBeforeDebounce)
  delayedPlays.shift()();await flush();assert.equal(requests.length,countBeforeDebounce+1)
  last(requests).resolve('fresh-after-debounce');await flush();assert.equal(resources.length,installedBefore+1)
  let stopEvents=0;globals.app_event.stop=()=>stopEvents++
  await core.stop();await core.playListById('L','B')
  scheduledStops.forEach(f=>f());assert.equal(stopEvents,0)
  console.log('PASS switch invalidates URL before debounce; obsolete debounce/stop callbacks discarded')

  // A retry has already fired; its late cleanup must not release B's pending retry owner.
  state.playMusicInfo.musicInfo=a;p.setMusicUrl(a);await flush();
  last(requests).reject(new Error('too_many_requests'));await flush();await sleep(120);
  const retryOwnerA=last(requests);
  state.playMusicInfo.musicInfo=b;p.setMusicUrl(b);await flush();
  last(requests).reject(new Error('too_many_requests'));await flush();
  retryOwnerA.resolve('late-A');await flush();
  state.playMusicInfo.musicInfo=a;p.setMusicUrl(a);await flush();
  const ownerCount=requests.length;await sleep(120);assert.equal(requests.length,ownerCount);
  last(requests).resolve('current-A');await flush();
  console.log('PASS stale retry completion cannot clear the current retry cancellation owner');

  const nativeStops=[],selections=[];
  stubs['@/plugins/player'].setStop=()=>new Promise(resolve=>nativeStops.push(resolve));
  stubs['./utils'].filterList=()=>new Promise(resolve=>selections.push(resolve));
  const racing=load('core/player/player.ts',stubs,{global:globals});
  const debouncesBefore=delayedPlays.length;
  const first=racing.playListById('L','A');const second=racing.playListById('L','B');
  nativeStops[1]();await second;nativeStops[0]();await first;
  assert.equal(delayedPlays.length,debouncesBefore+1);
  assert.equal(state.playMusicInfo.musicInfo,b);
  const selection=racing.playNext();await flush();
  const newer=racing.playListById('L','A');nativeStops[2]();await newer;
  selections[0]({filteredList:[a,b],playerIndex:0});await selection;
  assert.equal(state.playMusicInfo.musicInfo,a);
  console.log('PASS out-of-order native stop and stale asynchronous next selection cannot override latest switch');

 }

 // ---------- 4：core/init/player/playerEvent.ts：error 异步进度 + musicToggled ABA ----------
 function playerEventEnv(){
  const listeners={},refreshes=[],statusTexts=[],posQueue=[],stopCount=[0],positions=[],timers=[],deferred=[],nextCalls=[];
  const state={musicInfo:{id:'A'},playMusicInfo:{musicInfo:null},progress:{nowPlayTime:0},isPlay:true};
  const e=load('core/init/player/playerEvent.ts',
   {'@/core/player/player':{playNext:()=>nextCalls.push(true),setMusicUrl:(m,refresh)=>refreshes.push([m&&m.id,refresh])},
    '@/core/player/playStatus':{setStatusText:t=>statusTexts.push(t)},
    '@/plugins/player':{getPosition:()=>new Promise((res,rej)=>posQueue.push({res,rej})),isEmpty:()=>false,setStop:()=>{stopCount[0]++}},
    '@/utils/tools':{isActive:()=>true},
    'react-native-background-timer':{default:{setTimeout:(fn,ms)=>{timers.push({fn,ms});return timers.length},clearTimeout(){}}},
    '@/store/player/state':{default:state},
    '@/core/player/progress':{setNowPlayTime:p=>{positions.push(p);state.progress.nowPlayTime=p}}},
   {setTimeout:fn=>{deferred.push(fn);return deferred.length},global:{lx:{isPlayedStop:false},i18n:{t:x=>x},app_event:{on:(n,f)=>listeners[n]=f}}});  e.default();
  const flipTo=next=>{state.musicInfo.id=next.id;state.playMusicInfo.musicInfo=next;state.progress.nowPlayTime=0};
  return {listeners,state,refreshes,statusTexts,stopCalls:()=>stopCount[0],positions,posQueue,flipTo,timers,deferred,nextCalls};
 }
 {
  // ABA：A error 在途 -> musicToggled 切 B -> 旧 getPosition 落幕：不可写入新进度、finally 不可刷新
  const env=playerEventEnv();const {listeners,state,refreshes,posQueue,flipTo}=env;
  const sA=song('A'),sB=song('B');
  state.playMusicInfo.musicInfo=sA;
  listeners.playerError();
  listeners.musicToggled(); // 真实 ABA：切歌先递增 errorEpoch
  flipTo(sB);
  listeners.musicToggled();flipTo(sA); // 同一 A 对象回来，必须依靠 epoch 拒绝旧结果
  posQueue[0].res(197);await flush();
  assert.equal(state.progress.nowPlayTime,0);
  assert.equal(refreshes.length,0);
  console.log('PASS playerEvent ABA: late error getPosition and finally ignored after musicToggled');
 }
 {
  // 无 musicToggled 的纯状态切换：同歌身份守卫（playerState.playMusicInfo.musicInfo !== musicInfo）
  const env=playerEventEnv();const {listeners,state,posQueue,flipTo}=env;
  const sA=song('A'),sB=song('B');
  state.playMusicInfo.musicInfo=sA;
  listeners.playerError();
  flipTo(sB);
  posQueue[0].res(197);await flush();
  assert.equal(state.progress.nowPlayTime,0);
  assert.equal(env.refreshes.length,0);
  console.log('PASS playerEvent identity guard: error position blocked without musicToggled when track swapped');
 }
 {
  // 正常同歌 error：记录旧进度并走 refresh（行为基准）
  const env=playerEventEnv();const {listeners,state,posQueue}=env;
  const sA=song('A');
  state.playMusicInfo.musicInfo=sA;
  listeners.playerError();
  posQueue[0].res(40);await flush();
  assert.equal(state.progress.nowPlayTime,40);
  assert.deepEqual(env.refreshes,[['A',true]]);
  console.log('PASS playerEvent same-song error: progress recorded, refresh scheduled');
 }
 {
  // 跨 error ABA：新 error 结果晚写入后，旧 error 落幕结果不可回滚
  const env=playerEventEnv();const {listeners,state,posQueue,flipTo}=env;
  const sA=song('A'),sB=song('B');
  state.playMusicInfo.musicInfo=sA;
  listeners.playerError();      // errorEpoch 1，sA 在途
  listeners.musicToggled();flipTo(sB);
  listeners.playerError();      // errorEpoch 3，sB 在途
  posQueue[1].res(44);              // 先落幕的是新 error 结果
  await flush();
  assert.equal(state.progress.nowPlayTime,44);
  posQueue[0].res(999);             // 旧 error 结果晚到
  await flush();
  assert.equal(state.progress.nowPlayTime,44);
  assert.deepEqual(env.refreshes,[['B',true]]);
  console.log('PASS playerEvent late stale result cannot roll back new progress');
 }
 {
  // getPosition 失败（native 拒绝）也要finally释放：记 refresh，不产生 unhandled rejection
  const env=playerEventEnv();const {listeners,state,posQueue}=env;
  
  const sA=song('A');
  state.playMusicInfo.musicInfo=sA;
  listeners.playerError();
  posQueue[0].rej(new Error('native position failure'));
  await sleep(20);
  assert.equal(state.progress.nowPlayTime,0);
  assert.deepEqual(env.refreshes,[['A',true]]);

  console.log('PASS playerEvent getPosition failure: swallowed, finally refresh still runs');
 }
 {
  // refresh 耗尽（retryNum>=2）后走硬错误路径：setStop + 状态提示，stop 前不调 getPosition
  const env=playerEventEnv();const {listeners,state,posQueue}=env;const {statusTexts,stopCalls}=env;
  const sA=song('A');
  state.playMusicInfo.musicInfo=sA;
  listeners.playerError();posQueue[0].res(0);  await flush();
  listeners.playerError();posQueue[1].res(0);  await flush();
  listeners.playerError();
  await sleep(20);
  assert.equal(state.progress.nowPlayTime,0);
  assert.equal(env.refreshes.length,2);
  assert.equal(statusTexts[statusTexts.length-1],'player__error');
  assert.equal(stopCalls(),1);
  console.log('PASS playerEvent refresh exhausted: no third getPosition, setStop + error status');
 }

 {
  const {listeners,state,posQueue,positions,refreshes}=playerEventEnv();
  state.playMusicInfo.musicInfo=song('A');
  listeners.playerError();listeners.playerError();
  posQueue[1].res(4);await flush();posQueue[0].res(99);await flush();
  assert.deepEqual(positions,[4]);assert.equal(refreshes.length,1);
  listeners.playerError();listeners.stop();posQueue[2].res(80);await flush();
  assert.deepEqual(positions,[4]);assert.equal(refreshes.length,1);
  console.log('PASS overlapping same-track errors and stop invalidate stale error work');
 }
 {
  const {listeners,state,timers,refreshes,nextCalls,posQueue,deferred}=playerEventEnv();
  const a=song('A');state.playMusicInfo.musicInfo=a;
  listeners.playerLoadstart();timers[0].fn();assert.equal(refreshes.length,1);
  listeners.playerLoadstart();timers[1].fn();assert.equal(nextCalls.length,1);
  listeners.playerLoadstart();const staleLoad=last(timers);
  listeners.musicToggled();state.playMusicInfo.musicInfo=song('B');
  listeners.musicToggled();state.playMusicInfo.musicInfo=a;
  staleLoad.fn();assert.equal(refreshes.length,1);assert.equal(nextCalls.length,1);
  listeners.playerError();posQueue[0].res(0);await flush();
  listeners.playerError();posQueue[1].res(0);await flush();
  listeners.playerError();assert.equal(deferred.length,1);
  listeners.musicToggled();const before=timers.length;deferred[0]();assert.equal(timers.length,before);
  console.log('PASS current loading timeout refreshes then skips; stale ABA timeout and deferred error scheduling discarded');
 }

 function setRef(){let f=null;return {set:fn=>{f=fn},fire:()=>{if(f)f()}}}

 // ---------- 6：core/init/player/playProgress.ts：真实异步 seek 挂起 / 失败释放 / 旧 getPosition 忽略 ----------
 function playProgressEnv(){
  const positions=[];const seekOps=[];const getPosOps=[];const durationOps=[];
  const state={musicInfo:{id:'X'},playMusicInfo:{musicInfo:null,isTempPlay:false,listId:'L'},progress:{nowPlayTime:0,maxPlayTime:0},isPlay:true,playInfo:{playIndex:0}};
  const listeners={},ticks=setRef();
  const e=load('core/init/player/playProgress.ts',
   {'@/core/list':{updateListMusics:()=>{}},
    '@/core/player/progress':{setNowPlayTime:t=>{state.progress.nowPlayTime=t;positions.push(t)},setMaxplayTime:t=>{state.progress.maxPlayTime=t}},
    '@/plugins/player':{setCurrentTime:t=>new Promise((res,rej)=>seekOps.push({t,res,rej})),getDuration:()=>new Promise((res,rej)=>durationOps.push({res,rej})),getPosition:()=>new Promise(r=>getPosOps.push(r))},
    '@/utils/common':{formatPlayTime2:t=>String(t)},'@/utils/data':{savePlayInfo:()=>{}},
    '@/utils/tools':{throttleBackgroundTimer:f=>f},
    'react-native-background-timer':{default:{setTimeout:()=>1,clearTimeout(){},setInterval:(f)=>{ticks.set(f);return 1},clearInterval:()=>{ticks.set(null)}}},
    '@/store/player/state':{default:state},'@/store/setting/state':{default:{setting:{'player.playbackRate':1,'player.isSavePlayTime':false}}},
    '@/utils/nativeModules/utils':{onScreenStateChange:()=>{}},'react-native':{AppState:{addEventListener:()=>{}}}},
   {global:{lx:{isPlayedStop:false},app_event:{on:(n,f)=>listeners[n]=f},state_event:{on:()=>{}}}});
  e.default();
  return {listeners,state,positions,seekOps,getPosOps,ticks,durationOps};
}
 {
  const env=playProgressEnv();const {listeners,state,positions,seekOps,getPosOps,ticks}=env;
  state.playMusicInfo.musicInfo=song('X');
  listeners.play();
  listeners.setProgress(30);
  assert.equal(state.progress.nowPlayTime,30);
  ticks.fire();assert.equal(getPosOps.length,1);
  getPosOps[0](5);await flush();assert.deepEqual(positions,[30]);
  seekOps[0].res();await flush();
  ticks.fire();getPosOps[1](34);await flush();
  assert.equal(state.progress.nowPlayTime,34);
  listeners.setProgress(45);await flush();
  seekOps[1].rej(new Error('injected seek failure'));await flush();
  ticks.fire();getPosOps[2](46);await flush();
  assert.equal(state.progress.nowPlayTime,46);
  console.log('PASS actual playProgress: pending seek masks polling, stale sample dropped, success/rejection releases polling');
 }
 {
  const {listeners,state,getPosOps,durationOps,ticks}=playProgressEnv();
  const a=song('X'),b=song('B');state.playMusicInfo.musicInfo=a;
  listeners.play();
  state.playMusicInfo.musicInfo=b;listeners.musicToggled();
  state.playMusicInfo.musicInfo=a;listeners.musicToggled();
  getPosOps[0](197);durationOps[0].res(999);await flush();
  assert.equal(state.progress.nowPlayTime,0);assert.equal(state.progress.maxPlayTime,0);
  listeners.play();durationOps[1].res(200);getPosOps[1](0);await flush();
  assert.equal(state.progress.maxPlayTime,200);
  ticks.fire();const late=getPosOps[2];listeners.pause();late(44);await flush();
  assert.equal(state.progress.nowPlayTime,0);
  listeners.play();const stopLate=getPosOps[3];listeners.stop();stopLate(77);await flush();
  assert.equal(state.progress.nowPlayTime,0);assert.equal(state.progress.maxPlayTime,0);
  console.log('PASS progress ABA, stale duration, pause/stop in-flight samples discarded; fresh duration and zero position accepted');
 }
 {
  const {listeners,state,seekOps,getPosOps,durationOps}=playProgressEnv();
  state.playMusicInfo.musicInfo=song('X');listeners.setProgress(20);await flush();
  state.playMusicInfo.musicInfo=song('B');listeners.musicToggled();listeners.play();
  seekOps[0].res();await flush();
  getPosOps[0](3);durationOps[0].res(180);await flush();
  assert.equal(state.progress.nowPlayTime,3);assert.equal(state.progress.maxPlayTime,180);
  console.log('PASS old seek completion does not invalidate new track probes');
 }
})().catch(e=>{console.error(e);process.exitCode=1});
