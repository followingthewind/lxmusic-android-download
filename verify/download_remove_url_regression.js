const root=require('path').resolve(__dirname,'..');require(root+'/verify/hooks');const Module=require('module'),assert=require('assert/strict');const defer=()=>{let resolve,reject;let promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}};const tick=()=>new Promise(r=>setImmediate(r));const urls=[],jobs=[],deleted=[],files=new Map();let gate=defer(),blocked=false,hold=false;const setting={'download.fileName':'歌名','download.quality':'320k','download.path':'/music','download.saveLrc':false,'download.embedLyric':false,'download.embedCover':false,'list.addMusicLocationType':'bottom'};const stubs={'react-native':{NativeModules:{UtilsModule:{reserveDownloadFile:async p=>{if(files.has(p))return false;files.set(p,'');return true}}}},'react-native-fs':{ExternalDirectoryPath:'/private',downloadFile(opts){const d=defer();jobs.push({...opts,...d});return {jobId:jobs.length,promise:d.promise}},stopDownload(){}},'@/config/constant':{storageDataPrefix:{downloadList:'x'}},'@/store/setting/state':{default:{setting},__esModule:true},'@/plugins/storage':{saveData:async()=>{},getData:async()=>null},'@/core/music/online':{getLyricInfo:async()=>({lyric:'[00:00]test'}),getMusicUrl(){const d=defer();urls.push(d);return d.promise}},'@/core/music/utils':{getAvailableQualities:()=>['320k'],getPlayQuality:q=>q,getBatchDownloadQuality:q=>q},'@/utils/common':{filterFileName:s=>s},'@/utils/tools':{formatMusicName:(f,n)=>n,toast(){},checkStoragePermissions:async()=>true,requestStoragePermission:async()=>true},'@/utils/fs':{existsFile:async p=>files.has(p)||(!p.endsWith('.mp3')&&!p.endsWith('.lrc')),mkdir:async()=>{},unlink:async p=>{deleted.push(p);if(hold&&p.endsWith('.mp3')&&!blocked){blocked=true;await gate.promise}files.delete(p)},writeFile:async(p,data)=>{files.set(p,data)}},'./tags':{embedTags:async()=>{},isEmbedSupported:()=>true}};const load=Module._load;Module._load=function(n,...a){
  if (n === './metadata') return { getDownloadMetadata: async info => ({ album: info.meta?.albumName }) }
return n in stubs?stubs[n]:load.call(this,n,...a)};global.i18n={t:k=>k};const core=require(root+'/src/src/core/download/index.ts'),state=require(root+'/src/src/store/download/state.ts').default,action=require(root+'/src/src/store/download/action.ts').default;const music=id=>({id,source:'wy',name:id,singer:'s',meta:{_qualitys:{'320k':{}}}});const task=(id,status='pause')=>({...core.createTasks([music(id)],'320k')[0],status});
const complete=async id=>{
 const item=task(id);action.addTasks([item],'bottom');setting['download.saveLrc']=true;
 core.start([item.id]);urls.at(-1).resolve('https://complete');await tick();
 jobs.at(-1).resolve({statusCode:200,bytesWritten:10});await tick();await tick();
 setting['download.saveLrc']=false;assert.equal(item.status,'completed');return item;
};
(async()=>{
 const list=['a','b','c','d'].map(id=>task(id));action.setList(list);core.start(list.map(t=>t.id));assert.equal(urls.length,3);
 core.pause(list.slice(0,3).map(t=>t.id));await tick();assert.equal(urls.length,4,'fourth task gets released slot');
 core.start([list[0].id]);await tick();assert.equal(urls.length,5,'resume does not wait for old URL');
 await core.remove([list[1].id]);assert(!state.list.includes(list[1]));
 urls[0].resolve('https://late/old');urls[1].resolve('https://late/removed');urls[2].reject(Error('late canceled URL rejection'));await tick();assert.equal(jobs.length,0);
 core.pause(state.list.map(t=>t.id));await tick();await core.remove(state.list.map(t=>t.id),false);
 console.log('PASS pure URL cancellation frees slots, resume/remove settle, stale URLs cannot start native jobs');
 for(const flags of [[true,false],[false,true],[false,false]]){
  const old=await complete('overlap'+flags.join(''));action.setList([old]);hold=true;blocked=false;gate=defer();const before=deleted.length;
  let secondDone=false;const first=core.remove([old.id],flags[0]);const second=core.remove([old.id],flags[1]).then(()=>{secondDone=true});
  await tick();
  if(flags.some(Boolean)){assert(blocked);assert(!secondDone,'all callers share deletion barrier');
   await core.addTasks([music(old.metadata.musicInfo.id)],'320k');assert.equal(state.list.length,1);assert.equal(state.list[0],old);
   gate.resolve();
  }
  await Promise.all([first,second]);assert.equal(state.list.length,0);assert.equal(deleted.length-before,flags.some(Boolean)?2:0);
  hold=false;await core.addTasks([music(old.metadata.musicInfo.id)],'320k');const replacement=state.list[0];assert(replacement&&replacement!==old);
  const jobCount=jobs.length;urls.at(-1).resolve('https://new/audio');await tick();assert.equal(jobs.length,jobCount+1);assert.equal(state.list[0],replacement);
  jobs.at(-1).resolve({statusCode:200,bytesWritten:10});await tick();await tick();await core.remove([replacement.id],false);
 }
 console.log('PASS overlapping removals merge true/false intent, retain lock through unlink, and preserve re-added tasks');
 const nativeTask=task('native-remove');action.setList([nativeTask]);core.start([nativeTask.id]);urls.at(-1).resolve('https://native/audio');await tick();
 let nativeRemoved=false;const nativeRemoving=core.remove([nativeTask.id]).then(()=>{nativeRemoved=true});await tick();assert(!nativeRemoved,'native removal waits for writer');
 jobs.at(-1).reject(Error('stopped native writer'));await nativeRemoving;assert.equal(state.list.length,0);
 console.log('PASS removal waits for native writer settlement');
 const mixed=[];for(const id of ['mixed-a','mixed-b','mixed-c'])mixed.push(await complete(id));action.setList(mixed);hold=false;const beforeMixed=deleted.length;
 await Promise.all([core.remove(mixed.slice(0,2).map(t=>t.id),false),core.remove(mixed.slice(1).map(t=>t.id),true)]);
 assert.equal(state.list.length,0);assert.deepEqual(deleted.slice(beforeMixed).sort(),mixed.slice(1).flatMap(t=>[t.metadata.filePath,t.metadata.filePath.replace('.mp3','.lrc')]).sort());
 console.log('PASS partially overlapping ID batches merge per-ID deletion flags');
 const old=await complete('identity');action.setList([old]);hold=true;blocked=false;gate=defer();const deleting=core.remove([old.id]);await tick();assert(blocked);
 const replacement=task('identity');action.setList([replacement]);gate.resolve();await deleting;assert.equal(state.list[0],replacement);
 console.log('PASS removal checks captured task identity before list deletion');
 hold=false;
 const reserveModule=stubs['react-native'].NativeModules.UtilsModule,originalReserve=reserveModule.reserveDownloadFile;
 for(const mode of ['false','throw']){
  const id='lyric-reserve-'+mode,lrc='/music/'+id+'.lrc',calls=[];
  files.set(lrc,'foreign lyric');
  reserveModule.reserveDownloadFile=async p=>{calls.push(p);if(p===lrc&&mode==='throw')throw Error('lyric reserve EACCES');return originalReserve(p)};
  const item=await complete(id);
  assert(calls.includes(lrc),'sidecar must use native exclusive reservation');assert.equal(files.get(lrc),'foreign lyric');assert(!item.metadata.ownedDownloadFiles.includes(lrc));
  await core.remove([item.id]);assert.equal(files.get(lrc),'foreign lyric');assert(!files.has(item.metadata.filePath));
 }
 reserveModule.reserveDownloadFile=originalReserve;
 console.log('PASS lyric reservation false/rejection preserves foreign sidecar, never claims it, and audio still completes');process.exit(0)
})().catch(e=>{console.error(e);process.exit(1)});
