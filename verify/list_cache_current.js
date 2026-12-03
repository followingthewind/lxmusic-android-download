require('./hooks')
const assert=require('assert/strict'),Module=require('module')
const pending=[];let calls=0
const old=Module._load
Module._load=function(n,...args){
 if(n==='@/utils/data')return {getListMusics:()=>{calls++;return new Promise(resolve=>pending.push(resolve))},removeListPosition:async()=>{},removeListUpdateInfo:async()=>{}}
 if(n==='@/utils/common')return {}
 if(n==='@/config/constant')return {LIST_IDS:{DEFAULT:'default',LOVE:'love',TEMP:'temp'}}
 return old.call(this,n,...args)
}
const l=require('../src/src/utils/listManage.ts')
;(async()=>{
 const read=l.getListMusics('a'),fresh=[{id:'fresh'}];l.setMusicList('a',fresh);pending.shift()([{id:'stale'}]);assert.equal(await read,fresh);assert.equal(await l.getListMusics('a'),fresh)
 const removed=l.getListMusics('b');l.removeMusicList('b');pending.shift()([{id:'deleted'}]);assert.deepEqual(await removed,[]);assert.equal(l.allMusicList.has('b'),false)
 const userRemoved=l.getListMusics('c');l.userListsRemove(['c']);pending.shift()([{id:'deleted-user'}]);assert.deepEqual(await userRemoved,[]);assert.equal(l.allMusicList.has('c'),false)
 const aba=l.getListMusics('d');l.setMusicList('d',[]);l.removeMusicList('d');pending.shift()([{id:'old-d'}]);assert.deepEqual(await aba,[]);assert.equal(l.allMusicList.has('d'),false)
 const again=l.getListMusics('d');pending.shift()([{id:'new-d'}]);assert.equal((await again)[0].id,'new-d');assert.equal((await l.getListMusics('d'))[0].id,'new-d');assert.equal(calls,5)
 console.log('PASS actual listManage: delayed read cannot overwrite fresh cache or resurrect deleted/ABA lists; valid retry and warm cache remain functional')
})().catch(e=>{console.error(e);process.exitCode=1})
