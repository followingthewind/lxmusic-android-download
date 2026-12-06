# fix21 源码状态与验证范围

本次源码对应已交付的 `lx-music-mobile-v1.9.4-hq-fix21-heart-universal.apk`。版本固定为 `1.9.4 / versionCode 81`，包名 `cn.toside.music.mobile`；四架构通用 APK 为 41,817,193 字节，MD5 `6ad5dc368b541a7a4e8977e07df89807`，SHA-256 `63075b20a8862b3f6664ab2577e6e73cd5b9516a7feddb4184f9359fd54fef72`。此次仅上传源码、离线回归脚本和验证记录。

## 相对 fix16 的变化

- 横屏和竖屏播放器短按爱心直接切换当前歌曲在“我的收藏”（`LIST_IDS.LOVE`）中的状态。
- 长按保留原有添加歌单窗口；长按松开不会同时触发短按收藏。
- 未收藏时显示使用主题原色的完整空心爱心 `heart-outline`，收藏后显示红色 `#e53935` 的实心爱心 `heart-filled`，再次点击恢复空心。
- 沿用原爱心轮廓并移除右下角加号；IcoMoon 新增 `U+E934`、`U+E935` 两个字形，原 56 个字形及 52 个图标配置保留。源字体与 Android assets 字体一致。
- 收藏状态响应切歌、外部增删及清空歌单；横竖屏共享写队列和待处理保护，防止连点、切歌或旋转时重复写入及旧查询污染。
- 下载歌曲先解包为原始歌曲信息再收藏；复用现有列表持久化和事件通知流程。

应用改动为六个既有源码／资源文件及一个新增共享 hook `src/screens/PlayDetail/components/useMusicCollect.ts`。保留 fix16 的下载、标签、播放、存储、音质和个性化日推功能；不含 fix17 后续综合修复或 CarWith 适配。

## 源码与 APK 对应关系

`doc/source-snapshots/fix21-inputs.sha256.json` 保存此次 APK 构建的完整 796 项输入哈希，其中 760 项源码、资源和配置在仓库中逐项匹配。另有 36 项已安装依赖文件不上传：10 项来自 `lib/node_modules/lrc-file-parser/`，26 项来自 `node_modules/react-native-track-player/`；依赖由 `package.json`、lockfile 和既有依赖补丁管理。

APK 验证报告位于 `doc/source-snapshots/fix21-release.verified.json`。报告确认 581 个应用模块 sourcemap 与构建源码一致、包内字体及动态空心／实心切换正确、原生 DEX 与 fix20 相同、原签名及四 ABI 保留，ZIP 完整性和 zipalign 通过。fix21 相对 fix20 的新增变化仅为两处图标选择代码、字体配置及两个字体副本，共五项输入；其余 791 项输入保持一致。

签名密钥、签名密码、凭据、本地 SDK 配置、依赖目录、缓存、构建产物和 APK 均未上传。根 `README.md` 及远端已有工作流保持原样。构建要求见 `code readme.md`；复现原 APK 签名需要自行持有原签名材料。

## 已执行验证

- 全部 796 项构建输入无漂移，760 项可提交输入逐项匹配已交付 APK 的源码快照。
- 12/12 组真实生产模块收藏交互回归通过：横竖屏点击和长按、收藏持久化、切歌与空歌曲、外部增删清空及双布局同步、下载歌曲、连点／旋转、慢读取、串行保存、旧读取拒绝、读取失败重试及卸载清理。
- 全项目 TypeScript 零错误；相关模块 ESLint 零错误、零警告。
- 原字体字形轮廓与宽度保留；新增空心／实心中心、移除加号和一致外边界经实际字体光栅化验证。
- JS/Hermes 与四架构 release 构建成功；包内新字体、bundle、版本、签名及 ZIP 检查通过。

以上为源码、受控 React/原生边界及离线验包验证。尚未进行 Android 真机安装验收或逐首音源服务验证。

## 运行收藏回归

测试脚本使用仓库根目录布局，运行时直接加载该目录中的生产源码。安装项目依赖及与 React 版本一致的 `react-test-renderer` 后执行：

```sh
NODE_ENV=development node --unhandled-rejections=strict verify/player_favorite.js
```

使用外部依赖安装目录时，设置 `LX_TEST_DEPENDENCIES` 为包含 `node_modules` 的项目目录；测试渲染器位于其他目录时可设置 `REACT_TEST_RENDERER_PATH`。可用 `LX_SOURCE_ROOT` 指向其他应用 `src/` 目录；正常验收不需要这个覆盖项。

上传副本中的两份收藏测试文件仅调整源码和测试依赖的路径定位，不改变生产源码或测试断言。原有 fix16 日推设置与导航脚本继续保留。
