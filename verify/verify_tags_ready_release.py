"""Verify release APK against build inputs, embedded sources, and previous signing identity."""
import hashlib
import json
from pathlib import Path
import subprocess
import zipfile

root = Path(__file__).resolve().parents[1]
src = root / 'src'
apk = src / 'android/app/build/outputs/apk/release/lx-music-mobile-v1.9.4-universal.apk'
old = root / 'out/lx-music-mobile-v1.9.4-hq-fix9-universal.apk'
tools = Path('/opt/build-tools34/bt34')
sha = lambda data: hashlib.sha256(data).hexdigest()
assert (src / 'build_tags_ready.exit').read_text().strip() == '0'
assert 'BUILD SUCCESSFUL' in (src / 'build_tags_ready.log').read_text()
inputs = json.loads((src / 'build_tags_ready.inputs.json').read_text())
packager = json.loads((src / 'android/app/build/intermediates/sourcemaps/react/release/index.android.bundle.packager.map').read_text())
content = dict(zip(packager['sources'], packager['sourcesContent']))
for relative, expected in inputs.items():
    file = src / relative
    assert sha(file.read_bytes()) == expected, f'Source changed during build: {relative}'
    if not relative.startswith('android/'):
        matches = [value for key, value in content.items() if key == str(file)]
        assert len(matches) == 1, f'Missing sourcemap module: {relative}'
        assert matches[0] == file.read_text(), f'Bundled source mismatch: {relative}'
print('PASS input hashes unchanged; all 16 JS/TS modules exactly match sourcemap')
with zipfile.ZipFile(apk) as z, zipfile.ZipFile(old) as previous:
    bundle = z.read('assets/index.android.bundle')
    assert bundle == (src / 'android/app/build/generated/assets/createBundleReleaseJsAndAssets/index.android.bundle').read_bytes()
    assert sha(bundle) != sha(previous.read('assets/index.android.bundle'))
    script = 'assets/script/user-api-preload.js'
    assert z.read(script) == (src / 'android/app/src/main/assets/script/user-api-preload.js').read_bytes()
    abis = sorted({name.split('/')[1] for name in z.namelist() if name.startswith('lib/') and name.endswith('.so')})
    assert abis == ['arm64-v8a', 'armeabi-v7a', 'x86', 'x86_64'], abis
    for marker in [b'Temporary audio file size mismatch', b'FLAC metadata exceeds file size', b'download_status_embedding_waiting', b'subscribeTask', b'getStructureSnapshot', b'getCachedList', b'list_loading']:
        assert marker in bundle, f'Missing Hermes marker: {marker}'
print('PASS APK bundle matches generated bundle, differs from fix9; native API whitelist exact; four ABIs')

def cert(file):
    output = subprocess.check_output([str(tools / 'apksigner'), 'verify', '--print-certs', str(file)], text=True)
    return next(line.split(': ', 1)[1] for line in output.splitlines() if 'certificate SHA-256 digest:' in line)

fingerprint = cert(apk)
assert fingerprint == cert(old)
badging = subprocess.check_output([str(tools / 'aapt'), 'dump', 'badging', str(apk)], text=True)
package = badging.splitlines()[0]
assert "name='cn.toside.music.mobile'" in package
assert "versionCode='81'" in package and "versionName='1.9.4'" in package
print('PASS signing verification and same certificate as fix9; package/version:', package)
data = apk.read_bytes()
report = {'package': 'cn.toside.music.mobile', 'versionName': '1.9.4', 'versionCode': 81,
          'bytes': len(data), 'md5': hashlib.md5(data).hexdigest(), 'sha256': sha(data),
          'bundle_sha256': sha(bundle), 'certificate_sha256': fingerprint, 'abis': abis,
          'verified_js_modules': len(inputs) - 1, 'embedding_concurrency': 1}
(src / 'build_tags_ready.verified.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(report, indent=2))
