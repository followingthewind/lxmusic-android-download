// Offline: node lxwork/verify/navigation_current.js (no network, no build).
// 导航/列表页面的 state_event/app_event on/off 挂载-清理配对校验。
// 覆盖 Home Vertical/Horizontal Main、Views/ 各入口。
// 基线：Backup（已修版本）中每个生命周期 subscribe 的 cleanup 都是 off。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const src = path.resolve(__dirname, '../src/src')
const targets = [
  'screens/Home/Vertical/Main.tsx',
  'screens/Home/Horizontal/Main.tsx',
  'screens/Home/Views/Mylist/index.tsx',
  'screens/Home/Views/Mylist/MusicList/List.tsx',
  'screens/Home/Views/Mylist/MusicList/ListMusicSearch.tsx',
  'screens/Home/Views/Leaderboard/Vertical/index.tsx',
  'screens/Home/Views/SongList/index.tsx',
]

function subs(code) {
  const re = /(?:state_event|app_event)\.on\(\s*['"][^'"]+['"]\s*,\s*([A-Za-z_$][\w$]*)/g
  const ons = []
  let m
  while ((m = re.exec(code))) ons.push(m[1])
  const reOff = /(?:state_event|app_event)\.off\(\s*['"][^'"]+['"]\s*,\s*([A-Za-z_$][\w$]*)/g
  const offs = []
  while ((m = reOff.exec(code))) offs.push(m[1])
  return { ons, offs }
}

let failures = 0
for (const rel of targets) {
  const file = path.join(src, rel)
  if (!fs.existsSync(file)) { console.log(`SKIP (missing): ${rel}`); continue }
  const code = fs.readFileSync(file, 'utf8')
  const { ons, offs } = subs(code)
  for (const fn of ons) {
    const countOff = offs.filter(o => o === fn).length
    const countOn = ons.filter(o => o === fn).length
    assert.ok(countOff >= 1, `${rel}: handler "${fn}" subscribed but never removed`)
    assert.ok(countOff === countOn, `${rel}: handler "${fn}" subscribed ${countOn}x but removed ${countOff}x`)
  }
  console.log(`OK: ${rel} (${ons.length} subscriptions, all paired)`)
}

// 专测 Vertical/Main：每页 effect 的 cleanup 里不得再出现 .on(（Previously 3 处 on 写死）
{
  const file = path.join(src, 'screens/Home/Vertical/Main.tsx')
  const code = fs.readFileSync(file, 'utf8')
  const sections = code.split('useEffect(')
  let leak = 0
  for (let i = 1; i < sections.length; i++) {
    const section = sections[i]
    const arrow = section.indexOf('return () => {')
    if (arrow < 0) continue
    const cleanup = section.slice(arrow)
    const clos = cleanup.indexOf('}')
    const body = cleanup.slice(0, clos)
    const bad = [...body.matchAll(/(?:state_event|app_event)\.on\(/g)]
    if (bad.length) { leak++; console.log(`LEAK: Vertical/Main useEffect #${i} cleanup contains ${bad.length} .on(`) }
  }
  assert.equal(leak, 0, 'Vertical/Main cleanup must not re-subscribe')
  console.log('OK: Vertical/Main.tsx — no effect cleanup re-subscribes')
}

console.log('all offline navigation/list subscription checks passed')
