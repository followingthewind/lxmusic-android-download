# 新版问题在当前还原版本的逐项复查

范围：用户要求“新版查出的所有问题在这个版本再查，有就修，没有就算”。基线为followingthewind/lxmusic-android-download main@230cc400ca4a572d6e23ff8d04f1f86ed9af808c及还原后已完成的下载/标签修复。不是整套新版覆盖，不恢复不存在的每日推荐。

## 本轮确认仍存在并修复

| 新版问题 | 当前处理 |
|---|---|
| 播放URL A→B→A旧成功/失败/finally污染 | URL/play请求代次与当前对象身份，旧任务不安装资源、不错误重试、不清新请求标记 |
| 429重试、延迟跳曲/加载超时过期任务执行 | 回调绑定代次，切歌/停止取消；旧cancel不清新句柄 |
| switch debounce/初始化/stop await后旧回调继续 | 入口立即失效旧请求，异步边界复核 |
| 旧错误getPosition及finally覆盖新曲 | error epoch、身份及有限非负数验证，原生拒绝捕获 |
| 进度/时长旧轮询及异步seek竞争 | progress epoch与对象身份；seek期间屏蔽轮询，成功失败均释放，旧seek不干扰新曲 |
| 异步恢复进度、封面歌词及无效选曲污染状态 | 恢复/选曲回调守卫，目标存在性先验证 |
| 存储先删后写失败丢旧值 | 新分片写完后提交root，旧值保留至提交 |
| 回执丢失/清理失败导致孤儿分片 | 持久回收候选，完整根扫描后回收；失败保留记录跨模块重载恢复 |
| 读写/多键分片竞争及缺片错误 | 队列保护完整读写，输入快照，缺片拒绝，兼容legacy；多键逐root提交不承诺事务 |
| 音质全局FIFO导致短请求阻塞 | 稳定优先级队列；共享消费者提升未执行job优先级 |
| 被执行批次剔除的ID仍inflight导致新消费者漏标签 | 剔除ID解除共享，后来消费者新请求；finally只删自身entry |
| 单歌单冷读取返回旧快照，覆盖更新或复活删除缓存 | 列表写删版本核对，过期磁盘结果不再回写；不引入日推批量读取接口 |
| 竖屏歌单/榜单/Mylist卸载反而重新订阅configUpdated | 3处cleanup的on改off，真实挂载卸载循环零监听残留 |
| 原生退出清理失败/挂起无法可靠退出 | allSettled捕获同步/异步失败，3秒有界清理和重复调用保护；不引入不存在的行为flush |

## 当前已有正确保护，复测后不重复修改

- 标签：严格同目录原生rename、失败保原件与完整临时文件；音频短读/提前EOF/长度校验；完整FLAC metadata及24位块上限；MP3未替换帧保留；图片仅替换正面；空字段及总曲碟数保留；损坏Vorbis拒绝。元信息自动写入继续保留。
- 下载：attempt/任务身份、暂停等待writer、删除等待writer及标签后处理、410保槽上限3、重复删除与收尾升级、同步stop异常锁释放、pending add删除版本保护、独占目标固定目录、音频歌词归属持久化。
- 取链：真实SDK并发3、同请求共享、取消不提前释放真实slot、迟到缓存保护，不同refresh/toggle策略分隔。
- 嵌入并发1，五档分块2/10/20/30/40MiB，默认20MiB，翻译与罗马音开关保留。
- 下载行局部订阅/不可变快照及删除身份保护；相关回归通过。
- 音质缓存TTL5分钟、LRU1000、失败不缓存、消费者失效隔离、多实例回填；保留标签齐全后展示。
- 搜索/歌单/榜单/Mylist/换源的过期回写、分页串行及只探测新增页：按当前源码及现有回归核查，无需整套替换。
- 导航其他监听解绑正确；竖屏configUpdated的3处on错误在本轮修复，横竖屏循环验证零残留。
- 还原基线5个类型错误已在前轮清零，本轮维持全项目类型检查通过。

## 当前没有对应功能，不恢复

- 个性化日推首次跨天/已展示跨天、平台复选批事件、固定头部及场景缓存。
- 可视曝光/取消帧/读失败覆盖/写失败吞错、14天曝光降权。
- 收听墙钟与媒体覆盖、倍速/seek、错误续播会话、手动skip、pending credit、退出行为flush。
- 采样旧Paused、旧采样锁挂起、重复Playing及两组有界采样恢复。
- 日推候选底层双槽/四槽、排队与执行预算、取消100ms退队、候选顺序确定性、冷歌单批量读取优化。

这些是不存在的日推及行为模块专属问题，不把“未恢复”记成“已修”。当前core/dailyRecommendation及页面同名目录仅有空目录，无对应源文件；player service保持原基线，无行为采样。

## 验证

42组Node脚本通过（前38组整合加4组列表/导航专项）：storage_current、player_lifecycle_current、exit_current、quality_current、quality_request_races、list_load_races、list_quality、search_quality_ready、mylist_quality_ready、quality_probe_response、quality_tag_refresh、download_modal_ready、play_quality_probe、download_round3、download_lifecycle_races、download_remove_url_regression、download_basic_tags、download_subscription、tag_metadata、download_metadata、tag_integrity、tag_replacement_integrity、tag_picture_limits、tags、coverbig、hermesutf8、chunk_size_setting、embed、embedstatus、embedding_queue、retry410、run、musicpath、refresh、restart、flow、ui、embed_lyric、list_cache_current、navigation_current、navigation_listeners_current、mylist_read_current。均使用strict unhandled rejection；React测试使用NODE_ENV=development。storage_current含23个故障场景，player_lifecycle_current含19组场景。整批60秒总时限未覆盖的11组已分开补跑通过。

全项目tsc、12个目标模块ESLint和git diff --check通过。TagFileReplace与DownloadFileReserve SDK编译/宿主故障验证，以及完整UtilsModule编译通过。

未出包、未推GitHub、未真机验证。细节另见verify/player_lifecycle_current.md和CURRENT_REPAIR_AUDIT.md。
