// Offline real React: production settings page, CheckBox, setting hook and config merger.
process.env.NODE_ENV = 'development'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { EventEmitter } = require('node:events')
const ts = require(require.resolve('typescript', { paths: [process.env.LX_TEST_DEPENDENCIES || path.resolve(__dirname, '..')] }))
const rendererPath = process.env.REACT_TEST_RENDERER_PATH || require.resolve('react-test-renderer', { paths: [process.env.LX_TEST_DEPENDENCIES || path.resolve(__dirname, '..')] })
const React = require(require.resolve('react', { paths: [rendererPath] }))
const { create, act } = require(rendererPath)
const root = process.env.LX_SOURCE_ROOT || path.resolve(__dirname, '../src')
const events = new EventEmitter()
const state = { setting: {} }
const writes = []
const cache = new Map()
const host = name => ({ children, ...props }) => React.createElement(name, props, children)
const messages = JSON.parse(fs.readFileSync(path.join(root, 'lang/zh-cn.json')))
const stubs = {
  react: React,
  'react/jsx-runtime': require(require.resolve('react/jsx-runtime', { paths: [rendererPath] })),
  'react-native': { View: host('View'), TouchableOpacity: host('TouchableOpacity'), StyleSheet: { create: x => x }, FlatList: ({ data, renderItem }) => React.createElement('FlatList', {}, data.map((item, index) => React.createElement(React.Fragment, { key: item }, renderItem({ item, index })))) },
  '@/components/common/Text': { default: host('Text') },
  '@/components/common/Icon': { Icon: host('Icon') },
  '@/utils/tools': { createStyle: x => x, tipDialog() {} },
  '@/utils/pixelRatio': { scaleSizeH: x => x, scaleSizeW: x => x },
  '@/store/theme/hook': { useTheme: () => ({}) },
  '@/store/setting/state': { default: state },
  '@/lang': { useI18n: () => key => { assert(key in messages, `Missing language key: ${key}`); return messages[key] } },
  '@/core/common': { updateSetting(patch) {
    writes.push(patch)
    const result = config.updateSetting(patch)
    state.setting = result.setting
    events.emit('configUpdated', result.updatedSettingKeys)
  } },
  '@/config/constant': {}, '@/plugins/storage': {}, './migrate': {}, './migrateSetting': {},
}
function load(name) {
  if (path.isAbsolute(name) && name.startsWith(root + path.sep)) name = '@/' + path.relative(root, name)
  if (Object.hasOwn(stubs, name)) {
    const value = stubs[name]
    return value.default ? { __esModule: true, ...value } : value
  }
  let file = name.startsWith('@/') ? path.join(root, name.slice(2)) : name
  file = [file, file + '.ts', file + '.tsx', path.join(file, 'index.tsx')].find(p => fs.existsSync(p) && fs.statSync(p).isFile())
  assert(file, `Unresolved module ${name}`)
  if (cache.has(file)) return cache.get(file)
  const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), { fileName: file, reportDiagnostics: true, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
  assert.equal(output.diagnostics.length, 0)
  const exports = {}
  cache.set(file, exports)
  vm.runInNewContext(output.outputText, { exports, global: { state_event: events, lx: { settingActiveId: 'recommendation' } }, requestAnimationFrame: cb => cb(), require: id => {
    if (id === './Checkbox') return { __esModule: true, default: host('NativeCheckBox') }
    if (/^\.\.?\/settings\//.test(id) && !id.endsWith('/Recommendation')) return { __esModule: true, default: host('OtherSetting') }
    return load(id.startsWith('.') && !Object.hasOwn(stubs, id) ? path.resolve(path.dirname(file), id) : id)
  } }, { filename: file })
  return exports
}
const helpers = load('@/core/dailyRecommendation/settings')
const { normalizeRecommendationPlatforms: normalize, toggleRecommendationPlatform: toggle } = helpers
const all = ['kw', 'kg', 'tx', 'wy', 'mg']
const plain = x => JSON.parse(JSON.stringify(x))
for (const value of [undefined, null, '', [], {}, 17, ['invalid'], 'all']) assert.deepEqual(plain(normalize(value)), all)
assert.deepEqual(plain(normalize(' mg,kw,kw,invalid,tx ')), ['kw', 'tx', 'mg'])
assert.deepEqual(plain(normalize(['wy', 'kg', 'kg', null])), ['kg', 'wy'])
assert.deepEqual(plain(toggle('kw', 'kw')), ['kw'])
assert.deepEqual(plain(toggle('kw', 'bad')), ['kw'])
assert.deepEqual(plain(toggle('kw', 'tx')), ['kw', 'tx'])
const defaults = load('@/config/defaultSetting').default
const config = load('@/config/setting')
state.setting = config.updateSetting(undefined, true).setting
assert.equal(defaults['recommendation.platforms'], all.join(','))
assert.equal(state.setting['recommendation.platforms'], all.join(','))
const Screen = load('@/screens/Home/Views/Setting/settings/Recommendation').default
let tree
act(() => { tree = create(React.createElement(Screen)) })
const checks = () => tree.root.findAllByType('NativeCheckBox')
const selected = () => checks().map((node, i) => node.props.status === 'checked' ? all[i] : null).filter(Boolean)
const click = id => act(() => { const node = checks()[all.indexOf(id)]; if (!node.props.disabled) node.props.onPress() })
assert.equal(checks().length, 5)
assert.deepEqual(selected(), all)
act(() => {
  const nodes = checks()
  nodes[0].props.onPress()
  nodes[1].props.onPress()
})
assert.equal(state.setting['recommendation.platforms'], 'tx,wy,mg', 'Continuous events use the latest selection')
click('kw'); click('kg')
assert.deepEqual(selected(), all)
for (const id of all.slice(1)) click(id)
assert.deepEqual(selected(), ['kw'])
assert.equal(checks()[0].props.disabled, true)
const count = writes.length
click('kw')
// Label also protects the last selected platform.
act(() => tree.root.findAllByType('TouchableOpacity')[0].props.onPress())
assert.equal(writes.length, count)
assert.deepEqual(selected(), ['kw'])
click('tx'); click('kw')
assert.deepEqual(selected(), ['tx'])
assert.equal(state.setting['recommendation.platforms'], 'tx')
// Real production config merger restores the serialized stored value at startup.
const saved = JSON.parse(JSON.stringify(state.setting))
state.setting = config.updateSetting(saved, true).setting
assert.equal(state.setting['recommendation.platforms'], 'tx')
act(() => tree.unmount())
act(() => { tree = create(React.createElement(Screen)) })
assert.deepEqual(selected(), ['tx'])
act(() => tree.unmount())
console.log('PASS normalization, five real React checkboxes, multi-select, last-checkbox/label protection, persisted startup restore')
const MainModule = load('@/screens/Home/Views/Setting/Main')
assert.equal(MainModule.SETTING_SCREENS.filter(x => x === 'recommendation').length, 1)
act(() => { tree = create(React.createElement(MainModule.default)) })
assert.equal(checks().length, 5)
act(() => tree.unmount())
const Vertical = load('@/screens/Home/Views/Setting/Vertical/Main').default
act(() => { tree = create(React.createElement(Vertical)) })
assert.equal(checks().length, 5)
act(() => tree.unmount())
console.log('PASS horizontal recommendation route and vertical settings registration')
const keys = ['setting_recommendation', 'setting_recommendation_platforms', 'setting_recommendation_platforms_tip', ...['all', 'calm', 'focus', 'workout', 'night', 'commute'].map(id => 'daily_scene_' + id)]
for (const lang of ['zh-cn', 'zh-tw', 'en-us']) {
  const data = JSON.parse(fs.readFileSync(path.join(root, 'lang', lang + '.json')))
  for (const key of keys) assert(data[key]?.trim(), `${lang}: ${key}`)
  for (const id of all) assert(data['source_real_' + id])
}
assert.match(messages.setting_recommendation_platforms_tip, /至少.*一.*多选.*聚合/)
console.log('PASS three locales, six scene labels, five platform labels and aggregation/minimum-selection tip')
