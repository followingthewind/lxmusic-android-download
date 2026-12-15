package com.guichaguri.trackplayer.service.metadata;

import android.os.Bundle;
import android.support.v4.media.MediaMetadataCompat;
import java.util.Objects;

/** CarWith extension keys, separate from Android's standard full-LRC field. */
public final class CarWithMetadata {
    public static final String WHOLE = "ucar.media.metadata.LYRICS_WHOLE";
    public static final String LINE = "ucar.media.metadata.LYRICS_LINE";
    public static final String STATUS = "ucar.media.metadata.LYRICS_STATUS";

    private CarWithMetadata() { }

    private static String text(String value) {
        return value == null ? "" : value;
    }

    public static boolean isCurrent(Bundle data, String musicId) {
        return !data.containsKey("musicId") || Objects.equals(data.getString("musicId"), musicId);
    }

    public static void put(MediaMetadataCompat.Builder metadata, String whole, String line) {
        String lyrics = text(whole);
        boolean available = !lyrics.trim().isEmpty();
        metadata.putString(WHOLE, lyrics);
        metadata.putString(LINE, available ? text(line) : "");
        metadata.putLong(STATUS, available ? 0L : 1L);
    }

    public static void update(MediaMetadataCompat.Builder metadata, Bundle data) {
        if (data.containsKey("carWithLyric")) {
            String lyrics = text(data.getString("carWithLyric"));
            metadata.putString(WHOLE, lyrics);
            boolean available = !lyrics.trim().isEmpty();
            metadata.putLong(STATUS, available ? 0L : 1L);
            if (!available) metadata.putString(LINE, "");
        }
        if (data.containsKey("carWithLyricLine")) {
            String lyrics = metadata.build().getString(WHOLE);
            metadata.putString(LINE, lyrics != null && !lyrics.trim().isEmpty()
                ? text(data.getString("carWithLyricLine")) : "");
        }
    }
}
