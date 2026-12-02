# 桌面端音效移植到移动端 — 实施计划

## 最终方案（用户确认）
采用 lx-music-mobile **PR #1175**（Little100）整套实现 + 额外接入音高。

### PR #1175 提供
- 独立 gradle module `android/sound-effects`（namespace `cn.toside.music.effects`）
  - `PartitionedConvolver.java`：分区 FFT 卷积（128/1024/8192 三层，JTransforms 3.1）
  - `WaveImpulse.java`：IR wav 解码 + 带限重采样
  - `SoundEffectAudioProcessor.java`：EQ + 卷积 + 湿干混合 + 联动限幅
  - `BiquadEqualizer.java` / `EffectSettings.java` / `SoundEffects.java` / `SoundEffectRenderersFactory.java`
  - assets/lx_sound_effects/ 13 个 IR wav（6.6M）
- app 侧 `cn.toside.music.mobile.soundEffect.SoundEffectModule/Package`（`configure` 方法）
- JS：`src/plugins/player/soundEffect/{index,config}.ts`、`src/config/soundEffectPresets.json`、`src/components/SoundEffectButton.tsx`
- 设置键：`player.soundEffect.equalizer.enable` / `biquadFilter.hz*`(10) / `convolution.{fileName,mainGain,sendGain}` / `presets`
- 自动处理 audio offload（音效激活时禁用，全关时恢复偏好）
- `dependencies-patch.js` 4 处 patch + package.json `postinstall`

### 我额外加的（音高）
- `SoundEffects.setPitch(float)`（public static，主线程 post，保留 speed 改 pitch）
- `SoundEffectModule.setPitch(double semitones)` → 因子 2^(n/12)
- 设置键 `player.soundEffect.pitchShift`（默认 0，类型+默认值已加）
- `plugins/player/soundEffect/index.ts` 的 `applySoundEffect` 里下发 pitch
- `SoundEffectButton.tsx` 新增音高 section（±12 半音滑块 + 重置）
- i18n：`sound_effect_pitch` / `_pitch_reset` / `_pitch_hint`

### UI 位置（用户后续又改了一次）
1. 初版：独立按钮 + 独立嵌套 Popup，放 PlayDetail/SettingPopup 里——**有"点击瞬间下移又移回"的抖动**（根因：点按钮时 setMounted(true) 把嵌套 Popup 插进 ScrollView 内容流，高度突变，下一帧 overlay 显示后又回弹）。
2. **最终版（用户要求）**：去掉独立按钮和嵌套 Popup，把面板**直接嵌入播放器设置 ScrollView 末尾**。
   - `src/components/SoundEffectButton.tsx` → 重命名为 `SoundEffectPanel.tsx`，删除按钮/useRef/Popup/内层 ScrollView，只导出纯面板（带标题）。
   - `PlayDetail/components/SettingPopup/index.tsx`：import 改 SoundEffectPanel，JSX 放到 `<SettingLrcAlign />` 之后（末位）。
   - 效果：无二次挂载、无布局抖动，音效面板随设置弹窗一次性渲染。
   - 备份：`backup-presoundeffect/SoundEffectButton.tsx.bak`。

## 抖动 bug 定位与修复（第三轮）
用户反馈：点原有播放器设置按钮不抖，**只有音效面板内的按钮抖**（瞬间下移又移回）。
- 第一次误判：以为是独立按钮 + 嵌套 Popup，改成嵌入——无效（用户复测仍抖）。
- 第二次误判：以为打开设置弹窗的两阶段 show() 是根因，改了 Modal/Popup 加 defaultVisible——用户指出原有按钮不抖，说明与弹窗无关，**已全部回滚**（Modal.tsx/Popup.tsx 恢复 HEAD，SettingPopup 只保留 SoundEffectPanel 一行）。
- **真正根因**：`SoundEffectPanel` 顶部的状态提示区是条件挂载：
  `{status != 'ready' && <View>…</View>}`
  点音效按钮 → updateSetting → configUpdated → applySoundEffect → status 变 loading → View 插入，把下面内容整体下推 → configure 完成回 ready → View 移除 → 弹回。原有设置按钮不触发音效 status，所以不抖。
- **修复**：状态区改为**恒定高度占位**：
  - 状态文字始终渲染，`statusText: { height: 18, lineHeight: 18 }`，非 loading/error 时内容为空串；
  - 重试按钮放进恒定存在的 `retrySlot`，用 `opacity` + `disabled` 控制可见/可点，不再条件挂载。
  - 效果：status 任何变化都不改变布局高度。

## 交付
- **最新版**：`out/lx-music-mobile-v1.9.3-soundeffect-nojump-universal.apk`
  - 41,750,853 字节，md5 `95dc929362f75084891665fc853835dd`
  - bundle 2,519,120 字节（上版 2,518,980，+140 = status 占位修复），含 retrySlot/statusText 标记
  - v1.9.3/80，CN=LX Music，4 ABI；构建 build_nojump.log SUCCESS
- 历史版本（均已被替代）：embedded（d062f9ed…）、pr（ca9322b5…）、soundeffect（ab3e2e41…）
- 构建内存：-Xmx1024m/Metaspace320m（1536m、1280m 都 OOM）

## 构建内存经验（3.7Gi 机器）
- -Xmx1536m 和 -Xmx1280m 都在 mergeDex/打包阶段被 OOM kill
- **-Xmx1024m + MaxMetaspaceSize=320m + max-workers=1 + kotlin in-process 可稳定出包**
- bundle 每次全量重打（RN plugin 硬编码 --reset-cache），约 4-5 分钟

## 待办
- 真机验证：EQ 听感、13 个混响、湿干比、音高变调、offload 开关切换
- 可选：修上游 en-us `{Total}` 占位符、5 个上游 tsc 错误
