require('./hooks')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const Module = require('module')
const { normalizeChunkSize, chunkSizeBytes } = require('../src/src/core/download/chunkSize.ts')
for (const [input, expected] of [[0.25,2],[100,40],[2,2],[10,10],[20,20],[30,30],[40,40],[15,10],[19,20],[undefined,20],['',20],['bad',20],[Infinity,20]]) {
  assert.equal(normalizeChunkSize(input), expected)
}
assert.equal(chunkSizeBytes(2),2097152)
assert.equal(chunkSizeBytes(40),41943040)
console.log('PASS five presets, nearest legacy value, invalid default')
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'chunk-setting-'))
const setting = { setting: { 'download.chunkSize': 2 } }
let requests = []
const stubs = {
  '@/store/setting/state': { __esModule:true,default:setting },
  'react-native-fs': {
    stat: async p => ({size:fs.statSync(p).size}),
    read: async(p,n,pos) => {
      requests.push(n)
      const data=fs.readFileSync(p)
      // 模拟原生短读，验证仍按实际读取字节数前进。
      return data.subarray(pos,pos+Math.min(n,100*1024)).toString('base64')
    },
    writeFile:async(p,s) => fs.writeFileSync(p,Buffer.from(s,'base64')),
    appendFile:async(p,s) => fs.appendFileSync(p,Buffer.from(s,'base64')),
    moveFile:async(a,b) => fs.renameSync(a,b),
    unlink:async p => fs.unlinkSync(p),
  },
  'react-native-quick-base64': {
    fromByteArray:a=>Buffer.from(a).toString('base64'),
    toByteArray:s=>new Uint8Array(Buffer.from(s,'base64')),
    byteLength:s=>Buffer.from(s,'base64').length,
  },
}
const load=Module._load
Module._load=function(n,...args){
  if (n === 'react-native') return { NativeModules: { UtilsModule: { replaceTagFile: async(a,b) => fs.renameSync(a,b) } } }
return n in stubs ? stubs[n] : load.call(this,n,...args)}
const {embedTags}=require('../src/src/core/download/tags.ts')
;(async()=>{
  const audio=Buffer.alloc(3*1024*1024+37,0xab)
  for(const mib of [2,10,20,30,40]){
    setting.setting['download.chunkSize']=mib
    const p=path.join(dir,'test.flac')
    fs.writeFileSync(p,Buffer.concat([Buffer.from('fLaC'),Buffer.from([0x80,0,0,34]),Buffer.alloc(34),audio]))
    requests=[]
    const { buildEmbeddedLyric } = require('../src/src/core/download/embedLyric.ts')
    const lyric = buildEmbeddedLyric({ lyric: '[00:01.00]中文歌词', tlyric: '[00:01.00]Translated lyrics', rlyric: '[00:01.00]zhong wen ge ci' })
    await embedTags(p,'flac',{title:'测试歌曲',artist:'歌手',lyric})
    assert(requests.every(n=>n<=chunkSizeBytes(mib)))
    assert(requests.includes(Math.min(chunkSizeBytes(mib),audio.length)))
    const out=fs.readFileSync(p)
    let offset=4,last=false
    while(!last){last=!!(out[offset]&0x80);offset+=4+out.readUIntBE(offset+1,3)}
    assert(out.subarray(offset).equals(audio))
    assert(out.includes(Buffer.from('中文歌词','utf8')))
    assert(out.includes(Buffer.from('Translated lyrics','utf8')))
    assert(out.includes(Buffer.from('zhong wen ge ci','utf8')))
    console.log(`PASS ${mib} MiB: real reads use setting; short reads preserve audio and Chinese lyric`)
  }
})().catch(e=>{console.error(e);process.exitCode=1})
