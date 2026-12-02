require('./hooks')
const path = require('path')
const SRC = path.resolve(__dirname, '../src/src')
const RTR = '/app/user-packages/node/lib/node_modules/react-test-renderer'
const React = require(path.join(RTR, 'node_modules/react'))
const orig = React.createElement
React.createElement = function (type, ...rest) {
  if (type == null) console.log('>>> UNDEFINED element type; props =', JSON.stringify(rest[0]))
  return orig.call(this, type, ...rest)
}
const origLoad = require('module')._load
require('module')._load = function (req, parent, isMain) {
  if (req == 'react') return React
  if (req == 'react/jsx-runtime') return require(path.join(RTR, 'node_modules/react/jsx-runtime'))
  return origLoad.call(this, req, parent, isMain)
}
const stubs = {
  'react-native': { View: 'View', Text: 'Text', TouchableOpacity: 'TouchableOpacity', FlatList: 'FlatList', StyleSheet: { create: o => o }, Platform: { OS: 'android', select: o => o.android } },
  '@/store/theme/hook': { useTheme: () => ({ 'c-font': '#000', 'c-font-label': '#888', 'c-primary': '#4daf7c' }) },
  '@/lang': { useI18n: () => (k) => k },
  '@/utils/tools': { createStyle: o => o, confirmDialog: async() => true },
  '@/utils/common': { sizeFormate: s => String(s) },
  '@/core/download': { clearCompleted: () => {}, pause: () => {}, remove: () => {}, start: () => {} },
}
const o2 = require('module')._load
require('module')._load = function (req, parent, isMain) {
  if (Object.prototype.hasOwnProperty.call(stubs, req)) return stubs[req]
  return o2.call(this, req, parent, isMain)
}
const T = require(path.join(SRC, 'components/common/Text.tsx'))
console.log('Text keys:', Object.keys(T), 'default=', typeof T.default)
const I = require(path.join(SRC, 'components/common/Icon.tsx'))
console.log('Icon keys:', Object.keys(I), 'default=', typeof I.default)
