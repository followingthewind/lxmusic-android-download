# LX Music Mobile — 下载模块改造说明

基于上游 [lyswhut/lx-music-mobile](https://github.com/lyswhut/lx-music-mobile) **v1.9.3**（commit `94a9dd3c`）改造。

上游原版把下载功能注释掉了（`NAV_MENUS` 里 `nav_download` 被注释、列表菜单里的 `download` 动作被注释）。本改造**恢复并完整实现了下载模块**，包含音质选择、任务队列、进度展示、歌词同步保存等能力。

## 目录结构

```
README.md          本文档
src/               完整源码（对应上游仓库根目录）
verify/            离线验证脚本（无需真机）
```

`src/` 已排除 `node_modules`、`android/app/build`、`android/.gradle`、签名配置。首次构建前需：

```bash
cd src && NODE_ENV=development npm install
```

---


## 一、改动总览

```
新增 5 个模块目录 / 7 个文件          修改 23 个既有文件
─────────────────────────────────────────────────────────
src/store/download/      状态层        config/constant.ts
src/core/download/       业务层        config/defaultSetting.ts
src/components/DownloadModal/  音质弹窗  types/app_setting.d.ts
src/screens/Home/Views/Download/        event/stateEvent.ts
src/screens/Home/Views/Setting/settings/Download/  core/init/index.ts
                                       plugins/lyric.ts
                                       components/OnlineList/*
                                       screens/Home/{Vertical,Horizontal}/Main.tsx
                                       screens/Home/Views/Setting/{Main,Vertical/Main}.tsx
                                       screens/Home/Views/Mylist/MusicList/*
                                       components/player/PlayerBar/components/Title.tsx
                                       lang/{zh-cn,zh-tw,en-us}.json
                                       android/{app/build.gradle,gradle.properties}
```

---

## 二、新增模块

### 2.1 `src/store/download/state.ts` — 状态与订阅

外部可变 store，供 `useSyncExternalStore` 订阅。**不使用事件总线**（原因见「四、关键实现决策」）。

| 导出 | 签名 | 说明 |
|---|---|---|
| `default` | `{ list: LX.Download.ListItem[] }` | 原始状态对象，业务层直接读写 |
| `getSnapshot` | `() => LX.Download.ListItem[]` | 返回稳定引用的快照数组，数据不变时引用不变 |
| `setSnapshot` | `(list: LX.Download.ListItem[]) => void` | 更新快照并通知订阅者；**会浅拷贝每个任务对象** |
| `subscribe` | `(listener: () => void) => () => void` | 订阅/取消订阅，返回 unsubscribe |
| `bumpVersion` | `() => void` | 仅通知，不换快照（极少用） |
| `getVersion` | `() => number` | 当前版本号 |

通知用 microtask 合并同一轮内的多次变更，避免高频进度回调造成过度渲染。

### 2.2 `src/store/download/action.ts` — 状态操作

业务层调用的唯一入口，全部走 `setSnapshot`。

| 方法 | 签名 | 说明 |
|---|---|---|
| `setList` | `(list: LX.Download.ListItem[]) => void` | 覆盖全部任务（初始化用） |
| `addTasks` | `(tasks, locationType: LX.AddMusicLocationType) => void` | 添加任务，`'top'` 插队首，否则队尾 |
| `removeTasks` | `(ids: string[]) => void` | 按 id 移除 |
| `updateTask` | `(task: LX.Download.ListItem) => void` | 刷新单个任务（进度/状态） |
| `clearCompleted` | `() => void` | 移除所有 `status === 'completed'` |
| `refresh` | `() => void` | 强制刷新快照 |

### 2.3 `src/store/download/hook.ts` — React 订阅

| Hook | 返回 | 说明 |
|---|---|---|
| `useDownloadList()` | `LX.Download.ListItem[]` | 订阅完整列表 |
| `useDownloadCount()` | `{ total, completed, active }` | 订阅计数（派生值） |

### 2.4 `src/core/download/index.ts` — 下载核心

并发上限 `MAX_RUNNING = 3`，落盘用 `RNFS.downloadFile`，进度广播节流 200ms，列表持久化节流 800ms。

**路径相关**

| 导出 | 签名 | 说明 |
|---|---|---|
| `getSavePath()` | `() => string` | 当前生效目录：自定义路径 > 公共 Music > 私有 Music |
| `getFallbackSavePath()` | `() => string` | 应用私有回退目录 `<ExternalDirectoryPath>/Music` |
| `checkStoragePermissionSilently()` | `() => Promise<boolean>` | 静默查询权限，**不弹窗**。启动时调用，保证设置页显示与实际落盘一致 |
| `ensureStoragePermission()` | `() => Promise<boolean>` | 按需申请权限，被拒时 toast 提示并返回 `false` |

**任务操作**

| 导出 | 签名 | 说明 |
|---|---|---|
| `createTasks` | `(musicInfos: LX.Music.MusicInfoOnline[], quality: LX.Quality) => LX.Download.ListItem[]` | 纯函数，只构造任务不落盘 |
| `addTasks` | `(musicInfos: LX.Music.MusicInfo[], quality?: LX.Quality) => Promise<void>` | 添加并启动；自动过滤本地歌曲、去重；**先申请权限再构造任务** |
| `start` | `(ids: string[]) => void` | 开始/继续（`pause`/`error` → `waiting`） |
| `pause` | `(ids: string[]) => void` | 暂停，调用 `RNFS.stopDownload` |
| `remove` | `(ids: string[], isDeleteFile?: boolean) => Promise<void>` | 移除任务，可选删文件+`.lrc`；**立即落盘** |
| `clearCompleted` | `() => Promise<void>` | 清除已完成（内部走 `remove`，不删文件） |
| `init` | `() => Promise<void>` | 启动恢复；`run`/`waiting` 改回 `pause`，有变更则落盘 |

**任务 id 规则**：`${musicInfo.id}_${quality}_${ext}`，与上游桌面版一致。

**音质 → 扩展名映射**（`getExt`）：

| quality | ext |
|---|---|
| `ape` | `.ape` |
| `flac` / `flac24bit` | `.flac` |
| `wav` | `.wav` |
| `128k` / `192k` / `320k` / 其他 | `.mp3` |

### 2.5 `src/components/DownloadModal/index.tsx` — 音质选择弹窗

| 接口 | 说明 |
|---|---|
| `DownloadModalType` | `{ show(musicInfos: LX.Music.MusicInfo[]): void }` |
| `onDownloaded?: () => void` | 下载触发后的回调（用于退出多选模式） |

4 个音质选项（128k / 320k / FLAC / Hi-Res 24bit），默认跟随设置项 `download.quality`。多选时标题会显示歌曲数量。

### 2.6 `src/screens/Home/Views/Download/index.tsx` — 下载列表页

行组件 `ListItem` 用 `memo` + 自定义比较器，比较 `status`/`statusText`/`progress`/`speed`/`downloaded`/`total`。

### 2.7 `src/screens/Home/Views/Setting/settings/Download/index.tsx` — 下载设置页

4 个设置项：音质、文件命名方式、保存目录（含「选择目录」「恢复默认」）、是否同时保存 `.lrc`。

---

## 三、修改的既有文件

### 3.1 `src/config/constant.ts`

```diff
  lyric: '@lyric__',
+ downloadList: '@download_list',        // 持久化键
  musicUrl: '@music_url__',
```
```diff
- // { id: 'download', icon: 'download-2' },
+ { id: 'nav_download', icon: 'download-2' },   // 恢复导航项
```

> 注意：上游原本写的是 `{ id: 'download' }`，与 `nav_*` 命名规范不符，这里改为 `nav_download`。

### 3.2 `src/config/defaultSetting.ts`

新增 3 个默认值：

```ts
'download.quality': '320k',
'download.path': '',
'download.saveLrc': false,
```

### 3.3 `src/types/app_setting.d.ts`

`LX.AppSetting` 新增 3 个字段：`download.quality: LX.Quality`、`download.path: string`、`download.saveLrc: boolean`。

### 3.4 `src/event/stateEvent.ts`

```ts
downloadListUpdated(list: DownloadState['list']) {
  this.emit('downloadListUpdated', list)
}
```

> 保留此事件仅为兼容，**下载列表页已不再依赖它**（见「四」）。

### 3.5 `src/core/init/index.ts`

```diff
+ import { init as initDownload, checkStoragePermissionSilently } from '@/core/download'
...
+ await initDownload()
+ bootLog('Download inited.')
+ // 启动时静默确认存储权限，让设置页展示的默认目录与实际落盘位置一致
+ await checkStoragePermissionSilently()
+ bootLog('Storage permission checked.')
```

### 3.6 `src/plugins/lyric.ts`

```diff
- offset: 100, // offset time(ms), default is 150 ms
+ // lrc-file-parser 2.5.0 起，用户偏移改用 globalOffset
+ globalOffset: 100,
```

### 3.7 列表菜单接入

| 文件 | 改动 |
|---|---|
| `components/OnlineList/ListMenu.tsx` | `ListMenuProps` 新增 `onDownload: (selectInfo: SelectInfo) => void`；菜单项 `{ action: 'download', label: t('download') }` |
| `components/OnlineList/index.tsx` | 挂 `<DownloadModal ref={downloadModalRef} onDownloaded={hancelExitSelect} />`，`onDownload` 里 `downloadModalRef.current?.show(...)` |
| `screens/Home/Views/Mylist/MusicList/ListMenu.tsx` | 同上，但菜单项带 `disabled: isLocal`（本地歌曲不可下载） |
| `screens/Home/Views/Mylist/MusicList/index.tsx` | 挂 `DownloadModal` 并传 `onDownload` |

### 3.8 页面挂载

| 文件 | 改动 |
|---|---|
| `screens/Home/Vertical/Main.tsx` | 新增 `DownloadPage`（懒挂载，`visible ? component : null`）；`viewMap` 加 `nav_download: 4` 并把 `nav_setting` 顺延为 5；`indexMap` 插入 `'nav_download'` |
| `screens/Home/Horizontal/Main.tsx` | `switch` 加 `case 'nav_download': return <Download />` |
| `screens/Home/Views/Setting/Main.tsx` | `SETTING_SCREENS` 插入 `'download'`，`switch` 加对应 case |
| `screens/Home/Views/Setting/Vertical/Main.tsx` | 同上 |

### 3.9 `src/components/player/PlayerBar/components/Title.tsx`

```diff
- const downloadFileName = useSettingValue('download.fileName')
...
- formatMusicName(downloadFileName, musicInfo.name, musicInfo.singer)
+ // 播放栏标题固定用「歌名 - 歌手」，不跟随下载设置里的文件命名方式
+ formatMusicName('歌名 - 歌手', musicInfo.name, musicInfo.singer)
```

> 上游这里误用了下载的文件命名设置，导致改了下载命名方式后播放栏标题也跟着变。已解耦。

### 3.10 三语言 `lang/{zh-cn,zh-tw,en-us}.json`

各新增 39 个下载相关键（总 557 键），三语言键集完全一致：

```
download、download_select_quality、download_select_quality_multi_desc、
download_start、download_quality_{128k,192k,320k,ape,flac,flac24bit,wav}、
download_status_{run,waiting,pause,error,completed}、download_empty、
download_clear_completed、download_remove_tip、download_tip_not_online、
download_tip_exists、download_add_success、download_tip_permission_denied、
download_path_private、setting_download、setting_download_quality、
setting_download_file_name{,_name_singer,_singer_name,_name}、
setting_download_path{,_select,_reset,_saved}、setting_download_other、
setting_download_save_lrc、nav_download
```

### 3.11 构建配置

`android/app/build.gradle`：

```diff
- def enableSeparateBuildPerCPUArchitecture = true
+ def enableSeparateBuildPerCPUArchitecture = false   // 出通用包
- def enableProguardInReleaseBuilds = true
+ def enableProguardInReleaseBuilds = false           // 低内存环境关闭
```

`android/gradle.properties`（低内存环境适配）：

```properties
org.gradle.jvmargs=-Xmx1536m -XX:MaxMetaspaceSize=384m -XX:+HeapDumpOnOutOfMemoryError
kotlin.daemon.jvmargs=-Xmx384m -XX:MaxMetaspaceSize=192m
kotlin.compiler.execution.strategy=in-process
android.r8.maxWorkers=1
```

---

## 四、关键实现决策

### 4.1 为什么用 `useSyncExternalStore` 而不是事件总线

**症状**：下载页进度条冻住，重进页面才刷新。

**根因**：`core` 里进度更新是**原地修改**任务对象（`task.progress = x`）。旧实现把对象浅拷贝后经事件总线发出，但行组件的 `memo` 比较器按**字段值**比较：

```js
a.progress == b.progress && a.speed == b.speed && ...
```

当 `prev.item` 和 `next.item` 指向同一份底层数据时，这个比较恒为 `true`，`memo` 判定无变化，跳过渲染。重进页面会重新挂载，所以能看到最新值。

**解法**：`useSyncExternalStore` + `setSnapshot` 每次生成**全新的任务对象引用**，让 `memo` 能正确感知变化。同时快照引用只在数据真变时才更换，避免无限渲染。

### 4.2 下载必须强制取新链接

**症状**：下载报 HTTP 410。

**根因**：`core/music/online.ts` 的 `getMusicUrl` 有缓存层：

```js
const cachedUrl = await getStoreMusicUrl(musicInfo, targetQuality)
if (cachedUrl && !isRefresh) return cachedUrl
```

这个缓存对在线播放是合理的，但音乐源直链带时效签名，下载时复用会 410。

**解法**：`startTask` 里传 `isRefresh: true`。同时加了循环重试：遇到 `403/404/410/416` 重新取链接再试，上限 `MAX_URL_RETRY = 2`（共 3 次尝试）。大文件下到一半链接过期也能救回来。

### 4.3 删除任务后重启复活

**根因**：`saveListThrottle()` 只在 `setStatus()` 里调用。`remove`/`addTasks`/`init` 都没触发持久化，重启后从旧数据读回。

**解法**：新增不节流的 `saveListNow()`，在 `remove`、`addTasks`、`init`（有变更时）三处调用。节流版保留给高频的进度更新。

### 4.4 默认目录改为公共 Music

```
有存储权限 → /storage/emulated/0/Music
无权限     → <ExternalDirectoryPath>/Music   （应用私有）
自定义路径 → 优先于以上两者
```

权限流程分两步：启动时 `checkStoragePermissionSilently()` 静默查询（不弹窗，只为让设置页显示正确路径），添加任务时 `ensureStoragePermission()` 按需申请，被拒则提示并回退。

---

## 五、1.9.3 适配点

| 项 | 说明 |
|---|---|
| `lrc-file-parser` 2.4.2 → 2.5.0 | **Breaking change**：构造函数 `offset` 改为 `globalOffset`。`offset` 现在是 LRC 内 `[offset:]` 标签的解析值，用户全局偏移要用 `globalOffset`。上游漏改，已修 `plugins/lyric.ts` |
| `react-native-track-player` → `755501d` | `MusicManager.java` 注释掉 `setIsSpeedChangeRequired(true)`，支持 `AUDIO_OFFLOAD_MODE_DISABLED` |
| `migrateSetting.ts` 重构 | 默认导出拆为 `migrateOldSetting` / `migrateSetting` 两个具名导出 |

---

## 六、验证

离线验证脚本在 `verify/`（与 `src/` 同级），用 Babel 钩子把 RN 源码直接跑在 Node 里（无需设备）：

| 脚本 | 覆盖 | 断言数 |
|---|---|---|
| `run.js` | 核心 9 场景：音质降级、文件名过滤、`.lrc` 双写、去重、并发上限、暂停/继续、删除、重启恢复、本地歌曲拦截 | 场景输出 |
| `ui.js` | 下载页渲染 | 6 |
| `flow.js` | 真实 core 下载，按时间采样渲染 | 进度 10%→70%→100% |
| `modal.js` | 音质弹窗 | 3 |
| `setting.js` | 下载设置页 | 7 |
| `identity.js` | 快照引用身份（进度冻结回归） | 8 |
| `refresh.js` | 强制取新链接 | 9 |
| `retry410.js` | 410 自动重试 | 8 |
| `musicpath.js` | 默认目录与权限回退 | 9 |
| `restart.js` | 删除后重启不复活 | 12 |

运行：`cd verify && node run.js`（其余同理）。脚本依赖 `src/node_modules` 里的 Babel，需先 `npm install`。

---

## 七、产物

```
lxwork/out/lx-music-mobile-v1.9.3-universal.apk
  包名     cn.toside.music.mobile
  版本     1.9.3 (versionCode 80)
  大小     33,535,761 字节
  md5      a8e035147895305393cdad946ee89995
  签名     CN=LX Music（与历史包一致，可覆盖安装）
  ABI      arm64-v8a / armeabi-v7a / x86 / x86_64
```

构建（低内存环境）：

```bash
cd lxwork/src/android
./gradlew assembleRelease --no-daemon --max-workers=1 \
  -Dorg.gradle.jvmargs="-Xmx1280m -XX:MaxMetaspaceSize=384m"
```

> 3.7G 内存机器上 `-Xmx1536m --max-workers=2` 会导致 Gradle daemon 被 OOM killer 杀掉，降到 `-Xmx1280m --max-workers=1` 可稳定完成（约 5~10 分钟）。
