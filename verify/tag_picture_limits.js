const root=require('path').resolve(__dirname,'..');require(root+'/verify/hooks');const fs=require('fs'),os=require('os'),path=require('path'),Module=require('module'),assert=require('assert/strict');const dir=fs.mkdtempSync('/tmp/lx-review2-tags-');let commits=0;const stubs={'react-native-fs':{stat:async p=>({size:fs.statSync(p).size}),read:async(p,n,pos)=>fs.readFileSync(p).subarray(pos,pos+n).toString('base64'),writeFile:async(p,b)=>fs.writeFileSync(p,Buffer.from(b,'base64')),appendFile:async(p,b)=>fs.appendFileSync(p,Buffer.from(b,'base64')),unlink:async p=>fs.unlinkSync(p)},'react-native':{NativeModules:{UtilsModule:{replaceTagFile:async(a,b)=>{commits++;fs.renameSync(a,b)}}}},'react-native-quick-base64':{fromByteArray:a=>Buffer.from(a).toString('base64'),toByteArray:b=>new Uint8Array(Buffer.from(b,'base64')),byteLength:b=>Buffer.from(b,'base64').length},'@/store/setting/state':{__esModule:true,default:{setting:{'download.chunkSize':2}}}};const load=Module._load;Module._load=function(n,...a){return n in stubs?stubs[n]:load.call(this,n,...a)};const {embedTags}=require(root+'/src/src/core/download/tags.ts');const block=(type,data,last=false)=>{const h=Buffer.alloc(4);h[0]=type|(last?128:0);h.writeUIntBE(data.length,1,3);return Buffer.concat([h,data])};const sync=n=>Buffer.from([(n>>>21)&127,(n>>>14)&127,(n>>>7)&127,n&127]);const frame=(id,data)=>{const h=Buffer.alloc(10);h.write(id);h.writeUInt32BE(data.length,4);return Buffer.concat([h,data])};const pic=(type,text)=>{let data=Buffer.alloc(32);data.writeUInt32BE(type);data.writeUInt32BE(Buffer.byteLength(text),28);return Buffer.concat([data,Buffer.from(text)])};const apic=(type,text)=>frame('APIC',Buffer.concat([Buffer.from([0]),Buffer.from('image/jpeg\0'),Buffer.from([type,0,255,216,255]),Buffer.from(text)]));
const audio=Buffer.from([255,248,1,2,3,4,5]);
const plain=Buffer.concat([Buffer.from('fLaC'),block(0,Buffer.alloc(34),true),audio]);
const parseFlac=b=>{let p=4,last=false,blocks=[];while(!last){assert(p+4<=b.length);last=!!(b[p]&128);const n=b.readUIntBE(p+1,3);assert(p+4+n<=b.length);blocks.push({type:b[p]&127,data:b.subarray(p+4,p+4+n)});p+=4+n}return {blocks,audio:b.subarray(p)}};
const unsync=(b,p)=>b[p]*0x200000+b[p+1]*0x4000+b[p+2]*128+b[p+3];
const parseMp3=b=>{const end=10+unsync(b,6),frames=[];let p=10;while(p<end&&b[p]){const n=b[3]===4?unsync(b,p+4):b.readUInt32BE(p+4);frames.push(b.subarray(p,p+10+n));p+=10+n}return {frames,audio:b.subarray(end)}};
(async()=>{
 const file=path.join(dir,'limit.flac');
 for(const coverLength of [0xffffff-42,0xffffff-41,0x1000000]){
  fs.writeFileSync(file,plain);const before=commits;const operation=embedTags(file,'flac',{title:'T',artist:'A',cover:Buffer.alloc(coverLength,0x55),coverMime:'image/jpeg'});
  if(coverLength===0xffffff-42){await operation;const result=parseFlac(fs.readFileSync(file));assert(result.audio.equals(audio));assert.equal(result.blocks.find(b=>b.type===6).data.length,0xffffff);assert.equal(commits,before+1)}
  else{await assert.rejects(operation,/24-bit/);assert.equal(commits,before);assert(fs.readFileSync(file).equals(plain));assert(!fs.readdirSync(dir).some(n=>n.includes('.tagtmp')))}
 }
 fs.writeFileSync(file,plain);let before=commits;await assert.rejects(embedTags(file,'flac',{title:'x'.repeat(0x1000000),artist:''}),/24-bit/);assert.equal(commits,before);assert(fs.readFileSync(file).equals(plain));
 console.log('PASS FLAC PICTURE exact 0xffffff accepted; +1/16MiB picture and oversized Vorbis rejected with original unchanged and no commit/temp');
 const cover=Buffer.from([255,216,255,224,0,16,74,70,73,70,0,1,1,0,0,1,0,1,0,0,255,217]);
 for(const version of [3,4]){
  const raw=[apic(3,'OLD_FRONT'),apic(4,'BACK'),apic(8,'ARTIST'),frame('APIC',Buffer.from([0,1,2])),apic(3,'FLAGGED_FRONT'),frame('APIC',Buffer.from([0,...Buffer.from('image/jpeg'),0,3,65,66]))];raw[4][9]=version===3?0x80:0x02;
  if(version===4)for(const f of raw)sync(f.length-10).copy(f,4);
  const body=Buffer.concat(raw),mp3=path.join(dir,'pics'+version+'.mp3');fs.writeFileSync(mp3,Buffer.concat([Buffer.from([73,68,51,version,0,0]),sync(body.length),body,audio]));
  for(let repeat=0;repeat<2;repeat++){
   await embedTags(mp3,'mp3',{title:'',artist:'',cover});const out=fs.readFileSync(mp3),result=parseMp3(out);assert(result.audio.equals(audio));assert(!out.includes(Buffer.from('OLD_FRONT')));for(const kept of raw.slice(1))assert(result.frames.some(f=>f.equals(kept)));assert.equal(result.frames.length,raw.length);
  }
 }
 const preserved=[pic(4,'BACK'),pic(8,'ARTIST'),Buffer.from([0,0,0,3,255]),Buffer.concat([pic(3,'MALFORMED'),Buffer.from([1])])];
 const seed=Buffer.concat([Buffer.from('fLaC'),block(0,Buffer.alloc(34)),block(6,pic(3,'OLD_FRONT')),...preserved.map((p,i)=>block(6,p,i===preserved.length-1)),audio]);
 fs.writeFileSync(file,seed);
 for(let repeat=0;repeat<2;repeat++){
  await embedTags(file,'flac',{title:'',artist:'',cover});const out=fs.readFileSync(file),result=parseFlac(out);assert(result.audio.equals(audio));assert(!out.includes(Buffer.from('OLD_FRONT')));for(const kept of preserved)assert(result.blocks.some(b=>b.type===6&&b.data.equals(kept)));assert.equal(result.blocks.filter(b=>b.type===6).length,5);
 }
 console.log('PASS ID3v2.3/v2.4 and FLAC replace only parsed type3; back/artist/flagged/unknown pictures byte-exact; repeat embed and audio preserved');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>fs.rmSync(dir,{recursive:true,force:true}));
