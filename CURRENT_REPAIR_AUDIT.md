# 还原基线上的检查、修复与优化

基线：followingthewind/lxmusic-android-download main@230cc400ca4a572d6e23ff8d04f1f86ed9af808c，用户授权“找问题修问题并优化代码”。本轮集中下载、元信息、文件安全及类型维护；不恢复日推、存储或播放器service的旧修改。

## 已修复

- task/attempt身份与每个异步边界有效性校验：旧下载进度、成功、失败不污染暂停/续传或同ID新任务。
- 暂停/删除保留真实native占位直到writer结束，删除等待串行标签写入；重复删除合并、异常释放锁、收尾false→true删除意图不假成功。
- 410重取链接期间保留下载槽，上限3；嵌入串行1不变。
- 固定任务目录，原生DownloadFileReserve.createNewFile独占预留，冲突数字后缀，音频/歌词仅删除已记录归属路径；归属持久化。
- 真实取链请求最多3个，同歌曲请求共享。取消底层未结束仍占槽，旧结果不回写缓存；不同isRefresh/source-toggle策略不错误合并。
- MP3部分曲号/碟号更新保留原总数，支持仅总数更新；空/无效值不抹原标签。
- FLAC Vorbis注释结构严格校验；损坏header/vendor/count/comment或尾部数据拒绝写入且保原件，不截断式重建。未识别comment保留；TRACKTOTAL/DISCTOTAL的旧别名替换时去重。
- Vorbis替换字段集合在循环外建立一次，避免每个comment重复构建数组。
- 同歌详情消费者共享原有5秒有界等待，不重复请求；超时后不等待迟到physical promise，不缓存迟到结果。
- 清掉还原基线5个类型错误：两处计时器类型、StyleSheet.compose泛型、临时列表nullable listId定义；仅修类型不改变运行行为。
- 下载模块清理不必要断言/any、状态文案保持字面量类型、可选链及格式，全目标lint通过。

## 验证

26组Node回归通过：tag_metadata、download_metadata、download_basic_tags、tags、tag_integrity、tag_replacement_integrity、tag_picture_limits、coverbig、hermesutf8、chunk_size_setting、download_round3、download_lifecycle_races、download_remove_url_regression、embed、embedstatus、embedding_queue、retry410、run、musicpath、refresh、restart、flow、ui、embed_lyric、list_quality、list_load_races。均--unhandled-rejections=strict。flow缺失旧音质接口stub已补并重跑通过。原生DownloadFileReserve（24路创建竞争）和TagFileReplace（故障保留）SDK/宿主回归通过。

全项目tsc --noEmit、8个目标模块ESLint、git diff --check通过。现有元数据独立写入及网易QQ详情补全保留。

当前限制：底层SDK不能保证全部取消；真实取链3个都永久挂住时不无限追加。网易QQ详情字段没有可靠值时保原标签，未保证全部元信息可补齐。未真机验证；未打包未推GitHub。新原生独占创建桥接需完整重构建APK。
