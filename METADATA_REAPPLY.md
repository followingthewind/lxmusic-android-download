# GitHub还原基线上的下载元信息补全

基线：followingthewind/lxmusic-android-download main@230cc400ca4a572d6e23ff8d04f1f86ed9af808c。
用户反馈还原后下载缺专辑及其他元信息，授权范围仅下载标签，不恢复之前日推/存储/候选并发改动。

## 改动

- MP3/FLAC的歌名、歌手、专辑独立自动写入，不依赖封面/歌词开关或获取成功。
- 支持专辑歌手、曲号/总曲数、碟号/总碟数、日期、流派、作曲、作词、版权、ISRC。合法非空才替换，缺失/空白保原标签；不假定歌曲歌手等于专辑歌手。
- 网易、QQ复用现有详情端点，严格核对ID/MID，补专辑、曲号、碟号、日期。其他源使用列表中已有字段，不声明完整详情覆盖。
- 详情最多等待5秒，失败/取消/超时回退列表；成功内存LRU128/30分钟，未结算请求不继续堆积，迟到响应不缓存。
- 下载音频保留completed，标签写失败显示embedError；删除期间不追加标签写入，后处理并发仍1。旧下载不自动回填。
- MP3保留未替换ID3v2.3/v2.4帧；FLAC完整解析元数据，空值不抹原值；图片仅替换明确正面type3，其他保留。拒绝超限FLAC块及不支持/损坏ID3。
- 基础标签会增加写入覆盖范围，因此一起接入TagFileReplace.java及UtilsModule.replaceTagFile严格同目录rename，避免RNFS.moveFile复制回退破坏原件。未恢复DownloadFileReserve或其他此前下载竞态改动。

## 验证

21组Node回归通过：tag_metadata、download_metadata、download_basic_tags、tags、tag_integrity、tag_replacement_integrity、tag_picture_limits、coverbig、hermesutf8、chunk_size_setting、embed、embedstatus、embedding_queue、retry410、run、musicpath、refresh、restart、flow、ui、embed_lyric。

TagFileReplace通过Android SDK编译与宿主故障测试。tags.ts和metadata.ts ESLint通过；download/index.ts与本轮前逐项对比为相同54条既有Lint，零新增；tsc仍为还原基线5个错误（Timer两处、泛型一处、nullable listId两处），本轮未修改无关模块。git diff --check通过。

测试修正仅补缺少的音质边界stub、原生replaceTagFile替身、详情查询替身，并将FLAC样本最后metadata块的last标志设为1；未弱化文件校验。

本轮目标原件备份：backup-before-metadata-reapply。此前整套源码备份：backup-before-github-restore-20261203-090221。
未出包、未推远端、未做真机验证；新原生桥接必须完整重构建APK才能生效。
