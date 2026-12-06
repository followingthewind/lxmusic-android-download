# fix22 源码状态与验证范围

当前源码对应已交付的 `lx-music-mobile-v1.9.4-hq-fix22-classification-universal.apk`，版本 `1.9.4 / versionCode 81`，包名 `cn.toside.music.mobile`。四架构 APK 为 41,818,521 字节，MD5 `e0fd53fe682bebb65e25b8557da58720`，SHA-256 `0828b3621dc46e632c4635eb9ce40c25a28090a882f7aa302ff8a71c9e4d87f7`。

## 相对 fix21 的修复

- 保留五个音源搜索、榜单及新旧歌曲格式转换中的显式曲风、语言、情绪和场景字段。使用 `pickMusicTagMetadata()` 白名单提取有效字符串及标签名，忽略无关字段和无效输入。网易榜单经歌曲详情、咪咕榜单经 musicInfo 的格式化路径也已接通。
- 移除“搜索某场景，就给整批结果补上该场景完整画像”的逻辑。搜索“学习纯音乐”不会再直接将未知结果认定为器乐、Lo-fi 或安静；无曲风／情绪／场景标签的搜索结果只获得 1 分来源加分。有明确但无关的已识别标签时，不补此场景加分。
- 统一中文标签与英文词组匹配，识别“纯音乐、轻音乐、学习、运动、通勤”等明确标签，修正 `Lo-fi`；避免 `workout` 因含 `work` 被判为学习等子串误判。不会根据歌名或歌手名猜曲风。
- 推荐缓存使用 `daily_personalized_cache_v3`，修复生效后重新生成日推；旧 v2 缓存不读取也不删除，日期、平台组合和场景的缓存隔离保持不变。

场景依旧采用加权推荐，保留热门榜及无标签候选兜底；候选来源、个人偏好、曝光降权、多样性、音源平衡、音质等待及每批最多 30 首的策略保持原样。分类准确度依赖音源提供的元数据，此次未接入外部元数据服务或音频分类器。

保留 fix21 横竖屏收藏交互和完整空心／实心爱心，不含此前回退的 fix17 综合修复或 CarWith 适配。

## 源码与安装包对应关系

`doc/source-snapshots/fix22-inputs.sha256.json` 记录全部 796 项构建输入哈希，760 项源码、资源和配置随仓库提交并逐项匹配。其余 36 项是已安装依赖文件（10 项 `lib/node_modules/lrc-file-parser/`、26 项 `node_modules/react-native-track-player/`），不上传；依赖由 `package.json`、lockfile 和既有补丁管理。fix22 相对 fix21 修改 14 项输入，其他 782 项保持一致。

`doc/source-snapshots/fix22-release.verified.json` 保存 APK 验证报告：581 个应用模块与 sourcemap 对应源码逐项一致，全部分类修复已入包，旧场景补标逻辑不存在，缓存 v3 和 1 分弱来源加分均已核对。原生 DEX、248 个原生库、字体及签名身份与 fix21 一致；版本、包名、四 ABI、ZIP 完整性及对齐通过。

本次上传源码、说明、分类回归脚本与构建验证记录，不包含 APK、签名密钥、签名密码、凭据、本地 SDK 配置、依赖目录、缓存或构建产物。根 `README.md` 和远端现有工作流保持原样；已删除的 `.github/workflows/publish-version-info.yml` 不恢复。

## 验证与已知限制

- 分类定向回归：修复前 2/18 通过，修复后 18/18 通过；覆盖五源格式化、字段往返、异常输入、中英文标签、真实／弱来源评分、旧缓存隔离及降级兜底。
- 日推场景核心 9 组通过，遍历全部 31 种非空平台组合；个性化 7 组、并发 4 组、推荐设置 3 组、导航 2 组通过。
- 收藏交互 12/12 组通过；全项目 TypeScript 零错误，14 个修改文件 ESLint 零错误、零警告。
- 加载界面前 8 组通过，`queuedPresses` 仍有已知失败：`An old queued click must not select a new song at the same index`（实际 1，预期 0）。已在原始 fix21 源码上复现相同问题；相关 UI 文件与 fix21 相同，此次分类修复未改动该行为，不能宣称整个 UI 测试集全绿。
- 上述是源码、受控模块和离线验包验证；尚未 Android 真机安装验收或实时音源元数据覆盖率验证。

## 运行分类回归

安装项目依赖后，在仓库根目录执行：

```sh
node --unhandled-rejections=strict verify/daily_classification.js
```

脚本真实加载本仓库中的生产转换、SDK 格式化、标签、评分和推荐模块，仅替换 HTTP、原生／存储 I/O 及无关格式化边界。外部依赖可通过 `LX_TEST_DEPENDENCIES` 指定包含 `node_modules` 的项目目录；`LX_SOURCE_ROOT` 可指定其他应用 `src/` 目录。上传副本只调整测试路径定位，生产源码和断言不变。

如需验证修复前行为，设置 `LX_CLASSIFICATION_BASELINE` 为修复前应用的 `src/` 目录，再加 `--before`；此模式预期出现已记录的分类失败。正常回归不需要本地备份文件。收藏回归继续使用 `verify/player_favorite.js`，其运行要求见 `FIX21_SOURCE.md`。
