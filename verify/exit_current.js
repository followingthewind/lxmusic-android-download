const assert=require('assert/strict'),fs=require('fs'),vm=require('vm'),path=require('path')
const ts=require('../src/node_modules/typescript')
const file=path.resolve(__dirname,'../src/src/core/common.ts'),source=fs.readFileSync(file,'utf8')
const code=source.slice(source.indexOf('let isDestroying ='),source.indexOf('export const setFontSize'))+'\nexports.exit=exitApp'
const events=[];let callback,timers=0,cleared=0
const sandbox={exports:{},console:{log(){}},Promise,setTimeout:(cb,ms)=>{assert.equal(ms,3000);callback=cb;return ++timers},clearTimeout:()=>cleared++,hideDesktopLyric:()=>{throw Error('native sync failure')},destroyPlayer:async()=>{throw Error('native async failure')},hideDesktopLyricView:async()=>{},utilExitApp:()=>events.push('exit')}
vm.runInNewContext(ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,sandbox)
const tick=()=>new Promise(r=>setImmediate(r))
;(async()=>{sandbox.exports.exit('test');sandbox.exports.exit('duplicate');await tick();assert.deepEqual(events,['exit']);assert.equal(timers,1);assert.equal(cleared,1)
 sandbox.destroyPlayer=()=>new Promise(()=>{});sandbox.exports.exit('hang');await tick();assert.equal(events.length,1);callback();await tick();assert.equal(events.length,2)
 console.log('PASS actual exit: sync/async failure handled, duplicate calls guarded, hung native teardown bounded3s with timer cleanup')
})().catch(e=>{console.error(e);process.exitCode=1})
