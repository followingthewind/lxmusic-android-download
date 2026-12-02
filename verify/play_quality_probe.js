require('./hooks')
const assert=require('assert'),Module=require('module')
const Q=require('../src/src/core/music/quality.js')
let probes=0,requested
const stubs={
 '@/utils/data':{getMusicUrl:async()=>null,saveMusicUrl:async()=>{}},
 '@/core/list':{},
 '@/store/setting/state':{__esModule:true,default:{setting:{'player.playQuality':'master'}}},
 './qualitySupplement':{supplementQuality:async(list)=>{probes++;list[0].meta._qualitys.master={size:'100MB'}}},
 './utils':{
  getPlayQuality:(q,m)=>Q.pickPlayQuality(q,Q.filterAvailable(m.meta._qualitys,['master','flac','320k'])),
  handleGetOnlineMusicUrl:async({musicInfo})=>{requested=Q.pickPlayQuality('master',Q.filterAvailable(musicInfo.meta._qualitys,['master','flac','320k']));return {url:'mock://master',quality:requested,musicInfo,isFromCache:false}},
 },
}
const load=Module._load;Module._load=function(n,...a){return n in stubs?stubs[n]:load.call(this,n,...a)}
const {getMusicUrl}=require('../src/src/core/music/online.ts')
;(async()=>{
 const song={id:'wy_1',source:'wy',meta:{_qualitys:{flac:{}}}}
 assert.equal(await getMusicUrl({musicInfo:song,isRefresh:true}),'mock://master')
 assert.equal(probes,1);assert.equal(requested,'master')
 console.log('PASS old collection with flac-only metadata: probe before automatic quality selection → master')
})().catch(e=>{console.error(e);process.exitCode=1})
