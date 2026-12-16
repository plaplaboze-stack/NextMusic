package com.pulsemusic.host;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.BatteryManager;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.*;
import java.text.SimpleDateFormat;
import java.util.*;
import java.util.concurrent.*;

public class BackgroundWorker {
    private final Context ctx; private final VectorEngine eng; private final AppDatabase db; private final File cfgFile;
    public final LinkedBlockingQueue<JSONObject> q = new LinkedBlockingQueue<>(1500);
    private final List<JSONObject> pendingSnap = new ArrayList<>();
    private final LinkedList<JSONObject> recentResults = new LinkedList<>(), failedItems = new LinkedList<>();
    private final Set<String> seenIds = Collections.synchronizedSet(new HashSet<>()), crawledArtists = Collections.synchronizedSet(new HashSet<>());
    private final Map<String, JSONObject> artistProgress = new LinkedHashMap<>();
    public volatile int processedCount = 0; private int unsaved = 0; private long lastPruneTs = 0L;
    public volatile String currentTrack = "", currentStage = "", pausedReason = "", lastAdded = "";
    public volatile boolean active = false, continuous = false, pausedByUser = false;
    public volatile int minBatteryPct = 20, batchSize = 5;
    public volatile String lastFmApiKey = "", communityUrl = "";
    private final Set<String> crowdEnriched = Collections.synchronizedSet(new HashSet<>());

    public BackgroundWorker(Context ctx, VectorEngine eng, AppDatabase db) {
        this.ctx = ctx.getApplicationContext(); this.eng = eng; this.db = db;
        this.cfgFile = new File(ctx.getFilesDir(), "worker_config.json");
        loadConfig();
        try { db.getWritableDatabase().delete("worker_pending", "lower(payload_json) LIKE '%sound ideas%' OR lower(payload_json) LIKE '%sound effects%'", null); } catch (Throwable ignored) {}
        for (JSONObject saved : db.loadPendingQueue()) enqueue(saved);
        new Thread(() -> { try { Thread.sleep(3500); eng.pruneUnplayedOlderThan(db, 90L * 86400L); lastPruneTs = System.currentTimeMillis() / 1000L; } catch (Throwable ignored) {} }, "PruneInit").start();
        Thread t = new Thread(this::loop, "PulseWorker"); t.setDaemon(true); t.start();
    }

    private void loadConfig() {
        try {
            if (!cfgFile.exists()) return;
            ByteArrayOutputStream bos = new ByteArrayOutputStream(); FileInputStream fis = new FileInputStream(cfgFile);
            byte[] buf = new byte[4096]; int r; while ((r = fis.read(buf)) != -1) bos.write(buf, 0, r); fis.close();
            JSONObject o = new JSONObject(bos.toString("UTF-8"));
            minBatteryPct = o.optInt("min_battery_pct", 20); batchSize = o.optInt("batch_size", 5); continuous = o.optBoolean("continuous", false); pausedByUser = o.optBoolean("paused_by_user", false);
            lastFmApiKey = o.optString("lastfm_api_key", ""); communityUrl = o.optString("community_url", "");
        } catch (Throwable ignored) {}
    }

    private void saveConfig() {
        try {
            JSONObject o = new JSONObject().put("min_battery_pct", minBatteryPct).put("batch_size", batchSize).put("continuous", continuous).put("paused_by_user", pausedByUser).put("lastfm_api_key", lastFmApiKey).put("community_url", communityUrl);
            FileOutputStream fos = new FileOutputStream(cfgFile); fos.write(o.toString().getBytes("UTF-8")); fos.close();
        } catch (Throwable ignored) {}
    }

    public void updateConfig(JSONObject p) {
        if (p.has("min_battery_pct") && !p.isNull("min_battery_pct")) { minBatteryPct = Math.max(0, Math.min(80, p.optInt("min_battery_pct"))); saveConfig(); LogBus.add("WORKER", "Prog baterii: " + minBatteryPct + "%"); }
        if (p.has("batch_size") && !p.isNull("batch_size")) { batchSize = Math.max(1, Math.min(20, p.optInt("batch_size"))); saveConfig(); LogBus.add("WORKER", "Rozmiar paczki: " + batchSize); }
        if (p.has("continuous") && !p.isNull("continuous")) { continuous = p.optBoolean("continuous"); pausedByUser = !continuous; saveConfig(); LogBus.add("WORKER", "Analiza ciagla: " + continuous); if (continuous && q.isEmpty() && checkBatteryAllowed()) new Thread(() -> smartDiscover(null, batchSize), "ContStart").start(); }
        if (p.has("lastfm_api_key")) { lastFmApiKey = p.optString("lastfm_api_key", "").trim(); saveConfig(); }
        if (p.has("community_url")) { communityUrl = p.optString("community_url", "").trim(); saveConfig(); }
        checkBatteryAllowed();
    }

    public void startWorker() {
        pausedByUser = false;
        continuous = true;
        saveConfig();
        checkBatteryAllowed();
        LogBus.add("WORKER", "Analiza uruchomiona (Start)");
        if (q.isEmpty() && checkBatteryAllowed()) {
            new Thread(() -> smartDiscover(null, batchSize), "WorkerStart").start();
        }
    }

    public void stopWorker() {
        pausedByUser = true;
        continuous = false;
        active = false;
        currentTrack = "";
        currentStage = "Zatrzymano";
        saveConfig();
        LogBus.add("WORKER", "Analiza zatrzymana (Stop)");
    }

    public int getBatteryPct() {
        try { BatteryManager bm = (BatteryManager) ctx.getSystemService(Context.BATTERY_SERVICE); if (bm != null) { int c = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY); if (c >= 0 && c <= 100) return c; } } catch (Throwable ignored) {}
        return 100;
    }
    public boolean isCharging() {
        try { Intent st = ctx.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED)); if (st != null) { int s = st.getIntExtra(BatteryManager.EXTRA_STATUS, -1); return s == BatteryManager.BATTERY_STATUS_CHARGING || s == BatteryManager.BATTERY_STATUS_FULL; } } catch (Throwable ignored) {}
        return false;
    }
    public boolean checkBatteryAllowed() {
        int pct = getBatteryPct();
        if (!isCharging() && minBatteryPct > 0 && pct < minBatteryPct) { pausedReason = "Wstrzymano (bateria " + pct + "% < " + minBatteryPct + "%)"; return false; }
        pausedReason = ""; return true;
    }

    public void enqueue(JSONObject tr) {
        String vid = tr.optString("id", tr.optString("video_id", ""));
        if (vid.isEmpty() || AudioAnalyzer.isBadSfx(tr.optString("artist"), tr.optString("title")) || seenIds.contains(vid)) return;
        // Kolejnosc: najpierw probujemy wrzucic do kolejki, dopiero potem oznaczamy jako widziany.
        // Wczesniej seenIds.add() bylo PRZED q.offer(), wiec przy pelnej kolejce (1500) utwor
        // byl oznaczany jako przetworzony, ale nigdy nie trafial do analizy ani do DB.
        if (!q.offer(tr)) return;
        seenIds.add(vid);
        db.queueDb("add", vid, tr);
        synchronized (pendingSnap) {
            try { pendingSnap.add(new JSONObject().put("id", vid).put("title", tr.optString("title")).put("artist", tr.optString("artist", "Nieznany")).put("thumb", tr.optString("thumb")).put("source", tr.optString("_source_tag", "odkrywanie"))); } catch (Throwable ignored) {}
        }
    }

    public void checkFavoriteArtist(String artistName) {
        if (artistName == null) return; String ak = artistName.toLowerCase().trim();
        if (ak.isEmpty() || ak.equals("nieznany") || crawledArtists.contains(ak)) return;
        int[] st = db.checkOrMarkArtist("check", artistName);
        if (st[1] == 1) { crawledArtists.add(ak); return; }
        if (st[0] >= 15) {
            crawledArtists.add(ak); LogBus.add("WORKER", "Polubiles " + st[0] + " utworow " + artistName + " -> pobieram dyskografie!");
            new Thread(() -> crawlFullArtist(artistName, "")).start();
        }
    }

    public int crawlFullArtist(String artistName, String browseId) {
        if (!checkBatteryAllowed()) return 0;
        String ak = artistName.toLowerCase().trim(); crawledArtists.add(ak);
        try {
            JSONObject panel = YtmClient.getArtistPanel(artistName, browseId, db, eng);
            String rName = panel.optString("name", artistName); List<JSONObject> col = new ArrayList<>(); Set<String> sv = new HashSet<>();
            JSONArray songs = panel.optJSONArray("songs");
            if (songs != null) for (int i = 0; i < songs.length(); i++) { JSONObject s = songs.optJSONObject(i); if (s == null) continue; String vid = s.optString("id"); if (!vid.isEmpty() && sv.add(vid)) { s.put("_from_full_artist", ak).put("_source_tag", "dyskografia: " + rName); col.add(s); } }
            JSONArray albs = panel.optJSONArray("albums");
            if (albs != null) for (int i = 0; i < Math.min(12, albs.length()); i++) {
                JSONObject alb = YtmClient.getAlbumTracks(albs.optJSONObject(i).optString("browseId")), atr = null;
                JSONArray atrA = alb.optJSONArray("tracks");
                if (atrA != null) for (int j = 0; j < atrA.length(); j++) { JSONObject s = atrA.optJSONObject(j); if (s == null) continue; String vid = s.optString("id"); if (!vid.isEmpty() && sv.add(vid)) { s.put("artist", rName).put("_from_full_artist", ak).put("_source_tag", "dyskografia: " + rName); col.add(s); } }
            }
            int added = 0;
            for (JSONObject c : col) { String vid = c.optString("id"); if (!eng.idToIdx.containsKey(vid) && !seenIds.contains(vid)) { enqueue(c); added++; } }
            synchronized (artistProgress) { artistProgress.put(ak, new JSONObject().put("name", rName).put("total", added).put("done", 0)); }
            db.checkOrMarkArtist("mark_crawled", rName); LogBus.add("WORKER", "Dyskografia " + rName + ": +" + added + " utw.");
            return added;
        } catch (Throwable e) { LogBus.add("ERR", "Dyskografia blad: " + e.getMessage()); return 0; }
    }

    public int smartDiscover(JSONObject seedTrack, Integer customCount) {
        int target = customCount != null ? customCount : batchSize;
        if (!checkBatteryAllowed()) return 0;
        JSONObject ctxDb = db.getTasteContext();
        Set<String> banned = new HashSet<>();
        JSONArray bArr = ctxDb.optJSONArray("banned_artists");
        if (bArr != null) for (int i = 0; i < bArr.length(); i++) banned.add(bArr.optString(i).toLowerCase());

        List<JSONObject> seeds = new ArrayList<>();
        Set<String> seedSeen = new HashSet<>();
        if (seedTrack != null && !seedTrack.optString("id").isEmpty()) {
            seeds.add(seedTrack);
            seedSeen.add(seedTrack.optString("id"));
        }

        List<JSONObject> poolSeeds = new ArrayList<>();
        try {
            for (String[] re : db.getRecentEventsForRec()) {
                if (re[0] != null && !re[0].isEmpty() && !re[1].startsWith("skip_")) {
                    Integer ix = eng.idToIdx.get(re[0]);
                    if (ix != null) poolSeeds.add(eng.metaList.get(ix));
                }
            }
        } catch (Throwable ignored) {}

        JSONArray top = ctxDb.optJSONArray("top_tracks");
        if (top != null) for (int i = 0; i < top.length(); i++) {
            JSONObject o = top.optJSONObject(i);
            if (o != null) poolSeeds.add(o);
        }

        if (eng.ready && eng.n > 0) {
            synchronized (eng) {
                List<JSONObject> realSeeds = new ArrayList<>();
                for (int i = 0; i < eng.n; i++) {
                    JSONObject mo = eng.metaList.get(i);
                    if (eng.isSeed[i] && !AudioAnalyzer.isBadSfx(mo.optString("artist"), mo.optString("title"))) realSeeds.add(mo);
                }
                List<JSONObject> srcList = !realSeeds.isEmpty() ? realSeeds : eng.metaList;
                Random rnd = new Random();
                for (int k = 0; k < Math.min(10, srcList.size()); k++) {
                    JSONObject pick = srcList.get(rnd.nextInt(srcList.size()));
                    if (!AudioAnalyzer.isBadSfx(pick.optString("artist"), pick.optString("title"))) poolSeeds.add(pick);
                }
            }
        }

        Collections.shuffle(poolSeeds);
        for (JSONObject o : poolSeeds) {
            String id = o.optString("id", o.optString("video_id", ""));
            if (!id.isEmpty() && seedSeen.add(id)) seeds.add(o);
        }

        int added = 0;
        for (int i = 0; i < Math.min(12, seeds.size()) && added < target; i++) {
            JSONObject sd = seeds.get(i);
            String svid = sd.optString("id", sd.optString("video_id"));
            List<JSONObject> wp = YtmClient.getWatchPlaylist(svid, 20);
            Collections.shuffle(wp);
            for (JSONObject item : wp) {
                String vid = item.optString("id"), art = item.optString("artist", "Nieznany").toLowerCase();
                if (vid.isEmpty() || eng.idToIdx.containsKey(vid) || seenIds.contains(vid) || banned.contains(art) || AudioAnalyzer.isBadSfx(art, item.optString("title"))) continue;
                try {
                    String t = sd.optString("title", "");
                    item.put("_parent_id", svid).put("_source_tag", "z: " + t.substring(0, Math.min(14, t.length())));
                } catch (Throwable ignored) {}
                enqueue(item);
                added++;
                if (added >= target) break;
            }
        }

        // Gdy radio dla ziarna ma już wszystko w indeksie, spróbuj przez panel artysty
        if (added < target && !seeds.isEmpty()) {
            for (int i = 0; i < Math.min(3, seeds.size()) && added < target; i++) {
                String artName = seeds.get(i).optString("artist", "").trim();
                if (artName.isEmpty() || "Nieznany".equalsIgnoreCase(artName) || banned.contains(artName.toLowerCase())) continue;
                try {
                    JSONObject panel = YtmClient.getArtistPanel(artName, "", db, eng);
                    JSONArray songs = panel.optJSONArray("songs");
                    if (songs != null) {
                        for (int j = 0; j < songs.length() && added < target; j++) {
                            JSONObject item = songs.optJSONObject(j);
                            if (item == null) continue;
                            String vid = item.optString("id");
                            if (vid.isEmpty() || eng.idToIdx.containsKey(vid) || seenIds.contains(vid) || AudioAnalyzer.isBadSfx(item.optString("artist"), item.optString("title"))) continue;
                            item.put("_source_tag", "art: " + artName.substring(0, Math.min(12, artName.length())));
                            enqueue(item);
                            added++;
                        }
                    }
                } catch (Throwable ignored) {}
            }
        }

        if (added > 0) LogBus.add("WORKER", "Odkryto +" + added + " nowych (kolejka=" + q.size() + ")");
        return added;
    }

    private void loop() {
        while (true) {
            try {
                long nowPrune = System.currentTimeMillis() / 1000L;
                if (nowPrune - lastPruneTs >= 21600L) {
                    lastPruneTs = nowPrune;
                    eng.pruneUnplayedOlderThan(db, 90L * 86400L);
                }
                if (pausedByUser) {
                    active = false; currentTrack = ""; currentStage = "Zatrzymano";
                    if (unsaved > 0) { eng.persist(); unsaved = 0; }
                    Thread.sleep(1000);
                    continue;
                }
                JSONObject tr = q.poll(2, TimeUnit.SECONDS);
                if (pausedByUser && tr != null) { q.offer(tr); continue; }
                if (tr == null) {
                    if (continuous && !pausedByUser && checkBatteryAllowed() && eng.n < 10000) {
                        int added = smartDiscover(null, batchSize);
                        if (added == 0) Thread.sleep(6000);
                    } else {
                        active = false; currentTrack = ""; currentStage = "";
                        if (unsaved > 0) { eng.persist(); unsaved = 0; }
                    }
                    continue;
                }
                String vid = tr.optString("id", tr.optString("video_id"));
                synchronized (pendingSnap) {
                    for (int i = 0; i < pendingSnap.size(); i++)
                        if (vid.equals(pendingSnap.get(i).optString("id"))) { pendingSnap.remove(i); break; }
                }
                db.queueDb("del", vid, null);
                active = true; currentTrack = tr.optString("artist") + " - " + tr.optString("title"); currentStage = "Oczekiwanie...";
                boolean lp = false;
                while (!checkBatteryAllowed() && !pausedByUser) {
                    currentStage = pausedReason;
                    if (!lp) { LogBus.add("WORKER", pausedReason); lp = true; }
                    Thread.sleep(5000);
                }
                if (pausedByUser) continue;
                processOne(tr);
                String ak = tr.optString("_from_full_artist", "");
                if (!ak.isEmpty()) synchronized (artistProgress) {
                    JSONObject pr = artistProgress.get(ak);
                    if (pr != null) try { pr.put("done", pr.optInt("done") + 1); } catch (Throwable ignored) {}
                }
                if (q.isEmpty()) {
                    if (continuous && !pausedByUser && checkBatteryAllowed() && eng.n < 10000 && smartDiscover(null, batchSize) > 0) continue;
                    active = false; currentTrack = ""; currentStage = "";
                    if (unsaved > 0) { eng.persist(); unsaved = 0; }
                }
                Thread.sleep(700);
            } catch (Throwable e) { LogBus.add("ERR", "Worker: " + e.getMessage()); }
        }
    }

    private void processOne(JSONObject tr) {
        String vid = tr.optString("id", tr.optString("video_id")); if (vid.isEmpty() || eng.idToIdx.containsKey(vid)) return;
        String label = tr.optString("artist") + " - " + tr.optString("title");
        currentStage = "Szukanie probki audio..."; String[] prev = AudioAnalyzer.findPreview(tr.optString("artist"), tr.optString("title"));
        if (prev == null) { addFail(vid, tr, "Brak probki w Deezer/iTunes"); return; }
        currentStage = "Dekodowanie audio (Android MediaCodec)..."; float[] pcm = AudioAnalyzer.decodePreviewTo24k(ctx, prev[0]);
        if (pcm == null || pcm.length < 24000 * 5) { addFail(vid, tr, "Krotka lub bledna probka"); return; }
        currentStage = "Analiza DSP (MFCC + Chroma + BPM + Camelot)..."; Object[] dj = AudioAnalyzer.analyzeDj(pcm);
        float bpm = (Float) dj[0], energy = (Float) dj[2], loud = (Float) dj[3], pop = Float.parseFloat(prev[1]); String cam = (String) dj[1];
        float bright = dj.length > 4 ? (Float) dj[4] : 0.5f, vocal = dj.length > 5 ? (Float) dj[5] : 0.5f, perc = dj.length > 6 ? (Float) dj[6] : 0.5f;
        float dynVar = dj.length > 7 ? (Float) dj[7] : 0.4f;
        float[] mfcc = dj.length > 8 ? (float[]) dj[8] : null;
        float[] chroma = dj.length > 9 ? (float[]) dj[9] : null;
        try {
            tr.put("brightness", Math.round(bright * 1000f) / 1000f)
              .put("vocalness", Math.round(vocal * 1000f) / 1000f)
              .put("percussive", Math.round(perc * 1000f) / 1000f)
              .put("dyn_var", Math.round(dynVar * 1000f) / 1000f)
              .put("added_ts", System.currentTimeMillis() / 1000L);
            JSONArray dspArr = new JSONArray();
            if (mfcc != null) for (float v : mfcc) dspArr.put(Math.round(v * 10000f) / 10000f);
            if (chroma != null) for (float v : chroma) dspArr.put(Math.round(v * 10000f) / 10000f);
            if (dspArr.length() >= 12) tr.put("dsp_vec", dspArr);
        } catch (Throwable ignored) {}

        currentStage = "Synteza przestrzeni akustycznej...";
        float[][] vecs = eng.synthesizeAcousticVectors(tr, bpm, cam, energy, loud, bright, vocal, perc, mfcc, chroma);
        currentStage = "Zapis wektorow...";
        int[] cl = eng.appendTrack(tr, vecs[0], vecs[1], vecs[2], vecs[3], bpm, cam, energy, loud, pop);
        db.registerIndexedTrack(tr, tr.optLong("added_ts", System.currentTimeMillis() / 1000L));
        processedCount++; unsaved++; lastAdded = label;
        try {
            JSONObject res = new JSONObject().put("id", vid).put("title", tr.optString("title")).put("artist", tr.optString("artist", "Nieznany")).put("thumb", tr.optString("thumb")).put("bpm", Math.round(bpm * 10.0) / 10.0).put("camelot", cam).put("energy_pct", Math.round(energy * 100f)).put("loudness_db", Math.round(loud * 10.0) / 10.0).put("popularity_pct", Math.round(pop * 100f)).put("mode", "Natywny DSP (MFCC + Chroma + Camelot)").put("cluster_num", cl[0]).put("cluster_pct", cl[1]).put("time_str", new SimpleDateFormat("HH:mm:ss", Locale.US).format(new Date()));
            synchronized (recentResults) { recentResults.addFirst(res); while (recentResults.size() > 60) recentResults.removeLast(); }
        } catch (Throwable ignored) {}
        LogBus.add("WORKER", "Dodano (DSP): " + label + " [" + Math.round(bpm) + " BPM, " + cam + "]");
        enrichCrowdAsync(vid, tr.optString("artist"), tr.optString("title"));
        if (unsaved >= 2) { eng.persist(); unsaved = 0; }
    }

    private void addFail(String vid, JSONObject tr, String reason) {
        try {
            JSONObject f = new JSONObject().put("id", vid).put("title", tr.optString("title")).put("artist", tr.optString("artist")).put("reason", reason).put("time", new SimpleDateFormat("HH:mm:ss", Locale.US).format(new Date()));
            synchronized (failedItems) { failedItems.addFirst(f); while (failedItems.size() > 30) failedItems.removeLast(); }
        } catch (Throwable ignored) {}
    }

    public void enrichCrowdAsync(final String vid, final String artist, final String title) {
        if (vid == null || vid.isEmpty() || vid.startsWith("local_") || !crowdEnriched.add(vid)) return;
        Thread t = new Thread(() -> {
            try {
                // 1. YTM Radio "Nastepne" (madrosc tlumu YouTube Music)
                List<JSONObject> wp = YtmClient.getWatchPlaylist(vid, 20);
                if (!wp.isEmpty()) {
                    List<String> tids = new ArrayList<>();
                    for (JSONObject w : wp) { String id = w.optString("id"); if (!id.isEmpty()) tids.add(id); }
                    db.saveCrowdLinks(vid, tids, "ytm_next", 0.90f);
                }

                // 2. Publiczne playlisty spolecznosciowe YTM (co-occurrence)
                String artKey = artist == null ? "" : artist.toLowerCase().trim();
                if (!artKey.isEmpty() && !"nieznany".equals(artKey) && crowdEnriched.add("pl:" + artKey)) {
                    List<List<String>> pls = YtmClient.fetchCommunityPlaylistTracks(artist + " " + title, 2);
                    for (List<String> plVids : pls) db.savePlaylistCooccurrence(plVids, "ytm_pl");
                }

                // 3. MusicBrainz / ListenBrainz (+ opcjonalny Last.fm)
                if (!db.hasTrackCrowdTags(vid)) {
                    String[] lb = YtmClient.fetchListenBrainzAndLastFmCrowd(artist, title, lastFmApiKey);
                    db.saveTrackCrowdTags(vid, lb[0], lb[1]);
                    if (!lb[1].isEmpty() && !artKey.isEmpty()) {
                        db.saveArtistRelations(artist, Arrays.asList(lb[1].split(",")));
                    }
                }

                // 4. Opcjonalny wspolny serwer spolecznosci
                if (!communityUrl.isEmpty()) {
                    List<String> comm = YtmClient.fetchCommunityTransitions(communityUrl, vid);
                    if (!comm.isEmpty()) db.saveCrowdLinks(vid, comm, "cloud", 0.95f);
                }
            } catch (Throwable ignored) {}
        }, "CrowdEnrich");
        t.setDaemon(true);
        t.start();
    }

    public void pushOutcomeToCommunityAsync(final String prevVid, final String currVid, final String evType) {
        if (communityUrl.isEmpty() || prevVid == null || currVid == null || prevVid.isEmpty() || currVid.isEmpty()) return;
        final double rw = ("complete".equals(evType) || "seek_back".equals(evType)) ? 1.0 : (("skip_early".equals(evType) || "skip_dislike".equals(evType)) ? -1.0 : 0.0);
        if (rw == 0.0) return;
        Thread t = new Thread(() -> YtmClient.pushCommunityTransition(communityUrl, prevVid, currVid, rw), "CrowdPush");
        t.setDaemon(true);
        t.start();
    }

    public JSONObject getStatus() {
        JSONObject o = new JSONObject();
        try {
            o.put("active", active).put("current_track", currentTrack).put("current_stage", currentStage).put("queue_size", q.size()).put("processed_session", processedCount).put("total_index", eng.ready ? eng.n : 0).put("onnx_active", false).put("paused_reason", pausedReason).put("last_added", lastAdded).put("batch_size", batchSize).put("min_battery_pct", minBatteryPct).put("continuous", continuous).put("battery_pct", getBatteryPct()).put("battery_charging", isCharging());
            JSONArray ap = new JSONArray(); synchronized (artistProgress) { for (JSONObject v : artistProgress.values()) ap.put(v); } o.put("artist_progress", ap);
        } catch (Throwable ignored) {}
        return o;
    }

    public JSONObject getAnalysisDetails() {
        JSONObject out = new JSONObject();
        try {
            out.put("status", getStatus());
            JSONArray pArr = new JSONArray(); synchronized (pendingSnap) { for (int i = 0; i < Math.min(40, pendingSnap.size()); i++) pArr.put(pendingSnap.get(i)); } out.put("pending", pArr);
            JSONArray rArr = new JSONArray(); Set<String> seenR = new HashSet<>();
            synchronized (recentResults) { for (JSONObject r : recentResults) { rArr.put(r); seenR.add(r.optString("id")); } }
            if (rArr.length() < 12 && eng.ready) synchronized (eng) {
                for (int idx = eng.n - 1; idx >= Math.max(0, eng.n - 25); idx--) {
                    JSONObject m = eng.metaList.get(idx); String vid = m.optString("id"); if (seenR.contains(vid)) continue;
                    rArr.put(new JSONObject().put("id", vid).put("title", m.optString("title")).put("artist", m.optString("artist")).put("thumb", eng.getThumb(vid)).put("bpm", Math.round(eng.bpm[idx] * 10f) / 10f).put("camelot", eng.camelot[idx]).put("energy_pct", Math.round(eng.energy[idx] * 100f)).put("loudness_db", Math.round(eng.loudness[idx] * 10f) / 10f).put("popularity_pct", Math.round(eng.popularity[idx] * 100f)).put("mode", eng.isSeed[idx] ? "Ziarno + Indeks PRO" : "Indeks PRO").put("cluster_num", 1).put("cluster_pct", 85).put("time_str", "Indeks"));
                }
            }
            out.put("recent_analyzed", rArr);
            JSONArray fArr = new JSONArray(); synchronized (failedItems) { for (JSONObject f : failedItems) fArr.put(f); }
            out.put("failed", fArr).put("overview", eng.getOverview()).put("favorite_candidates", db.getFavoriteCandidates());
        } catch (Throwable ignored) {}
        return out;
    }
}
