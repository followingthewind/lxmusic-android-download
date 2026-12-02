package com.guichaguri.trackplayer.service.player;

import androidx.media3.common.C;
import androidx.media3.common.audio.AudioProcessor;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/**
 * Stereo channel balance + space width processor.
 * - pan: -1 (full left) .. 1 (full right), applied as L/R gain (equal-power)
 * - space: 0 .. 1, widens/narrows stereo image via mid/side blending
 * Inactive (passthrough) when pan==0 and space==0.5.
 */
public final class ChannelBalanceAudioProcessor implements AudioProcessor {

    private AudioFormat inputFormat = AudioFormat.NOT_SET;
    private AudioFormat outputFormat = AudioFormat.NOT_SET;
    private ByteBuffer inputBuffer = EMPTY_BUFFER;
    private ByteBuffer outputBuffer = EMPTY_BUFFER;
    private boolean inputEnded = false;

    private volatile float pan = 0f;      // -1..1
    private volatile float space = 0.5f;  // 0..1 (0.5 = neutral)

    public void setPan(float pan) {
        this.pan = Math.max(-1f, Math.min(1f, pan));
    }

    public void setSpace(float space) {
        this.space = Math.max(0f, Math.min(1f, space));
    }

    @Override
    public AudioFormat configure(AudioFormat inputAudioFormat) throws UnhandledAudioFormatException {
        if (inputAudioFormat.encoding != C.ENCODING_PCM_16BIT
                && inputAudioFormat.encoding != C.ENCODING_PCM_FLOAT) {
            throw new UnhandledAudioFormatException(inputAudioFormat);
        }
        if (inputAudioFormat.channelCount != 2) {
            // Balance only makes sense on stereo; pass through on mono/multichannel.
            return AudioFormat.NOT_SET;
        }
        this.inputFormat = inputAudioFormat;
        this.outputFormat = inputAudioFormat;
        inputBuffer = EMPTY_BUFFER;
        outputBuffer = EMPTY_BUFFER;
        inputEnded = false;
        return outputFormat;
    }

    @Override
    public boolean isActive() {
        return Math.abs(pan) > 0.001f || Math.abs(space - 0.5f) > 0.001f;
    }

    @Override
    public void queueInput(ByteBuffer inputBuffer) {
        int position = inputBuffer.position();
        int limit = inputBuffer.limit();
        int frames = (limit - position) / inputFormat.bytesPerFrame;
        int bytes = frames * inputFormat.bytesPerFrame;
        if (bytes <= 0) { this.inputBuffer = inputBuffer; return; }

        // equal-power pan gains: pan -1 => L=1,R=0 ; pan 0 => L=R=0.707 ; pan 1 => L=0,R=1
        double angle = (pan + 1.0) * Math.PI / 4.0; // 0..PI/2
        float gl = (float) Math.cos(angle);
        float gr = (float) Math.sin(angle);
        // space: 0.5 neutral (mid=side original). <0.5 narrow, >0.5 widen
        float sideScale = space * 2f; // 0..2

        ByteBuffer out = ByteBuffer.allocateDirect(bytes).order(ByteOrder.nativeOrder());
        boolean isFloat = inputFormat.encoding == C.ENCODING_PCM_FLOAT;
        int base = inputBuffer.position();
        for (int i = 0; i < frames; i++) {
            float l, r;
            if (isFloat) {
                l = inputBuffer.getFloat(base + i * 8);
                r = inputBuffer.getFloat(base + i * 8 + 4);
            } else {
                l = inputBuffer.getShort(base + i * 4) / 32768f;
                r = inputBuffer.getShort(base + i * 4 + 2) / 32768f;
            }
            // mid/side width
            float mid = (l + r) * 0.5f;
            float side = (l - r) * 0.5f * sideScale;
            float ol = mid + side;
            float orr = mid - side;
            ol *= gl;
            orr *= gr;
            if (isFloat) {
                out.putFloat(i * 8, ol);
                out.putFloat(i * 8 + 4, orr);
            } else {
                int pl = Math.round(ol * 32767f); int pr = Math.round(orr * 32767f);
                pl = Math.max(-32768, Math.min(32767, pl));
                pr = Math.max(-32768, Math.min(32767, pr));
                out.putShort(i * 4, (short) pl);
                out.putShort(i * 4 + 2, (short) pr);
            }
        }
        out.position(bytes);
        out.flip();
        this.inputBuffer = inputBuffer;
        inputBuffer.position(limit);
        this.outputBuffer = out;
    }

    @Override
    public void queueEndOfStream() { inputEnded = true; }

    @Override
    public ByteBuffer getOutput() {
        ByteBuffer out = outputBuffer;
        outputBuffer = EMPTY_BUFFER;
        return out;
    }

    @Override
    public boolean isEnded() { return inputEnded && outputBuffer == EMPTY_BUFFER; }

    @Override
    public void flush() {
        inputBuffer = EMPTY_BUFFER;
        outputBuffer = EMPTY_BUFFER;
        inputEnded = false;
    }

    @Override
    public void reset() {
        inputFormat = AudioFormat.NOT_SET;
        outputFormat = AudioFormat.NOT_SET;
        inputBuffer = EMPTY_BUFFER;
        outputBuffer = EMPTY_BUFFER;
        inputEnded = false;
        pan = 0f;
        space = 0.5f;
    }
}
