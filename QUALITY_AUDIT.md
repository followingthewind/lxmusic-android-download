# 新增音质链路检查

## 本轮源码修复

- 歌单/排行榜：探测完成后再 splice 分页；请求返回后检查缓存身份；探测函数保存输入数组快照。
- 探测批次最多 30 首，避免大型列表一次发起全部网易逐曲请求。
- 在线列表/我的列表统一 useQualityTag，订阅 musicInfoUpdate 和 apiSourceUpdated；Atmos+ 与 Atmos 独立显示。
- 我的列表加载后主动补探测；列表内搜索和换源候选显示统一 QualityBadge，换源搜索转换后补探测。
- 播放设置统一 9 档并使用翻译文案，补齐 192k。
- 自动播放选择高音质前补探测旧歌曲元数据，防止旧收藏尚未补齐时提前降档。
- 网易探测排除 size <= 0 的音质，正确拒绝 HTTP 或业务错误。
- 下载弹窗响应 apiSourceUpdated，重算当前歌曲支持档位。
- 添加下载任务时为冲突文件名追加序号，保留已有磁盘文件和队列目标；不同无损档位不再共用一个输出文件名。

## 实跑验证

- 原生 user-api-preload.js 的真实 handleInit：kw/kg/tx/wy/mg 均保留全部 9 档。
- verify/list_quality.js：歌单/排行榜首次延迟探测、30+5 分页、缓存与输入数组被清空场景通过。
- verify/search_quality.js：单源、缓存、聚合搜索通过，wy 数字 ID、tx 数字 ID、kg hash 传递正确。
- verify/quality_tag_refresh.js：真实 React 列表行原地对象更新、替换对象、无关事件过滤、清理订阅、OnlineList/Mylist 高音质标签与换源事件通过。
- verify/quality.js：30 项纯函数断言通过。
- verify/modal.js：7 项弹窗断言通过。
- verify/setting.js：13 项下载设置断言通过。
- verify/quality_probe_response.js：零/负大小排除、HTTP 错误和业务错误处理通过。
- verify/play_quality_probe.js：旧收藏 flac-only 元数据在自动播放 master 选择前补探测通过。
- verify/run.js：原下载场景与全部 9 档选档/扩展名通过；模拟 FLAC、master、atmos_plus 三任务独立完成且文件同时存在。
- verify/embed_lyric.js、verify/chunk_size_setting.js：歌词合并及五档分块音频保真通过。
- tsc --noEmit：5 个既有错误，无新增；git diff --check 通过。

## 验证边界

本轮未连接真机，未对每个第三方音源、每首歌曲发起实际音频下载。接口声明/官方音质元数据不保证插件真实输出相同规格；HelloWorld 可能自行降级，客户端无法仅凭请求 master 证明返回的是母带。kw/mg 没有额外高音质探测接口，使用 SDK 已有元数据。

播放器当前无实际播放音质状态/显示字段，本轮没有新增；歌曲列表标签表示已知元数据与插件声明共同支持的最高档，不是实际播放音频规格。

本轮修改仅在源码；尚未重新构建 APK，现有 fix8 包不含这些审计修复。
