// Offline navigation subscription regression; mount/unmount hooks with real EventEmitter.
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const ts = require('../src/node_modules/typescript')
function check(layout, names) {
  const emitter = new EventEmitter(), effects = [], frames = []
  const hooks = {
    useState: value => [value, () => {}], useMemo: fn => fn(), useCallback: fn => fn,
    useRef: value => ({ current: value }), useEffect: fn => effects.push(fn),
  }
  const stubs = {
    react: hooks, 'react/jsx-runtime': { jsx() {}, jsxs() {} },
    'react-native': { View() {} }, 'react-native-pager-view': { default() {} },
    '@/store/common/state': { default: { navActiveId: 'nav_search' } },
    '@/store/setting/state': { default: { setting: {} } },
    '@/core/common': { setNavActiveId() {} }, '@/utils/tools': { createStyle: styles => styles },
  }
  const file = path.resolve(__dirname, `../src/src/screens/Home/${layout}/Main.tsx`)
  const source = fs.readFileSync(file, 'utf8') + `\nexport const testedPages = [${names.join(', ')}]\n`
  const code = ts.transpileModule(source, { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX } }).outputText
  const exports = {}
  vm.runInNewContext(code, { exports, require(name) {
    if (name in stubs) return stubs[name]
    if (name.startsWith('../Views/')) return { default() {} }
    throw Error(`Unexpected import: ${name}`)
  }, global: { state_event: emitter }, requestAnimationFrame: fn => frames.push(fn) })
  for (let cycle = 0; cycle < 5; cycle++) {
    exports.testedPages.forEach(page => page())
    const cleanups = effects.splice(0).map(effect => effect())
    assert(emitter.listenerCount('navActiveIdUpdated') > 0)
    emitter.emit('navActiveIdUpdated', 'nav_setting')
    emitter.emit('configUpdated', ['list.isShowAlbumName'], {})
    emitter.emit('themeUpdated'); emitter.emit('languageChanged')
    cleanups.reverse().forEach(cleanup => cleanup?.())
    for (const name of emitter.eventNames()) assert.equal(emitter.listenerCount(name), 0, `${layout}: leaked ${name} on cycle ${cycle}`)
    frames.splice(0).forEach(fn => fn())
  }
  console.log(`PASS ${layout}: five mount/unmount cycles leave zero navigation/config/theme/language listeners`)
}
check('Vertical', ['SearchPage', 'SongListPage', 'LeaderboardPage', 'MylistPage', 'DownloadPage', 'SettingPage', 'Main'])
check('Horizontal', ['Main'])
