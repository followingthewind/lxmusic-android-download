// 验证：core 原地修改任务对象时，行组件能否感知 progress 变化
// 这是"进度条冻结、重进页面才刷新"的根因复现/回归测试
const path = require('path')
require('./hooks')

const SRC = path.resolve(__dirname, '../src/src')

const downloadStateMod = require(path.join(SRC, 'store/download/state'))
const downloadAction = require(path.join(SRC, 'store/download/action')).default
const getSnapshot = downloadStateMod.getSnapshot
const subscribe = downloadStateMod.subscribe
const downloadState = downloadStateMod.default

const makeTask = () => ({
  id: 't1', isComplate: false, status: 'run', statusText: '下载中',
  downloaded: 0, total: 100, progress: 0, speed: '',
  metadata: { musicInfo: { id: 'm1', name: '晴天', singer: '周杰伦' }, url: null, quality: '320k', ext: 'mp3', fileName: 'a.mp3', filePath: '/a.mp3' },
})

const results = []
const assert = (name, cond) => { results.push([name, cond]); console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}`) }

console.log('== A. 原地修改后 updateTask 应产生新的对象引用 ==')
const task = makeTask()
downloadAction.setList([task])

const before = downloadState.list[0]
// 模拟 core 的行为：直接原地改字段
before.progress = 42
before.downloaded = 42
downloadAction.updateTask(before)

const snapshot = getSnapshot()
const after = snapshot[0]

assert('快照返回了任务', !!after)
assert('进度已更新为 42', after.progress === 42)
assert('快照对象与原始任务是不同引用（memo 才能感知变化）', after !== before)
assert('快照数组与 state.list 是不同引用', snapshot !== downloadState.list)

console.log('== B. memo 比较器语义 ==')
const sameRefEqual = (() => {
  const a = before, b = before
  return a.status == b.status && a.statusText == b.statusText && a.progress == b.progress &&
    a.speed == b.speed && a.downloaded == b.downloaded && a.total == b.total
})()
assert('同引用时比较器返回 true（旧实现 bug 来源）', sameRefEqual === true)

console.log('== C. 连续进度更新每次都换新引用 ==')
const refs = []
for (let p = 50; p <= 100; p += 10) {
  before.progress = p
  downloadAction.updateTask(before)
  refs.push(getSnapshot()[0])
}
const unique = new Set(refs)
assert('每次进度更新都产生独立快照对象', unique.size === refs.length)
assert('最后一次进度为 100', refs[refs.length - 1].progress === 100)

console.log('== D. 订阅回调被触发 ==')
let notified = 0
const unsub = subscribe(() => { notified++ })
before.progress = 77
downloadAction.updateTask(before)
setTimeout(() => {
  unsub()
  assert('订阅者收到了通知', notified > 0)
  const failed = results.filter(([, c]) => !c)
  console.log(`\n${failed.length ? 'FAILED ' + failed.length : 'ALL PASS'} (${results.length} 项)`)
  process.exit(failed.length ? 1 : 0)
}, 20)
