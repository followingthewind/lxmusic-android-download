// Offline Mylist disk-read/write races against the real list manager.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const ts = require('../src/node_modules/typescript')
const reads = []
const stubs = {
  '@/utils/data': {
    getListMusics(id) { let resolve; const promise = new Promise(r => { resolve = r }); reads.push({ id, resolve }); return promise },
    removeListPosition() {}, removeListUpdateInfo() {},
  },
  '@/utils/common': {}, '@/config/constant': { LIST_IDS: {} },
}
const file = path.resolve(__dirname, '../src/src/utils/listManage.ts')
const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
const api = {}
vm.runInNewContext(code, { exports: api, require(name) { assert(name in stubs); return stubs[name] } })
;(async() => {
  const disk = [{ id: 'old' }], fresh = [{ id: 'new' }]
  let pending = api.getListMusics('overwrite')
  api.setMusicList('overwrite', fresh); reads.at(-1).resolve(disk)
  assert.strictEqual(await pending, fresh); assert.strictEqual(api.allMusicList.get('overwrite'), fresh)
  pending = api.getListMusics('delete'); api.removeMusicList('delete'); reads.at(-1).resolve(disk)
  assert.equal((await pending).length, 0); assert(!api.allMusicList.has('delete'))
  pending = api.getListMusics('aba'); api.setMusicList('aba', fresh); api.removeMusicList('aba'); reads.at(-1).resolve(disk)
  assert.equal((await pending).length, 0); assert(!api.allMusicList.has('aba'))
  pending = api.getListMusics('recreate'); api.removeMusicList('recreate'); api.setMusicList('recreate', fresh); reads.at(-1).resolve(disk)
  assert.strictEqual(await pending, fresh)
  pending = api.getListMusics('user-remove'); api.userListsRemove(['user-remove']); reads.at(-1).resolve(disk)
  assert.equal((await pending).length, 0); assert(!api.allMusicList.has('user-remove'))
  pending = api.getListMusics('normal'); reads.at(-1).resolve(disk)
  assert.strictEqual(await pending, disk); assert.strictEqual(await api.getListMusics('normal'), disk)
  const one = api.getListMusics('concurrent'), two = api.getListMusics('concurrent')
  reads.at(-1).resolve(fresh); assert.strictEqual(await two, fresh)
  reads.at(-2).resolve(disk); assert.strictEqual(await one, fresh)
  console.log('PASS Mylist pending read: overwrite, delete, set-delete ABA, recreate, uncached user removal, normal cache, concurrent reads')
})().catch(error => { console.error(error); process.exitCode = 1 })
