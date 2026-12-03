require('./hooks')
const assert=require('assert/strict'),Module=require('module')
let calls=0,cancels=0,timer,reply,fail=false
const oldLoad=Module._load
Module._load=function(name,...args){
 if(name==='@/utils/musicSdk/wy/musicInfo')return id=>{calls++;return {promise:fail?Promise.reject(Error('offline')):new Promise(resolve=>reply=resolve),cancelHttp:()=>{cancels++}}}
 if(name==='@/utils/request')return {httpFetch:(url,options)=>{calls++;assert.equal(options.body.req.param.song_mid,'QQ123');return {promise:new Promise(resolve=>reply=resolve),cancelHttp:()=>{cancels++}}}}
 return oldLoad.call(this,name,...args)
}
const realSet=global.setTimeout,realClear=global.clearTimeout
global.setTimeout=(cb,ms)=>{assert.equal(ms,5000);timer=cb;return 1}
global.clearTimeout=()=>{timer=null}
const {getDownloadMetadata}=require('../src/src/core/download/metadata.ts')
const tick=()=>new Promise(r=>setImmediate(r))
const song=(id='123',source='wy')=>({id:source+'_'+id,source,meta:{songId:id,albumName:'列表专辑'}})
;(async()=>{
 const p=getDownloadMetadata(song());reply({id:123,al:{name:'详情专辑'},no:3,cd:'2',publishTime:Date.UTC(2024,1,29),ar:[{name:'不是专辑艺人'}]});const result=await p
 assert.equal(result.album,'详情专辑');assert.equal(result.trackNumber,3);assert.equal(result.discNumber,2);assert.equal(result.date,'2024-02-29');assert.equal(result.albumArtist,undefined)
 await getDownloadMetadata(song());assert.equal(calls,1)
 const other=await getDownloadMetadata(song('x','kw'));assert.equal(other.album,'列表专辑');assert.equal(calls,1)
 const mismatch=getDownloadMetadata(song('124'));reply({id:999,al:{name:'错误专辑'},no:9});assert.equal((await mismatch).album,'列表专辑');assert.equal(calls,2)
 fail=true;assert.equal((await getDownloadMetadata(song('124'))).album,'列表专辑');fail=false
 const retry=getDownloadMetadata(song('124'));reply({id:124,al:{name:'重试'},no:0,cd:'not a disc',publishTime:0});const retried=await retry;assert.equal(retried.album,'重试');assert.equal(retried.trackNumber,undefined)
 const sameA=getDownloadMetadata(song('128'));const sameB=getDownloadMetadata({...song('128'),meta:{...song('128').meta,albumName:'第二个列表'}});const beforeShared=calls;reply({id:128,al:{name:'共享详情'},no:6});assert.equal((await sameA).album,'共享详情');assert.equal((await sameB).trackNumber,6);assert.equal(calls,beforeShared);console.log('PASS concurrent same-song consumers share original bounded detail wait and a single native request');
 console.log('PASS exact identity, explicit list fallback, valid track/disc/date, no invented album artist; success cache and failure retry')
 const hang=getDownloadMetadata(song('125'));const late=reply;await tick();timer();assert.equal((await hang).album,'列表专辑');assert.equal(cancels,1)
 const count=calls;assert.equal((await getDownloadMetadata(song('126'))).album,'列表专辑');assert.equal(calls,count,'unsettled physical request cannot accumulate')
 late({id:125,al:{name:'迟到'}});await tick();const fresh=getDownloadMetadata(song('125'));assert.equal(calls,count+1,'timed-out result not cached');reply({id:125,al:{name:'新结果'}});assert.equal((await fresh).album,'新结果')
 let live=true;const canceled=getDownloadMetadata(song('127'),()=>live);live=false;reply({id:127,al:{name:'已取消'}});assert.equal((await canceled).album,'列表专辑');assert.equal(timer,null)
 console.log('PASS bounded 5s wait/cancel, pending physical request cap, late response not cached, invalid consumer fallback and timer cleanup')
 const tx=getDownloadMetadata(song('QQ123','tx'));reply({body:{code:0,req:{code:0,data:{track_info:{mid:'QQ123',album:{name:'QQ专辑'},index_album:4,index_cd:1,time_public:'2023-05-06',singer:[{name:'非专辑艺人'}]}}}}});const txTags=await tx;assert.equal(txTags.album,'QQ专辑');assert.equal(txTags.trackNumber,4);assert.equal(txTags.discNumber,1);assert.equal(txTags.date,'2023-05-06');assert.equal(txTags.albumArtist,undefined);console.log('PASS QQ raw detail endpoint/body, exact MID, explicit album/track/disc/date and no inferred album artist')
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{global.setTimeout=realSet;global.clearTimeout=realClear})
