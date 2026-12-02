# 稳定性与性能修复记录

2026-12-01，源码版本保持 1.9.4 / versionCode 81。以下稳定性与性能修复已构建进 `out/lx-music-mobile-v1.9.4-hq-fix9-universal.apk`；此前交付的 hq-fix8 不包含这些修改。fix9 交付后，按用户最新要求统一调整为“全部标签就绪后再显示”：搜索、歌单、排行榜、我的列表、换源候选及下载音质选项均等待本次待展示批次探测完成。这次统一展示策略已进入 `out/lx-music-mobile-v1.9.4-hq-fix10-universal.apk`；不再沿用 fix9 的先显示后补标签策略。

fix10 构建 `BUILD SUCCESSFUL in 9m 12s`，41,767,809 字节，MD5 `8ee4007ef8bb5b9eaa52ec12ba1f7752`，SHA256 `a203f0551b1ec401b432c8d543fe41e0ba4e96c9d642b142e537aed19105ef36`。16 个关键 JS/TS 模块与 sourcemap 逐字节一致，APK bundle 与本次生成文件一致且不同于 fix9；原生音质白名单脚本、四 ABI、1.9.4/81 及旧签名均已核对。验证脚本 `verify/verify_tags_ready_release.py`，构建日志 `src/build_tags_ready.log`。

本次构建 `BUILD SUCCESSFUL in 9m 42s`。APK 为 41,766,537 字节，MD5 `3a109039d7cf070467ef65ecc83ab954`，SHA256 `5e65f1e155250b060404584194a59ce9df0a5f26d77025b6a032f8640a6c2d37`。13 个关键 JS/TS 模块与 packager sourcemap 逐字节一致，原生音质预加载脚本与源码一致；四 ABI、1.9.4/81 及签名与旧包一致均已核对。验证脚本为 `verify/verify_stability_release.py`，记录为 APK 同名 `.verified.json`。

## 审查表完成情况

1. 提前 EOF / 复制不完整：校验复制字节数和临时文件大小，异常不替换原文件。
2. FLAC 大 metadata：按块读取完整 metadata；非法、截断或超过 64 MiB 的 metadata 拒绝嵌入，保留原文件。
3. 原标签保留：没有新封面时保留已有 FLAC PICTURE；没有新歌词时保留旧歌词。
4. 嵌入并发：文件后处理独立串行队列，最大并发 **1**；下载最大并发仍为 3。
5. 删除竞争：处理期间排除“清除已完成”；删除等待已启动的写入结束，排队任务可跳过；启动恢复处理中断状态。
6. 音质探测：5 分钟 / 1000 条有界缓存，输入去重、inflight 合并、共享批次队列；成功空结果缓存，请求失败不缓存。
7. 搜索翻页：仅探测新增歌曲。
8. 过期回写：搜索与换源弹窗使用请求代次校验。
9. 标签与显示顺序（当前源码）：所有列表等待待展示批次的音质探测结束。歌单/排行榜只等待当前本地页，等待在 SDK 分页锁之外；我的列表在初载、切换及音乐列表更新时等待各来源全部歌曲，更新期间保留布局/滚动位置但隐藏旧行并禁用交互，避免共享对象的标签提前可见；搜索含聚合搜索和缓存重入均经过就绪检查；换源候选等待所有来源；下载弹窗加载期间隐藏音质选项和下载按钮，全部来源完成才一次性展示。保留缓存、共享请求、过期回写保护及取消失效批次；接口失败后允许显示已有音质，避免永久加载。本地歌曲不触发远程探测。
10. 下载进度：结构 ID、任务快照、统计分别订阅。单项更新按 Map 身份校验和替换，只通知对应行；完成数量增量维护。结构增删/显式 refresh 可扫描列表；保留兼容的 useDownloadList/getSnapshot，主动读取完整列表的兼容调用仍需要按版本物化一次数组，实际下载页不走这条路径。

额外：添加任务串行化防止文件名预留竞争；歌单/排行榜同页 SDK 请求合并、分页提交串行化。

## 本轮关键离线验证

```sh
node lxwork/verify/list_quality.js
node lxwork/verify/list_load_races.js
node lxwork/verify/quality_request_races.js
node lxwork/verify/mylist_quality_ready.js
node lxwork/verify/search_quality_ready.js
node lxwork/verify/download_modal_ready.js
NODE_ENV=development node lxwork/verify/download_subscription.js
NODE_ENV=development node lxwork/verify/ui.js
NODE_ENV=development node lxwork/verify/quality_tag_refresh.js
node lxwork/verify/embedding_queue.js
node lxwork/verify/tag_integrity.js
node lxwork/verify/tags.js
node lxwork/verify/embed.js
```

fix9 当时的后台探测验证已通过；当前源码的对应测试已按用户新策略更新，验证阻塞探测期间歌单/排行榜的 30+5 分页不会提前返回、全部标签就绪后才展示，缓存/共享请求/刷新代次/失败重试也通过。新增 `verify/mylist_quality_ready.js`、`verify/search_quality_ready.js`、`verify/download_modal_ready.js` 覆盖各入口的等待显示、缓存重入、切换/关闭/卸载取消及错误恢复。下载订阅测试以 30,000 任务执行 2,000 次进度更新，禁止遍历列表后仍通过；真实 React 页面仅变化行重渲染，同 ID 替换、删除重加、计数和清理订阅通过。该测试是离线算法/渲染验证，不代表真机性能耗时。

目标文件 ESLint 通过；tsc --noEmit 仍报告 5 个既有错误（timeoutExit、player/hook、SourceSelector、store/player/action 两处），没有本轮新增错误。fix9 APK 已完成当时版本的内容与签名校验；本次统一等待标签策略已构建为 fix10 并完成源码、内容和签名验证，未做真机测试。
