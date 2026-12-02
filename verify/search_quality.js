require('./hooks')
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const Module = require('module')
const SRC = path.resolve(__dirname, '../src/src')
// 复用真实格式转换函数（用 Babel 单独转译，避免 RN UI 依赖）。
const utils = fs.readFileSync(path.join(SRC, 'utils/index.ts'),'utf8')
const start = utils.indexOf('export const toNewMusicInfo =')
const end = utils.indexOf('\nexport ',start+1)
const babel = require('../src/node_modules/@babel/core')
const code = babel.transformSync(utils.slice(start,end),{ filename:'converter.ts',babelrc:false,configFile:false,presets:[[require.resolve('../src/node_modules/@babel/preset-typescript')]],plugins:[require.resolve('../src/node_modules/@babel/plugin-transform-modules-commonjs')] }).code
const extracted = {exports:{}}
new Function('exports', code)(extracted.exports)
const toNewMusicInfo = extracted.exports.toNewMusicInfo
const fresh = () => ({key:'',list:[],limit:30,page:0,maxPage:0})
const state={ sources:['all','wy','tx','kg'],listInfos:{all:fresh(),wy:fresh(),tx:fresh(),kg:fresh()},maxPages:{},source:'wy' }
const raws={
 wy:{songmid:347230,source:'wy',name:'海阔天空',singer:'Beyond',types:[{type:'flac24bit'}],_types:{flac24bit:{}}},
 tx:{songmid:'song-mid',songId:123,source:'tx',name:'QQ测试',singer:'歌手',types:[],_types:{}},
 kg:{songmid:'kg-song',hash:'HASH',source:'kg',name:'酷狗测试',singer:'歌手',types:[],_types:{}},
}
let calls=0,probes=[]
const sdk={}
for(const source of ['wy','tx','kg'])sdk[source]={musicSearch:{search:async()=>{calls++;return {list:[structuredClone(raws[source])],source,allPage:1,limit:30,total:1}}}}
const quality={types:[{type:'master',size:'173MB'}],_types:{master:{size:'173MB'}}}
const stubs={
 '@/store/search/music/state':{__esModule:true,default:state},
 './state':{__esModule:true,default:state},
 '@/utils':{toNewMusicInfo,deduplicationList:list=>Array.from(new Map(list.map(m=>[m.id,m])).values())},
 '@/utils/common':{sortInsert:(arr,item)=>arr.push(item),similar:()=>1,arrPush:(a,b)=>a.push(...b)},
 '@/utils/musicSdk':{__esModule:true,default:sdk},
 '@/utils/musicSdk/wy/quality_detail':{getBatchMusicQualityInfo:async ids=>{probes.push(['wy',ids]);return Object.fromEntries(ids.map(id=>[id,quality]))}},
 '@/utils/musicSdk/tx/quality_detail':{getBatchMusicQualityInfo:items=>{probes.push(['tx',items]);return {promise:Promise.resolve(Object.fromEntries(items.map(i=>[i.id,quality])))}}},
 '@/utils/musicSdk/kg/quality_detail':{getBatchMusicQualityInfo:ids=>{probes.push(['kg',ids]);return {promise:Promise.resolve(Object.fromEntries(ids.map(id=>[id,quality])))}}},
}
const load=Module._load
Module._load=function(n,...args){return n in stubs ? stubs[n] : load.call(this,n,...args)}
global.app_event={musicInfoUpdate:()=>{}}
const {search}=require('../src/src/core/search/music.ts')
;(async()=>{
 const list=await search('海阔天空',1,'wy')
 assert(list[0].meta._qualitys.master)
 assert.deepEqual(probes[0],['wy',[347230]])
 console.log('PASS first wy search: raw songmid converted before real supplementQuality; master present before return')
 const before=calls
 const cached=await search('海阔天空',1,'wy')
 assert.equal(calls,before);assert(cached[0].meta._qualitys.master)
 console.log('PASS cached search retains quality without repeating SDK search')
 const all=await search('all',1,'all')
 assert.equal(all.length,3);assert(all.every(m=>m.meta._qualitys.master))
 assert(probes.some(([s,v])=>s==='tx'&&v[0].id===123))
 assert(probes.some(([s,v])=>s==='kg'&&v[0]==='HASH'))
 console.log('PASS aggregate search: wy/tx/kg receive normalized numeric IDs/hash and master metadata retained')
})().catch(e=>{console.error(e);process.exitCode=1})
