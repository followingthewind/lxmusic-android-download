require('./hooks')
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path'),Module=require('module')
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tag-integrity-'));let mode='normal',writes=0,moves=0
const rnfs={
 stat:async p=>({size:fs.statSync(p).size}),
 read:async(p,n,pos)=>{
  const data=fs.readFileSync(p)
  if(mode==='eof'&&pos>=42)return ''
  return data.subarray(pos,pos+Math.min(n,100*1024)).toString('base64')
 },
 writeFile:async(p,s)=>fs.writeFileSync(p,Buffer.from(s,'base64')),
 appendFile:async(p,s)=>{writes++;if(mode==='drop')return;fs.appendFileSync(p,Buffer.from(s,'base64'))},
 moveFile:async(a,b)=>{moves++;fs.renameSync(a,b)},unlink:async p=>{if(fs.existsSync(p))fs.unlinkSync(p)},
}
const stubs={
  'react-native': { NativeModules: { UtilsModule: { replaceTagFile: async(a,b) => rnfs.moveFile(a,b) } } },'react-native-fs':rnfs,'@/store/setting/state':{__esModule:true,default:{setting:{'download.chunkSize':20}}},'react-native-quick-base64':{toByteArray:s=>new Uint8Array(Buffer.from(s,'base64')),fromByteArray:a=>Buffer.from(a).toString('base64'),byteLength:s=>Buffer.from(s,'base64').length}}
const load=Module._load;Module._load=function(n,...a){return n in stubs?stubs[n]:load.call(this,n,...a)}
const {embedTags}=require('../src/src/core/download/tags.ts')
const block=(type,data,last=false)=>{const h=Buffer.alloc(4);h[0]=type|(last?128:0);h.writeUIntBE(data.length,1,3);return Buffer.concat([h,data])}
const audio=Buffer.alloc(300000,0xa5),pic=Buffer.alloc(2*1024*1024,0x72)
const original=Buffer.concat([Buffer.from('fLaC'),block(0,Buffer.alloc(34)),block(6,pic,true),audio])
const p=path.join(dir,'test.flac')
const parse=b=>{let pos=4,last=false,blocks=[];while(!last){const type=b[pos]&127;last=!!(b[pos]&128);const len=b.readUIntBE(pos+1,3);blocks.push({type,data:b.subarray(pos+4,pos+4+len)});pos+=4+len}return {blocks,audio:b.subarray(pos)}}
;(async()=>{
 fs.writeFileSync(p,original);await embedTags(p,'flac',{title:'测试',artist:'歌手',lyric:'[00:01]歌词'})
 let result=parse(fs.readFileSync(p));assert(result.audio.equals(audio));assert(result.blocks.find(b=>b.type===6).data.equals(pic))
 console.log('PASS 2 MiB existing picture: complete metadata parsed, lyric-only embedding preserves cover and audio')
 const withLyrics=fs.readFileSync(p);await embedTags(p,'flac',{title:'测试',artist:'歌手',cover:Buffer.from([1,2,3]),coverMime:'image/jpeg'})
 result=parse(fs.readFileSync(p));assert(result.audio.equals(audio));assert(result.blocks.find(b=>b.type===4).data.includes(Buffer.from('歌词')))
 console.log('PASS cover-only embedding preserves existing lyrics')
 const plain=Buffer.concat([Buffer.from('fLaC'),block(0,Buffer.alloc(34),true),audio])
 for(const fault of ['eof','drop']){
  fs.writeFileSync(p,plain);mode=fault;moves=0
  await assert.rejects(embedTags(p,'flac',{title:'T',artist:'A',lyric:'L'}))
  assert(fs.readFileSync(p).equals(plain));assert.equal(moves,0);assert(!fs.readdirSync(dir).some(n=>n.includes('.tagtmp')))
  console.log('PASS '+fault+': incomplete copy rejected, original unchanged, temporary file cleaned')
 }
 mode='normal';const bad=Buffer.concat([Buffer.from('fLaC'),block(0,Buffer.alloc(34)),Buffer.from([0x86,0x20,0,0]),Buffer.alloc(12)])
 fs.writeFileSync(p,bad);await assert.rejects(embedTags(p,'flac',{title:'T',artist:'A'}));assert(fs.readFileSync(p).equals(bad))
 console.log('PASS truncated metadata rejected without replacing original')
})().catch(e=>{console.error(e);process.exitCode=1})
