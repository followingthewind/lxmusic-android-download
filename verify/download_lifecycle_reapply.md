# 下载生命周期移植记录

基线：本轮开始时 lxwork/src 共享工作区；参考 backup-before-github-restore-20261203-090221/displaced-local。

## 源码增量

- src/core/download/index.ts：加入 DownloadAttempt 身份/取消信号/完成屏障；每个启动路径异步阶段及 progress 回调校验当前 task 对象和 attempt；纯 URL 取消释放下载槽位，原生 writer 取消保留槽位至 promise 结束；410 刷新保留槽位，仍限制初次加两次重试。
- 固定 createTasks 已分配目录，启动不再从当前 download.path 重算目录；reserveDownloadFile 独占创建原文件名，冲突改用 _1、_2 等数字后缀；歌词 sidecar 也使用独占创建。
- ownedFiles 记录实际创建文件，ownedDownloadFiles 存入任务 metadata 并随列表持久化，initDownload 恢复；仅兼容已完成旧任务音频路径，不推断未完成旧路径或 sidecar 归属。
- remove 按 ID 合并删除意图，共享 writer/后处理/删除屏障；捕获任务对象，避免删除同 ID 新任务；异常释放删除锁，文件删除失败保留任务并抛错；已关闭 false→true 意图扩展文件删除屏障。
- addTasks 保存 removalVersions，防止等待权限/文件名检查期间被删除的旧添加请求复活；并发权限请求共享 promise。
- src/core/music/online.ts：可选 isCanceled；同 key/同策略共享 URL 请求，不同策略串行；已放弃请求等待真实 SDK 结束；真实请求全局上限 3；取消消费者不写缓存、不接收切源回调，保留有效播放消费者共享结果的行为。
- android/app/src/main/java/cn/toside/music/mobile/utils/DownloadFileReserve.java：恢复 File.createNewFile 独占占位，拒绝相对路径，不覆盖已有文件、目录或符号链接。
- UtilsModule.java：仅加入 reserveDownloadFile ReactMethod，保留现有 replaceTagFile 桥接。

当前 index.ts 的 embedTagsToFile 整段（含 getDownloadMetadata）与移植前逐字一致。metadata.ts、tags.ts、src/types/download_list.d.ts、src/types/common.d.ts SHA-256 核对未变。未修改日推、播放器 service、存储实现；未出包、未远端操作。

下载 TS 和桥接精确增量：download_lifecycle_reapply.patch（相对于本轮修改前共享工作区，不是 GitHub HEAD）。新增 Java 文件独立列于上述路径。

## 验证脚本增量

仅恢复缺失脚本 download_round3.js、download_lifecycle_races.js、download_remove_url_regression.js、native_download_reserve.py。
embedding_queue.js、retry410.js 仅添加 react-native / reserveDownloadFile 内存文件系统 stub。五个下载 JS 脚本均使用 ./metadata stub；未覆盖 metadata 测试或 hooks.js。

## 实测结果

以下命令全部成功：

- node lxwork/verify/download_round3.js
- node lxwork/verify/download_lifecycle_races.js
- node lxwork/verify/download_remove_url_regression.js
- node lxwork/verify/embedding_queue.js
- node lxwork/verify/retry410.js（8 项断言）
- python3 lxwork/verify/native_download_reserve.py（生产 Java 编译及 24 路独占竞争、既有文件/目录/符号链接保护）

embedding_queue/retry410 首跑因缺少原生模块 stub 而加载 RN Flow 语法失败；补齐 stub 后通过。测试中的 reserve EACCES、lyric reserve EACCES、连续 410 错误日志是预期故障注入。

ESLint：online.ts 无报告；index.ts 保留 7 项已有错误，规则为 prefer-optional-chain、no-unsafe-argument、comma-dangle、prefer-nullish-coalescing、no-confusing-void-expression（2）、no-unnecessary-type-assertion。使用修改前 index.ts 经 --stdin --stdin-filename 同配置对照，这些规则错误原已存在，未引入新增规则错误；本轮未改动 metadata 整段去消除其既有 lint。未运行 Android 整包构建或设备实测。
