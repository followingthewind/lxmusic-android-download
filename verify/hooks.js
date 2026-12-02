// 让 node 直接 require .ts/.tsx 并用 @babel/core 转译，同时把 '@/' 解析到 src/
const path = require('path')
const Module = require('module')
const ROOT = path.resolve(__dirname, '../src')
const babel = require(path.join(ROOT, 'node_modules/@babel/core'))
const SRC = path.join(ROOT, 'src')

const origResolve = Module._resolveFilename
Module._resolveFilename = function (request, parent, ...rest) {
  if (request.startsWith('@/')) request = path.join(SRC, request.slice(2))
  return origResolve.call(this, request, parent, ...rest)
}

const origJs = Module._extensions['.js']
const compile = (module, filename) => {
  // 只转译业务源码，node_modules 走原生 node 加载
  if (!filename.startsWith(SRC) || filename.includes('/node_modules/')) {
    return origJs(module, filename)
  }
  const src = require('fs').readFileSync(filename, 'utf8')
  const out = babel.transformSync(src, {
    filename,
    babelrc: false,
    configFile: false,
    sourceMaps: 'inline',
    presets: [
      [require.resolve(path.join(ROOT, 'node_modules/@babel/preset-env')), { targets: { node: 'current' }, modules: 'commonjs' }],
      [require.resolve(path.join(ROOT, 'node_modules/@babel/preset-typescript')), { isTSX: filename.endsWith('x'), allExtensions: true }],
    ],
    plugins: [
      [require.resolve(path.join(ROOT, 'node_modules/@babel/plugin-transform-react-jsx')), { runtime: 'automatic' }],
    ],
  })
  module._compile(out.code, filename)
}

for (const ext of ['.ts', '.tsx', '.js', '.jsx']) {
  Module._extensions[ext] = compile
}
// 允许 require('@/x') 省略扩展名
for (const ext of ['.ts', '.tsx', '.js', '.jsx']) {
  if (!Module._extensions[ext]) Module._extensions[ext] = compile
}
Module._extensions['.json'] = (module, filename) => {
  module.exports = JSON.parse(require('fs').readFileSync(filename, 'utf8'))
}
void origJs
