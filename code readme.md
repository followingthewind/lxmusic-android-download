# LX Music Android Download

基于 [lyswhut/lx-music-mobile](https://github.com/lyswhut/lx-music-mobile) v1.9.4 的定制源码，版本保持 `1.9.4 / versionCode 81`。当前上传内容对应 **hq-fix14**，基于仓库 main@230cc400 还原后逐项修复。版本号保持不变，本次不包含每日推荐。

新增：下载基础歌名/歌手/专辑独立写入、网易与QQ详情元信息补全，原生独占下载文件与严格标签替换，播放器旧请求与seek竞态保护，存储分片安全提交/回收，音质共享队列和列表/导航清理修复。42组关联离线回归、类型及目标规范检查通过；新包572个源码模块已与sourcemap核对，尚未真机验证。详见 `NEW_VERSION_ISSUES_RECHECK.md`、`CURRENT_REPAIR_AUDIT.md` 和 `METADATA_REAPPLY.md`。

对应APK：`lx-music-mobile-v1.9.4-hq-fix14-universal.apk`，41,783,292 字节，MD5 `b991b4a8cb59a1b96e9133aaed569e19`。本次只提交源码，不上传APK或创建Release。

## 功能

- 音乐下载、单曲/批量音质选择与回退策略，下载进度及持久化。
- Hi-Res、母带、全景声等音质探测，实际可用性取决于歌曲和音源插件。
- 搜索、歌单、排行榜、我的列表、换源候选及下载音质弹窗：本次待展示歌曲的音质探测完成后再显示，不再先显示再后台补标签。
- 封面、歌词嵌入；翻译与罗马音独立开关；五档嵌入分块设置。
- 嵌入后处理并发固定为 **1**，下载并发最多 3；文件复制完整性保护、FLAC 原封面/歌词保留及删除竞争保护。
- 下载列表按任务独立订阅，避免每次进度更新扫描整张历史列表。
- 音效面板、均衡器、卷积混响和音高调节。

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
