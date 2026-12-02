package com.guichaguri.trackplayer.service.player;

import android.content.Context;

import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.audio.AudioSink;
import androidx.media3.exoplayer.audio.DefaultAudioSink;
import androidx.media3.common.util.UnstableApi;

/**
 * A DefaultRenderersFactory that injects our 10-band EQ AudioProcessor into
 * ExoPlayer's audio sink. The EQ processor is a static singleton so the React
 * Native module (SoundEffectModule) can update band gains at any time.
 */
@UnstableApi
public class SoundEffectRenderersFactory extends DefaultRenderersFactory {

    /** Shared EQ processor; gains updated from JS via SoundEffectModule. */
    public static final BiquadEqAudioProcessor EQ_PROCESSOR = new BiquadEqAudioProcessor();
    /** Shared stereo balance/space processor. */
    public static final ChannelBalanceAudioProcessor PAN_PROCESSOR = new ChannelBalanceAudioProcessor();

    public SoundEffectRenderersFactory(Context context) {
        super(context);
    }

    @Override
    protected AudioSink buildAudioSink(Context context, boolean enableFloatOutput,
                                       boolean enableAudioTrackPlaybackParams) {
        DefaultAudioSink.Builder builder = new DefaultAudioSink.Builder(context)
                .setEnableFloatOutput(enableFloatOutput)
                .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams)
                .setAudioProcessors(new AudioProcessor[]{EQ_PROCESSOR, PAN_PROCESSOR});
        return builder.build();
    }
}
