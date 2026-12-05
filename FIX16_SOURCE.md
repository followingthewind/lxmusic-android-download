# fix16 源码状态与验证范围

当前业务源码对应 `lx-music-mobile-v1.9.4-hq-fix16-universal.apk`，版本 `1.9.4 / versionCode 81`、包名 `cn.toside.music.mobile`。APK 为四架构通用包，41,815,110 字节，MD5 `af930f05367b6174874e540457c790ec`。本次仅提交源码和说明，不附带签名材料或 APK，不创建 Release。

## 相对 fix14 的功能变化

- 恢复独立每日推荐入口、横竖屏导航和固定顶部，保留歌曲列表空间。
- 五音源复选：酷我、酷狗、QQ、网易、咪咕；默认全选，至少保留一个，多个来源自动聚合。
- 六场景：全部、安静、学习、运动、夜晚、通勤。
- 推荐使用本地收藏、自建歌单和实际收听行为建立偏好，结合公开候选、14 天可视曝光降权及歌手/专辑多样性，支持换一批。
- 有效收听、完成率与手动快速跳过分开判断；取到链接不等于听过。候选请求全局最多 4 个、单平台最多 2 个。
- 缓存按日期、平台集合及场景隔离，缓存命中直接展示；目标歌曲音质准备好后再显示。
- fix16 删除 fix15 的纸飞机、720ms 送达等待和已送达提示；结果就绪立即显示。
- 加载时居中大圆圈和提示文字覆盖整个下方歌曲列表区域，场景栏仍可见。遮住旧歌曲并阻止点击，成功、失败或离页后撤掉当前遮罩。
- 保留 fix14 已有下载、标签、播放请求保护、存储分片、音质队列和导航清理修复。

## 精确版本边界

2026-12-05 按用户要求将业务源码从 fix17 回退到 fix16，恢复 24 个构建输入文件。回退后全部 769 项构建输入与原 fix16 快照 SHA-256 一致。

仓库随附 `doc/source-snapshots/fix16-inputs.sha256.json` 记录原始 769 项输入哈希，其中 759 项为提交的源码/资源/配置；其余 10 项位于 `lib/node_modules/lrc-file-parser/`，属于已安装依赖的生成文件，本次排除，依赖版本由 `package.json` 和 lockfile 管理。未包含任何其他 `node_modules`、本地 SDK 配置、签名材料、凭据、缓存或构建产物。

此版本不包含 fix17 后续综合修复，也尚未进行小米 CarWith 歌词适配。后续适配应以此版本为基线。

## 已执行验证

- 回退后 769 项构建输入哈希全部匹配 fix16。
- 全项目 TypeScript 检查通过。
- 日推设置 3 组检查及导航 2 组检查通过；本次上传目录内的这两份脚本使用仓库根目录布局，并重新验证实际暂存的生产源码。
- 历史 fix16 APK 已核对 580 个应用模块与 sourcemap 一致，签名、版本、四 ABI、ZIP 完整性和 zipalign 通过；原发布流程另执行了 13 组日推 UI、设置和导航检查。

以上属于源码、受控 React/原生边界和离线验包验证，不等于 Android 真机或音源服务可用性验证。本次源码推送没有重新构建 APK。

两份日推检查可在安装项目依赖及匹配的 `react-test-renderer` 后，从仓库根目录执行：

```sh
NODE_ENV=development node --unhandled-rejections=strict verify/daily_recommendation_settings.js
NODE_ENV=development node --unhandled-rejections=strict verify/daily_recommendation_navigation.js
```

如依赖安装在其他目录，可设置 `LX_TEST_DEPENDENCIES`；如使用外部 React 测试渲染器，可设置 `REACT_TEST_RENDERER_PATH`。其余历史回归脚本沿用早期工作区布局，运行前需按 `code readme.md` 的说明调整。
