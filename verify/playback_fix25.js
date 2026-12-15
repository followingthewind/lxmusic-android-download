'use strict'
// No network or uploaded scripts. Exercise production resolver and storage with controlled SDK replies.
const { assert, load, dataHarness, tick, deferred, song, run } = require('./fix16_data_helpers')
const music = (s, keys) => { const t = song('sample', s); t.meta._qualitys = Object.fromEntries(keys.map(k=>[k,{}])); return t }
const fail = () => { throw new Error('API unavailable') }
function setup(primary, backup, answer, clock) {
  const setting = {default:{setting:{'player.playQuality':'hires','common.apiSource':'A'}}}
  const io = dataHarness().data, calls = [], q=load('core/music/quality.js')
  const sources = ['wy','kw','tx','kg','mg']
  const global={lx:{apiInitPromise:[Promise.resolve(true)],qualityList:Object.fromEntries(sources.map(k=>[k,q.QUALITY_RANK]))},i18n:{t:k=>k}}
  const sdk=Object.fromEntries(sources.map(s=>[s,{getMusicUrl(item,type){
    const api=setting.default.setting['common.apiSource'];calls.push([s,type,api].join('/'))
    return {promise:Promise.resolve().then(()=>answer(s,type,api)).then(url=>({url,type})),canceleFn(){calls.push('cancel')}}
  }}]))
  const utils=load('core/music/utils.ts',{'@/utils/musicSdk':{default:sdk,findMusic:async()=>backup},'@/utils/data':io,'@/utils':{toNewMusicInfo:x=>x,toOldMusicInfo:x=>x},'@/utils/tools':{assertApiSupport:s=>!!global.lx.qualityList[s]},'@/store/setting/state':setting,'@/utils/message':{requestMsg:{tooManyRequests:'busy',cancelRequest:'abort'}},'react-native-background-timer':{default:clock||{setTimeout,clearTimeout}},'@/utils/musicSdk/api-source':{},'./quality':q},{global})
  const online=load('core/music/online.ts',{'@/utils/data':io,'@/core/list':{},'@/store/setting/state':setting,'./qualitySupplement':{supplementQuality:async()=>{}},'./utils':utils},{global})
  return { get:opts=>online.getMusicUrl({musicInfo:primary,isRefresh:false,...opts}), calls,io,setting:setting.default.setting,global }
}
const cases=[]
const a=music('wy',['hires']),b=music('kw',['320k','128k'])
cases.push(['Hi-Res failure -> alternate 320k then 128k, cache actual quality only',async()=>{
  const h=setup(a,[b],(s,t)=>t==='128k'?'mock://128':fail());assert.equal(await h.get(),'mock://128');assert.deepEqual(h.calls,['wy/hires/A','kw/320k/A','kw/128k/A']);assert.equal(await h.io.getMusicUrl(a,'hires','A'),'');assert.equal(await h.io.getMusicUrl(a,'128k','A'),'mock://128')
}])
cases.push(['same-source descending levels filtered by plugin',async()=>{
  const h=setup(music('wy',['master','hires','flac','320k','128k']),[b],(s,t)=>t==='320k'?'mock://320':fail());h.global.lx.qualityList.wy=['hires','320k','128k'];assert.equal(await h.get(),'mock://320');assert.deepEqual(h.calls,['wy/hires/A','wy/320k/A'])
}])
cases.push(['explicit download quality stays strict',async()=>{
  const h=setup(a,[b],(s,t)=>s==='kw'?'mock://low':fail());await assert.rejects(h.get({quality:'hires',isRefresh:true}),/play_url_fallback/);assert.deepEqual(h.calls,['wy/hires/A'])
}])
cases.push(['same song switches API without reusing cached URL; per-song clear removes both',async()=>{
  const h=setup(a,[],(s,t,api)=>'mock://'+api);assert.equal(await h.get(),'mock://A');assert.equal(await h.get(),'mock://A');h.setting['common.apiSource']='B';assert.equal(await h.get(),'mock://B');assert.equal(h.calls.length,2);await h.io.clearMusicUrlByMusic(a);for(const k of ['A','B'])assert.equal(await h.io.getMusicUrl(a,'hires',k),'')
}])
cases.push(['bad URL returned again by script is skipped',async()=>{
  const h=setup(a,[b],s=>s==='wy'?'mock://bad':'mock://good');assert.equal(await h.get(),'mock://bad');assert.equal(await h.get({isRefresh:true,failedUrl:'mock://bad'}),'mock://good');assert.equal(await h.get(),'mock://good')
}])
cases.push(['unavailable and missing metadata handled separately',async()=>{
  const h=setup(a,[music('tx',['hires']),music('mg',[])],s=>s==='mg'?'mock://mg':fail());h.global.lx.qualityList.tx=[];assert.equal(await h.get(),'mock://mg');assert.deepEqual(h.calls,['wy/hires/A','mg/128k/A'])
}])
cases.push(['new API never receives late result from previous API',async()=>{
  const d=deferred(),h=setup(a,[],()=>d.promise);const old=h.get();await tick();h.setting['common.apiSource']='B';d.resolve('mock://old');await assert.rejects(old,/canceled/);assert.equal(await h.io.hasMusicUrlByMusic(a),false)
}])
cases.push(['abandoned request releases slot even without a script response',async()=>{
  let canceled=false,check;const h=setup(a,[b],()=>new Promise(()=>{}),{setTimeout(f,ms){assert.equal(ms,500);check=f;return 1},clearTimeout(){}});const p=h.get({isCanceled:()=>canceled});await tick();canceled=true;check();await assert.rejects(p,/canceled/);assert.deepEqual(h.calls,['wy/hires/A','cancel'])
}])
cases.push(['timeout, quality mismatch, invalid link and service failure classified',async()=>{
  for(const [fn,err] of [[()=>{throw Error('request timeout')},/play_url_timeout/],[fail,/play_url_service/],[()=>'',/play_url_invalid/]])await assert.rejects(setup(a,[],fn).get({allowToggleSource:false}),err)
  const h=setup(a,[],fail);h.global.lx.qualityList.wy=[];await assert.rejects(h.get(),/play_url_quality/)
}])
cases.push(['an independent search timeout retains successful platforms',async()=>{
 const timers=new Set(),stubs={'./api-source':{supportQuality:{}},'./versionChars':{versionChars:[]}}
 for(const s of ['kw','kg','tx','wy','mg','xm'])stubs['./'+s]={default:{musicSearch:{search:()=>{if(s==='kg')return new Promise(()=>{});if(s==='tx')throw Error('offline');return Promise.resolve({list:[music(s,['128k'])]})}}}}
 const sdk=load('utils/musicSdk/index.js',stubs,{setTimeout(f,ms){assert.equal(ms,6000);timers.add(f);return f},clearTimeout:f=>timers.delete(f)})
 const p=sdk.searchMusic({name:'sample',singer:'test',source:'wy'});await tick();assert.equal(timers.size,1);for(const fn of timers)fn();const lists=await p;assert.deepEqual(Array.from(lists,x=>x.list[0].source),['kw','mg'])
}])
cases.push(['bridge permits responses past 20s, times out at 32s and discards late callbacks',async()=>{
 const timers=new Map();let listener,key
 const global={lx:{apiInitPromise:[Promise.resolve(true),true]},state_event:{on(){},off(){},apiSourceUpdated(){}}}
 const init=load('core/init/userApi/index.ts',{'@/utils/nativeModules/userApi':{onScriptAction(fn){listener=fn},sendAction(a,d){key=d.requestKey}},'@/core/userApi':{setUserApiList(){},setUserApiStatus(){}},'@/store/setting/state':{default:{setting:{'common.apiSource':'A'}}},'react-native-background-timer':{default:{setTimeout(f,t){timers.set(t,f);return t},clearTimeout(t){timers.delete(t)}}},'./request':{},'@/utils/data':{getUserApiList:async()=>[]},'@/utils/tools':{}},{global}).default
 await init({});listener({action:'init',data:{status:true,info:{id:'A',sources:{wy:{type:'music',actions:['musicUrl'],qualitys:['hires']}}}}});const req=()=>global.lx.apis.wy.getMusicUrl(a,'hires');const reply=()=>listener({action:'response',data:{requestKey:key,status:true,result:{data:{url:'mock://ok'}}}});const first=req();assert.deepEqual([...timers.keys()],[32000]);reply();assert.equal((await first.promise).url,'mock://ok');const second=req();timers.get(32000)();reply();await assert.rejects(second.promise,/timeout/);const third=req();third.canceleFn();reply();await assert.rejects(third.promise,/canceled/)
}])
cases.push(['failed link cleanup preserves fresh addresses, other songs and other API IDs',async()=>{
 const h=setup(a,[b],s=>s==='wy'?'mock://expired':'mock://new');const io=h.io
 for(const [item,q,k,u] of [[a,'hires','A','expired'],[a,'flac','A','fresh'],[a,'hires','B','expired'],[b,'128k','A','other']])await io.saveMusicUrl(item,q,'mock://'+u,k)
 assert.equal(await h.get({isRefresh:true,failedUrl:'mock://expired'}),'mock://new');assert.equal(await io.getMusicUrl(a,'hires','A'),'');assert.equal(await io.getMusicUrl(a,'flac','A'),'mock://fresh');assert.equal(await io.getMusicUrl(a,'hires','B'),'mock://expired');assert.equal(await io.getMusicUrl(b,'128k','A'),'mock://other');h.setting['common.apiSource']='B';assert.equal(await h.get(),'mock://expired')
}])
run(cases).catch(e=>{console.error(e);process.exitCode=1})
