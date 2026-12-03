require('./hooks')
const assert=require('assert/strict'),Module=require('module')
const tick=()=>new Promise(r=>setImmediate(r))
const jobs=[],files=new Map(),writes=[]
let rejectMetadata=false,rejectTags=false,holdMetadata=false,releaseMetadata
const setting={'download.fileName':'歌名','download.quality':'320k','download.path':'/music','download.saveLrc':false,'download.embedLyric':false,'download.embedCover':false,'list.addMusicLocationType':'bottom'}
let active=0,peak=0
const stubs={
 'react-native':{NativeModules:{UtilsModule:{reserveDownloadFile:async p=>{if(files.has(p))return false;files.set(p,'');return true}}}},
 'react-native-fs':{ExternalDirectoryPath:'/private',downloadFile(opts){let resolve;const promise=new Promise(r=>resolve=r);jobs.push({opts,resolve});return {jobId:jobs.length,promise}},stopDownload(){}},
 '@/config/constant':{storageDataPrefix:{downloadList:'downloads'}},
 '@/store/setting/state':{default:{setting},__esModule:true},
 '@/plugins/storage':{getData:async()=>null,saveData:async()=>{}},
 '@/core/music/online':{getMusicUrl:async()=> 'https://audio.invalid',getLyricInfo:async()=>{throw Error('no lyric')},getPicUrl:async()=>{throw Error('no cover')}},
 '@/core/music/utils':{getAvailableQualities:()=>['320k'],getPlayQuality:q=>q,getBatchDownloadQuality:q=>q},
 '@/utils/common':{filterFileName:s=>s},
 '@/utils/tools':{formatMusicName:(f,n)=>n,toast(){},checkStoragePermissions:async()=>true,requestStoragePermission:async()=>true},
 '@/utils/fs':{existsFile:async p=>files.has(p)||!p.endsWith('.mp3'),mkdir:async()=>{},unlink:async p=>{files.delete(p)},writeFile:async()=>{}},
 './metadata':{getDownloadMetadata:async()=>{if(holdMetadata)await new Promise(r=>releaseMetadata=r);if(rejectMetadata)throw Error('details offline');return {album:'详情专辑',trackNumber:2,date:'2024-01-01'}}},
 './tags':{isEmbedSupported:ext=>['mp3','flac'].includes(ext),embedTags:async(path,ext,options)=>{active++;peak=Math.max(peak,active);try{await tick();if(rejectTags)throw Error('tag failure');writes.push({path,ext,options})}finally{active--}}},
}
const old=Module._load;Module._load=function(n,...args){return n in stubs?stubs[n]:old.call(this,n,...args)}
global.i18n={t:k=>k}
const core=require('../src/src/core/download/index.ts'),action=require('../src/src/store/download/action.ts').default
const info=id=>({id,source:'wy',name:'标题'+id,singer:'歌手',meta:{songId:id,albumName:'列表专辑',_qualitys:{'320k':{}}}})
const finish=async id=>{const t=core.createTasks([info(id)],'320k')[0];action.addTasks([t],'bottom');core.start([t.id]);await tick();jobs.at(-1).resolve({statusCode:200,bytesWritten:12});await tick();return t}
const settle=async t=>{for(let i=0;i<50&&t.processing;i++)await tick();assert.equal(t.processing,false);assert.equal(t.status,'completed')}
;(async()=>{
 let t=await finish('1');await settle(t);assert.equal(writes.length,1);assert.equal(writes[0].options.title,'标题1');assert.equal(writes[0].options.artist,'歌手');assert.equal(writes[0].options.album,'详情专辑');assert.equal(writes[0].options.trackNumber,2);assert.equal(t.embedLyric,undefined);assert.equal(t.embedCover,undefined)
 rejectMetadata=true;t=await finish('2');await settle(t);assert.equal(writes.at(-1).options.album,'列表专辑');assert.equal(t.embedError,undefined);rejectMetadata=false
 rejectTags=true;t=await finish('3');await settle(t);assert(t.embedError.includes('tag failure'));assert(t.statusText.includes('download_embed_failed_tag'));rejectTags=false
 console.log('PASS both switches off writes basic+extended tags; detail failure falls back; tag failure reports without invalidating downloaded audio')
 setting['download.embedLyric']=true;setting['download.embedCover']=true;t=await finish('4');await settle(t);assert.equal(writes.at(-1).options.album,'详情专辑');assert.equal(t.embedLyric,'failed');assert.equal(t.embedCover,'failed');setting['download.embedLyric']=false;setting['download.embedCover']=false
 holdMetadata=true;t=await finish('5');const before=writes.length;let removed=false;const removing=core.remove([t.id]).then(()=>removed=true);await tick();assert.equal(removed,false);holdMetadata=false;releaseMetadata();await removing;assert.equal(writes.length,before)
 const a=await finish('6'),b=await finish('7');await settle(a);await settle(b);assert.equal(peak,1)
 console.log('PASS cover/lyric acquisition failure still writes basics; deleting pending detail skips tag write; all tag processing concurrency stays1')
})().catch(e=>{console.error(e);process.exitCode=1})
