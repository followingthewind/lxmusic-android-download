// Applied by postinstall. Keep native CarWith support in source, not a local node_modules edit.
const fs = require('node:fs')
const path = require('node:path')

module.exports = function applyCarWithPatches(root) {
  const base = 'node_modules/react-native-track-player/android/src/main/java/com/guichaguri/trackplayer/'
  // Optional fourth field upgrades the exact previously shipped fix18 patch.
  const patches = [
    ['service/models/TrackMetadata.java',
      '    public String lyric;',
      '    public String lyric;\n    public String musicId;\n    public String carWithLyric;\n    public String carWithLyricLine;'],
    ['service/models/TrackMetadata.java',
      '      if (bundle.containsKey("lyric")) {',
      '      musicId = bundle.getString("musicId", musicId);\n      carWithLyric = bundle.getString("carWithLyric", carWithLyric);\n      carWithLyricLine = bundle.getString("carWithLyricLine", carWithLyricLine);\n\n      if (bundle.containsKey("lyric")) {'],
    ['service/models/TrackMetadata.java',
      '        if (lyric != null) {',
      '        builder.putString(MediaMetadataCompat.METADATA_KEY_MEDIA_ID, musicId);\n        com.guichaguri.trackplayer.service.metadata.CarWithMetadata.put(builder, carWithLyric, carWithLyricLine);\n\n        if (lyric != null) {'],
    ['service/metadata/MetadataManager.java',
      '    private Uri prevArtwork = null;',
      '    private String prevMusicId = null;\n    private boolean destroyed = false;\n    private Uri prevArtwork = null;',
      '    private String prevMusicId = null;\n    private Uri prevArtwork = null;'],
    ['service/metadata/MetadataManager.java',
      '        Track track = manager.getPlayback().getCurrentTrack();\n        if(track == null) return;\n\n        MediaMetadataCompat.Builder metadata = track.toMediaMetadata();',
      '        if (destroyed || prevMetadata == null) return;\n        final ExoPlayback playback = manager.getPlayback();\n        if (playback == null) return;\n        Track track = playback.getCurrentTrack();\n        if (track == null || !java.util.Objects.equals(track.musicId, prevMusicId)) return;\n        MediaMetadataCompat.Builder metadata = prevMetadata;',
      '        Track track = manager.getPlayback().getCurrentTrack();\n        if(track == null) return;\n\n        if (prevMetadata == null || !java.util.Objects.equals(track.musicId, prevMusicId)) return;\n        MediaMetadataCompat.Builder metadata = prevMetadata;'],
    ['service/metadata/MetadataManager.java',
      '    public void updateTitles(Bundle data) {\n      if (prevMetadata == null) return;',
      '    public boolean updateTitles(Bundle data) {\n      if (destroyed || prevMetadata == null || data == null || !CarWithMetadata.isCurrent(data, prevMusicId)) return false;\n      final ExoPlayback playback = manager.getPlayback();\n      if (playback == null) return false;\n      Track currentTrack = playback.getCurrentTrack();\n      if (currentTrack == null || !java.util.Objects.equals(currentTrack.musicId, prevMusicId) || !CarWithMetadata.isCurrent(data, currentTrack.musicId)) return false;',
      '    public void updateTitles(Bundle data) {\n      Track currentTrack = manager.getPlayback().getCurrentTrack();\n      if (prevMetadata == null || !CarWithMetadata.isCurrent(data, prevMusicId)) return;\n      if (data.containsKey("musicId") && (currentTrack == null || !CarWithMetadata.isCurrent(data, currentTrack.musicId))) return;'],
    ['service/metadata/MetadataManager.java',
      '      session.setMetadata(prevMetadata.build());\n      updatePlaybackState(manager.getPlayback());',
      '      if (data.containsKey("lyric")) currentTrack.lyric = data.getString("lyric");\n      if (data.containsKey("carWithLyric")) currentTrack.carWithLyric = data.getString("carWithLyric");\n      if (data.containsKey("carWithLyricLine")) currentTrack.carWithLyricLine = data.getString("carWithLyricLine");\n      CarWithMetadata.update(prevMetadata, data);\n      session.setMetadata(prevMetadata.build());\n      updatePlaybackState(playback);\n      return true;',
      '      if (currentTrack != null) {\n        if (data.containsKey("lyric")) currentTrack.lyric = data.getString("lyric");\n        if (data.containsKey("carWithLyric")) currentTrack.carWithLyric = data.getString("carWithLyric");\n        if (data.containsKey("carWithLyricLine")) currentTrack.carWithLyricLine = data.getString("carWithLyricLine");\n      }\n      CarWithMetadata.update(prevMetadata, data);\n      session.setMetadata(prevMetadata.build());\n      updatePlaybackState(manager.getPlayback());'],
    ['service/metadata/MetadataManager.java',
      '    public void updateMetadata(ExoPlayback playback, TrackMetadata track, boolean isPlaying) {',
      '    public boolean updateMetadata(ExoPlayback playback, TrackMetadata track, boolean isPlaying) {\n        if (destroyed || playback == null || track == null) return false;\n        if (track instanceof com.guichaguri.trackplayer.service.models.NowPlayingMetadata && track.musicId != null) {\n            Track currentTrack = playback.getCurrentTrack();\n            if (currentTrack == null || !java.util.Objects.equals(track.musicId, currentTrack.musicId)) return false;\n            currentTrack.lyric = track.lyric;\n            currentTrack.carWithLyric = track.carWithLyric;\n            currentTrack.carWithLyricLine = track.carWithLyricLine;\n        }',
      '    public void updateMetadata(ExoPlayback playback, TrackMetadata track, boolean isPlaying) {\n        if (track instanceof com.guichaguri.trackplayer.service.models.NowPlayingMetadata && track.musicId != null) {\n            Track currentTrack = playback.getCurrentTrack();\n            if (currentTrack == null || !java.util.Objects.equals(track.musicId, currentTrack.musicId)) return;\n            currentTrack.lyric = track.lyric;\n            currentTrack.carWithLyric = track.carWithLyric;\n            currentTrack.carWithLyricLine = track.carWithLyricLine;\n        }'],
    ['service/metadata/MetadataManager.java',
      '        prevMetadata = metadata;\n\n        RequestManager',
      '        prevMetadata = metadata;\n        prevMusicId = track.musicId;\n\n        RequestManager'],
    ['service/metadata/MetadataManager.java',
      '                    public void onResourceReady(@NonNull Bitmap resource, Transition<? super Bitmap> transition) {',
      '                    public void onResourceReady(@NonNull Bitmap resource, Transition<? super Bitmap> transition) {\n                        if (destroyed || prevMetadata != metadata || manager.getPlayback() != playback) return;\n                        Track currentTrack = playback.getCurrentTrack();\n                        if (currentTrack == null || !java.util.Objects.equals(currentTrack.musicId, prevMusicId)) return;',
      '                    public void onResourceReady(@NonNull Bitmap resource, Transition<? super Bitmap> transition) {\n                        if (prevMetadata != metadata) return;'],
    ['service/metadata/MetadataManager.java',
      '        updatePlayback(isPlaying);\n        updatePlaybackState(playback);\n        updateNotification();',
      '        updatePlayback(isPlaying);\n        updatePlaybackState(playback);\n        updateNotification();\n        return true;'],
    ['service/metadata/MetadataManager.java',
      '    private void updatePlaybackState(ExoPlayback playback) {',
      '    private void updatePlaybackState(ExoPlayback playback) {\n        if (destroyed || playback == null) return;'],
    ['service/metadata/MetadataManager.java',
      '    public void setActive(boolean active) {',
      '    public void setActive(boolean active) {\n        if (destroyed) return;'],
    ['service/metadata/MetadataManager.java',
      '    public void destroy() {\n        service.stopForeground(true);',
      '    public void destroy() {\n        if (destroyed) return;\n        destroyed = true;\n        prevMetadata = null;\n        prevMusicId = null;\n        if (artworkTarget != null) {\n            Glide.with(service.getApplicationContext()).clear(artworkTarget);\n            artworkTarget = null;\n        }\n        service.stopForeground(true);'],
    ['service/MusicBinder.java',
      '        metadata.updateMetadata(getPlayback(), nowPlaying, isPlaying);\n        metadata.setActive(true);',
      '        if (metadata.updateMetadata(getPlayback(), nowPlaying, isPlaying)) metadata.setActive(true);'],
    ['service/MusicBinder.java',
      '      metadata.updateTitles(data);',
      '      if (!metadata.updateTitles(data)) return;'],
  ]
  // Validate every replacement before writing any file, including an upgrade from fix18.
  const outputs = new Map()
  for (const [relative, before, after, previous] of patches) {
    const file = path.join(root, base, relative)
    const text = outputs.get(file) ?? fs.readFileSync(file, 'utf8')
    if (text.includes(after)) continue
    const match = previous && text.includes(previous) ? previous : before
    if (text.split(match).length !== 2) throw new Error('TrackPlayer changed; review CarWith integration: ' + relative)
    outputs.set(file, text.replace(match, after))
  }
  const typeFile = path.join(root, 'node_modules/react-native-track-player/lib/interfaces.d.ts')
  const typeText = fs.readFileSync(typeFile, 'utf8')
  const oldFields = '    lyric?: string;\n'
  const newFields = oldFields + '    musicId?: string;\n    carWithLyric?: string;\n    carWithLyricLine?: string;\n'
  if (!typeText.includes(newFields)) {
    if (typeText.split(oldFields).length !== 3) throw new Error('TrackPlayer metadata types changed; review CarWith integration')
    outputs.set(typeFile, typeText.split(oldFields).join(newFields))
  }
  const target = path.join(root, base, 'service/metadata/CarWithMetadata.java')
  const helper = fs.readFileSync(path.join(__dirname, 'CarWithMetadata.java'))
  for (const [file, text] of outputs) fs.writeFileSync(file, text)
  if (!fs.existsSync(target) || !helper.equals(fs.readFileSync(target))) fs.writeFileSync(target, helper)
  console.log('CarWith native metadata patches applied.')
}
