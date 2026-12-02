require('./hooks')
const assert=require('assert'),Module=require('module')
let response
const load=Module._load
Module._load=function(n,...a){
 if(n==='../../request')return {httpFetch:()=>({promise:Promise.resolve(response)})}
 if(n==='../../index')return {sizeFormate:n=>String(n)}
 return load.call(this,n,...a)
}
const {getMusicQualityInfo}=require('../src/src/utils/musicSdk/wy/quality_detail.js')
;(async()=>{
 response={statusCode:200,body:{code:200,data:{jm:{size:0},hr:{size:200},je:{size:-1},h:{size:100}}}}
 const q=await getMusicQualityInfo(347230).requestObj.promise
 assert(!q._types.master&&!q._types.atmos&&q._types.hires&&q._types['320k'])
 console.log('PASS wy excludes zero/negative size, retains positive hires and 320k')
 response={statusCode:200,body:{code:500}}
 await assert.rejects(getMusicQualityInfo(1).requestObj.promise)
 response={statusCode:503,body:{code:200}}
 await assert.rejects(getMusicQualityInfo(1).requestObj.promise)
 console.log('PASS wy rejects both business error and HTTP error')
})().catch(e=>{console.error(e);process.exitCode=1})
