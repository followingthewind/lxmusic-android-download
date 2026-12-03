# 当前还原版播放器通用修复（2026-12-03）

对照：`backup-before-github-restore-20261203-090221/displaced-local/src/src/` 的播放器模块及 `displaced-local/verify/player_lifecycle_races.js`。直接修改共享源码，没有打包、推送或恢复日推功能。

## 逐项复核

| 项目 | 还原版状态 | 本次处理 |
| --- | --- | --- |
| URL A→B→A：旧 success/reject/finally 干扰新取链 | 存在 | URL request generation；旧结果不安装、不报错、不重试、不清新 gettingUrlId/load timer；拒绝非当前对象入参 |
| 429 延迟重试及旧 retry 清掉新 cancel 句柄 | 存在 | 重试继承 URL generation，切歌/stop 取消，只有当前 cancel 所有者可释放句柄 |
| 切歌 debounce、初始化/原生 stop await 后旧任务继续执行 | 存在 | handlePlay 入口立即递增 play/URL generation；await 后、debounce 入口检查代次与身份 |
| 异步 filterList 过期选曲及旧 stop 清空新曲 | 存在 | next/prev/预取选曲检查 play generation，延迟 stop/清歌曲回调检查代次 |
| 延迟跳曲/取链超时针对旧曲执行 | 存在 | 保留原 5s/100s 超时，增加 play/URL generation 和对象身份检查，切歌/stop 立即清理 |
| 恢复进度、封面、歌词异步结果 ABA | 存在 | 恢复与 debounce 的异步回调检查 play generation 和当前对象身份 |
| 旧 playerError/getPosition 写入新进度及 finally 刷新新曲 | 存在 | error epoch、身份检查；新 error、切歌、stop 使旧任务失效；native rejection 捕获；有限非负进度校验 |
| 加载超时/错误延迟调度越过切歌 | 存在 | 25s 加载超时绑定 track epoch/身份；5s 错误跳曲及外层延迟注册检查 error epoch；stop 清理 |
| 轮询 getPosition/getDuration、seek 前采样污染进度 | 存在 | progress epoch 与对象身份；pause/error/stop/切歌使旧结果失效；seek pending 屏蔽轮询，成功/失败释放本地 token；旧曲 seek 完成不失效新曲探测 |
| 非法选曲改列表/覆盖当前曲 | 存在 | 先验证歌曲，再修改播放列表与当前曲 |
| dailyRecommendation/history 与 service 收听统计采样 | 当前已无对应实现 | 不适用；测试剪除此类场景，无 history stub、统计接口或依赖迁回 |

本次未确认需要修改 service 的独立问题，service 保持原样。下载、存储、quality、UI 和其他 worker 源码不在本次修改范围。

## 修改文件

- `src/src/core/player/player.ts`
- `src/src/core/init/player/playerEvent.ts`
- `src/src/core/init/player/playProgress.ts`
- 新增 `verify/player_lifecycle_current.js`：TypeScript transpile + VM 执行当前真实模块，mock 原生、网络、store 等依赖边界，不重写被测生命周期算法。

## 验证

全部通过：

- `node verify/player_lifecycle_current.js`：19 组 PASS，包含正常请求/刷新/超时跳曲对照及失败释放路径。输出的 native position/seek failure 为主动注入、被源码捕获的异常。
- `node verify/play_quality_probe.js`
- `node verify/quality_request_races.js`
- 源码根目录：`./node_modules/.bin/tsc --noEmit --pretty false`：退出 0，无诊断。
- 源码根目录：`./node_modules/.bin/eslint src/core/player/player.ts src/core/init/player/playerEvent.ts src/core/init/player/playProgress.ts`：退出 0。
- `git diff --check`（上述三个源码文件）、`node --check verify/player_lifecycle_current.js`：通过。
- 回归敏感性：相同测试改为读取当前仓库未修改 `HEAD:src/...` 的真实模块，在第一个旧 A URL success 断言失败（实际 resource 数 1，期望 0）；修复版通过。

ESLint 首次从 lxwork 目录启动，因 tsconfig 相对路径解析失败；切换到 lxwork/src 后正确运行通过。未进行 Android 真机/模拟器播放验证，未出包。
