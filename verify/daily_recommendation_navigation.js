const fs=require('fs'),path=require('path'),assert=require('assert')
const base=process.env.LX_SOURCE_ROOT || path.resolve(__dirname,'../src')
const text=p=>fs.readFileSync(path.join(base,p),'utf8')
const constant=text('config/constant.ts')
const menus=constant.match(/export const NAV_MENUS = \[([\s\S]*?)\] as const/)[1]
const ids=[...menus.matchAll(/id: '([^']+)'/g)].map(m=>m[1])
const vertical=text('screens/Home/Vertical/Main.tsx')
const index=[...vertical.match(/const indexMap = \[([\s\S]*?)\] as const/)[1].matchAll(/'([^']+)'/g)].map(m=>m[1])
assert.deepEqual(index,ids,'Sidebar order must equal pager index order')
const map=vertical.match(/const viewMap = \{([\s\S]*?)\}/)[1]
for(const [i,id] of ids.entries())assert(new RegExp(id+': '+i+'[,\\s]').test(map),'Wrong pager index: '+id)
const pager=vertical.match(/const component = useMemo\(\(\) => \([\s\S]*?<PagerView[\s\S]*?>([\s\S]*?)\{\/\*/)[1]
const pages=[...pager.matchAll(/key="([^"]+)"/g)].map(m=>m[1])
assert.deepEqual(pages,ids)
assert(/key="nav_daily_rec"[\s\S]*?<DailyRecommendation\s*\/>/.test(pager))
assert(/case 'nav_daily_rec': return <DailyRecommendation\s*\/>/.test(text('screens/Home/Horizontal/Main.tsx')))
assert(text('screens/Home/Vertical/DrawerNav.tsx').includes('NAV_MENUS.map'))
assert(text('screens/Home/Horizontal/Aside.tsx').includes('NAV_MENUS.map'))
const configs=JSON.parse(text('resources/fonts/selection.json'));const icon=menus.match(/id: 'nav_daily_rec', icon: '([^']+)'/)[1]
assert(configs.icons.some(item=>item.properties.name.split(', ').includes(icon)))
const langs=['zh-cn','zh-tw','en-us'].map(l=>JSON.parse(text('lang/'+l+'.json')))
for(const lang of langs)for(const k of ['nav_daily_rec','daily_rec_source_all','daily_rec_description','daily_rec_empty','daily_rec_personalized','daily_rec_popular_fallback','daily_rec_refresh'])assert(lang[k])
assert.equal(langs[0].daily_rec_source_all,'聚合大众')
assert.deepEqual(Object.keys(langs[0]).sort(),Object.keys(langs[1]).sort());assert.deepEqual(Object.keys(langs[0]).sort(),Object.keys(langs[2]).sort())
console.log('PASS sidebar/pager/index map seven routes agree; horizontal route, bundled icon and three languages ready')

// Exercise the real navigation components with React; only native/view boundaries are mocked.
process.env.NODE_ENV = 'development'
const vm = require('node:vm')
const { EventEmitter } = require('node:events')
const ts = require(require.resolve('typescript', { paths: [process.env.LX_TEST_DEPENDENCIES || path.resolve(__dirname, '..')] }))
const rendererPath = process.env.REACT_TEST_RENDERER_PATH || require.resolve('react-test-renderer', { paths: [process.env.LX_TEST_DEPENDENCIES || path.resolve(__dirname, '..')] })
const React = require(require.resolve('react', { paths: [rendererPath] }))
const { act, create } = require(rendererPath)
function navigationHarness(mode) {
  const events = new EventEmitter(), frames = [], pageCalls = []
  const common = { navActiveId: 'nav_search' }
  const stateGlobal = { state_event: events, lx: { homePagerIdle: true } }
  const update = id => { common.navActiveId = id; events.emit('navActiveIdUpdated', id) }
  const View = ({ children, ...props }) => React.createElement('View', props, children)
  const Pager = React.forwardRef((props, ref) => {
    React.useImperativeHandle(ref, () => ({
      setPageWithoutAnimation: index => { pageCalls.push(index) },
      setScrollEnabled: enabled => { pageCalls.push(enabled) },
    }))
    return React.createElement('Pager', props, props.children)
  })
  const stubs = {
    react: React,
    'react/jsx-runtime': require(require.resolve('react/jsx-runtime', { paths: [rendererPath] })),
    'react-native': { View },
    'react-native-pager-view': { default: Pager },
    '@/store/common/state': { default: common },
    '@/store/setting/state': { default: { setting: { 'common.homePageScroll': true } } },
    '@/utils/tools': { createStyle: value => value },
    '@/core/common': { setNavActiveId: update },
  }
  const views = ['Search', 'SongList', 'Leaderboard', 'DailyRecommendation', 'Mylist', 'Download', 'Setting']
  for (const name of views) stubs['../Views/' + name] = { default: () => React.createElement(name) }
  const code = ts.transpileModule(text('screens/Home/' + mode + '/Main.tsx'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText
  const exports = {}
  vm.runInNewContext(code, { exports, global: stateGlobal, requestAnimationFrame: cb => { frames.push(cb) }, require(key) {
    assert(key in stubs, 'Unexpected navigation import ' + key)
    const value = stubs[key]
    return value.default ? { __esModule: true, ...value } : value
  } })
  let tree
  act(() => { tree = create(React.createElement(exports.default)) })
  const frame = () => act(() => { frames.splice(0).forEach(cb => cb()) })
  if (mode === 'Vertical') {
    const pager = () => tree.root.findByType('Pager')
    assert.deepEqual(React.Children.toArray(pager().props.children).map(child => child.key.split('$').at(-1)), ids)
    assert.equal(pager().props.initialPage, 0)
    for (const [i, id] of ids.entries()) {
      act(() => update(id)); frame()
      if (i) assert.equal(pageCalls.at(-1), i)
      assert.equal(tree.root.findAllByType(views[i]).length, 1, 'Vertical mounted view: ' + id)
      act(() => pager().props.onPageSelected({ nativeEvent: { position: i } }))
      assert.equal(common.navActiveId, id)
    }
    act(() => pager().props.onPageSelected({ nativeEvent: { position: 3 } }))
    assert.equal(common.navActiveId, 'nav_daily_rec')
    act(() => pager().props.onPageScrollStateChanged({ nativeEvent: { pageScrollState: 'dragging' } }))
    assert.equal(stateGlobal.lx.homePagerIdle, false)
    act(() => pager().props.onPageScrollStateChanged({ nativeEvent: { pageScrollState: 'idle' } }))
    assert.equal(stateGlobal.lx.homePagerIdle, true)
  } else {
    for (const [i, id] of ids.entries()) {
      act(() => update(id)); frame()
      assert.equal(tree.root.findAllByType(views[i]).length, 1, 'Horizontal active view: ' + id)
      assert.equal(tree.toJSON().type, views[i])
    }
  }
  act(() => tree.unmount()); frame()
  assert.equal(events.listenerCount('navActiveIdUpdated'), 0, 'Navigation subscriptions cleaned up')
  assert.equal(events.listenerCount('configUpdated'), 0, 'Configuration subscriptions must also be removed')
}
navigationHarness('Vertical')
navigationHarness('Horizontal')
console.log('PASS real React horizontal seven-route switch and vertical sidebar/pager selection, daily index 3, unmount cleanup')
