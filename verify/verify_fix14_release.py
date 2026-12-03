"""Verify current restored-baseline release, including absence of daily-rec feature."""
from pathlib import Path
import hashlib,json,subprocess,tempfile,zipfile
root=Path(__file__).resolve().parents[1];src=root/'src'
apk=src/'android/app/build/outputs/apk/release/lx-music-mobile-v1.9.4-universal.apk'
old=root/'out/lx-music-mobile-v1.9.4-hq-fix13-universal.apk'
tools=Path('/opt/build-tools34/bt34');sha=lambda b:hashlib.sha256(b).hexdigest()
assert (src/'build_fix14.exit').read_text().strip()=='0'
assert 'BUILD SUCCESSFUL' in (src/'build_fix14.log').read_text()
inputs=json.loads((src/'build_fix14.inputs.json').read_text())
for rel,digest in inputs.items():assert sha((src/rel).read_bytes())==digest,rel
mapping=json.loads((src/'android/app/build/intermediates/sourcemaps/react/release/index.android.bundle.packager.map').read_text())
contents={}
for name,value in zip(mapping['sources'],mapping['sourcesContent']):
 p=Path(name);p=p if p.is_absolute() else src/p
 try:rel=p.resolve().relative_to(src.resolve()).as_posix()
 except ValueError:continue
 if rel.startswith('src/') and p.suffix in {'.js','.jsx','.ts','.tsx','.json'} and rel in inputs:
  assert value==p.read_text(),rel;contents[rel]=value
critical=['src/core/download/index.ts','src/core/download/tags.ts','src/core/download/metadata.ts','src/core/music/online.ts','src/core/music/qualitySupplement.ts','src/core/player/player.ts','src/core/init/player/playerEvent.ts','src/core/init/player/playProgress.ts','src/plugins/storage.ts','src/core/common.ts','src/utils/listManage.ts','src/screens/Home/Vertical/Main.tsx']
for rel in critical:assert rel in contents,rel
assert len(contents)>100
assert not any('/dailyRecommendation/' in name or '/DailyRecommendation/' in name for name in mapping['sources'])
with zipfile.ZipFile(apk) as z,zipfile.ZipFile(old) as previous:
 assert z.testzip() is None
 bundle=z.read('assets/index.android.bundle')
 assert bundle==(src/'android/app/build/generated/assets/createBundleReleaseJsAndAssets/index.android.bundle').read_bytes()
 assert sha(bundle)!=sha(previous.read('assets/index.android.bundle'))
 abis=sorted({n.split('/')[1] for n in z.namelist() if n.startswith('lib/') and n.endswith('.so')})
 assert abis==['arm64-v8a','armeabi-v7a','x86','x86_64']
 script='assets/script/user-api-preload.js';assert z.read(script)==(src/'android/app/src/main'/script).read_bytes()
 for marker in ['reserveDownloadFile','replaceTagFile','@___STORAGE_GC_V1___','ownedDownloadFiles','trackNumber','albumArtist']:
  assert marker.encode() in bundle,marker
 for marker in ['daily_behavior_history_v1','daily_personalized_cache_v2','daily_personalized_exposures_v1']:
  assert marker.encode() not in bundle,marker
 dex_dump=''
 with tempfile.TemporaryDirectory(prefix='fix14-dex-') as d:
  for name in z.namelist():
   if name.startswith('classes') and name.endswith('.dex'):
    data=z.read(name)
    if b'Lcn/toside/music/mobile/utils/UtilsModule;' not in data:continue
    p=Path(d)/name;p.write_bytes(data)
    dex_dump+=subprocess.check_output([str(tools/'dexdump'),'-l','plain',str(p)]).decode('utf-8',errors='replace')
 for marker in ['Lcn/toside/music/mobile/utils/TagFileReplace;','Lcn/toside/music/mobile/utils/DownloadFileReserve;',"name          : 'replaceTagFile'","name          : 'reserveDownloadFile'"]:
  assert marker in dex_dump,marker

def cert(p):
 out=subprocess.check_output([str(tools/'apksigner'),'verify','--print-certs',str(p)],text=True)
 return next(line.split(': ',1)[1] for line in out.splitlines() if 'certificate SHA-256 digest:' in line)
fingerprint=cert(apk);assert fingerprint==cert(old)
package=subprocess.check_output([str(tools/'aapt'),'dump','badging',str(apk)],text=True).splitlines()[0]
assert "name='cn.toside.music.mobile'" in package and "versionCode='81'" in package and "versionName='1.9.4'" in package
subprocess.run([str(tools/'zipalign'),'-c','4',str(apk)],check=True,capture_output=True)
data=apk.read_bytes();report={'package':'cn.toside.music.mobile','versionName':'1.9.4','versionCode':81,'bytes':len(data),'md5':hashlib.md5(data).hexdigest(),'sha256':sha(data),'bundle_sha256':sha(bundle),'certificate_sha256':fingerprint,'abis':abis,'verified_inputs':len(inputs),'verified_app_modules':len(contents),'critical_modules':critical,'daily_recommendation_included':False,'physical_device_tested':False}
(src/'build_fix14.verified.json').write_text(json.dumps(report,indent=2)+'\n')
print('PASS unchanged build inputs and exact sourcemap modules; downloaded metadata, playback, storage, quality and native bridges included; daily recommendation absent')
print('PASS ZIP, signing identity, four ABIs, package version and alignment')
print(json.dumps(report,indent=2))
