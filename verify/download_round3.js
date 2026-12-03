// Production download -> online -> utils -> SDK, including physical request counts.
require('./hooks')
const path = require('path'), Module = require('module'), assert = require('assert/strict')
const root = path.resolve(__dirname, '..')
const defer = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a;reject=b }); return {promise,resolve,reject} }
const tick = () => new Promise(r => setImmediate(r))
const urls=[], jobs=[], deleted=[], files=new Map(), cached=new Map()
let reserveHook=null;const reservations=[];
let active=0, peak=0, stopThrows=false, deleteFailure=false, unlinkGate=null, restored=null, unlinkReturnsFalse=false
const setting={'download.fileName':'歌名','download.quality':'320k','download.path':'/music','download.saveLrc':false,'download.embedLyric':false,'download.embedCover':false,'list.addMusicLocationType':'bottom'}
const rnfs={ExternalDirectoryPath:'/private', downloadFile(opts){
  const d=defer();files.set(opts.toFile,'partial');jobs.push({...opts,...d})
  return {jobId:jobs.length,promise:d.promise.then(result=>{if(result.statusCode===200)files.set(opts.toFile,'audio');return result})}
},stopDownload(){if(stopThrows)throw Error('native bridge failure')}}
const stubs={
 'react-native-fs':rnfs,
 'react-native':{NativeModules:{UtilsModule:{reserveDownloadFile:async p=>{
   reservations.push(p);if(reserveHook)await reserveHook(p)
   if(files.has(p))return false
   files.set(p,'');return true
 }}}},
 '@/config/constant':{storageDataPrefix:{downloadList:'x'}},
 '@/store/setting/state':{default:{setting},__esModule:true},
 '@/plugins/storage':{saveData:async()=>{},getData:async()=>restored},
 '@/utils/common':{filterFileName:s=>s},
 '@/utils/tools':{formatMusicName:(f,n)=>n,toast(){},checkStoragePermissions:async()=>true,requestStoragePermission:async()=>true},
 '@/utils/fs':{existsFile:async p=>files.has(p)||!(/\.(mp3|lrc)$/.test(p)),mkdir:async()=>{},unlink:async p=>{deleted.push(p);if(unlinkGate)await unlinkGate.promise;if(deleteFailure&&files.has(p))throw Error('EACCES');if(unlinkReturnsFalse)return false;files.delete(p)},writeFile:async(p,data)=>files.set(p,data)},
 './tags':{embedTags:async()=>{},isEmbedSupported:()=>true},
 '@/utils/data':{getMusicUrl:async(m,q)=>cached.get(m.id+'_'+q),saveMusicUrl:async(m,q,u)=>cached.set(m.id+'_'+q,u)},
 '@/core/list':{}, './qualitySupplement':{supplementQuality:async()=>{}},
 '@/utils/musicSdk':{__esModule:true,default:{wy:{getMusicUrl(){const d=defer();active++;peak=Math.max(peak,active);urls.push(d);return {promise:d.promise.finally(()=>active--)}}}}},
 '@/utils':{toOldMusicInfo:m=>m}, '@/utils/message':{requestMsg:{tooManyRequests:'tooMany'}},
 'react-native-background-timer':{}, '@/utils/musicSdk/api-source':{apis:{}},
}
const load=Module._load;Module._load=function(n,...a){
  if (n === './metadata') return { getDownloadMetadata: async info => ({ album: info.meta?.albumName }) }
return n in stubs?stubs[n]:load.call(this,n,...a)}
global.i18n={t:k=>k};global.lx={apiInitPromise:[Promise.resolve(true)],qualityList:{wy:['320k']}}
const core=require(root+'/src/src/core/download/index.ts'), online=require(root+'/src/src/core/music/online.ts')
const state=require(root+'/src/src/store/download/state.ts').default, action=require(root+'/src/src/store/download/action.ts').default
const music=id=>({id,source:'wy',name:id,singer:'s',meta:{_qualitys:{'320k':{}}}})
const task=id=>({...core.createTasks([music(id)],'320k')[0],status:'pause'})
const complete=async id=>{const t=task(id);action.addTasks([t],'bottom');core.start([t.id]);await tick();urls.at(-1).resolve({url:'https://audio/'+id,type:'320k'});await tick();jobs.at(-1).resolve({statusCode:200,bytesWritten:10});await tick();await tick();assert.equal(t.status,'completed');return t}
;(async()=>{
 const t=task('foreign');action.setList([t]);files.set(t.metadata.filePath,'foreign allocated');setting['download.path']='/other';files.set('/other/foreign.mp3','foreign new directory');
 core.start([t.id]);await tick();urls.at(-1).resolve({url:'https://audio',type:'320k'});await tick();
 const dest=jobs.at(-1).toFile;assert.equal(dest,'/music/foreign_1.mp3');assert.equal(t.metadata.fileName,'foreign_1.mp3');assert.equal(deleted.length,0)
 jobs.at(-1).resolve({statusCode:200,bytesWritten:10});await tick();await tick();await core.remove([t.id],true)
 assert.equal(files.get('/music/foreign.mp3'),'foreign allocated');assert.equal(files.get('/other/foreign.mp3'),'foreign new directory');assert(!files.has(dest))
 const waiting=task('waiting-foreign');action.setList([waiting]);core.start([waiting.id]);await tick();files.set(waiting.metadata.filePath,'appeared while waiting');const allocated=waiting.metadata.filePath
 urls.at(-1).resolve({url:'https://waiting',type:'320k'});await tick();assert.notEqual(jobs.at(-1).toFile,allocated);jobs.at(-1).resolve({statusCode:200,bytesWritten:10});await tick();await tick();await core.remove([waiting.id]);assert.equal(files.get(allocated),'appeared while waiting')
 console.log('PASS allocated path, directory change and files appearing while waiting survive; only owned destinations deleted')
 const c=task('cancel');action.setList([c]);core.start([c.id]);await tick();const abandoned=urls.at(-1), count=urls.length
 for(let i=0;i<12;i++){core.pause([c.id]);await tick();core.start([c.id]);await tick()}
 assert.equal(active,1);assert.equal(urls.length,count);abandoned.resolve({url:'https://stale',type:'320k'});await tick();assert.equal(cached.get('cancel_320k'),undefined);assert.equal(urls.length,count+1);assert.equal(active,1)
 urls.at(-1).resolve({url:'https://fresh',type:'320k'});await tick();assert.equal(cached.get('cancel_320k'),'https://fresh');jobs.at(-1).resolve({statusCode:200,bytesWritten:10});await tick();await tick();await core.remove([c.id])
 console.log('PASS 12 pause/resume cycles keep one actual SDK request; canceled result cannot cache; fresh request succeeds')
 // Different canceled songs cannot bypass the global physical request bound.
 const consumers=Array.from({length:9},(_,i)=>({m:music('bounded'+i),canceled:false}))
 const pending=consumers.map(v=>online.getMusicUrl({musicInfo:v.m,quality:'320k',isRefresh:true,isCanceled:()=>v.canceled}).catch(e=>e))
 await tick();assert.equal(active,3);const draining=urls.slice(-3);consumers.forEach(v=>{v.canceled=true});draining.forEach(d=>d.resolve({url:'https://abandoned',type:'320k'}));await Promise.all(pending);assert.equal(active,0);assert.equal(peak,3)
 console.log('PASS different-song cancellation bounds real SDK concurrency at 3; canceled queued work starts no SDK calls')
 const m=music('play-shared');let canceled=false;const dl=online.getMusicUrl({musicInfo:m,quality:'320k',isRefresh:true,isCanceled:()=>canceled}).catch(e=>e)
 const play=online.getMusicUrl({musicInfo:m,quality:'320k',isRefresh:true});await tick();assert.equal(active,1);canceled=true;urls.at(-1).resolve({url:'https://play',type:'320k'});assert.equal(await play,'https://play');assert(await dl instanceof Error);assert.equal(cached.get('play-shared_320k'),'https://play')
 console.log('PASS playback shares an active SDK request and caches its result after download consumer cancels')
 const b=task('bridge');action.setList([b]);core.start([b.id]);await tick();urls.at(-1).resolve({url:'https://bridge',type:'320k'});await tick();stopThrows=true
 await assert.rejects(core.remove([b.id]),/native bridge failure/);assert(state.list.includes(b));assert.equal(b.status,'pause');stopThrows=false;jobs.at(-1).reject(Error('writer ended'));await tick();core.start([b.id]);await tick();assert.equal(b.status,'run');urls.at(-1).resolve({url:'https://bridge2',type:'320k'});await tick();const removing=core.remove([b.id]);jobs.at(-1).reject(Error('stop'));await removing;assert(!state.list.includes(b))
 console.log('PASS synchronous stopDownload failure rejects, releases lock and permits restart/removal after writer settles')
 const e=await complete('unlink-error');deleteFailure=true;await assert.rejects(core.remove([e.id]),/EACCES/);assert(state.list.includes(e));deleteFailure=false;unlinkReturnsFalse=true;await assert.rejects(core.remove([e.id]),/file deletion failed/);assert(state.list.includes(e));unlinkReturnsFalse=false;await core.remove([e.id]);assert(!files.has(e.metadata.filePath))
 const late=await complete('close-window');let done=false;const first=core.remove([late.id],false).then(()=>{done=true});await Promise.resolve();await Promise.resolve();assert.equal(done,false)
 unlinkGate=defer();let secondDone=false;const second=core.remove([late.id],true).then(()=>{secondDone=true});await tick();
 let thirdDone=false;const third=core.remove([late.id],true).then(()=>{thirdDone=true});await tick();assert(!secondDone&&!thirdDone);unlinkGate.resolve();unlinkGate=null;
 await Promise.all([first,second,third]);assert(!files.has(late.metadata.filePath));assert(!state.list.includes(late))
 console.log('PASS unlink failure rejects and retains task for retry; false-to-true closing-window upgrade actually deletes captured files')
 const unowned=task('unowned-remove');action.setList([unowned]);files.set(unowned.metadata.filePath,'foreign');await core.remove([unowned.id]);assert.equal(files.get(unowned.metadata.filePath),'foreign')
 const persisted=await complete('persisted');const record=JSON.parse(JSON.stringify(persisted));record.status='pause';record.isComplate=false;const lrc=record.metadata.filePath.replace(/\.mp3$/,'.lrc');files.set(lrc,'foreign sidecar');
 restored=[record];action.setList([]);await core.init();await core.remove([record.id]);assert(!files.has(record.metadata.filePath));assert.equal(files.get(lrc),'foreign sidecar');
 console.log('PASS persisted ownership survives restart for incomplete audio and never infers ownership of an unrelated sidecar');
 // A competitor wins between filename allocation and the atomic reservation.
 setting['download.path']='/music'
 const collision=task('reserve-collision');action.setList([collision]);const collisionPath=collision.metadata.filePath
 reserveHook=async p=>{if(p===collisionPath)files.set(p,'competitor')}
 const collisionCalls=reservations.length;core.start([collision.id]);await tick();urls.at(-1).resolve({url:'https://collision',type:'320k'});await tick();reserveHook=null
 assert.deepEqual(reservations.slice(collisionCalls),[collisionPath,'/music/reserve-collision_1.mp3'])
 assert.equal(jobs.at(-1).toFile,'/music/reserve-collision_1.mp3');assert.equal(files.get(collisionPath),'competitor')
 jobs.at(-1).resolve({statusCode:200,bytesWritten:10});await tick();await tick();await core.remove([collision.id]);assert.equal(files.get(collisionPath),'competitor')
 console.log('PASS reserve false retries numeric _1 suffix without overwriting or claiming competitor file')
 const denied=task('reserve-denied');action.setList([denied]);const beforeDenied=jobs.length;const beforeDeniedCalls=reservations.length
 reserveHook=async()=>{throw Error('reserve EACCES')};core.start([denied.id]);await tick();urls.at(-1).resolve({url:'https://denied',type:'320k'});await tick();reserveHook=null
 assert.equal(denied.status,'error');assert.match(denied.statusText,/reserve EACCES/);assert.equal(jobs.length,beforeDenied);assert.equal(reservations.length,beforeDeniedCalls+1);assert(!files.has(denied.metadata.filePath));assert.deepEqual(denied.metadata.ownedDownloadFiles??[],[]);await core.remove([denied.id])
 console.log('PASS reserve rejection marks error, starts no writer, and claims no file')
 for(const mode of ['remove','pause']){
  const item=task('reserve-pending-'+mode);action.setList([item]);const gate=defer();let entered=false;const beforeJobs=jobs.length;const target=item.metadata.filePath
  reserveHook=async()=>{entered=true;await gate.promise};core.start([item.id]);await tick();urls.at(-1).resolve({url:'https://pending/'+mode,type:'320k'});await tick();assert(entered);assert(!files.has(target))
  let removed=false;let removing
  if(mode==='remove'){removing=core.remove([item.id]).then(()=>{removed=true});await tick();assert(!removed);assert(state.list.includes(item))}
  else core.pause([item.id])
  gate.resolve();await tick();reserveHook=null;assert.equal(jobs.length,beforeJobs)
  if(mode==='remove'){await removing;assert(!files.has(target));assert(!state.list.includes(item));assert.deepEqual(item.metadata.ownedDownloadFiles,[])}
  else {
   assert.equal(item.status,'pause');assert(files.has(target));assert.deepEqual(item.metadata.ownedDownloadFiles,[target])
   const beforeDelete=deleted.length;core.start([item.id]);await tick();urls.at(-1).resolve({url:'https://resumed',type:'320k'});await tick()
   assert(deleted.slice(beforeDelete).includes(target),'resume cleans placeholder owned by canceled reservation');assert.equal(jobs.length,beforeJobs+1);assert.equal(jobs.at(-1).toFile,target)
   jobs.at(-1).resolve({statusCode:200,bytesWritten:10});await tick();await tick();await core.remove([item.id]);assert(!files.has(target));assert.deepEqual(item.metadata.ownedDownloadFiles,[])
  }
 }
 console.log('PASS pending reserve deletion waits and cleans late placeholder; pause records ownership, resume cleans/reuses original name, removal cleans final file')
 console.log('ALL ROUND 3 PRODUCTION REGRESSIONS PASSED');process.exit(0)
})().catch(e=>{console.error(e);process.exit(1)})
