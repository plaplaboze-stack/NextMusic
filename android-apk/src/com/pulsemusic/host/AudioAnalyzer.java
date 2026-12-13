package com.pulsemusic.host;

import android.content.Context;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;

public class AudioAnalyzer {
    private static final double[] MAJ_PROF = {6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88};
    private static final double[] MIN_PROF = {6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17};
    private static final String[] CAM_MAJ = {"8B", "3B", "10B", "5B", "12B", "7B", "2B", "9B", "4B", "11B", "6B", "1B"};
    private static final String[] CAM_MIN = {"5A", "12A", "7A", "2A", "9A", "4A", "11A", "6A", "1A", "8A", "3A", "10A"};

    public static String cleanQuery(String s) {
        if (s == null) return "";
        s = s.replaceAll("[\\(\\[].*?[\\)\\]]", " ");
        s = s.replaceAll("(?i)\\b(feat\\.?|ft\\.?|official|video|audio|lyrics|hd|4k)\\b", " ");
        return s.replaceAll("\\s+", " ").trim();
    }

    public static boolean isBadSfx(String artist, String title) {
        String s = ((artist == null ? "" : artist) + " " + (title == null ? "" : title)).toLowerCase();
        String[] bad = {"sound ideas", "sound effect", "sound effects", "hollywood edge", "soundbible", "foley", "alarm clock", "church bell", "air raid", "white noise", "ringtone", "karaoke", "nightcore", "8d audio", "asmr"};
        for (String b : bad) if (s.contains(b)) return true;
        return false;
    }

    public static String[] findPreview(String artist, String title) {
        String ca = cleanQuery(artist), ct = cleanQuery(title);
        if (ct.isEmpty()) return null;
        String fw = "";
        if (!ca.isEmpty()) {
            for (String tk : ca.toLowerCase().split("\\s+")) {
                if (tk.length() >= 3 && !tk.equals("the") && !tk.equals("and") && !tk.equals("feat") && !tk.equals("official")) { fw = tk; break; }
            }
            if (fw.isEmpty()) fw = ca.toLowerCase().split("\\s+")[0];
        }
        try {
            for (String q : new String[]{"artist:\"" + ca + "\" track:\"" + ct + "\"", ca + " " + ct}) {
                String body = httpGet("https://api.deezer.com/search?limit=3&q=" + URLEncoder.encode(q, "UTF-8"));
                if (body != null) {
                    JSONArray data = new JSONObject(body).optJSONArray("data");
                    if (data != null) for (int i = 0; i < data.length(); i++) {
                        JSONObject it = data.getJSONObject(i); String prev = it.optString("preview", "");
                        String an = it.optJSONObject("artist") != null ? it.getJSONObject("artist").optString("name", "").toLowerCase() : "";
                        if (!prev.isEmpty() && !isBadSfx(an, it.optString("title", "")) && (fw.isEmpty() || an.contains(fw))) return new String[]{prev, String.valueOf(Math.min(1.0, it.optDouble("rank", 300000) / 900000.0))};
                    }
                }
            }
        } catch (Throwable ignored) {}
        try {
            String body = httpGet("https://itunes.apple.com/search?entity=song&limit=2&term=" + URLEncoder.encode(ca + " " + ct, "UTF-8"));
            if (body != null) {
                JSONArray res = new JSONObject(body).optJSONArray("results");
                if (res != null) for (int i = 0; i < res.length(); i++) {
                    JSONObject it = res.getJSONObject(i); String prev = it.optString("previewUrl", "");
                    if (!prev.isEmpty() && !isBadSfx(it.optString("artistName", ""), it.optString("trackName", "")) && (fw.isEmpty() || it.optString("artistName", "").toLowerCase().contains(fw))) return new String[]{prev, "0.5"};
                }
            }
        } catch (Throwable ignored) {}
        return null;
    }

    public static float[] decodePreviewTo24k(Context ctx, String urlStr) {
        File tmp = new File(ctx.getCacheDir(), "prev_" + System.nanoTime() + ".audio");
        MediaExtractor ex = null; MediaCodec codec = null;
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(urlStr).openConnection();
            c.setConnectTimeout(7000); c.setReadTimeout(9000);
            if (c.getResponseCode() != 200) return null;
            InputStream is = c.getInputStream(); FileOutputStream fos = new FileOutputStream(tmp);
            byte[] buf = new byte[8192]; int r; while ((r = is.read(buf)) != -1) fos.write(buf, 0, r);
            fos.close(); is.close();

            ex = new MediaExtractor(); ex.setDataSource(tmp.getAbsolutePath());
            int trackIdx = -1; MediaFormat fmt = null;
            for (int i = 0; i < ex.getTrackCount(); i++) { MediaFormat f = ex.getTrackFormat(i); String m = f.getString(MediaFormat.KEY_MIME); if (m != null && m.startsWith("audio/")) { trackIdx = i; fmt = f; break; } }
            if (trackIdx == -1) return null;
            ex.selectTrack(trackIdx);
            String mime = fmt.getString(MediaFormat.KEY_MIME);
            int srcSr = fmt.containsKey(MediaFormat.KEY_SAMPLE_RATE) ? fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE) : 44100;
            int ch = fmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT) ? fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT) : 2;
            codec = MediaCodec.createDecoderByType(mime); codec.configure(fmt, null, null, 0); codec.start();

            ByteArrayOutputStream pcmOut = new ByteArrayOutputStream(); MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            boolean inDone = false, outDone = false; int maxBytes = srcSr * ch * 2 * 25;
            while (!outDone && pcmOut.size() < maxBytes) {
                if (!inDone) {
                    int inIdx = codec.dequeueInputBuffer(10000);
                    if (inIdx >= 0) {
                        ByteBuffer ib = codec.getInputBuffer(inIdx); int sz = ex.readSampleData(ib, 0);
                        if (sz < 0) { codec.queueInputBuffer(inIdx, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM); inDone = true; }
                        else { codec.queueInputBuffer(inIdx, 0, sz, ex.getSampleTime(), 0); ex.advance(); }
                    }
                }
                int outIdx = codec.dequeueOutputBuffer(info, 10000);
                if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat of = codec.getOutputFormat();
                    if (of.containsKey(MediaFormat.KEY_SAMPLE_RATE)) srcSr = of.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                    if (of.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) ch = of.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                } else if (outIdx >= 0) {
                    ByteBuffer ob = codec.getOutputBuffer(outIdx);
                    if (info.size > 0 && ob != null) { byte[] chunk = new byte[info.size]; ob.position(info.offset); ob.get(chunk); pcmOut.write(chunk); }
                    codec.releaseOutputBuffer(outIdx, false);
                    if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) outDone = true;
                }
            }
            byte[] raw = pcmOut.toByteArray(); int totalSamples = raw.length / (2 * Math.max(1, ch));
            if (totalSamples < 1000) return null;
            ByteBuffer bb = ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN);
            float[] mono = new float[totalSamples];
            for (int i = 0; i < totalSamples; i++) { float s = 0; for (int c0 = 0; c0 < ch; c0++) s += bb.getShort() / 32768.0f; mono[i] = s / ch; }
            if (srcSr == 24000) return mono;
            int outLen = (int) ((long) totalSamples * 24000L / srcSr); float[] resampled = new float[outLen]; double ratio = (double) srcSr / 24000.0;
            for (int i = 0; i < outLen; i++) resampled[i] = mono[Math.min(totalSamples - 1, (int) (i * ratio))];
            return resampled;
        } catch (Throwable ignored) { return null; }
        finally {
            try { if (codec != null) { codec.stop(); codec.release(); } } catch (Throwable ignored) {}
            try { if (ex != null) ex.release(); } catch (Throwable ignored) {}
            if (tmp.exists()) tmp.delete();
        }
    }

    public static Object[] analyzeDj(float[] y) {
        double sq = 0; for (float v : y) sq += v * v;
        float rms = (float) Math.sqrt(sq / Math.max(1, y.length)) + 1e-9f, loudDb = (float) (20.0 * Math.log10(rms));
        int hop = 512, nFrames = y.length / hop; float bpm = 120f, energy = 0.5f, percussive = 0.45f, dynVar = 0.4f;
        if (nFrames > 40) {
            float[] fRms = new float[nFrames];
            double meanFRms = 0;
            for (int f = 0; f < nFrames; f++) {
                double s = 0; int b = f * hop;
                for (int j = 0; j < hop; j++) { float v = y[b + j]; s += v * v; }
                fRms[f] = (float) Math.sqrt(s / hop + 1e-9);
                meanFRms += fRms[f];
            }
            meanFRms /= nFrames;
            float[] flux = new float[nFrames - 1]; double fm = 0;
            for (int i = 0; i < flux.length; i++) { flux[i] = Math.max(0f, fRms[i + 1] - fRms[i]); fm += flux[i]; }
            fm /= flux.length;
            double varSum = 0;
            for (int f = 0; f < nFrames; f++) { double df = fRms[f] - meanFRms; varSum += df * df; }
            dynVar = (float) Math.max(0.0, Math.min(1.0, (Math.sqrt(varSum / nFrames) / (meanFRms + 1e-6)) * 1.45));
            energy = (float) Math.max(0.05, Math.min(1.0, (rms * 4.2 + fm * 12.0) / 2.0));
            percussive = (float) Math.max(0.05, Math.min(1.0, (fm / (meanFRms + 1e-6)) * 2.6));
            for (int i = 0; i < flux.length; i++) flux[i] -= (float) fm;
            double fps = 24000.0 / hop; int lMin = Math.max(1, (int) (fps * 60.0 / 175.0)), lMax = Math.min(flux.length - 1, (int) (fps * 60.0 / 65.0)), bestLag = lMin; double bestAc = -1e18;
            for (int lag = lMin; lag <= lMax; lag++) { double ac = 0; for (int i = 0; i < flux.length - lag; i++) ac += flux[i] * flux[i + lag]; if (ac > bestAc) { bestAc = ac; bestLag = lag; } }
            if (bestLag > 0) bpm = (float) (60.0 * fps / bestLag);
        }
        int nFft = 4096; double[] chroma = new double[12], re = new double[nFft], im = new double[nFft], win = new double[nFft];
        for (int i = 0; i < nFft; i++) win[i] = 0.5 * (1.0 - Math.cos(2.0 * Math.PI * i / (nFft - 1)));
        int step = Math.max(1, (y.length - nFft) / 16);
        double centNum = 0, centDen = 0, eLow = 0, eVocal = 0, eHigh = 0;
        int nMel = 26;
        int[] melBin = new int[nMel + 2];
        double mLo = 2595.0 * Math.log10(1.0 + 50.0 / 700.0);
        double mHi = 2595.0 * Math.log10(1.0 + 10200.0 / 700.0);
        for (int m = 0; m < nMel + 2; m++) {
            double mel = mLo + (mHi - mLo) * m / (nMel + 1.0);
            double hz = 700.0 * (Math.pow(10.0, mel / 2595.0) - 1.0);
            melBin[m] = Math.max(7, Math.min(1749, (int) Math.round(hz * nFft / 24000.0)));
        }
        double[] logMelSum = new double[nMel];
        int melFrames = 0;
        for (int start = 0; start < Math.max(1, y.length - nFft); start += step) {
            for (int i = 0; i < nFft; i++) { re[i] = y[start + i] * win[i]; im[i] = 0; }
            fft(re, im);
            double[] melE = new double[nMel];
            melFrames++;
            for (int bin = 7; bin < 1750; bin++) {
                double mag = Math.sqrt(re[bin] * re[bin] + im[bin] * im[bin]);
                double freq = bin * 24000.0 / nFft;
                centNum += freq * mag;
                centDen += mag;
                double pwr = mag * mag;
                if (freq < 250.0) eLow += pwr;
                else if (freq <= 3400.0) eVocal += pwr;
                else eHigh += pwr;
                if (bin >= 11 && bin < 310) {
                    int midi = ((int) Math.round(69.0 + 12.0 * Math.log(freq / 440.0) / Math.log(2.0))) % 12;
                    if (midi < 0) midi += 12;
                    chroma[midi] += mag;
                }
                for (int m = 0; m < nMel; m++) {
                    int b0 = melBin[m], b1 = melBin[m + 1], b2 = melBin[m + 2];
                    if (bin >= b0 && bin <= b2) {
                        double w = bin <= b1 ? (double) (bin - b0 + 1) / Math.max(1, b1 - b0 + 1) : (double) (b2 - bin + 1) / Math.max(1, b2 - b1 + 1);
                        melE[m] += pwr * w;
                    }
                }
            }
            for (int m = 0; m < nMel; m++) logMelSum[m] += Math.log(melE[m] + 1e-6);
        }
        float[] mfcc = new float[13];
        if (melFrames > 0) {
            for (int m = 0; m < nMel; m++) logMelSum[m] /= melFrames;
            double mNorm = 0;
            for (int c = 0; c < 13; c++) {
                double s = 0;
                for (int m = 0; m < nMel; m++) s += logMelSum[m] * Math.cos(Math.PI * c * (m + 0.5) / nMel);
                mfcc[c] = (float) s;
                mNorm += s * s;
            }
            float invM = (float) (1.0 / (Math.sqrt(mNorm) + 1e-9));
            for (int c = 0; c < 13; c++) mfcc[c] *= invM;
        }
        float[] chromaNorm = new float[12];
        double cNorm = 0;
        for (int i = 0; i < 12; i++) cNorm += chroma[i] * chroma[i];
        float invC = (float) (1.0 / (Math.sqrt(cNorm) + 1e-9));
        for (int i = 0; i < 12; i++) chromaNorm[i] = (float) (chroma[i] * invC);
        float brightness = (float) Math.max(0.05, Math.min(1.0, ((centNum / (centDen + 1e-9)) - 350.0) / 4200.0));
        float vocalness = (float) Math.max(0.05, Math.min(1.0, (eVocal / (eLow + eVocal + eHigh + 1e-9)) * 1.45));
        String cam = "8A"; double bestC = -999;
        for (int s = 0; s < 12; s++) {
            double mc = corrShift(chroma, MAJ_PROF, s), nc = corrShift(chroma, MIN_PROF, s);
            if (mc > bestC) { bestC = mc; cam = CAM_MAJ[s]; } if (nc > bestC) { bestC = nc; cam = CAM_MIN[s]; }
        }
        return new Object[]{bpm, cam, energy, loudDb, brightness, vocalness, percussive, dynVar, mfcc, chromaNorm};
    }

    private static double corrShift(double[] a, double[] b, int shift) {
        double ma = 0, mb = 0; for (int i = 0; i < 12; i++) { ma += a[i]; mb += b[i]; } ma /= 12.0; mb /= 12.0;
        double num = 0, da = 0, db = 0; for (int i = 0; i < 12; i++) { double x = a[i] - ma, y = b[(i - shift + 12) % 12] - mb; num += x * y; da += x * x; db += y * y; }
        return num / (Math.sqrt(da * db) + 1e-9);
    }

    private static void fft(double[] re, double[] im) {
        int n = re.length;
        for (int i = 1, j = 0; i < n; i++) { int bit = n >> 1; for (; (j & bit) != 0; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { double t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
        for (int len = 2; len <= n; len <<= 1) {
            double ang = -2.0 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
            for (int i = 0; i < n; i += len) {
                double wR = 1, wI = 0;
                for (int j = 0; j < len / 2; j++) {
                    double uR = re[i+j], uI = im[i+j], vR = re[i+j+len/2]*wR - im[i+j+len/2]*wI, vI = re[i+j+len/2]*wI + im[i+j+len/2]*wR;
                    re[i+j] = uR+vR; im[i+j] = uI+vI; re[i+j+len/2] = uR-vR; im[i+j+len/2] = uI-vI;
                    double nxt = wR*wr - wI*wi; wI = wR*wi + wI*wr; wR = nxt;
                }
            }
        }
    }

    private static String httpGet(String urlStr) {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(urlStr).openConnection();
            c.setConnectTimeout(6000); c.setReadTimeout(7000);
            if (c.getResponseCode() != 200) return null;
            InputStream is = c.getInputStream(); ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192]; int r; while ((r = is.read(buf)) != -1) bos.write(buf, 0, r); is.close();
            return bos.toString("UTF-8");
        } catch (Throwable ignored) { return null; }
    }
}
