require('./hooks')
const assert = require('assert')
const path = require('path')
const Module = require('module')
const { EventEmitter } = require('events')
const RTR = '/app/user-packages/node/lib/node_modules/react-test-renderer'
const React = require(path.join(RTR, 'node_modules/react'))
const renderer = require(RTR)
const { act } = renderer
const host = name => ({ children, ...props }) => React.createElement(name, props, children)
const stubs = {
  react: React,
  'react-native': { View: host('View'), TouchableOpacity: host('TouchableOpacity') },
  '@/components/common/Text': { __esModule: true, default: host('Text') },
  '@/components/common/Badge': { __esModule: true, default: host('Badge') },
  '@/components/common/Icon': { Icon: host('Icon') },
  '@/lang': { useI18n: () => key => key },
  '@/store/theme/hook': { useTheme: () => ({}) },
  '@/utils/pixelRatio': { scaleSizeH: n => n },
  '@/config/constant': { LIST_ITEM_HEIGHT: 56 },
  '@/store/common/hook': { useAssertApiSupport: () => true },
  '@/utils/tools': { createStyle: o => o },
}
const load = Module._load
Module._load = function(name, ...args) { return name in stubs ? stubs[name] : load.call(this, name, ...args) }
global.app_event = new EventEmitter()
global.state_event = new EventEmitter()
global.lx = { qualityList: { wy: ['flac24bit', 'master', 'hires', 'atmos'] } }
const Row = require('../src/src/components/OnlineList/ListItem.tsx').default
const item = { id: 'wy_347230', source: 'wy', name: '海阔天空', singer: 'Beyond', meta: { _qualitys: { flac24bit: {} } } }
const props = { item, index: 0, selectedList: [], rowInfo: { rowWidth: 400 }, onPress() {}, onLongPress() {}, onShowMenu() {}, isShowAlbumName: false, isShowInterval: false }
let tree
act(() => { tree = renderer.create(React.createElement(Row, props)) })
const text = () => JSON.stringify(tree.toJSON())
assert(text().includes('quality_lossless_24bit'))
act(() => { item.meta._qualitys.master = {}; global.app_event.emit('musicInfoUpdate', item) })
assert(text().includes('download_quality_master'))
assert(!text().includes('quality_lossless_24bit'))
console.log('PASS same object mutated: 24bit → master without remount')
act(() => { global.app_event.emit('musicInfoUpdate', { ...item, meta: { _qualitys: { hires: {} } } }) })
assert(text().includes('download_quality_hires'))
console.log('PASS replacement object with same ID updates label')
act(() => { global.app_event.emit('musicInfoUpdate', { ...item, id: 'other', meta: { _qualitys: { master: {} } } }) })
assert(text().includes('download_quality_hires'))
console.log('PASS unrelated song event does not change label')
act(() => { tree.unmount() })
assert.equal(global.app_event.listenerCount('musicInfoUpdate'), 0)
console.log('PASS unmount removes subscription')
const MyRow = require('../src/src/screens/Home/Views/Mylist/MusicList/ListItem.tsx').default
for (const Component of [Row, MyRow]) {
  for (const q of ['master','atmos_plus','atmos','hires','flac24bit','flac','320k']) {
    global.lx.qualityList.wy = [q]
    const song = { ...item, meta: { _qualitys: { [q]: {} } } }
    act(() => { tree = renderer.create(React.createElement(Component, { ...props, item: song, activeIndex: -1 })) })
    const expected = q === 'flac24bit' ? 'quality_lossless_24bit' : q === 'flac' ? 'quality_lossless' : q === '320k' ? 'quality_high_quality' : 'download_quality_' + q
    assert(text().includes(expected), q)
    if(q === 'master') {
      global.lx.qualityList.wy = ['320k']
      act(() => { global.state_event.emit('apiSourceUpdated', 'other') })
      assert(!text().includes('download_quality_master'))
    }
    act(() => { tree.unmount() })
  }
}
assert.equal(global.state_event.listenerCount('apiSourceUpdated'),0)
console.log('PASS OnlineList and Mylist all high-quality badges, Atmos+ distinction, source switching and cleanup')
