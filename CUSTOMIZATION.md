# LX Music Mobile — 下载模块改造说明

基于上游 [lyswhut/lx-music-mobile](https://github.com/lyswhut/lx-music-mobile) **v1.9.4**（commit `c7ea485b`）改造。此前基于 v1.9.3（`94a9dd3c`）开发，1.9.4 仅含 1 处代码改动（设置 schema `2.1 → 2.2`，修复音频卸载功能启动后被重置，见 5.2），已同步。

上游原版把下载功能注释掉了（`NAV_MENUS` 里 `nav_download` 被注释、列表菜单里的 `download` 动作被注释）。本改造**恢复并完整实现了下载模块**，包含音质选择、任务队列、进度展示、歌词同步保存等能力；另移植了音效模块（10 段 EQ / Panner / 音高，见第五节）。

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
新增 8 个模块目录 / 11 个文件         修改 30+ 个既有文件
（含高音质移植：core/music/quality.js + 3 个 quality_detail.js + 下载策略）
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

### 3.12 `src/core/download/tags.ts` — 音频标签嵌入

下载完成后把**标题、歌手、歌词、封面**写进音频文件标签，与桌面版行为对齐。默认关闭，需在下载设置页主动开启（避免无意改动用户文件）。

| 格式 | 实现 | 说明 |
|---|---|---|
| MP3 | `browser-id3-writer` 生成纯 ID3 标签 | 传空 `ArrayBuffer` 给 writer，`addTag()` 只返回标签字节（几 KB）；写 ID3v2.3 的 TIT2 / TPE1 / USLT / APIC；库自身按图片魔数识别 MIME，无需传 `mimeType` |
| FLAC | 手写 Vorbis Comment + PICTURE 块 | 保留 STREAMINFO 及其余 metadata 块，仅重建 `VORBIS_COMMENT`(type 4) 与 `PICTURE`(type 6) |

关键约束：

- **流式 IO，绝不整文件进内存**（见 4.5 OOM 崩溃）——只读头部 metadata（≤1MB），音频数据按 2MB 分块搬到临时文件，`moveFile` 替换原文件。分块从 256KB 提到 2MB 以减少 native bridge 往返、加快嵌入（见 4.7）。
- **任何嵌入失败都不影响音频本体**——下载状态仍为 `completed`，只在任务上标记 `embedLyric` / `embedCover` 为 `failed` 并写 `embedError`，用户可据此判断。
- **重复嵌入不累积旧标签**——FLAC 重建时移除旧的 COMMENT/PICTURE 块；MP3 读取旧 ID3 标签长度后跳过、用新标签整体替换。
- **FLAC 块解析防越界**——损坏文件的块长度超出数据范围时停止解析，避免把音频帧误判成 metadata 块。
- 歌词与封面各自独立容错：歌词接口失败不影响封面写入，反之亦然；两者都没拿到有效数据时不重写文件。
- **封面必须走音乐源接口获取**：列表数据里的 `meta.picUrl` 通常为空（音乐源返回的是 `img` 字段，不会自动填进 `meta`）。初版直接读 `meta.picUrl` 导致「歌曲明明有封面，下载列表却显示无封面、不嵌入」。修复后：先查缓存，没有就调 `getPicUrl()`（内部调音乐源 `getPic`），拿到后嵌入并缓存回 `meta.picUrl`；只有音乐源也返回空才标记 `failed`。

> 踩坑：`browser-id3-writer` 的类型定义是 ambient `declare module` + 具名导出 `ID3Writer`，没有 default；且 `TPE1` 帧要求传**字符串数组**、`APIC` 不接受 `mimeType` 字段。RN 侧导入必须写 `import { ID3Writer } from 'browser-id3-writer'`，否则 Metro 打包的类型检查/运行都会出问题。

---

## 四、关键实现决策

### 4.1 为什么用 `useSyncExternalStore` 而不是事件总线

> **状态：已修复并生效**（自 `v1.9.3-statusfix` 起，`v1.9.4` 包内含）。`src/store/download/hook.ts` 直接使用 `useSyncExternalStore(subscribe, getSnapshot, getSnapshot)`，不再依赖事件总线。此项不是待办。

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

### 4.5 开启嵌入歌词后下载崩溃（OutOfMemoryError）

**症状**：真机开启「嵌入歌词」下载音乐，直接弹全局 "Critical Error Occured" 崩溃页：

```
java.lang.OutOfMemoryError: Failed to allocate a 107811608 byte allocation
  with 25165824 free bytes and 68MB until OOM
  at java.lang.StringFactory.newStringFromBytes(Native Method)
  at com.filesystem.Utils.encodeBase64(Utils.java:39)
  at com.filesystem.FileSystem.readFile(FileSystem.java:42)
```

**根因**：初版 `tags.ts` 用 `readFile(path, 'base64')`（来自 `react-native-file-system`）读**整个音频文件**。一首 ~80MB 的 FLAC 在 native 层 `new byte[stream.available()]` + `encodeBase64` 会一次性分配 ~107MB 字符串，手机仅 68MB 可用堆直接爆。异常发生在 native 线程池，**JS 的 try-catch 根本抓不到**，所以崩到全局页而非标记任务失败。

**解法**：改成流式，全程单块内存 ≤2MB：

1. `RNFS.stat` 拿文件大小，`RNFS.read(path, len, pos, 'base64')` **只读头部**（≤1MB，metadata 全在这里）用于解析；
2. 生成新标签字节（MP3 用空 buffer 让 ID3Writer 产出纯标签；FLAC 重建 metadata 块）；
3. 建临时文件 `<path>.tagtmp*`，先写新标签，再按 **2MB 分块** `read` + `appendFile` 把原文件音频部分搬过去；
4. `RNFS.moveFile(tmp, path)` 替换原文件（Android 侧走 `CopyFileTask` 覆盖写）；中途异常则 `unlink(tmp)`，原文件保持完好。

**验证**：`tags.js` 的 I 组用 6MB FLAC + 5MB MP3 回归——spy 确认每次 `read` 请求 ≤2MB、共 5 次分块、音频字节完全保真。这直接覆盖原 OOM 场景。

### 4.6 歌曲有封面却显示「无封面、未嵌入」

**症状**：歌曲本身有封面，开启嵌入后下载列表状态却显示「该歌曲没有封面」，封面未写入。

**根因**：音乐源（wy/kg/kw 等）返回歌曲时封面在 `img` 字段（如 `img: item.al.picUrl`），经 `utils/index.ts` 的 `toNewMusicInfo` 转成 `meta.picUrl` 需要显式赋值，而列表数据里该字段通常为空。初版 `embedTagsToFile` 直接读 `musicInfo.meta?.picUrl`，没走封面获取链路，于是把「缓存里没有」误判成「歌曲无封面」。

**解法**：复用 `@/core/music/online` 的 `getPicUrl()`——它内部先查 `meta.picUrl` 缓存，没有则调音乐源 `getPic()` 实时获取。拿到 URL 后嵌入并写回 `meta.picUrl`，只有接口确实返回空才标记 `embedCover = 'failed'`。

**验证**：`embed.js` 的 A 组断言封面 API 被调用、URL 缓存回 meta、封面数据传入嵌入；D 组确认源也返回空时才标记 failed。

### 4.7 嵌入太慢：分块从 256KB 提到 2MB

流式拷贝每块都要 `read` + `appendFile` **两次 native bridge 往返**，256KB 时一首 80MB 歌要约 320 次往返，明显拖慢。把 `CHUNK_SIZE` 提到 2MB 后往返减少约 8 倍。内存仍然安全：native 单次分配 `byte[2MB]` + base64 约 2.8MB，峰值约 5MB，远低于之前 OOM 的 107MB / 68MB 阈值。

**验证**：`tags.js` I 组把测试音频加大到 6MB FLAC + 5MB MP3，spy 确认 6MB 只分 5 块（原 256KB 需 17+ 块）、每块 ≤2MB、音频字节完全保真。

### 4.8 嵌入歌词中文/日文/韩文乱码（用其他播放器读也乱码）

**症状**：下载后音频文件里的歌词乱码，且**用其他 app 读同一个文件同样乱码**。这条是关键线索——说明写进文件的字节本身就是错的，与播放器解码、`browser-id3-writer` 的 UTF-16 帧编码都无关。

**走过的弯路**（均已证伪并撤回，保留以免重踩）：
1. 误判为分块（256KB→2MB）损坏字节 → 但逐字节验证分块算法无损；
2. 误判为手写 base64 末组不足 3 字节算错 → 修了 `base64fix` 包，真机仍乱码；
3. 误判为 `RNFS.read`「读不满」导致 `pos` 前进错误 → 修了 `chunkfix` 包，真机仍乱码；
4. 彻底删除手写 base64、全链路回归 native → 发了 `nativebase64` 包，**真机依然乱码**。

**真正根因**：`tags.ts` 的 `utf8Encode` 顶层是二分支结构——

```js
if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str) // 分支①：原生
// 分支②：手写 UTF-8 兜底
```

RN 0.73.11 的 Core 初始化（`setUpGlobals` / `InitializeCore`）不 polyfill `TextEncoder`，app 入口 `shim.js` 只注入 `Buffer`，项目也没装 `text-encoding` 类 polyfill，而 **Hermes 引擎本身不提供 `TextEncoder`**。因此真机上 `typeof TextEncoder === 'undefined'`，**所有非 ASCII 歌词都只能走手写兜底分支**。中文（U+4E00~U+9FFF）落在 3 字节区，进入兜底的 `else` 分支，而这里漏了掩码：

```js
// 错误：c >> 6 的高位污染第 2 字节
bytes.push(0xe0 | (c >> 12), 0x80 | (c >> 6), 0x80 | (c & 0x3f))
// 正确：
bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f))
```

例：`天`(U+5929) 手写 `e5 d1 a8` ❌ / 正确 `e5 91 a8` ✅（`c >> 6` 未掩码时高位溢进第 2 字节）。

**为什么之前所有测试全过**：`tags.js` 等脚本跑在 Node 里，Node 全局内置 `TextEncoder`，永远走分支①，手写兜底分支**从未被执行**。只有 `delete global.TextEncoder` 模拟 Hermes 才能复现。这是"Node 全过、真机必炸"的典型陷阱。

**最终解法**：给 `utf8Encode` 三字节分支补上 `& 0x3f`；同时审计二/四字节编码与 `utf8Decode` 全部分支，掩码均正确。

**验证**：
- `hermesutf8.js`：删除全局 `TextEncoder`/`TextDecoder` 后跑完整 `embedTags`，写进 FLAC 的 `晴天/小黄花/日本語/한국어` 全部正确；
- 纯 JS 逐字节对比 8 组中/日/韩/emoji 字符串与原生 `TextEncoder`，**全部字节级一致**；
- `tags.js` 56 项回归全过。

### 4.9 下载状态显示矩阵

列表页每一行只显示**一行**状态文本（`statusText`），原因一律拼进同一行，不再有第二行：

| 场景 | 第一行 statusText | status |
|---|---|---|
| 未勾嵌入 + 下载成功 | 下载成功 | completed |
| 未勾嵌入 + 下载失败 | 下载失败 (报错) | error |
| 勾选嵌入 + 下载失败 | 下载失败 (报错)，不进嵌入 | error |
| 勾选嵌入 + 下载成功 | 嵌入中 →（嵌入完）下载成功 | completed |
| 勾选嵌入 + 嵌入失败 | 嵌入失败 (原因) | completed |
| 无歌词/无封面/都无 | 嵌入失败 (原因) | completed |

实现要点：
- 嵌入期间**只切换 `statusText`、不改 `status`**（保持 `completed`），所以完成计数统计与「清除已完成」不受影响；
- 文案由 i18n 提供：`download_status_completed`(下载成功)、`download_status_error`(下载失败)、`download_status_embedding`(嵌入中)、`download_embed_failed_tag`(嵌入失败)；
- `embedTagsToFile` 用 `try/finally` 包裹：所有退出路径（不支持格式/无有效数据/成功/失败）都会把状态收敛到「下载成功」或「嵌入失败 (原因)」；
- 列表页移除了原第二行 `embedLabel` 渲染与 `embedText` 样式；嵌入失败时第一行文字用灰色（`c-font-label`）而非绿色成功色。

**验证**：`embedstatus.js` 用可控 gate 让 `embedTags` 暂停，精确断言「嵌入中」状态的可见窗口，7 场景 17 项全过。

---

## 五、1.9.4 / 1.9.3 适配点

### 5.1 1.9.3 适配点

| 项 | 说明 |
|---|---|
| `lrc-file-parser` 2.4.2 → 2.5.0 | **Breaking change**：构造函数 `offset` 改为 `globalOffset`。`offset` 现在是 LRC 内 `[offset:]` 标签的解析值，用户全局偏移要用 `globalOffset`。上游漏改，已修 `plugins/lyric.ts` |
| `react-native-track-player` → `755501d` | `MusicManager.java` 注释掉 `setIsSpeedChangeRequired(true)`，支持 `AUDIO_OFFLOAD_MODE_DISABLED` |
| `migrateSetting.ts` 重构 | 默认导出拆为 `migrateOldSetting` / `migrateSetting` 两个具名导出 |

### 5.2 1.9.4 同步（上游 `c7ea485b`）

上游 1.9.4 相对 1.9.3 **只有 1 处代码改动**（#1225，修复音频卸载功能在启动程序后被置为关闭）：

```diff
  const defaultSetting: LX.AppSetting = {
-   version: '2.1',
+   version: '2.2',
```

**原理**：`migrateSetting.ts` 里早已有 `if (setting.version == '2.1')` 分支把 `player.isEnableAudioOffload` 重置为 `false`，但默认 schema 号停在 `'2.1'`，导致每次启动都重复执行该迁移、把用户手动开启的音频卸载又关掉。把默认号推进到 `'2.2'` 后迁移只跑一次。

**本次同步方式**（最小手工合并，不整文件覆盖，保留音效/下载定制字段）：

| 文件 | 改动 |
|---|---|
| `src/config/defaultSetting.ts` | `version: '2.1' → '2.2'`（唯一代码改动；音效/下载默认值保持不变） |
| `package.json` / `package-lock.json` | `1.9.3 / 80 → 1.9.4 / 81`（3 处 version 字段） |
| `CHANGELOG.md` / `publish/changeLog.md` / `publish/version.json` | 取上游 v1.9.4 版（本地此前未改动，可安全覆盖） |
| `android/` | 无需改动：`versionCode`/`versionName` 由 `build.gradle` 直接读 `package.json`；上游 1.9.4 未改 `android/` |

**验证**：`git diff v1.9.4 -- src/config/defaultSetting.ts` 仅剩音效/下载自定义字段，`version` 已与上游一致；`tsc --noEmit` 无新增错误（剩余 5 个为上游既有问题：`Timer` 类型、`SourceSelector` 泛型、`store/player/action.ts` 的 `listId` 可空）。

---

## 五·五、高音质移植（hires / atmos / master）

参考 [WalnutBai/lx-lxwalnut-music-mobile](https://github.com/WalnutBai/lx-lxwalnut-music-mobile) 的实现，把高音质能力移植到本项目。**不需要替换音源体系**——本项目与它一样是用户插件模式（`core/init/userApi` 适配器把 `quality` 作为 `data.info.type` 传给插件），基础设施现成。

### 5.5.1 音质枚举扩展

```ts
type Quality = '128k'|'192k'|'320k'|'flac'|'flac24bit'|'hires'|'atmos'|'atmos_plus'|'master'|'ape'|'wav'
type BatchQualityFallback = 'higher' | 'lower' | 'highest'
```
原有 `flac24bit`/`ape`/`wav` 保留以兼容旧数据。

### 5.5.2 零依赖核心 `src/core/music/quality.js`

| 导出 | 作用 |
|---|---|
| `QUALITY_RANK` | `master > atmos_plus > atmos > hires > flac24bit > flac > wav > ape > 320k > 192k > 128k` |
| `filterAvailable(types, supported)` | 歌曲实际音质 ∩ 插件声明支持的音质 |
| `pickPlayQuality(wanted, available)` | 播放降级：从目标往低找第一个可用 |
| `pickBatchQuality(wanted, available, strategy)` | 批量策略：higher(更高最接近)/lower(更低最接近)/highest(最高可用) |
| `resolveAlias(type, supported)` | 兼容旧插件：hires→flac24bit、atmos/master→flac |

`core/music/utils.ts` 与 `utils/musicSdk/utils.js` 都复用此模块，避免重复实现且可离线验证。

### 5.5.3 高音质探测 `utils/musicSdk/{wy,tx,kg}/quality_detail.js`

调官方接口探测歌曲真实可用高音质，写入 `meta._qualitys`：
- **wy**：`music.163.com/api/song/music/detail/get?songId=`，`hr→hires`、`jm→master`、`je→atmos`
- **tx**：`CgiGetTrackInfo`，`size_hires / size_new[0..2] → master/atmos/atmos_plus`
- **kg**：`gateway.kugou.com get_res_privilege`，`high→hires`、`viper_clear→master`、`viper_atmos→atmos`
- `core/search/music.ts` 在搜索/单曲结果入库前调 `supplementQuality()` 补全并发 `app_event.musicInfoUpdate`

### 5.5.4 下载弹窗：按可用音质显示

- **单曲**：只显示该歌实际可用音质（`getAvailableQualities`）
- **批量**：取所有歌曲可用音质的**并集**（任意一首有该音质即显示），按 QUALITY_RANK 排序
- 默认选中设置音质；若不可用则回落到列表最高档
- 兜底：可用集为空时显示 128k，保证一定能下载

### 5.5.5 下载设置：批量音质回退策略

新增 `download.batchQualityFallback`（默认 `higher`），设置页三选一：
- **更高一级**：比所选音质更高一级的可用音质，没有则取最高可用
- **更低一级**：比所选音质更低一级的可用音质，没有则取最低可用
- **最高音质**：直接取该歌可用的最高音质

`core/download/index.ts` 的 `createTasks` 接收 `isBatch`/`strategy`，单曲走降级链、批量走策略；`getExt` 把 hires/atmos/master 映射到 `.flac`。

### 5.5.6 关键前提

高音质能否真正下载/播放，取决于**用户音源插件是否在 `qualitys` 里声明支持**。插件不支持时 `resolveAlias` 自动降级（hires→flac24bit 等），不会破坏原有功能。

---

## 六、验证

离线验证脚本在 `verify/`（与 `src/` 同级），用 Babel 钩子把 RN 源码直接跑在 Node 里（无需设备）：

| 脚本 | 覆盖 | 断言数 |
|---|---|---|
| `run.js` | 核心 9 场景：音质降级、文件名过滤、`.lrc` 双写、去重、并发上限、暂停/继续、删除、重启恢复、本地歌曲拦截 | 场景输出 |
| `ui.js` | 下载页渲染 | 6 |
| `flow.js` | 真实 core 下载，按时间采样渲染 | 进度 10%→70%→100% |
| `modal.js` | 音质弹窗：单曲只显示可用音质、批量并集、点击后 addTasks 实收对应音质 | 7 |
| `setting.js` | 下载设置页（含 11 档音质 + 3 个批量回退策略） | 8 |
| `quality.js` | **高音质核心**：QUALITY_RANK、可用过滤、播放降级、三策略、批量并集、别名兼容（零依赖纯函数） | 28 |

> 批量策略端到端验证（`createTasks` 按 higher/lower/highest 为每首歌选音质）已并入 `run.js` 第 10 段。
| `identity.js` | 快照引用身份（进度冻结回归） | 8 |
| `refresh.js` | 强制取新链接 | 9 |
| `retry410.js` | 410 自动重试 | 8 |
| `musicpath.js` | 默认目录与权限回退 | 9 |
| `restart.js` | 删除后重启不复活 | 12 |
| `tags.js` | MP3/FLAC 标签二进制级解析、CJK 多语言（中/日/韩）字节级正确、重复嵌入、音频保真、大文件分块（OOM 回归） | 56 |
| `embed.js` | 下载完成后触发嵌入、封面从音乐源实时获取、失败标记、不支持格式跳过 | 22 |
| `embedstatus.js` | **下载状态显示矩阵**：7 场景覆盖勾选/未勾嵌入 × 下载成败 × 嵌入成败，断言第一行文案、第二行不显示、原因拼进第一行 | 17 |
| `hermesutf8.js` | **模拟 Hermes**（删除全局 `TextEncoder`/`TextDecoder`）跑完整 embedTags，覆盖 Node 测不到的手写 UTF-8 兜底分支；断言 CJK 歌词字节正确 | 4 语言 + 逐字节 |

运行：`cd verify && node run.js`（其余同理）。脚本依赖 `src/node_modules` 里的 Babel，需先 `npm install`。

> `tags.js` 用真实的 `browser-id3-writer` 写标签，再用自写的 ID3v2.3 / FLAC 块解析器逐字节校验，不依赖任何桩。`embed.js` 则复用 `run.js` 的内存文件系统，只把 `./tags` 换成可控桩。
>
> **重要**：`tags.js` / `embed.js` 等跑在 Node 上，`TextEncoder` 是全局内置的，因此只能覆盖分支①。`hermesutf8.js` 专门 `delete global.TextEncoder` 强制走真机的手写兜底分支——这是发现 4.8 节乱码根因的关键脚本，改动 `tags.ts` 编码逻辑后必须跑它。

---

## 七、产物

```
lxwork/out/lx-music-mobile-v1.9.4-hq-universal.apk  ← 最新：1.9.4 + 下载模块 + 音效面板 + 状态刷新 + **高音质移植（hires/atmos/master）+ 批量音质回退策略**
  包名     cn.toside.music.mobile
  版本     1.9.4 (versionCode 81)，与上游 c7ea485b「发布 v1.9.4」一致
  大小     41,917,461 字节
  md5      4108b91dd69dedac2c0c06428cefb095
  sha256   ab100a554ae39e8e2509a3c6746b5580452b08308af6ec52ebf45403a0db0cb4
  签名     CN=LX Music（与历史包一致，可覆盖安装；证书 SHA256 0A:D8:11:69:…:60:76）
  ABI      arm64-v8a / armeabi-v7a / x86 / x86_64
  构建     BUILD SUCCESSFUL in 10m（`--no-daemon --offline`，日志 lxwork/src/build_hq.log）
  验证     quality.js 28/28、modal.js 7/7、setting.js 8/8、ui.js 6/6、run.js 第10段批量策略通过；tsc 无新增错误

历史包：
  lx-music-mobile-v1.9.4-universal.apk               41,750,822  f764de7b1d4b87a56d17a0ed72da599f  ← 1.9.4 首包（无高音质移植）
  lx-music-mobile-v1.9.3-statusfix-universal.apk     33,598,517  2b9297e14f4d43d178891c16cecbac1d  ← 含下载状态显示矩阵改造

历史包：
  lx-music-mobile-v1.9.3-statusfix-universal.apk     33,598,517  2b9297e14f4d43d178891c16cecbac1d  ← 含下载状态显示矩阵改造（下载成功/下载失败(报错)/嵌入中/嵌入失败(原因)，移除第二行）
  lx-music-mobile-v1.9.3-soundeffect-tight-universal.apk  40M  ← 音效面板间距收紧版（EQ10段+Panner+Pitch，设置弹窗内嵌）
  lx-music-mobile-v1.9.3-utf8fix-universal.apk      33,597,960  314268719b8d8eb2b8bc298e466467c3  ← 修手写 UTF-8 三字节分支漏 &0x3f，解决真机 CJK 歌词乱码（statusfix 已包含此修复）
  lx-music-mobile-v1.9.3-nativebase64-universal.apk  33,597,975  f1d3530d94a85673bde0835496badf2d  ← 全链路 native base64，但 utf8Encode 手写兜底漏掩码，真机 CJK 乱码（乱码版）
  lx-music-mobile-v1.9.3-base64fix-universal.apk    33,598,635  a21df8015d5e2a3ee95b76a3e6184677  ← 修手写 base64 末组 bug，Node 桩过但真机仍乱码
  lx-music-mobile-v1.9.3-chunkfix-universal.apk     33,598,560  63574af68dbd13fac42afb54d7c4bad7  ← 修「读不满」pos 前进，真机仍乱码
  lx-music-mobile-v1.9.3-fastchunk-universal.apk    33,597,970  d2b35e7c43cf2abbce2f8ad8a91bb5a7  ← 2MB 分块，CJK 乱码
  lx-music-mobile-v1.9.3-coverfix-universal.apk    33,597,970  8fc70d5de8d8a1a88cf7eb1e42c6ffb2  ← 修封面误判，但分块仍 256KB 偏慢
  lx-music-mobile-v1.9.3-streamfix-universal.apk  33,597,905  4d07ede00a87895aa202c4f0b851994c  ← 修 OOM，但封面只读 meta.picUrl，有封面的歌显示无封面
  lx-music-mobile-v1.9.3-tagembed-universal.apk  33,597,276  fbb2031f8b8c9cf7e152e42800b2071c  ← 标签嵌入但整文件读入内存，开嵌入下载大文件会 OOM 崩溃
  lx-music-mobile-v1.9.3-universal.apk           33,535,761  a8e035147895305393cdad946ee89995  ← 无标签嵌入
  lx-music-mobile-v1.9.2-restart-fix.apk         33,535,390  38284982a8a631aff4d55e3dd4cb0b66
  lx-music-mobile-v1.9.2-music-dir.apk           33,535,342  1b33501892d8d0b25f05006ba5d0a532
  lx-music-mobile-v1.9.2-download-url.apk        33,534,545  8b7451f4591f26963ed47c521ed0124e
```

出包判据（避免再次发出「声称修复但包里没有」的旧包）：

```bash
# bundle 是 Hermes 字节码（HBC），文本 grep 不到源码符号，用 sha256 判据：
unzip -p out/lx-music-mobile-v1.9.4-universal.apk assets/index.android.bundle | sha256sum
# 1.9.4 = 1731e5bb95f40da746e6e294a9edf6c91ab801206ffdd9aaac7bb78728c8bddb（最新）
# statusfix = 536ce848ac72f516ffd226736002f7079a8527803734a270557de53a15096655
# utf8fix = 9b50f64e3d546f8b6d91a899c01f1f4c74748400160055b63b3422f311aa5247
# 乱码版 nativebase64 = 905dac314b413597...

# 验证 1.9.4 的 schema 2.2 是否真进产物（HBC 里短字符串被内联，grep 不可靠）——
# 用 Metro 生成的明文 sourcemap，这是最确定的判据：
grep -o "version: '2.2'" src/android/app/build/intermediates/sourcemaps/react/release/index.android.bundle.packager.map
# 必须命中：version: '2.2',\
# 另可确认定制功能标记（grep -a 强制文本模式）：
B=src/android/app/build/generated/assets/createBundleReleaseJsAndAssets/index.android.bundle
for m in download_quality_flac24bit @download_list player.soundEffect.equalizer.enable pitchShift isEnableAudioOffload useSyncExternalStore; do
  printf '%-36s ' "$m"; grep -ao "$m" $B | wc -l
done
# 均应 ≥1

# HBC 常量池用 UTF-16LE 存中文，确认文案：
python3 -c "d=open('/tmp/bundle','rb').read(); print({s:d.count(s.encode('utf-16le')) for s in ['下载成功','嵌入中','嵌入失败','下载完成']})"
# statusfix 及以后应为 {下载成功:1, 嵌入中:1, 嵌入失败:2, 下载完成:0}
# 源码侧判据：grep -n '0x80 | ((c >> 6) & 0x3f)' src/src/core/download/tags.ts 必须命中
```

> **教训**：CJK 乱码连续 5 版没修好，根因是验证环境不对——Node 有 `TextEncoder` 走了分支①，手写兜底分支从来没被执行。凡是涉及 RN 全局 API（TextEncoder/TextDecoder/atob/btoa 等）的逻辑，必须用 `hermesutf8.js` 那样显式删除全局对象来模拟真机，不能只靠 Node 默认环境。

构建（低内存环境）：

```bash
cd lxwork/src/android
export NODE_ENV=development
setsid ./gradlew :app:assembleRelease --no-daemon --max-workers=1 \
  > ../../build.log 2>&1 < /dev/null &
```

内存参数写在 `android/gradle.properties`（已随源码提供）：`org.gradle.jvmargs=-Xmx1536m`、`kotlin.daemon.jvmargs=-Xmx384m`、`kotlin.compiler.execution.strategy=in-process`、`android.r8.maxWorkers=1`。这套配置在本环境（低内存）实测可稳定完成（约 9~10 分钟）。关键是 Kotlin 走 in-process、R8 单 worker，而不是单纯加堆。
