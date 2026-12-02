package com.guichaguri.trackplayer.service.player;

import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.common.C;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Arrays;

/**
 * 10-band peaking EQ AudioProcessor for ExoPlayer, ported from lx-music-desktop's
 * Web Audio BiquadFilter chain (createBiquadFilter, type=peaking, Q=1.4,
 * frequencies 31..16000Hz, gain -15..+15 dB).
 *
 * Coefficient formula: RBJ Audio EQ Cookbook "peaking EQ", which is exactly
 * what the Web Audio spec mandates for BiquadFilterNode peaking:
 *   w0 = 2*pi*f0/fs
 *   alpha = sin(w0)/(2*Q)
 *   A = 10^(dBgain/40)
 *   b0 = 1 + alpha*A ; b1 = -2*cos(w0) ; b2 = 1 - alpha*A
 *   a0 = 1 + alpha/A ; a1 = -2*cos(w0) ; a2 = 1 - alpha/A
 *   normalize by a0.
 *
 * Supports PCM 16-bit and PCM float input. Processes channels independently
 * with per-channel state (biquad direct form I transposed).
 */
public final class BiquadEqAudioProcessor implements AudioProcessor {

    public static final int[] FREQS = {31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000};
    private static final double Q = 1.4;
    public static final int BANDS = FREQS.length;

    /** Per-band gains in dB, indices match FREQS. */
    private final double[] gainsDb = new double[BANDS];
    private final Object gainsLock = new Object();

    private AudioFormat inputFormat = AudioFormat.NOT_SET;
    private AudioFormat outputFormat = AudioFormat.NOT_SET;
    private ByteBuffer inputBuffer = EMPTY_BUFFER;
    private ByteBuffer outputBuffer = EMPTY_BUFFER;
    private boolean inputEnded = false;

    // Biquad coefficients (normalized, a0=1): [band][b0,b1,b2,a1,a2]
    private final double[][] coeffs = new double[BANDS][5];
    private boolean coeffsDirty = true;

    // Per-channel, per-band state x1,x2,y1,y2: [channel][band][4]
    private double[][][] state = new double[0][BANDS][4];
    private int pendingOutputBytes = 0;

    /** Set all 10 band gains (dB, -15..+15). Thread-safe. */
    public void setGains(double[] newGains) {
        synchronized (gainsLock) {
            for (int i = 0; i < BANDS; i++) {
                double g = (newGains != null && i < newGains.length) ? newGains[i] : 0.0;
                if (g < -15) g = -15;
                if (g > 15) g = 15;
                gainsDb[i] = g;
            }
            coeffsDirty = true;
        }
    }

    /** True when at least one band has a non-zero gain. */
    public boolean hasAnyGain() {
        synchronized (gainsLock) {
            for (double g : gainsDb) if (g != 0.0) return true;
            return false;
        }
    }

    private void recomputeCoeffs(double sampleRate) {
        synchronized (gainsLock) {
            for (int i = 0; i < BANDS; i++) {
                double f0 = FREQS[i];
                // Guard against Nyquist / degenerate sample rates.
                if (f0 >= sampleRate / 2.0) f0 = sampleRate / 2.0 - 1.0;
                double w0 = 2.0 * Math.PI * f0 / sampleRate;
                double alpha = Math.sin(w0) / (2.0 * Q);
                double A = Math.pow(10.0, gainsDb[i] / 40.0);
                double b0 = (1.0 + alpha * A);
                double b1 = (-2.0 * Math.cos(w0));
                double b2 = (1.0 - alpha * A);
                double a0 = (1.0 + alpha / A);
                double a1 = (-2.0 * Math.cos(w0));
                double a2 = (1.0 - alpha / A);
                coeffs[i][0] = b0 / a0;
                coeffs[i][1] = b1 / a0;
                coeffs[i][2] = b2 / a0;
                coeffs[i][3] = a1 / a0;
                coeffs[i][4] = a2 / a0;
            }
            coeffsDirty = false;
        }
    }

    @Override
    public AudioFormat configure(AudioFormat inputAudioFormat) throws UnhandledAudioFormatException {
        if (inputAudioFormat.encoding != C.ENCODING_PCM_16BIT
                && inputAudioFormat.encoding != C.ENCODING_PCM_FLOAT) {
            throw new UnhandledAudioFormatException(inputAudioFormat);
        }
        this.inputFormat = inputAudioFormat;
        this.outputFormat = inputAudioFormat; // same encoding/channels/sample rate
        coeffsDirty = true;
        state = new double[inputAudioFormat.channelCount][BANDS][4];
        inputBuffer = EMPTY_BUFFER;
        outputBuffer = EMPTY_BUFFER;
        pendingOutputBytes = 0;
        inputEnded = false;
        return outputFormat;
    }

    @Override
    public boolean isActive() {
        return hasAnyGain();
    }

    @Override
    public void queueInput(ByteBuffer inputBuffer) {
        int position = inputBuffer.position();
        int limit = inputBuffer.limit();
        int frames = (limit - position) / inputFormat.bytesPerFrame;
        int bytes = frames * inputFormat.bytesPerFrame;
        if (bytes <= 0) {
            this.inputBuffer = inputBuffer;
            return;
        }

        if (coeffsDirty) recomputeCoeffs(inputFormat.sampleRate);

        ByteBuffer out = ByteBuffer.allocateDirect(bytes).order(ByteOrder.nativeOrder());
        int channels = inputFormat.channelCount;
        boolean isFloat = inputFormat.encoding == C.ENCODING_PCM_FLOAT;

        if (isFloat) {
            processFloat(inputBuffer, out, frames, channels);
        } else {
            process16Bit(inputBuffer, out, frames, channels);
        }
        out.flip();
        this.inputBuffer = inputBuffer;
        inputBuffer.position(limit);
        this.outputBuffer = out;
        this.pendingOutputBytes = bytes;
    }

    private void processFloat(ByteBuffer in, ByteBuffer out, int frames, int channels) {
        for (int frame = 0; frame < frames; frame++) {
            for (int ch = 0; ch < channels; ch++) {
                float v = in.getFloat(in.position() + (frame * channels + ch) * 4);
                double y = processSample(v, ch);
                out.putFloat(out.position() + (frame * channels + ch) * 4, (float) y);
            }
        }
        out.position(frames * channels * 4);
    }

    private void process16Bit(ByteBuffer in, ByteBuffer out, int frames, int channels) {
        for (int frame = 0; frame < frames; frame++) {
            for (int ch = 0; ch < channels; ch++) {
                short s = in.getShort(in.position() + (frame * channels + ch) * 2);
                double y = processSample(s / 32768.0, ch);
                int pcm = (int) Math.round(y * 32767.0);
                if (pcm > 32767) pcm = 32767;
                if (pcm < -32768) pcm = -32768;
                out.putShort(out.position() + (frame * channels + ch) * 2, (short) pcm);
            }
        }
        out.position(frames * channels * 2);
    }

    /** Cascade all 10 peaking biquads (transposed direct form II) for one sample. */
    private double processSample(double x, int ch) {
        for (int b = 0; b < BANDS; b++) {
            double[] st = state[ch][b];
            double[] c = coeffs[b];
            double y = c[0] * x + st[0];
            st[0] = c[1] * x - c[3] * y + st[1];
            st[1] = c[2] * x - c[4] * y;
            x = y;
        }
        return x;
    }

    @Override
    public void queueEndOfStream() {
        inputEnded = true;
    }

    @Override
    public ByteBuffer getOutput() {
        // ExoPlayer consumes the returned buffer; hand it off and clear ours.
        // (Same convention as media3 BaseAudioProcessor.getOutput().)
        ByteBuffer out = outputBuffer;
        outputBuffer = EMPTY_BUFFER;
        pendingOutputBytes = 0;
        return out;
    }

    @Override
    public boolean isEnded() {
        return inputEnded && outputBuffer == EMPTY_BUFFER;
    }

    @Override
    public void flush() {
        inputBuffer = EMPTY_BUFFER;
        outputBuffer = EMPTY_BUFFER;
        pendingOutputBytes = 0;
        inputEnded = false;
        resetState();
    }

    @Override
    public void reset() {
        inputFormat = AudioFormat.NOT_SET;
        outputFormat = AudioFormat.NOT_SET;
        inputBuffer = EMPTY_BUFFER;
        outputBuffer = EMPTY_BUFFER;
        pendingOutputBytes = 0;
        inputEnded = false;
        Arrays.fill(gainsDb, 0.0);
        coeffsDirty = true;
        state = new double[0][BANDS][4];
    }

    private void resetState() {
        for (double[][] cb : state) for (double[] band : cb) Arrays.fill(band, 0.0);
    }
}
