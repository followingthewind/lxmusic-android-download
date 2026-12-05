# LX Music Android Download

基于 [lyswhut/lx-music-mobile](https://github.com/lyswhut/lx-music-mobile) v1.9.4 的定制源码，版本保持 `1.9.4 / versionCode 81`。本次源码对应已交付的 **hq-fix16**，详见 [fix16 源码状态与验证范围](FIX16_SOURCE.md)。

保留 fix14 的下载元信息、原生文件保护、播放请求、存储分片、音质队列及列表导航修复；加入个性化每日推荐、五音源复选、六场景和实际收听统计。日推加载使用覆盖整个歌曲列表的居中圆圈遮罩，缓存命中直接展示，结果与音质就绪后立即显示；没有纸飞机和送达动画等待。

当前业务源码已回退并逐项匹配 fix16 构建快照，不包含 fix17 后续修复或 CarWith 适配。fix16 历史 APK 的 580 个应用模块、签名、版本和四 ABI 已核验；此次回退后的全项目 TypeScript 及日推设置、导航检查通过，尚未做真机验证。

对应 APK：`lx-music-mobile-v1.9.4-hq-fix16-universal.apk`，41,815,110 字节，MD5 `af930f05367b6174874e540457c790ec`。本次提交源码，不上传 APK 或创建 Release。

## 功能

- 音乐下载、单曲/批量音质选择与回退策略，下载进度及持久化。
- Hi-Res、母带、全景声等音质探测，实际可用性取决于歌曲和音源插件。
- 搜索、歌单、排行榜、我的列表、换源候选及下载音质弹窗：本次待展示歌曲的音质探测完成后再显示，不再先显示再后台补标签。
- 封面、歌词嵌入；翻译与罗马音独立开关；五档嵌入分块设置。
- 嵌入后处理并发固定为 **1**，下载并发最多 3；文件复制完整性保护、FLAC 原封面/歌词保留及删除竞争保护。
- 下载列表按任务独立订阅，避免每次进度更新扫描整张历史列表。
- 音效面板、均衡器、卷积混响和音高调节。
- 个性化每日推荐：独立导航、固定头部、五音源复选、六场景、本地偏好与实际收听反馈、可视曝光降权、多样性及换一批；整列表圆圈加载遮罩。

## 目录

| 路径 | 内容 |
| --- | --- |
| `src/` | React Native / TypeScript / JavaScript 应用代码 |
| `android/` | Android 工程及原生音效模块 |
| `verify/` | 离线验证脚本 |
| `CUSTOMIZATION.md` | 下载模块及历次改造说明 |
| `STABILITY_FIXES.md` | 稳定性、标签显示策略和 fix9/fix10 验证记录 |
| `QUALITY_AUDIT.md` | 高音质链路审计 |
| `EQ_PORT_PLAN.md` | 音效移植说明 |
| `doc/UPSTREAM_README.md` | 上游说明原文 |
| `old/` | 上传前仓库原有文件，原样归档 |

## 构建

源码工程位于仓库根目录。安装 Node.js 依赖并准备 JDK 17、Android SDK/NDK；依赖版本以工程配置和 lockfile 为准：

```sh
NODE_ENV=development npm ci
cd android
./gradlew :app:assembleRelease --no-daemon --max-workers=1
```

签名密钥、`android/keystore.properties`、`android/local.properties`、依赖目录、缓存、APK 与其他构建产物均未上传。需要在自己的环境配置 SDK 与签名；缺少签名配置时不能直接复现历史 APK 的签名。上游两个独立加密测试文件因含示例私钥而排除，不影响应用运行代码。

`verify/` 与改造文档保留原开发工作区布局的记录（原路径为 `lxwork/src/`、`lxwork/verify/`），部分脚本依赖当时的目录布局及 React test renderer 安装位置；在其他环境运行前需要调整相应路径和测试依赖。验证结论为原构建环境的离线验证，不代表真机测试结果。

原仓库文件已整体移动到 `old/`；未改写 Git 历史。保留上游许可证，参见 [LICENSE](LICENSE)。
