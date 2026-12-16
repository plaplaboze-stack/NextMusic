package com.pulsemusic.host;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.*;
import java.util.*;

public class VectorEngine {
    public boolean ready = false;
    public int n = 0, dMert = 1024, dMel = 128, dRhy = 128, dTim = 128, dMulan = 0;
    public List<JSONObject> metaList = new ArrayList<>();
    public Map<String, Integer> idToIdx = new HashMap<>();
    public float[][] mert, mel, rhy, tim, mulan;
    public float[] bpm, energy, loudness, popularity;
    public String[] camelot, genres, lang;
    public float[] brightness, vocalness, percussive, dynVar;
    public float[][] dspVec;
    public boolean[] isSeed;
    public List<float[]> clusters = new ArrayList<>();
    // Multi-space centroidy klastrow (timbre/rhythm/melody) - ulepszaja cold start bez sesji.
    public List<float[]> clustersTim = new ArrayList<>();
    public List<float[]> clustersRhy = new ArrayList<>();
    public List<float[]> clustersMel = new ArrayList<>();
    private final Context ctx;
    private final File indexFile, metaFile;

    public VectorEngine(Context ctx) {
        this.ctx = ctx.getApplicationContext();
        this.indexFile = new File(ctx.getFilesDir(), "music_index.bin");
        this.metaFile = new File(ctx.getFilesDir(), "music_meta.json");
        load();
    }

    private void copyAssetIfMissing(String name, File dest) {
        if (dest.exists() && dest.length() > 0) return;
        try {
            InputStream is = ctx.getAssets().open(name);
            FileOutputStream fos = new FileOutputStream(dest);
            byte[] buf = new byte[16384]; int r;
            while ((r = is.read(buf)) != -1) fos.write(buf, 0, r);
            fos.close(); is.close();
        } catch (Throwable ignored) {}
    }

    public static float halfToFloat(short hbits) {
        int h = hbits & 0xFFFF, mant = h & 0x03FF, exp = h & 0x7C00;
        if (exp == 0x7C00) exp = 0x3FC00;
        else if (exp != 0) exp += 0x1C000;
        else if (mant != 0) { exp = 0x1C400; do { mant <<= 1; exp -= 0x400; } while ((mant & 0x400) == 0); mant &= 0x3FF; }
        return Float.intBitsToFloat((h & 0x8000) << 16 | (exp | mant) << 13);
    }

    public static short floatToHalf(float fval) {
        int fbits = Float.floatToIntBits(fval), sign = fbits >>> 16 & 0x8000, val = (fbits & 0x7fffffff) + 0x1000;
        if (val >= 0x47800000) return (short) (sign | 0x7bff);
        if (val >= 0x38800000) return (short) (sign | val - 0x38000000 >>> 13);
        if (val < 0x33000000) return (short) sign;
        val = (fbits & 0x7fffffff) >>> 23;
        return (short) (sign | ((fbits & 0x7fffff | 0x800000) + (0x800000 >>> val - 102) >>> 126 - val));
    }

    private float[] readNormHalfVec(DataInputStream dis, int dim) throws IOException {
        float[] v = new float[dim]; double sum = 0;
        for (int j = 0; j < dim; j++) {
            float val = halfToFloat(dis.readShort());
            if (Float.isNaN(val) || Float.isInfinite(val)) val = 0f;
            v[j] = val; sum += val * val;
        }
        float norm = (float) Math.sqrt(sum) + 1e-9f;
        for (int j = 0; j < dim; j++) v[j] /= norm;
        return v;
    }

    public synchronized boolean load() {
        copyAssetIfMissing("music_index.bin", indexFile);
        copyAssetIfMissing("music_meta.json", metaFile);
        if (!indexFile.exists() || !metaFile.exists()) { ready = false; return false; }
        try {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            FileInputStream mfs = new FileInputStream(metaFile);
            byte[] mb = new byte[16384]; int mr;
            while ((mr = mfs.read(mb)) != -1) bos.write(mb, 0, mr);
            mfs.close();
            JSONArray mArr = new JSONArray(bos.toString("UTF-8"));
            DataInputStream dis = new DataInputStream(new BufferedInputStream(new FileInputStream(indexFile)));
            byte[] magic = new byte[4]; dis.readFully(magic);
            if (!"PMIX".equals(new String(magic, "US-ASCII"))) { dis.close(); return false; }
            int fileN = dis.readInt();
            dMert = dis.readInt(); dMel = dis.readInt(); dRhy = dis.readInt(); dTim = dis.readInt(); dMulan = dis.readInt();
            n = Math.min(fileN, mArr.length());
            metaList = new ArrayList<>(n); idToIdx = new HashMap<>(n);
            mert = new float[n][]; mel = dMel > 0 ? new float[n][] : null; rhy = dRhy > 0 ? new float[n][] : null;
            tim = dTim > 0 ? new float[n][] : null; mulan = dMulan > 0 ? new float[n][] : null;
            bpm = new float[n]; energy = new float[n]; loudness = new float[n]; popularity = new float[n];
            camelot = new String[n]; genres = new String[n]; lang = new String[n]; brightness = new float[n]; vocalness = new float[n]; percussive = new float[n]; dynVar = new float[n]; dspVec = new float[n][]; isSeed = new boolean[n];
            long loadNowTs = System.currentTimeMillis() / 1000L;
            boolean needStampPersist = false;
            byte[] camBuf = new byte[4];
            for (int i = 0; i < n; i++) {
                JSONObject mo = mArr.getJSONObject(i);
                if (mo.optLong("added_ts", 0L) <= 0L) {
                    mo.put("added_ts", loadNowTs);
                    needStampPersist = true;
                }
                metaList.add(mo); idToIdx.put(mo.optString("id"), i);
                genres[i] = mo.optString("genre", "");
                brightness[i] = (float) mo.optDouble("brightness", -1.0);
                vocalness[i] = (float) mo.optDouble("vocalness", -1.0);
                percussive[i] = (float) mo.optDouble("percussive", -1.0);
                dynVar[i] = (float) mo.optDouble("dyn_var", -1.0);
                dspVec[i] = parseDspVec(mo.optJSONArray("dsp_vec"));
                String lg = mo.optString("lang", "");
                lang[i] = lg.isEmpty() ? detectLang(mo.optString("title", "") + " " + mo.optString("artist", "") + " " + genres[i]) : lg; mert[i] = readNormHalfVec(dis, dMert);
                if (mel != null) mel[i] = readNormHalfVec(dis, dMel);
                if (rhy != null) rhy[i] = readNormHalfVec(dis, dRhy);
                if (tim != null) tim[i] = readNormHalfVec(dis, dTim);
                if (mulan != null) mulan[i] = readNormHalfVec(dis, dMulan);
                bpm[i] = dis.readFloat(); energy[i] = dis.readFloat(); loudness[i] = dis.readFloat(); popularity[i] = dis.readFloat();
                dis.readFully(camBuf); camelot[i] = new String(camBuf, "US-ASCII").trim(); isSeed[i] = dis.readByte() != 0;
            }
            dis.close();
            ready = n > 0;
            removeSfxEntries();
            if (needStampPersist && ready) persist();
            buildTasteClusters();
            ready = n > 0;
            LogBus.add("SYS", "Zaladowano indeks w APK: " + n + " utw., " + clusters.size() + " klastrow");
            return ready;
        } catch (Throwable e) {
            LogBus.add("ERR", "Blad indeksu: " + e.getMessage()); ready = false; return false;
        }
    }

    private synchronized int compactByKeepIndices(List<Integer> keep) {
        int removed = n - keep.size();
        if (removed <= 0) return 0;
        int k = keep.size();
        List<JSONObject> nm = new ArrayList<>(k);
        Map<String, Integer> nid = new HashMap<>(k);
        float[][] nMert = new float[k][];
        float[][] nMel = mel != null ? new float[k][] : null;
        float[][] nRhy = rhy != null ? new float[k][] : null;
        float[][] nTim = tim != null ? new float[k][] : null;
        float[][] nMul = mulan != null ? new float[k][] : null;
        float[] nBpm = new float[k], nEng = new float[k], nLoud = new float[k], nPop = new float[k];
        String[] nCam = new String[k], nGen = new String[k], nLng = new String[k];
        float[] nBr = new float[k], nVo = new float[k], nPe = new float[k], nDy = new float[k];
        float[][] nDsp = new float[k][];
        boolean[] nSeed = new boolean[k];
        for (int j = 0; j < k; j++) {
            int ix = keep.get(j);
            JSONObject mo = metaList.get(ix);
            nm.add(mo); nid.put(mo.optString("id"), j);
            nMert[j] = mert[ix];
            if (nMel != null) nMel[j] = mel[ix];
            if (nRhy != null) nRhy[j] = rhy[ix];
            if (nTim != null) nTim[j] = tim[ix];
            if (nMul != null) nMul[j] = mulan[ix];
            nBpm[j] = bpm[ix]; nEng[j] = energy[ix]; nLoud[j] = loudness[ix]; nPop[j] = popularity[ix];
            nCam[j] = camelot[ix]; nGen[j] = genres[ix]; nLng[j] = lang[ix];
            nBr[j] = brightness[ix]; nVo[j] = vocalness[ix]; nPe[j] = percussive[ix];
            nDy[j] = dynVar != null ? dynVar[ix] : -1f;
            nDsp[j] = dspVec != null ? dspVec[ix] : null;
            nSeed[j] = isSeed[ix];
        }
        metaList = nm; idToIdx = nid; mert = nMert; mel = nMel; rhy = nRhy; tim = nTim; mulan = nMul;
        bpm = nBpm; energy = nEng; loudness = nLoud; popularity = nPop; camelot = nCam; genres = nGen; lang = nLng;
        brightness = nBr; vocalness = nVo; percussive = nPe; dynVar = nDy; dspVec = nDsp; isSeed = nSeed;
        n = k; ready = n > 0;
        return removed;
    }

    private synchronized void removeSfxEntries() {
        if (n <= 0 || metaList == null) return;
        List<Integer> keep = new ArrayList<>(n);
        for (int i = 0; i < n; i++) {
            JSONObject m = metaList.get(i);
            if (!AudioAnalyzer.isBadSfx(m.optString("artist"), m.optString("title"))) keep.add(i);
        }
        int removed = compactByKeepIndices(keep);
        if (removed > 0) {
            persist();
            LogBus.add("SYS", "Usunieto " + removed + " efektow SFX z indeksu");
        }
    }

    public synchronized int pruneUnplayedOlderThan(AppDatabase db, long maxAgeSeconds) {
        if (db == null) return 0;
        Set<String> dbStale = db.findAndDeleteStaleUnplayed(maxAgeSeconds);
        if (!ready || n <= 0 || metaList == null) return dbStale.size();

        long now = System.currentTimeMillis() / 1000L;
        long cutoff = now - maxAgeSeconds;
        Map<String, long[]> cacheMap = db.getTracksCacheMap();
        List<Integer> keep = new ArrayList<>(n);
        List<String> removedIds = new ArrayList<>();

        for (int i = 0; i < n; i++) {
            JSONObject m = metaList.get(i);
            String vid = m.optString("id");
            long addedTs = m.optLong("added_ts", now);
            long[] cr = cacheMap.get(vid);
            long pCnt = cr != null ? cr[0] : 0;
            long lastTs = cr != null ? cr[2] : 0;
            long tasteX100 = cr != null ? cr[4] : 0;

            boolean staleInVec = !isSeed[i] && pCnt == 0 && lastTs == 0 && tasteX100 <= 0 && addedTs > 0 && addedTs <= cutoff;
            if (dbStale.contains(vid) || staleInVec) {
                removedIds.add(vid);
            } else {
                keep.add(i);
            }
        }

        int removedVec = compactByKeepIndices(keep);
        if (removedVec > 0) {
            db.deleteTracksByIds(removedIds);
            buildTasteClusters();
            persist();
        }
        int totalRemoved = Math.max(removedVec, dbStale.size());
        if (totalRemoved > 0) {
            LogBus.add("SYS", "Auto-czyszczenie (90 dni bez odtworzen): usunieto " + totalRemoved + " utw.");
        }
        return totalRemoved;
    }

    public synchronized void buildTasteClusters() {
        clusters.clear(); clustersTim.clear(); clustersRhy.clear(); clustersMel.clear();
        if (n == 0) return;
        List<Integer> seeds = new ArrayList<>();
        for (int i = 0; i < n; i++) if (isSeed[i]) seeds.add(i);
        if (seeds.size() < 3) { seeds.clear(); for (int i = 0; i < n; i++) seeds.add(i); }
        int k = Math.min(5, Math.max(1, seeds.size() / 4));
        int[] labels = new int[seeds.size()];
        if (k <= 1) {
            float[] c = new float[dMert];
            for (int ix : seeds) for (int j = 0; j < dMert; j++) c[j] += mert[ix][j];
            normVec(c); clusters.add(c);
            buildSubCentroid(0, seeds, labels, 0, tim, dTim, clustersTim);
            buildSubCentroid(0, seeds, labels, 0, rhy, dRhy, clustersRhy);
            buildSubCentroid(0, seeds, labels, 0, mel, dMel, clustersMel);
            return;
        }
        Random rng = new Random(42); float[][] cents = new float[k][dMert]; Set<Integer> used = new HashSet<>();
        for (int j = 0; j < k; j++) { int p; do { p = seeds.get(rng.nextInt(seeds.size())); } while (!used.add(p)); System.arraycopy(mert[p], 0, cents[j], 0, dMert); }
        for (int it = 0; it < 8; it++) {
            float[][] sums = new float[k][dMert]; int[] cnts = new int[k];
            for (int si = 0; si < seeds.size(); si++) {
                int ix = seeds.get(si);
                int best = 0; float bs = -999f;
                for (int j = 0; j < k; j++) { float s = dot(mert[ix], cents[j]); if (s > bs) { bs = s; best = j; } }
                labels[si] = best;
                cnts[best]++; for (int d = 0; d < dMert; d++) sums[best][d] += mert[ix][d];
            }
            for (int j = 0; j < k; j++) if (cnts[j] > 0) { normVec(sums[j]); cents[j] = sums[j]; }
        }
        for (int j = 0; j < k; j++) clusters.add(cents[j]);
        for (int j = 0; j < k; j++) {
            buildSubCentroid(j, seeds, labels, j, tim, dTim, clustersTim);
            buildSubCentroid(j, seeds, labels, j, rhy, dRhy, clustersRhy);
            buildSubCentroid(j, seeds, labels, j, mel, dMel, clustersMel);
        }
    }

    private void buildSubCentroid(int outIdx, List<Integer> seeds, int[] labels, int clusterId,
                                  float[][] mat, int dim, List<float[]> out) {
        while (out.size() <= outIdx) out.add(null);
        if (mat == null) return;
        float[] acc = new float[dim]; int cnt = 0;
        for (int si = 0; si < seeds.size(); si++) {
            if (labels[si] != clusterId) continue;
            float[] v = mat[seeds.get(si)];
            if (v == null) continue;
            for (int d = 0; d < dim; d++) acc[d] += v[d];
            cnt++;
        }
        if (cnt > 0) { normVec(acc); out.set(outIdx, acc); }
    }

    private static float[] parseDspVec(JSONArray arr) {
        if (arr == null || arr.length() < 12) return null;
        int len = Math.min(25, arr.length());
        float[] v = new float[25];
        double s = 0;
        for (int i = 0; i < len; i++) {
            v[i] = (float) arr.optDouble(i, 0.0);
            s += v[i] * v[i];
        }
        float inv = (float) (1.0 / (Math.sqrt(s) + 1e-9));
        for (int i = 0; i < 25; i++) v[i] *= inv;
        return v;
    }

    public synchronized float[][] synthesizeAcousticVectors(JSONObject tr, float b, String cam, float e, float loud, float bright, float vocal, float perc, float[] mfcc, float[] chroma) {
        float[] vMert = new float[dMert];
        float[] vMel = new float[dMel];
        float[] vRhy = new float[dRhy];
        float[] vTim = new float[dTim];

        String pId = tr.optString("_parent_id", "");
        Integer pix = !pId.isEmpty() ? idToIdx.get(pId) : null;

        if (n > 0 && mert != null) {
            float[] bestD = {999f, 999f, 999f, 999f, 999f};
            int[] bestI = {-1, -1, -1, -1, -1};
            for (int i = 0; i < n; i++) {
                float db = (bpm[i] - b) / 35f;
                float de = (energy[i] - e) / 0.25f;
                float dl = (loudness[i] - loud) / 6f;
                float dbr = (brightness[i] >= 0 ? (brightness[i] - bright) : 0f) / 0.30f;
                float dv = (vocalness[i] >= 0 ? (vocalness[i] - vocal) : 0f) / 0.30f;
                float dp = (percussive[i] >= 0 ? (percussive[i] - perc) : 0f) / 0.30f;
                float dist = db * db + de * de + dl * dl + dbr * dbr + dv * dv + dp * dp;
                if (pix != null && i == pix) dist *= 0.55f;
                for (int k = 0; k < 5; k++) {
                    if (dist < bestD[k]) {
                        for (int m = 4; m > k; m--) { bestD[m] = bestD[m - 1]; bestI[m] = bestI[m - 1]; }
                        bestD[k] = dist; bestI[k] = i; break;
                    }
                }
            }
            float wSum = 0f;
            for (int k = 0; k < 5; k++) {
                int ix = bestI[k];
                if (ix < 0) continue;
                float w = (float) Math.exp(-bestD[k] * 0.45);
                wSum += w;
                for (int d = 0; d < dMert; d++) vMert[d] += w * mert[ix][d];
                if (mel != null && mel[ix] != null) for (int d = 0; d < dMel; d++) vMel[d] += w * mel[ix][d];
                if (rhy != null && rhy[ix] != null) for (int d = 0; d < dRhy; d++) vRhy[d] += w * rhy[ix][d];
                if (tim != null && tim[ix] != null) for (int d = 0; d < dTim; d++) vTim[d] += w * tim[ix][d];
            }
            if (wSum == 0f && !clusters.isEmpty()) System.arraycopy(clusters.get(0), 0, vMert, 0, dMert);
        }

        float[] feat = new float[29];
        if (mfcc != null) System.arraycopy(mfcc, 0, feat, 0, Math.min(13, mfcc.length));
        if (chroma != null) System.arraycopy(chroma, 0, feat, 13, Math.min(12, chroma.length));
        feat[25] = (b - 115f) / 40f;
        feat[26] = e - 0.5f;
        feat[27] = bright - 0.5f;
        feat[28] = perc - 0.5f;

        Random prng = new Random(1337L);
        float alpha = (n > 0) ? 0.16f : 1.0f;
        for (int f = 0; f < 29; f++) {
            float fv = feat[f] * alpha;
            for (int t = 0; t < 16; t++) {
                int dm = prng.nextInt(dMert);
                float sign = prng.nextBoolean() ? 1f : -1f;
                vMert[dm] += fv * sign * 0.25f;
            }
            for (int t = 0; t < 6; t++) {
                int ds = prng.nextInt(dTim);
                float sign = prng.nextBoolean() ? 1f : -1f;
                if (f < 13 || f == 27) vTim[ds] += fv * sign * 0.35f;
                if (f >= 13 && f < 25) vMel[ds] += fv * sign * 0.35f;
                if (f >= 25) vRhy[ds] += fv * sign * 0.35f;
            }
        }
        normVec(vMert); normVec(vMel); normVec(vRhy); normVec(vTim);
        return new float[][]{vMert, vMel, vRhy, vTim};
    }

    public synchronized int[] appendTrack(JSONObject tr, float[] vMert, float[] vMel, float[] vRhy, float[] vTim, float b, String cam, float e, float loud, float pop) {
        String vid = tr.optString("id");
        if (idToIdx.containsKey(vid)) return new int[]{1, 0};
        normVec(vMert); int cNum = 1, cPct = 0;
        if (!clusters.isEmpty()) {
            float bs = -999f;
            for (int j = 0; j < clusters.size(); j++) { float s = dot(vMert, clusters.get(j)); if (s > bs) { bs = s; cNum = j + 1; } }
            cPct = Math.round(Math.max(0f, Math.min(1f, bs)) * 100f);
        }
        if (tr.optLong("added_ts", 0L) <= 0L) { try { tr.put("added_ts", System.currentTimeMillis() / 1000L); } catch (Throwable ignored) {} }
        int newN = n + 1; idToIdx.put(vid, n); metaList.add(tr);
        mert = mert == null ? new float[newN][] : Arrays.copyOf(mert, newN); mert[n] = vMert;
        mel = mel == null ? new float[newN][] : Arrays.copyOf(mel, newN); mel[n] = vMel != null ? normRet(vMel) : new float[dMel];
        rhy = rhy == null ? new float[newN][] : Arrays.copyOf(rhy, newN); rhy[n] = vRhy != null ? normRet(vRhy) : new float[dRhy];
        tim = tim == null ? new float[newN][] : Arrays.copyOf(tim, newN); tim[n] = vTim != null ? normRet(vTim) : new float[dTim];
        if (mulan != null) { mulan = Arrays.copyOf(mulan, newN); mulan[n] = new float[dMulan]; }
        bpm = bpm == null ? new float[newN] : Arrays.copyOf(bpm, newN); bpm[n] = b;
        energy = energy == null ? new float[newN] : Arrays.copyOf(energy, newN); energy[n] = e;
        loudness = loudness == null ? new float[newN] : Arrays.copyOf(loudness, newN); loudness[n] = loud;
        popularity = popularity == null ? new float[newN] : Arrays.copyOf(popularity, newN); popularity[n] = pop;
        camelot = camelot == null ? new String[newN] : Arrays.copyOf(camelot, newN); camelot[n] = cam;
        genres = genres == null ? new String[newN] : Arrays.copyOf(genres, newN); genres[n] = tr.optString("genre", "");
        brightness = brightness == null ? new float[newN] : Arrays.copyOf(brightness, newN); brightness[n] = (float) tr.optDouble("brightness", -1.0);
        vocalness = vocalness == null ? new float[newN] : Arrays.copyOf(vocalness, newN); vocalness[n] = (float) tr.optDouble("vocalness", -1.0);
        percussive = percussive == null ? new float[newN] : Arrays.copyOf(percussive, newN); percussive[n] = (float) tr.optDouble("percussive", -1.0);
        dynVar = dynVar == null ? new float[newN] : Arrays.copyOf(dynVar, newN); dynVar[n] = (float) tr.optDouble("dyn_var", -1.0);
        dspVec = dspVec == null ? new float[newN][] : Arrays.copyOf(dspVec, newN); dspVec[n] = parseDspVec(tr.optJSONArray("dsp_vec"));
        lang = lang == null ? new String[newN] : Arrays.copyOf(lang, newN); lang[n] = detectLang(tr.optString("title", "") + " " + tr.optString("artist", "") + " " + genres[n]);
        isSeed = isSeed == null ? new boolean[newN] : Arrays.copyOf(isSeed, newN); isSeed[n] = false;
        n = newN; ready = true;
        if (clusters.isEmpty() || n % 20 == 1) buildTasteClusters();
        return new int[]{cNum, cPct};
    }

    public synchronized void persist() {
        if (!ready) return;
        try {
            File tmp = new File(ctx.getFilesDir(), "music_index.bin.tmp");
            DataOutputStream dos = new DataOutputStream(new BufferedOutputStream(new FileOutputStream(tmp)));
            dos.writeBytes("PMIX"); dos.writeInt(n); dos.writeInt(dMert); dos.writeInt(dMel); dos.writeInt(dRhy); dos.writeInt(dTim); dos.writeInt(dMulan);
            for (int i = 0; i < n; i++) {
                for (float v : mert[i]) dos.writeShort(floatToHalf(v));
                if (mel != null) for (float v : mel[i]) dos.writeShort(floatToHalf(v));
                if (rhy != null) for (float v : rhy[i]) dos.writeShort(floatToHalf(v));
                if (tim != null) for (float v : tim[i]) dos.writeShort(floatToHalf(v));
                if (mulan != null) for (float v : mulan[i]) dos.writeShort(floatToHalf(v));
                dos.writeFloat(bpm[i]); dos.writeFloat(energy[i]); dos.writeFloat(loudness[i]); dos.writeFloat(popularity[i]);
                dos.writeBytes((camelot[i] + "    ").substring(0, 4)); dos.writeByte(isSeed[i] ? 1 : 0);
            }
            dos.close(); tmp.renameTo(indexFile);
            FileOutputStream fos = new FileOutputStream(metaFile); fos.write(new JSONArray(metaList).toString().getBytes("UTF-8")); fos.close();
        } catch (Throwable e) { LogBus.add("ERR", "Blad zapisu: " + e.getMessage()); }
    }

    public String getThumb(String vid) {
        Integer ix = idToIdx.get(vid);
        if (ix != null) { String u = metaList.get(ix).optString("thumb", ""); if (!u.isEmpty()) return u; }
        return "https://i.ytimg.com/vi/" + vid + "/maxresdefault.jpg";
    }
    public static int hourBucketIdx(int h) { return (h >= 5 && h <= 10) ? 0 : ((h >= 11 && h <= 16) ? 1 : ((h >= 17 && h <= 21) ? 2 : 3)); }
    public static String hourBucketName(int h) { return new String[]{"rano", "dzien", "wieczor", "noc"}[hourBucketIdx(h)]; }

    public static float camelotScore(String c1, String c2) {
        if (c1 == null || c2 == null || c1.length() < 2 || c2.length() < 2) return 0.5f;
        try {
            int n1 = Integer.parseInt(c1.substring(0, c1.length() - 1)), n2 = Integer.parseInt(c2.substring(0, c2.length() - 1));
            char l1 = Character.toUpperCase(c1.charAt(c1.length() - 1)), l2 = Character.toUpperCase(c2.charAt(c2.length() - 1));
            if (n1 == n2 && l1 == l2) return 1.0f; if (n1 == n2) return 0.90f;
            int diff = Math.min((n1 - n2 + 12) % 12, (n2 - n1 + 12) % 12);
            return (l1 == l2 && diff == 1) ? 0.85f : ((l1 == l2 && diff == 2) ? 0.50f : 0.0f);
        } catch (Throwable ignored) { return 0.5f; }
    }
    public static float bpmScore(float b1, float b2) {
        if (b1 <= 0 || b2 <= 0) return 0.5f;
        float d = Math.min(Math.abs(b2 - b1) / b1, Math.min(Math.abs(b2 * 2f - b1) / b1, Math.abs(b2 * 0.5f - b1) / b1));
        return (float) Math.exp(-(d * d) / (2.0 * 0.08 * 0.08));
    }
    public static float bpmScoreDyn(float b1, float b2, float sigma) {
        if (b1 <= 0 || b2 <= 0) return 0.5f;
        float d = Math.min(Math.abs(b2 - b1) / b1, Math.min(Math.abs(b2 * 2f - b1) / b1, Math.abs(b2 * 0.5f - b1) / b1));
        return (float) Math.exp(-(d * d) / (2.0 * sigma * sigma));
    }
    private static float[] midrankNorm(float[] arr, int count, float rawWeight) {
        float[] out = new float[count];
        if (count <= 0) return out;
        if (count == 1) { out[0] = Math.max(0.04f, Math.min(0.96f, arr[0])); return out; }
        Integer[] idx = new Integer[count];
        for (int i = 0; i < count; i++) idx[i] = i;
        Arrays.sort(idx, (a, b) -> Float.compare(arr[a], arr[b]));
        int i = 0;
        while (i < count) {
            int j = i;
            while (j + 1 < count && Math.abs(arr[idx[j + 1]] - arr[idx[i]]) < 1e-6f) j++;
            float avgRank = (i + j) * 0.5f / (count - 1);
            for (int k = i; k <= j; k++) {
                int ix = idx[k];
                float raw = Math.max(0f, Math.min(1f, arr[ix]));
                out[ix] = Math.max(0.02f, Math.min(0.98f, (1f - rawWeight) * avgRank + rawWeight * raw));
            }
            i = j + 1;
        }
        return out;
    }
    public static int targetVolume(float loudDb) {
        return (int) Math.max(35, Math.min(100, Math.round(80.0 * Math.pow(10.0, (-14.0 - loudDb) / 40.0))));
    }
    private static float dot(float[] a, float[] b) { float s = 0f; for (int i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }
    private static void normVec(float[] v) { double s = 0; for (float x : v) s += x * x; float nm = (float) Math.sqrt(s) + 1e-9f; for (int i = 0; i < v.length; i++) v[i] /= nm; }
    private static float[] normRet(float[] v) { float[] c = v.clone(); normVec(c); return c; }

    public static String detectLang(String txt) {
        if (txt == null || txt.isEmpty()) return "en";
        boolean hasPlChar = false, hasCyr = false, hasCjk = false, hasLat = false;
        for (int i = 0; i < txt.length(); i++) {
            char ch = txt.charAt(i);
            if ("ąćęłńóśźżĄĆĘŁŃÓŚŹŻ".indexOf(ch) >= 0) hasPlChar = true;
            else if (ch >= 0x0400 && ch <= 0x04FF) hasCyr = true;
            else if ((ch >= 0x3040 && ch <= 0x30FF) || (ch >= 0x4E00 && ch <= 0x9FFF) || (ch >= 0xAC00 && ch <= 0xD7AF)) hasCjk = true;
            else if ("ñáéíóúü¿¡çàèêôãõÑÁÉÍÓÚÜÇ".indexOf(ch) >= 0) hasLat = true;
        }
        if (hasCjk) return "cjk";
        if (hasCyr) return "ru";
        if (hasPlChar) return "pl";
        String low = txt.toLowerCase();
        if (low.contains("polish") || low.matches(".*\\b(nie|jest|tylko|mnie|ciebie|kiedy|zawsze|serce|miłość|nocą|dzień)\\b.*")) return "pl";
        if (hasLat || low.contains("latin") || low.contains("reggaeton")) return "latin";
        return "en";
    }

    private static class BeamState {
        List<Integer> path = new ArrayList<>();
        List<String> pathArtists = new ArrayList<>();
        int prevIdx = -1;
        boolean prevWasNovel = false;
        float score = 0f;
    }

    private static float meanPairwiseCoherence(float[][] mat, List<Integer> idxs) {
        if (mat == null || idxs.size() < 2) return 0f;
        int lim = Math.min(4, idxs.size());
        float sum = 0f;
        int cnt = 0;
        for (int i = 0; i < lim; i++) {
            for (int j = i + 1; j < lim; j++) {
                sum += dot(mat[idxs.get(i)], mat[idxs.get(j)]);
                cnt++;
            }
        }
        return cnt > 0 ? (sum / cnt) : 0f;
    }

    public volatile JSONObject lastRecSnapshot = new JSONObject();
    private static double round3(float v) { return Math.round(v * 1000.0) / 1000.0; }

    public synchronized JSONObject recommendPro(JSONObject payload, AppDatabase db) {
        JSONObject res = new JSONObject(); JSONArray outTracks = new JSONArray();
        if (!ready || n == 0) { try { res.put("tracks", outTracks); res.put("engine", "empty"); res.put("pool_size", 0); res.put("max_fit", 0.0); } catch (Throwable ignored) {} return res; }

        Set<String> excludedIds = new HashSet<>();
        JSONArray rArr = payload.optJSONArray("recent_ids");
        if (rArr != null) for (int i = 0; i < rArr.length(); i++) { String v = rArr.optString(i); if (!v.isEmpty()) excludedIds.add(v); }
        JSONArray pArr = payload.optJSONArray("played_ids");
        if (pArr != null) for (int i = 0; i < pArr.length(); i++) { String v = pArr.optString(i); if (!v.isEmpty()) excludedIds.add(v); }
        JSONArray qArr = payload.optJSONArray("queued_ids");
        if (qArr != null) for (int i = 0; i < qArr.length(); i++) { String v = qArr.optString(i); if (!v.isEmpty()) excludedIds.add(v); }

        String currId = payload.optString("current_id", "");
        String currArtist = payload.optString("current_artist", "").toLowerCase().trim();
        String transFromId = payload.optString("transition_from_id", currId);
        String rejectedId = payload.optString("rejected_id", "");
        String skipTrigger = payload.optString("skip_trigger", "");
        if (!currId.isEmpty()) excludedIds.add(currId);
        if (!rejectedId.isEmpty()) excludedIds.add(rejectedId);

        List<String> recentArtists = new ArrayList<>();
        JSONArray raArr = payload.optJSONArray("recent_artists");
        if (raArr != null) {
            for (int i = 0; i < raArr.length(); i++) {
                String a = raArr.optString(i, "").toLowerCase().trim();
                if (!a.isEmpty()) recentArtists.add(a);
            }
        } else if (!currArtist.isEmpty()) {
            recentArtists.add(currArtist);
        }

        int discovery = payload.optInt("discovery", 45);
        int energySlider = payload.optInt("energy", 65);
        int bpmMatch = payload.optInt("bpm_match", 80);
        int limit = Math.max(1, Math.min(30, payload.optInt("limit", 6)));
        String promptText = payload.optString("prompt", "").trim().toLowerCase();
        String mood = payload.optString("mood", "").trim().toLowerCase();
        boolean isEn = "en".equalsIgnoreCase(payload.optString("lang", "pl"));
        float jitter = (float) payload.optDouble("jitter", 0.0);
        Random rngJitter = jitter > 0f ? new Random() : null;

        int curHour = Calendar.getInstance().get(Calendar.HOUR_OF_DAY);
        String bName = hourBucketName(curHour);
        long now = System.currentTimeMillis() / 1000L;

        Map<String, long[]> cacheMap = db.getTracksCacheMap();
        Map<String, Integer> userRatings = db.getUserRatingsMap();
        List<AppDatabase.PlaySignal> playSignals = db.getPlayAggregatedSignals(80);
        List<String[]> timeEvents = db.getCircularTimeEvents(curHour);
        Map<String, Map<String, Float>> markov = db.getMarkovTransitions();
        Set<String> relatedArtists = db.getRelatedArtists(recentArtists);
        Map<String, Float> coplayArtists = db.getCoplayArtists(recentArtists);
        Map<String, String> crowdTagsMap = db.getTrackCrowdTagsMap();
        List<String> crowdSeeds = new ArrayList<>();
        if (!currId.isEmpty() && !currId.equals(rejectedId)) crowdSeeds.add(currId);
        if (pArr != null) for (int i = pArr.length() - 1; i >= 0 && crowdSeeds.size() < 4; i--) { String sId = pArr.optString(i); if (!sId.isEmpty() && !crowdSeeds.contains(sId)) crowdSeeds.add(sId); }
        Map<String, Float> crowdScores = db.getCrowdScoresForSeeds(crowdSeeds);
        int recentPlaysCnt = db.getRecentPlaysCount();

        float bpmMult = 1.0f, engDelta = 0.0f;
        float wMert = 0.45f, wTim = 0.20f, wRhy = 0.15f, wMel = 0.10f, wMulan = 0.10f;
        boolean explicitSubWeights = false;
        float moodBpmTarget = -1f, moodEngTarget = -1f;
        String moodRegex = "";
        if ("relaks".equals(mood)) { moodEngTarget = 0.24f; moodBpmTarget = 88f; wMel = 0.16f; wTim = 0.24f; wRhy = 0.06f; explicitSubWeights = true; moodRegex = "chill|ambient|lofi|sleep|acoustic|soft|calm|piano|slow|dream"; }
        else if ("energia".equals(mood)) { moodEngTarget = 0.86f; moodBpmTarget = 128f; wRhy = 0.24f; wTim = 0.22f; explicitSubWeights = true; moodRegex = "dance|club|pop|hyper|party|bass|power|electro|upbeat|hit"; }
        else if ("focus".equals(mood)) { moodEngTarget = 0.42f; moodBpmTarget = 104f; wMel = 0.10f; wRhy = 0.18f; wTim = 0.26f; explicitSubWeights = true; moodRegex = "lofi|focus|study|ambient|instrumental|synth|chillhop|piano|beats|deep"; }
        else if ("synthwave".equals(mood)) { moodEngTarget = 0.68f; moodBpmTarget = 116f; wTim = 0.26f; wRhy = 0.20f; explicitSubWeights = true; moodRegex = "synth|retro|wave|80s|cyber|neon|night|electro|dark|disco"; }
        else if ("workout".equals(mood)) { moodEngTarget = 0.93f; moodBpmTarget = 136f; wRhy = 0.28f; wTim = 0.20f; explicitSubWeights = true; moodRegex = "workout|gym|trap|phonk|bass|hard|rock|metal|rap|edm|rave"; }

        float[] metaBonus = new float[n], qPrompt = null;
        if (!promptText.isEmpty()) {
            if (promptText.contains("szyb") || promptText.contains("fast") || promptText.contains("workout") || promptText.contains("club") || promptText.contains("imprez") || promptText.contains("party")) bpmMult = 1.14f;
            else if (promptText.contains("woln") || promptText.contains("spokoj") || promptText.contains("chill") || promptText.contains("sen") || promptText.contains("slow") || promptText.contains("calm") || promptText.contains("sleep")) bpmMult = 0.86f;
            if (promptText.contains("mocn") || promptText.contains("energi") || promptText.contains("bas") || promptText.contains("hard") || promptText.contains("energy") || promptText.contains("bass") || promptText.contains("loud") || promptText.contains("imprez") || promptText.contains("party")) engDelta += 0.24f;
            if (promptText.contains("spokoj") || promptText.contains("cich") || promptText.contains("chill") || promptText.contains("relaks") || promptText.contains("ambient") || promptText.contains("soft") || promptText.contains("calm") || promptText.contains("sleep")) engDelta -= 0.26f;

            boolean wantInst = promptText.contains("bez wokal") || promptText.contains("instrumental") || promptText.contains("no vocal");
            boolean wantVocal = !wantInst && (promptText.contains("wokal") || promptText.contains("spiew"));
            boolean wantDark = promptText.contains("ciemn") || promptText.contains("mrocz") || promptText.contains("dark") || promptText.contains("noc");
            boolean wantBright = promptText.contains("jasn") || promptText.contains("slon") || promptText.contains("bright");
            boolean wantPunch = promptText.contains("bit") || promptText.contains("bas") || promptText.contains("kick") || promptText.contains("club");

            if (wantInst) { wMel = 0.08f; wRhy = 0.21f; wTim = 0.26f; explicitSubWeights = true; }
            else if (wantVocal) { wMel = 0.24f; wTim = 0.14f; explicitSubWeights = true; }

            for (int i = 0; i < n; i++) {
                if (wantInst) {
                    if (vocalness[i] >= 0f) metaBonus[i] += (0.55f - vocalness[i]) * 0.28f;
                    String hay = (metaList.get(i).optString("title") + " " + genres[i]).toLowerCase();
                    if (hay.contains("instrumental") || hay.contains("piano") || hay.contains("ambient") || hay.contains("lofi") || hay.contains("beats") || hay.contains("ost")) metaBonus[i] += 0.14f;
                } else if (wantVocal && vocalness[i] >= 0f) {
                    metaBonus[i] += (vocalness[i] - 0.45f) * 0.24f;
                }
                if (wantDark && brightness[i] >= 0f) metaBonus[i] += (0.48f - brightness[i]) * 0.20f;
                if (wantBright && brightness[i] >= 0f) metaBonus[i] += (brightness[i] - 0.45f) * 0.20f;
                if (wantPunch && percussive[i] >= 0f) metaBonus[i] += (percussive[i] - 0.42f) * 0.22f;
            }

            String[] toks = promptText.split("\\s+"); List<Integer> matched = new ArrayList<>();
            for (int i = 0; i < n; i++) {
                JSONObject m = metaList.get(i);
                String hay = (m.optString("title") + " " + m.optString("artist") + " " + genres[i] + " " + crowdTagsMap.getOrDefault(m.optString("id"), "") + " " + m.optString("year")).toLowerCase();
                int hits = 0; for (String tk : toks) if (tk.length() >= 3 && hay.contains(tk)) hits++;
                if (hits > 0) { metaBonus[i] += Math.min(0.45f, 0.25f * hits); matched.add(i); }
            }
            if (!matched.isEmpty()) { qPrompt = new float[dMert]; for (int ix : matched) for (int d = 0; d < dMert; d++) qPrompt[d] += mert[ix][d]; normVec(qPrompt); }
        }
        if (!moodRegex.isEmpty()) {
            String[] mToks = moodRegex.split("\\|");
            List<Integer> mMatched = new ArrayList<>();
            for (int i = 0; i < n; i++) {
                JSONObject m = metaList.get(i);
                String hay = (m.optString("title") + " " + m.optString("artist") + " " + genres[i] + " " + crowdTagsMap.getOrDefault(m.optString("id"), "")).toLowerCase();
                int hits = 0; for (String tk : mToks) if (hay.contains(tk)) hits++;
                if (hits > 0) { metaBonus[i] += Math.min(0.42f, 0.22f * hits); mMatched.add(i); }
            }
            if (!mMatched.isEmpty() && qPrompt == null) {
                qPrompt = new float[dMert];
                for (int ix : mMatched) for (int d = 0; d < dMert; d++) qPrompt[d] += mert[ix][d];
                normVec(qPrompt);
            }
        }

        float[] qSession = new float[dMert], qLong = new float[dMert], qDsp = new float[25];
        boolean hasDspQuery = false;
        float[] qMel = mel != null ? new float[dMel] : null, qRhy = rhy != null ? new float[dRhy] : null, qTim = tim != null ? new float[dTim] : null, qMu = mulan != null ? new float[dMulan] : null;
        List<Integer> sessionPosIdxs = new ArrayList<>();
        List<Float> sessionPosWeights = new ArrayList<>();
        List<Integer> negIdxs = new ArrayList<>();
        List<Float> negWeights = new ArrayList<>();
        Set<String> sessionSkipExclude = new HashSet<>();
        float sessionEngSum = 0f; int sessionEngCnt = 0;

        Integer currIdx = idToIdx.get(currId);
        boolean currIsRejected = !currId.isEmpty() && currId.equals(rejectedId)
                && ("skip_mood".equals(skipTrigger) || "skip_dislike".equals(skipTrigger) || "skip_early".equals(skipTrigger));

        if (currIdx != null && !currIsRejected) {
            float cw0 = 1.10f;
            for (int d = 0; d < dMert; d++) qSession[d] += cw0 * mert[currIdx][d];
            if (qMel != null) for (int d = 0; d < dMel; d++) qMel[d] += cw0 * mel[currIdx][d];
            if (qRhy != null) for (int d = 0; d < dRhy; d++) qRhy[d] += cw0 * rhy[currIdx][d];
            if (qTim != null) for (int d = 0; d < dTim; d++) qTim[d] += cw0 * tim[currIdx][d];
            if (qMu != null) for (int d = 0; d < dMulan; d++) qMu[d] += cw0 * mulan[currIdx][d];
            if (dspVec != null && dspVec[currIdx] != null) {
                for (int d = 0; d < 25; d++) qDsp[d] += cw0 * dspVec[currIdx][d];
                hasDspQuery = true;
            }
            sessionPosIdxs.add(currIdx); sessionPosWeights.add(cw0);
            sessionEngSum += energy[currIdx]; sessionEngCnt++;
        }

        if (!rejectedId.isEmpty()) {
            Integer rjIdx = idToIdx.get(rejectedId);
            if (rjIdx != null) {
                float rw = "skip_mood".equals(skipTrigger) ? 1.15f : ("skip_dislike".equals(skipTrigger) ? 1.25f : 0.90f);
                negIdxs.add(rjIdx); negWeights.add(rw);
            }
            sessionSkipExclude.add(rejectedId);
        }

        int posSessCnt = 0;
        for (AppDatabase.PlaySignal ps : playSignals) {
            long ageSec = Math.max(0L, now - ps.ts);
            Integer ix = idToIdx.get(ps.videoId);
            if (ageSec < 3600L && ("skip_mood".equals(ps.outcome) || "skip_early".equals(ps.outcome) || "skip_dislike".equals(ps.outcome))) {
                sessionSkipExclude.add(ps.videoId);
            }
            if (ix == null) continue;

            if (ps.weight < 0 && ageSec <= 2700L && negIdxs.size() < 6 && !ps.videoId.equals(rejectedId)) {
                float nw = (float) Math.abs(ps.weight) * (float) Math.exp(-(ageSec / 60.0) / 25.0);
                negIdxs.add(ix); negWeights.add(nw);
            } else if (ps.weight > 0.12) {
                float lw = (float) ps.weight * (ps.isExplicit ? 1.25f : 0.85f);
                for (int d = 0; d < dMert; d++) qLong[d] += lw * mert[ix][d];
                if (ageSec <= 5400L && posSessCnt < 14 && !ps.videoId.equals(rejectedId) && !ps.videoId.equals(currId)) {
                    float sw = (float) ps.weight * (float) Math.exp(-(ageSec / 60.0) / 35.0);
                    for (int d = 0; d < dMert; d++) qSession[d] += sw * mert[ix][d];
                    if (qMel != null) for (int d = 0; d < dMel; d++) qMel[d] += sw * mel[ix][d];
                    if (qRhy != null) for (int d = 0; d < dRhy; d++) qRhy[d] += sw * rhy[ix][d];
                    if (qTim != null) for (int d = 0; d < dTim; d++) qTim[d] += sw * tim[ix][d];
                    if (qMu != null) for (int d = 0; d < dMulan; d++) qMu[d] += sw * mulan[ix][d];
                    if (dspVec != null && dspVec[ix] != null) {
                        for (int d = 0; d < 25; d++) qDsp[d] += sw * dspVec[ix][d];
                        hasDspQuery = true;
                    }
                    if (sessionPosIdxs.size() < 6) {
                        sessionPosIdxs.add(ix); sessionPosWeights.add(sw);
                        sessionEngSum += energy[ix]; sessionEngCnt++;
                    }
                    posSessCnt++;
                }
            }
        }
        if (hasDspQuery) normVec(qDsp);

        List<float[]> sessionAnchors = new ArrayList<>();
        for (int a = 0; a < sessionPosIdxs.size(); a++) {
            float[] v = mert[sessionPosIdxs.get(a)];
            float w = sessionPosWeights.get(a);
            int bestA = -1; float bestSim = 0.72f;
            for (int k = 0; k < sessionAnchors.size(); k++) {
                float sim = dot(v, normRet(sessionAnchors.get(k)));
                if (sim > bestSim) { bestSim = sim; bestA = k; }
            }
            if (bestA >= 0) {
                float[] acc = sessionAnchors.get(bestA);
                for (int d = 0; d < dMert; d++) acc[d] += w * v[d];
            } else if (sessionAnchors.size() < 3) {
                float[] acc = new float[dMert];
                for (int d = 0; d < dMert; d++) acc[d] = w * v[d];
                sessionAnchors.add(acc);
            }
        }
        for (float[] anc : sessionAnchors) normVec(anc);

        float avgSessEng = sessionEngCnt > 0 ? (sessionEngSum / sessionEngCnt) : 0f;
        boolean userCalmSlider = energySlider <= 52 && mood.isEmpty() && engDelta <= 0f;
        boolean partyOverride = !userCalmSlider && ("energia".equals(mood) || "workout".equals(mood) || "synthwave".equals(mood)
                || bpmMult > 1.05f || engDelta > 0.10f || energySlider >= 72
                || (currIdx != null && (energy[currIdx] >= 0.65f || bpm[currIdx] >= 118f))
                || (sessionEngCnt >= 1 && avgSessEng >= 0.64f));

        float[] qTime = new float[dMert]; float timeEngSum = 0; int timeEngCnt = 0;
        if (!partyOverride) {
            for (String[] te : timeEvents) {
                Integer ix = idToIdx.get(te[0]);
                if (ix != null) {
                    float tw = Math.max(-1.0f, Math.min(2.0f, Float.parseFloat(te[1])));
                    for (int d = 0; d < dMert; d++) qTime[d] += tw * mert[ix][d];
                    if (tw > 0) { timeEngSum += energy[ix]; timeEngCnt++; }
                }
            }
        }

        float[] qMert = new float[dMert];
        double sNorm = 0, lNorm = 0, qtNorm = 0;
        for (float x : qSession) sNorm += x * x;
        for (float x : qLong) lNorm += x * x;
        for (float x : qTime) qtNorm += x * x;

        int currClusterIdx = 0;
        if (Math.sqrt(sNorm) > 1e-5) {
            normVec(qSession);
            System.arraycopy(qSession, 0, qMert, 0, dMert);
            if (!clusters.isEmpty()) {
                float bs = -999f;
                for (int j = 0; j < clusters.size(); j++) { float sc = dot(clusters.get(j), qMert); if (sc > bs) { bs = sc; currClusterIdx = j; } }
                for (int d = 0; d < dMert; d++) qMert[d] = 0.84f * qMert[d] + 0.16f * clusters.get(currClusterIdx)[d];
            }
            if (Math.sqrt(lNorm) > 1e-5) { normVec(qLong); for (int d = 0; d < dMert; d++) qMert[d] = 0.85f * qMert[d] + 0.15f * qLong[d]; }
            if (Math.sqrt(qtNorm) > 1e-5 && !partyOverride) { normVec(qTime); for (int d = 0; d < dMert; d++) qMert[d] = 0.90f * qMert[d] + 0.10f * qTime[d]; }
        } else if (Math.sqrt(lNorm) > 1e-5) {
            normVec(qLong);
            System.arraycopy(qLong, 0, qMert, 0, dMert);
            if (!clusters.isEmpty()) {
                float bs = -999f;
                for (int j = 0; j < clusters.size(); j++) { float sc = dot(clusters.get(j), qMert); if (sc > bs) { bs = sc; currClusterIdx = j; } }
            }
        } else if (Math.sqrt(qtNorm) > 1e-5 && !partyOverride) {
            normVec(qTime);
            System.arraycopy(qTime, 0, qMert, 0, dMert);
        } else {
            currClusterIdx = clusters.isEmpty() ? 0 : new Random().nextInt(clusters.size());
            qMert = clusters.isEmpty() ? new float[dMert] : clusters.get(currClusterIdx).clone();
        }
        // Cold start: jesli sesja pusta (sNorm == 0) i mamy centroidy timbre/rhythm/melody,
        // uzyj ich jako zapytania zamiast zer (dzieki temu 1. rekomendacja nie jest losowa).
        if (Math.sqrt(sNorm) <= 1e-5) {
            if (qTim != null && currClusterIdx < clustersTim.size() && clustersTim.get(currClusterIdx) != null)
                qTim = clustersTim.get(currClusterIdx).clone();
            if (qRhy != null && currClusterIdx < clustersRhy.size() && clustersRhy.get(currClusterIdx) != null)
                qRhy = clustersRhy.get(currClusterIdx).clone();
            if (qMel != null && currClusterIdx < clustersMel.size() && clustersMel.get(currClusterIdx) != null)
                qMel = clustersMel.get(currClusterIdx).clone();
        }

        boolean fatiguePivot = false;
        if (promptText.isEmpty() && mood.isEmpty() && clusters.size() >= 2) {
            int recentEval = 0, recentMidOrEarlySkip = 0, rGood = 0, rCnt = 0, eGood = 0, eCnt = 0;
            for (AppDatabase.PlaySignal ps : playSignals) {
                if (now - ps.ts > 3600L) break;
                if ("manual_play".equals(ps.outcome) || "play_start".equals(ps.outcome)) continue;
                boolean isSkip = "skip_mid".equals(ps.outcome) || "skip_early".equals(ps.outcome);
                boolean isGood = "complete".equals(ps.outcome) || "skip_late".equals(ps.outcome) || "seek_back".equals(ps.outcome);
                if (recentEval < 3) { if (isSkip) recentMidOrEarlySkip++; if (isGood) rGood++; rCnt++; }
                else if (recentEval < 6) { if (isGood) eGood++; eCnt++; }
                else break;
                recentEval++;
            }
            float rRate = rCnt > 0 ? (float) rGood / rCnt : 1f;
            float eRate = eCnt > 0 ? (float) eGood / eCnt : rRate;
            if (recentMidOrEarlySkip >= 2 || (eCnt >= 2 && (eRate - rRate) >= 0.45f)) fatiguePivot = true;
        }

        float[] cw = db.getClusterWeights(currClusterIdx);
        wMert = cw[0];
        float djWeight = (bpmMatch / 100f) * cw[4];
        float engWeight = cw[5];
        float novWeight = cw[6];
        if (!explicitSubWeights) {
            if (sessionPosIdxs.size() >= 2) {
                float cTim = meanPairwiseCoherence(tim, sessionPosIdxs);
                float cRhy = meanPairwiseCoherence(rhy, sessionPosIdxs);
                float cMel = meanPairwiseCoherence(mel, sessionPosIdxs);
                float eTim = cw[1] * (float) Math.exp(cTim / 0.18f);
                float eRhy = cw[2] * (float) Math.exp(cRhy / 0.18f);
                float eMel = cw[3] * (float) Math.exp(cMel / 0.18f);
                float sumSub = eTim + eRhy + eMel + 1e-6f;
                float targetSum = cw[1] + cw[2] + cw[3];
                wTim = 0.55f * cw[1] + 0.45f * (eTim * (targetSum / sumSub));
                wRhy = 0.55f * cw[2] + 0.45f * (eRhy * (targetSum / sumSub));
                wMel = 0.55f * cw[3] + 0.45f * (eMel * (targetSum / sumSub));
            } else { wTim = cw[1]; wRhy = cw[2]; wMel = cw[3]; }
        }

        float trajEngShift = 0f, trajBpmMult = 1.0f;
        if (sessionPosIdxs.size() >= 2 && promptText.isEmpty() && mood.isEmpty()) {
            int oldest = sessionPosIdxs.get(sessionPosIdxs.size() - 1);
            int newest = sessionPosIdxs.get(0);
            int steps = sessionPosIdxs.size() - 1;
            trajEngShift = Math.max(-0.12f, Math.min(0.12f, ((energy[newest] - energy[oldest]) / steps) * 0.55f));
            trajBpmMult = 1.0f + Math.max(-0.10f, Math.min(0.10f, ((bpm[newest] - bpm[oldest]) / (Math.max(50f, bpm[oldest]) * steps)) * 0.55f));
        }

        float skipEngShift = 0f, skipVocalBias = 0f;
        // Boost DJ weight gdy skip mial inny BPM/Camelot niz referencja - odlozony boost,
        // bo pozniej djWeight jest przeliczany od nowa (cw[4]).
        float djSkipBoost = 1.0f;
        int refPIdx = !sessionPosIdxs.isEmpty() ? sessionPosIdxs.get(0) : -1;
        if (!negIdxs.isEmpty() && refPIdx >= 0) {
            int sIdx = negIdxs.get(0);
            if (energy[sIdx] - energy[refPIdx] > 0.15f) skipEngShift = -0.11f;
            else if (energy[refPIdx] - energy[sIdx] > 0.15f) skipEngShift = 0.09f;
            if (bpmScore(bpm[refPIdx], bpm[sIdx]) < 0.55f || camelotScore(camelot[refPIdx], camelot[sIdx]) < 0.50f) djSkipBoost = 1.30f;
            if (tim != null && rhy != null && dot(rhy[refPIdx], rhy[sIdx]) > 0.72f && dot(tim[refPIdx], tim[sIdx]) < 0.65f) wTim *= 1.30f;
            if (vocalness[sIdx] >= 0f && vocalness[refPIdx] >= 0f && vocalness[sIdx] - vocalness[refPIdx] > 0.22f) skipVocalBias = 0.14f;
        }

        String dominantLang = "";
        if (sessionPosIdxs.size() >= 2 && promptText.isEmpty()) {
            Map<String, Integer> lCnt = new HashMap<>();
            for (int ix : sessionPosIdxs) lCnt.put(lang[ix], lCnt.getOrDefault(lang[ix], 0) + 1);
            for (Map.Entry<String, Integer> e : lCnt.entrySet()) {
                if (!"en".equals(e.getKey()) && e.getValue() >= 2) { dominantLang = e.getKey(); break; }
            }
        }

        if ("skip_mood".equals(skipTrigger) && clusters.size() >= 2 && currIsRejected) {
            int altStart = (currClusterIdx + 1) % clusters.size();
            normVec(qMert);
            for (int d = 0; d < dMert; d++) qMert[d] = 0.65f * qMert[d] + 0.35f * clusters.get(altStart)[d];
        }
        if (qPrompt != null) {
            normVec(qMert);
            for (int d = 0; d < dMert; d++) qMert[d] = 0.60f * qMert[d] + 0.40f * qPrompt[d];
        }
        normVec(qMert);

        if (!negIdxs.isEmpty()) {
            float[] qAnchor = qMert.clone();
            for (int k = 0; k < negIdxs.size(); k++) {
                float[] vNeg = mert[negIdxs.get(k)];
                float nw = negWeights.get(k);
                float proj = Math.max(0f, dot(vNeg, qAnchor));
                float[] vDiff = new float[dMert];
                double dn = 0;
                for (int d = 0; d < dMert; d++) { vDiff[d] = vNeg[d] - proj * qAnchor[d]; dn += vDiff[d] * vDiff[d]; }
                if (dn > 1e-6) {
                    float inv = (float) (1.0 / Math.sqrt(dn));
                    for (int d = 0; d < dMert; d++) qMert[d] -= (0.24f * nw) * (vDiff[d] * inv);
                }
            }
            normVec(qMert);
        }

        if (qMel != null) normVec(qMel);
        if (qRhy != null) normVec(qRhy);
        if (qTim != null) normVec(qTim);
        if (qMu != null) normVec(qMu);

        float baseEng = (energySlider / 100f) + engDelta + trajEngShift * 0.4f + skipEngShift;
        if (partyOverride && sessionEngCnt > 0 && energySlider >= 65) baseEng = 0.35f * avgSessEng + 0.65f * baseEng;
        else if (timeEngCnt > 0 && promptText.isEmpty() && !partyOverride && mood.isEmpty()) baseEng = 0.94f * baseEng + 0.06f * (timeEngSum / timeEngCnt);
        if (moodEngTarget >= 0f) baseEng = moodEngTarget;
        baseEng = Math.max(0.03f, Math.min(0.97f, baseEng));

        float[] eNorm = midrankNorm(energy, n, 0.25f);
        float[] popNorm = midrankNorm(popularity, n, 0.35f);
        float engSigma = 0.24f - 0.11f * Math.abs(baseEng - 0.5f) * 2f;
        float engPoolW = 0.45f + 0.25f * Math.abs(baseEng - 0.5f) * 2f;
        float bpmSigma = 0.22f - 0.17f * (bpmMatch / 100f);
        djWeight = Math.min(0.42f, (bpmMatch / 100f) * Math.max(cw[4], 0.44f) * djSkipBoost);
        engWeight = Math.max(cw[5], 0.38f);
        novWeight = Math.max(cw[6], 0.30f);
        Integer startPrev = (!transFromId.isEmpty() && !transFromId.equals(rejectedId)) ? idToIdx.get(transFromId) : null;
        int startPrevIdx = startPrev != null ? startPrev : -1;

        float dNorm = discovery / 100f;
        float knownAff = (float) Math.pow(1.0 - dNorm, 1.25);
        float nicheAff = (float) Math.pow(dNorm, 1.25);
        float[] audioSim = new float[n], sMertArr = new float[n], sTimArr = new float[n], sRhyArr = new float[n], sMelArr = new float[n], novArr = new float[n], fit = new float[n], rawAudioArr = new float[n], tasteArr = new float[n], discArr = new float[n], fatigueArr = new float[n], repArr = new float[n], sceneArr = new float[n];
        boolean[] allowed = new boolean[n], isNovelTrack = new boolean[n];

        for (int i = 0; i < n; i++) {
            String vid = metaList.get(i).optString("id");
            if (excludedIds.contains(vid) || sessionSkipExclude.contains(vid)) { fit[i] = -999f; continue; }
            long[] cr = cacheMap.get(vid);
            if (cr != null && cr[3] > now) { fit[i] = -999f; continue; }

            float sm = dot(mert[i], qMert);
            if (sessionAnchors.size() >= 2 && promptText.isEmpty()) {
                float smMax = -1f;
                for (float[] anc : sessionAnchors) smMax = Math.max(smMax, dot(mert[i], anc));
                sm = 0.45f * sm + 0.55f * smMax;
            }
            // Uwaga: wczesniej sub-wektory MERIT byly bramkowane przez sNorm > 1e-5
            // (norma sesji). W cold-starcie sesja jest pusta -> sNorm == 0, a qTim/qRhy/qMel
            // pochodzily juz z centroidow klastra, wiec i tak byly ignorowane.
            // Teraz wystarczy, ze wektor jest dostepny (moga byc z klastra).
            boolean hasTim = qTim != null && tim != null;
            boolean hasRhy = qRhy != null && rhy != null;
            boolean hasMel = qMel != null && mel != null;
            boolean hasMu = qMu != null && mulan != null;
            float st = hasTim ? dot(tim[i], qTim) : sm;
            float sr = hasRhy ? dot(rhy[i], qRhy) : sm;
            float sl = hasMel ? dot(mel[i], qMel) : sm;
            sMertArr[i] = sm; sTimArr[i] = st; sRhyArr[i] = sr; sMelArr[i] = sl;

            float as = wMert * sm, uw = wMert;
            if (hasTim) { as += wTim * st; uw += wTim; }
            if (hasRhy) { as += wRhy * sr; uw += wRhy; }
            if (hasMel) { as += wMel * sl; uw += wMel; }
            if (hasMu) { as += wMulan * dot(mulan[i], qMu); uw += wMulan; }

            float dspBonus = (hasDspQuery && dspVec != null && dspVec[i] != null) ? (0.10f * dot(dspVec[i], qDsp)) : 0f;

            float repPenalty = 0f;
            for (int k = 0; k < negIdxs.size(); k++) {
                float simNeg = dot(mert[i], mert[negIdxs.get(k)]);
                if (simNeg > 0.70f) {
                    float ov = (simNeg - 0.70f) / 0.30f;
                    repPenalty = Math.max(repPenalty, ov * ov * 0.62f * negWeights.get(k));
                }
            }
            if (skipVocalBias > 0f && refPIdx >= 0 && vocalness[i] >= 0f && vocalness[refPIdx] >= 0f) {
                repPenalty += skipVocalBias * Math.max(0f, vocalness[i] - vocalness[refPIdx]);
            }

            float sceneBonus = 0f;
            String artLow = metaList.get(i).optString("artist", "").toLowerCase().trim();
            if (!artLow.isEmpty() && relatedArtists.contains(artLow)) sceneBonus += 0.08f;
            Float cpSc = !artLow.isEmpty() ? coplayArtists.get(artLow) : null;
            if (cpSc != null && cpSc > 0f) sceneBonus += 0.09f * cpSc;
            Float crSc = crowdScores.get(vid);
            if (crSc != null && crSc > 0f) {
                float crowdW = dNorm <= 0.65f ? 0.14f : (0.14f * Math.max(0.20f, 1.0f - (dNorm - 0.65f) * 2.2f));
                sceneBonus += crowdW * crSc;
            }
            if (!dominantLang.isEmpty()) {
                if (dominantLang.equals(lang[i])) sceneBonus += 0.07f;
                else if (!"en".equals(lang[i])) sceneBonus -= 0.12f;
            }

            rawAudioArr[i] = (as / uw) + dspBonus; repArr[i] = repPenalty; sceneArr[i] = metaBonus[i] + sceneBonus;
            audioSim[i] = rawAudioArr[i] + sceneArr[i] - repPenalty;

            float pop = popNorm[i];
            long pCnt = cr != null ? cr[0] : 0;
            long skipCnt = cr != null ? cr[1] : 0;
            long lastTs = cr != null ? cr[2] : 0;
            float tasteRaw = cr != null ? cr[4] / 100f : 0f;
            float tasteSat = (float) Math.tanh(tasteRaw / 12.0);
            float rediscovery = 0f, fatigue = 0f;
            Integer uRate = userRatings.get(vid);
            float ratingBias = 0f;
            if (uRate != null && uRate > 0) {
                if (uRate >= 8) ratingBias = (uRate - 6) * 0.045f;
                else if (uRate <= 4) ratingBias = (uRate - 5) * 0.14f;
            }
            if (lastTs > 0) {
                float hoursSince = Math.max(0f, (now - lastTs) / 3600.0f);
                if (hoursSince < 0.75f) fatigue = 4.0f;
                else if (hoursSince < 72.0f) fatigue = 1.40f * (float) Math.exp(-hoursSince / 8.0) + 0.35f * (float) Math.exp(-hoursSince / 48.0);
                if (tasteRaw >= 6.0f && hoursSince > 336.0f) rediscovery = 0.14f;
                if (skipCnt > 0) fatigue += 0.26f * Math.min(3L, skipCnt) * (float) Math.exp(-hoursSince / 96.0);
            } else if (skipCnt > 0) {
                fatigue += 0.20f * Math.min(3L, skipCnt);
            }

            isNovelTrack[i] = !isSeed[i] && pCnt == 0 && pop < 0.60f;
            float novRaw = (1f / (1f + pCnt)) * (1f - 0.5f * pop) * (isSeed[i] ? 0.55f : 1.0f);
            novArr[i] = novRaw;

            float discSc = knownAff * ((isSeed[i] ? 0.34f : 0f) + 0.20f * Math.max(0f, tasteSat))
                    + nicheAff * (novWeight * novRaw - 0.28f * pop - (isSeed[i] ? 0.26f : 0f));

            float engFitPool = (float) Math.exp(-((eNorm[i] - baseEng) * (eNorm[i] - baseEng)) / (2.0 * engSigma * engSigma));
            float djPool = 0f;
            if (startPrevIdx >= 0 && djWeight > 0.01f) {
                float tbPool = moodBpmTarget > 0 ? moodBpmTarget : (bpm[startPrevIdx] * bpmMult * trajBpmMult);
                djPool = djWeight * 0.65f * (0.55f * camelotScore(camelot[startPrevIdx], camelot[i]) + 0.45f * bpmScoreDyn(tbPool, bpm[i], bpmSigma));
            } else if (moodBpmTarget > 0 && djWeight > 0.01f) {
                djPool = djWeight * 0.65f * bpmScoreDyn(moodBpmTarget, bpm[i], bpmSigma);
            }
            float jNoise = rngJitter != null ? (rngJitter.nextFloat() * jitter) : 0f;

            tasteArr[i] = 0.14f * tasteSat + ratingBias + rediscovery; discArr[i] = discSc; fatigueArr[i] = fatigue;
            fit[i] = audioSim[i] + tasteArr[i] + discSc + engPoolW * engFitPool + djPool + jNoise - fatigue;
            allowed[i] = fit[i] > -500f;
        }

        float[] altCluster = clusters.size() >= 2 ? clusters.get((currClusterIdx + 1) % clusters.size()) : null;
        Integer[] order = new Integer[n];
        for (int i = 0; i < n; i++) order[i] = i;
        Arrays.sort(order, (a, b) -> Float.compare(fit[b], fit[a]));

        List<Integer> candPool = new ArrayList<>();
        Set<Integer> inPool = new HashSet<>();
        int mainLim = n <= 400 ? n : 180;
        for (int k = 0; k < n && candPool.size() < mainLim; k++) {
            int ix = order[k];
            if (!allowed[ix]) break;
            if (inPool.add(ix)) candPool.add(ix);
        }
        float maxFit = candPool.isEmpty() ? -999f : fit[candPool.get(0)];
        if (altCluster != null && n > mainLim) {
            Integer[] brOrder = new Integer[n];
            final float[] brScore = new float[n];
            for (int i = 0; i < n; i++) {
                brOrder[i] = i;
                brScore[i] = allowed[i] ? (0.50f * fit[i] + 0.50f * dot(mert[i], altCluster)) : -999f;
            }
            Arrays.sort(brOrder, (a, b) -> Float.compare(brScore[b], brScore[a]));
            int addedBr = 0;
            for (int k = 0; k < n && addedBr < 30; k++) {
                int ix = brOrder[k];
                if (!allowed[ix]) break;
                if (inPool.add(ix)) { candPool.add(ix); addedBr++; }
            }
        }

        float[] waveStd = {-0.04f, 0.00f, 0.11f, 0.08f, 0.02f, -0.09f};
        float[] waveNight = {-0.03f, -0.05f, -0.02f, -0.06f, -0.08f, -0.04f};
        float[] waveWork = {0.02f, 0.06f, 0.10f, 0.12f, 0.07f, 0.01f};
        boolean isCalm = "relaks".equals(mood) || "focus".equals(mood)
                || ("noc".equals(bName) && !partyOverride && energySlider < 60)
                || promptText.contains("sen") || promptText.contains("chill") || promptText.contains("relaks");
        boolean isWork = partyOverride || "workout".equals(mood) || "energia".equals(mood) || promptText.contains("workout") || promptText.contains("szyb") || promptText.contains("imprez") || promptText.contains("party");
        float[] activeWave = isWork ? waveWork : (isCalm ? waveNight : waveStd);

        startPrev = (!transFromId.isEmpty() && !transFromId.equals(rejectedId)) ? idToIdx.get(transFromId) : null;
        startPrevIdx = startPrev != null ? startPrev : -1;

        int beamW = 4;
        List<BeamState> beams = new ArrayList<>();
        BeamState initBeam = new BeamState();
        initBeam.prevIdx = startPrevIdx;
        if (startPrevIdx >= 0) initBeam.prevWasNovel = isNovelTrack[startPrevIdx];
        beams.add(initBeam);

        for (int step = 0; step < limit; step++) {
            int wavePos = (recentPlaysCnt + step) % 6;
            float stepEng = Math.max(0.05f, Math.min(0.98f, baseEng + activeWave[wavePos]));
            boolean isBridge = (wavePos == 5 && altCluster != null && promptText.isEmpty() && mood.isEmpty())
                    || (fatiguePivot && step <= 1 && altCluster != null);

            List<BeamState> nextBeams = new ArrayList<>();
            for (BeamState b : beams) {
                for (int idx : candPool) {
                    if (b.path.contains(idx)) continue;

                    float anchor = fit[idx];
                    if (isBridge) anchor = 0.58f * anchor + 0.42f * dot(mert[idx], altCluster);

                    float transSc = 0f;
                    if (b.prevIdx >= 0) {
                        float cam = camelotScore(camelot[b.prevIdx], camelot[idx]);
                        float targetBpm = moodBpmTarget > 0 ? moodBpmTarget : (bpm[b.prevIdx] * bpmMult * trajBpmMult);
                        float bpmS = bpmScoreDyn(targetBpm, bpm[idx], bpmSigma);
                        float djTrans = 0.55f * cam + 0.45f * bpmS;
                        float timCont = tim != null ? dot(tim[b.prevIdx], tim[idx]) : dot(mert[b.prevIdx], mert[idx]);
                        float rhyCont = rhy != null ? dot(rhy[b.prevIdx], rhy[idx]) : dot(mert[b.prevIdx], mert[idx]);
                        float dynCont = (dynVar != null && dynVar[b.prevIdx] >= 0f && dynVar[idx] >= 0f) ? (1f - Math.abs(dynVar[b.prevIdx] - dynVar[idx])) * 0.05f : 0f;
                        transSc = djWeight * djTrans + 0.14f * (0.60f * timCont + 0.40f * rhyCont) + dynCont;

                        String pVid = metaList.get(b.prevIdx).optString("id");
                        String cVid = metaList.get(idx).optString("id");
                        Map<String, Float> mRow = markov.get(pVid);
                        if (mRow != null && mRow.containsKey(cVid)) transSc += mRow.get(cVid);
                    } else if (moodBpmTarget > 0) {
                        transSc = djWeight * bpmScoreDyn(moodBpmTarget, bpm[idx], bpmSigma);
                    }

                    float engSc = (float) Math.exp(-((eNorm[idx] - stepEng) * (eNorm[idx] - stepEng)) / (2.0 * engSigma * engSigma));

                    float sandwichSc = 0f;
                    if (dNorm > 0.40f) {
                        float sw = Math.min(1f, (dNorm - 0.40f) / 0.60f);
                        if (b.prevWasNovel && !isNovelTrack[idx]) sandwichSc = 0.08f * sw;
                        else if (b.prevWasNovel && isNovelTrack[idx]) sandwichSc = -0.07f * sw;
                        else if (!b.prevWasNovel && isNovelTrack[idx]) sandwichSc = 0.05f * sw;
                    }

                    String candArt = metaList.get(idx).optString("artist").toLowerCase().trim();
                    float artPen = 0f;
                    if (!candArt.isEmpty()) {
                        int dist = 1;
                        for (int pi = b.pathArtists.size() - 1; pi >= 0 && dist <= 8; pi--, dist++) {
                            if (candArt.equals(b.pathArtists.get(pi))) artPen = Math.max(artPen, dist == 1 ? 0.85f : (0.65f / dist));
                        }
                        if (artPen == 0f) {
                            for (int ri = 0; ri < recentArtists.size() && dist <= 9; ri++, dist++) {
                                if (candArt.equals(recentArtists.get(ri))) { artPen = Math.max(artPen, dist == 1 ? 0.85f : (0.65f / dist)); break; }
                            }
                        }
                    }

                    float mmrPen = 0f;
                    if (!b.path.isEmpty()) {
                        float ms = -1f;
                        for (int px : b.path) ms = Math.max(ms, dot(mert[idx], mert[px]));
                        mmrPen = 0.18f * ms;
                    }

                    float stepScore = anchor + transSc + engWeight * engSc + sandwichSc - artPen - mmrPen;

                    BeamState nb = new BeamState();
                    nb.path.addAll(b.path); nb.path.add(idx);
                    nb.pathArtists.addAll(b.pathArtists); nb.pathArtists.add(candArt);
                    nb.prevIdx = idx;
                    nb.prevWasNovel = isNovelTrack[idx];
                    nb.score = b.score + stepScore;
                    nextBeams.add(nb);
                }
            }
            if (nextBeams.isEmpty()) break;
            Collections.sort(nextBeams, (a, b) -> Float.compare(b.score, a.score));
            beams = nextBeams.size() > beamW ? new ArrayList<>(nextBeams.subList(0, beamW)) : nextBeams;
        }

        List<Integer> bestPath = beams.isEmpty() ? Collections.emptyList() : beams.get(0).path;
        int prevForReason = startPrevIdx;
        for (int step = 0; step < bestPath.size(); step++) {
            int bestI = bestPath.get(step);
            JSONObject m = metaList.get(bestI);
            int wavePos = (recentPlaysCnt + step) % 6;
            float stepEng = Math.max(0.05f, Math.min(0.98f, baseEng + activeWave[wavePos]));
            boolean isBridge = (wavePos == 5 && altCluster != null && promptText.isEmpty() && mood.isEmpty())
                    || (fatiguePivot && step <= 1 && altCluster != null);

            String bpmTxt = Math.round(bpm[bestI]) + " BPM · " + camelot[bestI];
            int simPct = Math.max(50, Math.min(99, Math.round(audioSim[bestI] * 100f)));
            float camPrev = prevForReason >= 0 ? camelotScore(camelot[prevForReason], camelot[bestI]) : 0.5f;
            float djPrev = prevForReason >= 0 ? (0.55f * camPrev + 0.45f * bpmScoreDyn(bpm[prevForReason], bpm[bestI], bpmSigma)) : 0.5f;
            float engFit = (float) Math.exp(-((eNorm[bestI] - stepEng) * (eNorm[bestI] - stepEng)) / (2.0 * engSigma * engSigma));

            String bLabel = !isEn ? bName : ("rano".equals(bName) ? "morning" : ("dzien".equals(bName) ? "day" : ("wieczor".equals(bName) ? "evening" : "night")));
            String reason;
            if (fatiguePivot && step <= 1) reason = (isEn ? "Fresh pivot · " : "Płynna zmiana klimatu · ") + bpmTxt + " · " + simPct + "%";
            else if (isBridge && camPrev >= 0.80f) reason = (isEn ? "Harmonic bridge · " : "Most harmoniczny · ") + bpmTxt + " · " + bLabel;
            else if (!promptText.isEmpty() || !mood.isEmpty()) reason = (isEn ? "AI filter · " : "Filtr AI · ") + bpmTxt + " · " + simPct + "%";
            else if (prevForReason >= 0 && camPrev >= 0.85f && bpmMatch >= 40) reason = bpmTxt + (isEn ? " (smooth mix) · " : " (płynne przejście) · ") + simPct + "%";
            else if (dNorm >= 0.65f && !isSeed[bestI]) reason = bpmTxt + (isEn ? " · niche (" : " · nisza (") + bLabel + ") · " + simPct + "%";
            else reason = bpmTxt + (isEn ? " · wave " : " · fala ") + Math.round(stepEng * 100f) + "% · " + simPct + "%";

            String vid = m.optString("id");
            double transScWhy = 0.0, bpmPrevWhy = 0.5, markovWhy = 0.0;
            if (prevForReason >= 0) {
                float tb = moodBpmTarget > 0 ? moodBpmTarget : (bpm[prevForReason] * bpmMult * trajBpmMult);
                float bsW = bpmScoreDyn(tb, bpm[bestI], bpmSigma);
                bpmPrevWhy = bsW;
                float djT = 0.55f * camPrev + 0.45f * bsW;
                float tc = tim != null ? dot(tim[prevForReason], tim[bestI]) : dot(mert[prevForReason], mert[bestI]);
                float rc = rhy != null ? dot(rhy[prevForReason], rhy[bestI]) : dot(mert[prevForReason], mert[bestI]);
                float dc = (dynVar != null && dynVar[prevForReason] >= 0f && dynVar[bestI] >= 0f) ? (1f - Math.abs(dynVar[prevForReason] - dynVar[bestI])) * 0.05f : 0f;
                float tsW = djWeight * djT + 0.14f * (0.60f * tc + 0.40f * rc) + dc;
                String pvId = metaList.get(prevForReason).optString("id");
                Map<String, Float> mrW = markov.get(pvId);
                if (mrW != null && mrW.containsKey(vid)) { markovWhy = mrW.get(vid); tsW += markovWhy; }
                transScWhy = tsW;
            } else if (moodBpmTarget > 0) {
                bpmPrevWhy = bpmScoreDyn(moodBpmTarget, bpm[bestI], bpmSigma);
                transScWhy = djWeight * bpmPrevWhy;
            }
            float mmrPenWhy = 0f;
            if (step > 0) {
                float msW = -1f;
                for (int psIdx = 0; psIdx < step; psIdx++) msW = Math.max(msW, dot(mert[bestI], mert[bestPath.get(psIdx)]));
                mmrPenWhy = 0.18f * msW;
            }
            String candArtWhy = m.optString("artist", "").toLowerCase().trim();
            float artPenWhy = 0f;
            if (!candArtWhy.isEmpty()) {
                int distW = 1;
                for (int psIdx = step - 1; psIdx >= 0 && distW <= 8; psIdx--, distW++) {
                    if (candArtWhy.equals(metaList.get(bestPath.get(psIdx)).optString("artist", "").toLowerCase().trim())) {
                        artPenWhy = Math.max(artPenWhy, distW == 1 ? 0.85f : (0.65f / distW));
                    }
                }
            }
            double anchorWhy = isBridge ? (0.58 * fit[bestI] + 0.42 * dot(mert[bestI], altCluster)) : fit[bestI];
            double stepTotalWhy = anchorWhy + transScWhy + (engWeight * engFit) - artPenWhy - mmrPenWhy;

            db.saveRecImpression(vid, currClusterIdx, sMertArr[bestI], sTimArr[bestI], sRhyArr[bestI], sMelArr[bestI], djPrev, engFit, novArr[bestI]);
            prevForReason = bestI;
            try {
                JSONObject why = new JSONObject()
                    .put("source", "pro_v5")
                    .put("step", step + 1)
                    .put("total_score", Math.round(stepTotalWhy * 1000.0) / 1000.0)
                    .put("audio_sim_pct", Math.round(rawAudioArr[bestI] * 100f))
                    .put("mert_pct", Math.round(sMertArr[bestI] * 100f))
                    .put("timbre_pct", Math.round(sTimArr[bestI] * 100f))
                    .put("rhythm_pct", Math.round(sRhyArr[bestI] * 100f))
                    .put("melody_pct", Math.round(sMelArr[bestI] * 100f))
                    .put("bpm", Math.round(bpm[bestI]))
                    .put("camelot", camelot[bestI])
                    .put("energy_pct", Math.round(eNorm[bestI] * 100f))
                    .put("target_energy_pct", Math.round(stepEng * 100f))
                    .put("dj_trans", Math.round(transScWhy * 1000.0) / 1000.0)
                    .put("cam_match_pct", Math.round(camPrev * 100f))
                    .put("bpm_match_pct", Math.round(bpmPrevWhy * 100.0))
                    .put("markov_bonus", Math.round(markovWhy * 1000.0) / 1000.0)
                    .put("energy_fit", round3(engWeight * engFit))
                    .put("taste_bias", round3(tasteArr[bestI]))
                    .put("niche_score", round3(discArr[bestI]))
                    .put("scene_prompt_bonus", round3(sceneArr[bestI]))
                    .put("fatigue_pen", round3(fatigueArr[bestI]))
                    .put("rep_pen", round3(repArr[bestI]))
                    .put("mmr_pen", round3(mmrPenWhy))
                    .put("art_pen", round3(artPenWhy))
                    .put("is_bridge", isBridge)
                    .put("is_novel", isNovelTrack[bestI])
                    .put("cluster_idx", currClusterIdx)
                    .put("pool_size", candPool.size());

                outTracks.put(new JSONObject().put("id", vid).put("title", m.optString("title")).put("artist", m.optString("artist"))
                    .put("thumb", getThumb(vid)).put("fallbackThumb", "https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg")
                    .put("reason", reason).put("target_volume", targetVolume(loudness[bestI])).put("ai_why", why));
            } catch (Throwable ignored) {}
        }

        try {
            res.put("tracks", outTracks).put("engine", "pro-v5-apk-" + bName).put("time_bucket", bName)
               .put("pool_size", candPool.size()).put("max_fit", maxFit);
            JSONObject snap = new JSONObject();
            snap.put("ts", now).put("cluster_idx", currClusterIdx).put("clusters_count", clusters.size())
                .put("time_bucket", bName).put("party_override", partyOverride).put("fatigue_pivot", fatiguePivot)
                .put("trigger", skipTrigger).put("mood", mood).put("prompt", promptText)
                .put("base_energy_pct", Math.round(baseEng * 100f))
                .put("discovery_slider", discovery).put("energy_slider", energySlider).put("bpm_match_slider", bpmMatch)
                .put("session_pos_count", sessionPosIdxs.size()).put("session_neg_count", negIdxs.size())
                .put("session_anchors_count", sessionAnchors.size()).put("dominant_lang", dominantLang)
                .put("pool_size", candPool.size()).put("max_fit", round3(maxFit))
                .put("active_weights", new JSONObject()
                    .put("w_mert", round3(wMert)).put("w_tim", round3(wTim)).put("w_rhy", round3(wRhy))
                    .put("w_mel", round3(wMel)).put("w_dj", round3(djWeight)).put("w_eng", round3(engWeight)).put("w_nov", round3(novWeight)))
                .put("tracks", outTracks);
            lastRecSnapshot = snap;
        } catch (Throwable ignored) {}
        LogBus.add("AI", "PRO v5 (klaster#" + currClusterIdx + (partyOverride ? ", PARTY" : "") + (fatiguePivot ? ", PIVOT" : "") + "): " + outTracks.length() + " utw. (pula=" + candPool.size() + ")");
        return res;
    }

    public synchronized JSONObject generateAbTest(JSONObject payload, AppDatabase db) {
        JSONObject out = new JSONObject();
        if (!ready || n == 0) { try { out.put("error", "Indeks muzyczny jest pusty."); } catch (Throwable ignored) {} return out; }
        String seedId = payload.optString("current_id", ""); if (!idToIdx.containsKey(seedId)) seedId = metaList.get(0).optString("id");
        int sIdx = idToIdx.get(seedId); JSONObject seedObj = metaList.get(sIdx);
        JSONObject proP = new JSONObject();
        try { proP.put("current_id", seedId).put("current_artist", seedObj.optString("artist")).put("recent_ids", new JSONArray().put(seedId)).put("discovery", payload.optInt("discovery", 55)).put("energy", payload.optInt("energy", 65)).put("bpm_match", payload.optInt("bpm_match", 85)).put("limit", 6); } catch (Throwable ignored) {}
        JSONArray proRaw = recommendPro(proP, db).optJSONArray("tracks"), proClean = new JSONArray();
        if (proRaw != null) for (int i = 0; i < proRaw.length(); i++) try { JSONObject t = new JSONObject(proRaw.getJSONObject(i).toString()); t.put("meta_info", t.optString("reason", "")); t.remove("reason"); proClean.put(t); } catch (Throwable ignored) {}
        float[] sMert = mert[sIdx]; Integer[] order = new Integer[n]; final float[] clSc = new float[n];
        for (int i = 0; i < n; i++) { order[i] = i; clSc[i] = 0.55f * dot(mert[i], sMert) + 0.45f * popularity[i]; }
        Arrays.sort(order, (a, b) -> Float.compare(clSc[b], clSc[a]));
        JSONArray classicArr = new JSONArray();
        for (int k = 0; k < n && classicArr.length() < 6; k++) {
            int ix = order[k]; JSONObject m = metaList.get(ix); String vid = m.optString("id"); if (vid.equals(seedId)) continue;
            try { classicArr.put(new JSONObject().put("id", vid).put("title", m.optString("title")).put("artist", m.optString("artist")).put("thumb", getThumb(vid)).put("fallbackThumb", "https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg").put("meta_info", Math.round(bpm[ix]) + " BPM · " + camelot[ix] + " · pop " + Math.round(popularity[ix] * 100) + "%")); } catch (Throwable ignored) {}
        }
        String proSide = new Random().nextBoolean() ? "A" : "B";
        try { out.put("seed", seedObj).put("pro_side", proSide).put("set_a", "A".equals(proSide) ? proClean : classicArr).put("set_b", "A".equals(proSide) ? classicArr : proClean); } catch (Throwable ignored) {}
        return out;
    }

    public synchronized JSONObject getOverview() {
        JSONObject ov = new JSONObject(); JSONArray bins = new JSONArray(), cams = new JSONArray();
        int b1=0, b2=0, b3=0, b4=0, b5=0; float sb=0, se=0, sl=0; Map<String, Integer> cm = new HashMap<>();
        for (int i = 0; i < n; i++) { float b = bpm[i]; if (b<90) b1++; else if (b<110) b2++; else if (b<125) b3++; else if (b<140) b4++; else b5++; sb+=b; se+=energy[i]; sl+=loudness[i]; cm.put(camelot[i], cm.getOrDefault(camelot[i],0)+1); }
        try {
            String[] lbs = {"<90","90-109","110-124","125-139","140+"}; int[] cnts = {b1,b2,b3,b4,b5};
            for (int i=0;i<5;i++) bins.put(new JSONObject().put("label", lbs[i]).put("count", cnts[i]));
            List<Map.Entry<String, Integer>> cl = new ArrayList<>(cm.entrySet()); cl.sort((a,b)->b.getValue().compareTo(a.getValue()));
            for (int i=0;i<Math.min(6, cl.size());i++) cams.put(new JSONObject().put("code", cl.get(i).getKey()).put("count", cl.get(i).getValue()));
            ov.put("bpm_bins", bins).put("top_camelots", cams).put("avg_bpm", n>0?Math.round((sb/n)*10f)/10f:0).put("avg_energy_pct", n>0?Math.round((se/n)*100f):0).put("avg_loudness_db", n>0?Math.round((sl/n)*10f)/10f:0).put("clusters_count", clusters.size());
        } catch (Throwable ignored) {}
        return ov;
    }
}
