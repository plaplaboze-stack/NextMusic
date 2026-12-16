package com.pulsemusic.host;

import android.content.Context;
import android.os.Environment;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.*;
import java.net.*;
import java.util.*;
import java.util.concurrent.*;

public class LocalServer {
    private static LocalServer instance;
    private final Context ctx; public final AppDatabase db; public final VectorEngine engine; public final BackgroundWorker worker;
    private final File sessionCacheFile; private ServerSocket serverSocket;
    private volatile String lastPlayedCrowdVid = "", prevPlayedCrowdVid = "";
    private final ExecutorService pool = Executors.newFixedThreadPool(10);

    public static synchronized LocalServer ensureStarted(Context ctx) {
        if (instance == null) instance = new LocalServer(ctx.getApplicationContext());
        return instance;
    }

    private LocalServer(Context ctx) {
        this.ctx = ctx; this.db = AppDatabase.get(ctx); this.engine = new VectorEngine(ctx); this.worker = new BackgroundWorker(ctx, engine, db);
        this.sessionCacheFile = new File(ctx.getFilesDir(), "yt_session_cache.json");
        copyAssetIfMissing("yt_session_cache.json", sessionCacheFile);
        Thread t = new Thread(this::runServer, "PulseHttp"); t.setDaemon(true); t.start();
    }

    private void copyAssetIfMissing(String name, File dest) {
        if (dest.exists() && dest.length() > 0) return;
        try { InputStream is = ctx.getAssets().open(name); FileOutputStream fos = new FileOutputStream(dest); byte[] b = new byte[8192]; int r; while ((r = is.read(b)) != -1) fos.write(b, 0, r); fos.close(); is.close(); } catch (Throwable ignored) {}
    }

    private void runServer() {
        for (int i = 0; i < 5; i++) {
            try {
                serverSocket = new ServerSocket(); serverSocket.setReuseAddress(true);
                serverSocket.bind(new InetSocketAddress("127.0.0.1", 8000));
                LogBus.add("SYS", "Serwer APK dziala na localhost:8000");
                while (!serverSocket.isClosed()) { Socket s = serverSocket.accept(); pool.submit(() -> handle(s)); }
                return;
            } catch (Throwable e) {
                LogBus.add("ERR", "Port 8000 zajety: " + e.getMessage());
                try { Thread.sleep(1000); } catch (InterruptedException ignored) {}
            }
        }
    }

    private String readLine(InputStream is) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream(); int b;
        while ((b = is.read()) != -1) { if (b == '\n') break; if (b != '\r') bos.write(b); }
        return (b == -1 && bos.size() == 0) ? null : bos.toString("UTF-8");
    }

    private Map<String, String> parseQuery(String q) {
        Map<String, String> map = new HashMap<>(); if (q == null || q.isEmpty()) return map;
        for (String pair : q.split("&")) { int eq = pair.indexOf('='); try { if (eq > 0) map.put(URLDecoder.decode(pair.substring(0, eq), "UTF-8"), URLDecoder.decode(pair.substring(eq + 1), "UTF-8")); } catch (Throwable ignored) {} }
        return map;
    }

    private void handle(Socket sock) {
        try {
            sock.setSoTimeout(30000); InputStream is = sock.getInputStream(); OutputStream os = sock.getOutputStream();
            String reqLine = readLine(is); if (reqLine == null || reqLine.isEmpty()) { sock.close(); return; }
            String[] parts = reqLine.split(" "); String method = parts.length > 0 ? parts[0] : "GET", fullTarget = parts.length > 1 ? parts[1] : "/";
            Map<String, String> hdrs = new HashMap<>(); String hl;
            while ((hl = readLine(is)) != null && !hl.isEmpty()) { int col = hl.indexOf(':'); if (col > 0) hdrs.put(hl.substring(0, col).trim().toLowerCase(), hl.substring(col + 1).trim()); }
            int cl = 0; try { if (hdrs.containsKey("content-length")) cl = Integer.parseInt(hdrs.get("content-length")); } catch (Throwable ignored) {}
            byte[] bodyBytes = new byte[Math.max(0, Math.min(cl, 8 * 1024 * 1024))]; int off = 0;
            while (off < bodyBytes.length) { int r = is.read(bodyBytes, off, bodyBytes.length - off); if (r == -1) break; off += r; }
            String bodyStr = bodyBytes.length > 0 ? new String(bodyBytes, "UTF-8") : "{}";
            int qi = fullTarget.indexOf('?'); String path = qi >= 0 ? fullTarget.substring(0, qi) : fullTarget;
            Map<String, String> qs = parseQuery(qi >= 0 ? fullTarget.substring(qi + 1) : "");

            if ("OPTIONS".equals(method)) { sendBytes(os, 200, "text/plain", new byte[0]); sock.close(); return; }
            if ("GET".equals(method)) {
                if ("/api/health".equals(path)) sendJson(os, new JSONObject().put("ok", true).put("pro_ready", engine.ready).put("index_tracks", engine.n).put("standalone_apk", true));
                else if ("/api/stats".equals(path)) sendJson(os, db.getStats(engine, worker));
                else if ("/api/ai-inspector".equals(path)) sendJson(os, db.getAiInspector(engine, worker));
                else if ("/api/analysis-details".equals(path)) sendJson(os, worker.getAnalysisDetails());
                else if ("/api/worker-status".equals(path)) sendJson(os, worker.getStatus());
                else if ("/api/logs".equals(path)) sendJson(os, new JSONObject().put("lines", new JSONArray(LogBus.getAll())));
                else if ("/api/recap".equals(path)) sendJson(os, db.getRecap(qs.getOrDefault("period", "week"), engine));
                else if ("/api/session-cache".equals(path)) { if (sessionCacheFile.exists()) sendBytes(os, 200, "application/json; charset=utf-8", readFileBytes(sessionCacheFile)); else sendJson(os, new JSONObject()); }
                else if ("/api/lyrics".equals(path)) sendJson(os, YtmClient.getLyrics(qs.getOrDefault("artist", ""), qs.getOrDefault("title", ""), qs.getOrDefault("video_id", ""), db));
                else if ("/api/search-ytm".equals(path)) sendJson(os, YtmClient.searchYtm(qs.getOrDefault("q", ""), engine));
                else if ("/api/artist".equals(path)) sendJson(os, YtmClient.getArtistPanel(qs.getOrDefault("name", ""), qs.getOrDefault("browse_id", ""), db, engine));
                else if ("/api/album".equals(path)) sendJson(os, YtmClient.getAlbumTracks(qs.getOrDefault("browse_id", ""), engine));
                else if ("/api/thumb".equals(path)) { Object[] th = YtmClient.fetchThumb(ctx, qs.getOrDefault("id", ""), qs.getOrDefault("u", "")); if (th == null) sendJson(os, new JSONObject().put("error", "404"), 404); else sendBytes(os, 200, (String) th[0], (byte[]) th[1]); }
                else if ("/api/local-tracks".equals(path)) sendJson(os, new JSONObject().put("tracks", listLocalAudio()));
                else if ("/api/local-file".equals(path)) {
                    // Bylo: dowolny path z query -> odczyt dowolnego pliku na urzadzeniu.
                    // Teraz: tylko katalogi muzyki publicznej.
                    String rawPath = qs.getOrDefault("path", "");
                    File lf = resolveAllowedLocalFile(rawPath);
                    if (lf == null) sendBytes(os, 404, "text/plain", "404".getBytes("UTF-8"));
                    else serveLocalAudioFile(os, lf.getAbsolutePath(), hdrs.get("range"));
                }
                else if ("/api/yt-audio".equals(path)) serveYtAudioStream(os, qs.getOrDefault("id", ""), hdrs.get("range"));
                else if ("/api/track-beats".equals(path)) sendJson(os, getTrackBeatsPayload(qs.getOrDefault("id", ""), qs.getOrDefault("artist", ""), qs.getOrDefault("title", ""), qs.getOrDefault("url", "")));
                else if ("/api/native-player/state".equals(path)) sendJson(os, MediaKeepAliveService.getPlaybackSnapshot());
                else if ("/api/reload-index".equals(path)) sendJson(os, new JSONObject().put("ok", engine.load()).put("index_tracks", engine.n));
                else if ("/api/playlists/custom".equals(path)) sendJson(os, new JSONObject().put("playlists", db.getCustomPlaylists()));
                else if ("/api/analyzed-artists".equals(path)) sendJson(os, getAnalyzedArtistsPayload());
                else if ("/api/artists/search".equals(path)) sendJson(os, searchArtistsPayload(qs.getOrDefault("q", "")));
                else if ("/api/index/search".equals(path)) {
                    String q = qs.getOrDefault("q", "").trim().toLowerCase();
                    JSONArray arr = new JSONArray();
                    if (engine.ready) synchronized (engine) {
                        for (int i = 0; i < engine.n && arr.length() < 35; i++) {
                            JSONObject m = engine.metaList.get(i);
                            String t = m.optString("title", ""), a = m.optString("artist", "");
                            if (q.isEmpty() || t.toLowerCase().contains(q) || a.toLowerCase().contains(q)) {
                                String vid = m.optString("id");
                                arr.put(new JSONObject().put("id", vid).put("title", t).put("artist", a)
                                    .put("thumb", engine.getThumb(vid)).put("fallbackThumb", "https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg")
                                    .put("bpm", Math.round(engine.bpm[i])).put("camelot", engine.camelot[i]));
                            }
                        }
                    }
                    sendJson(os, new JSONObject().put("tracks", arr));
                }
                else serveAsset(os, path);
            } else if ("POST".equals(method)) {
                JSONObject payload = bodyStr.trim().isEmpty() ? new JSONObject() : new JSONObject(bodyStr);
                if ("/api/event".equals(path)) {
                    String finalEv = db.recordEvent(payload), vid = payload.optString("video_id", "");
                    if (!vid.isEmpty() && ("play_start".equals(finalEv) || "manual_play".equals(finalEv))) {
                        if (!vid.equals(lastPlayedCrowdVid)) { prevPlayedCrowdVid = lastPlayedCrowdVid; lastPlayedCrowdVid = vid; }
                        worker.enrichCrowdAsync(vid, payload.optString("artist"), payload.optString("title"));
                    }
                    if (!vid.isEmpty() && !prevPlayedCrowdVid.isEmpty() && ("complete".equals(finalEv) || "seek_back".equals(finalEv) || "skip_early".equals(finalEv) || "skip_dislike".equals(finalEv))) {
                        worker.pushOutcomeToCommunityAsync(prevPlayedCrowdVid, vid, finalEv);
                    }
                    if (!vid.isEmpty() && ("manual_play".equals(finalEv) || "play_start".equals(finalEv) || "queue_add".equals(finalEv) || "like".equals(finalEv) || "save".equals(finalEv))) {
                        JSONObject tr = new JSONObject().put("id", vid).put("title", payload.optString("title")).put("artist", payload.optString("artist")).put("thumb", payload.optString("thumb"));
                        worker.enqueue(tr); worker.checkFavoriteArtist(payload.optString("artist"));
                        if (worker.q.size() < 2) new Thread(() -> worker.smartDiscover(tr, null)).start();
                    }
                    sendJson(os, new JSONObject().put("ok", true).put("stats", db.getStats(engine, worker)));
                } else if ("/api/recommend".equals(path)) sendJson(os, recommendWithOnlineFallback(payload));
                else if ("/api/seeds".equals(path)) sendJson(os, new JSONObject().put("ok", true).put("total_tracks", db.saveSeeds(payload)));
                else if ("/api/worker-config".equals(path)) { worker.updateConfig(payload); sendJson(os, new JSONObject().put("ok", true).put("stats", db.getStats(engine, worker))); }
                else if ("/api/discover-now".equals(path)) { Integer c = payload.has("count") ? payload.optInt("count") : null; sendJson(os, new JSONObject().put("ok", true).put("queued", worker.smartDiscover(payload.optJSONObject("seed"), c)).put("stats", db.getStats(engine, worker))); }
                else if ("/api/worker/flush".equals(path)) { engine.buildTasteClusters(); engine.persist(); sendJson(os, new JSONObject().put("ok", true).put("clusters", engine.clusters.size())); }
                else if ("/api/worker/start".equals(path)) { worker.startWorker(); sendJson(os, new JSONObject().put("ok", true).put("stats", db.getStats(engine, worker))); }
                else if ("/api/worker/stop".equals(path)) { worker.stopWorker(); sendJson(os, new JSONObject().put("ok", true).put("stats", db.getStats(engine, worker))); }
                else if ("/api/native-player/cmd".equals(path)) { MediaKeepAliveService.handleControlFromServer(ctx, payload); sendJson(os, new JSONObject().put("ok", true)); }
                else if ("/api/ytm-history/sync".equals(path)) { final String hv = payload.optString("video_id", ""), hck = payload.optString("cookies", ""); final double hsec = payload.optDouble("watch_sec", 15.0); pool.submit(() -> YtmClient.reportYtMusicHistory(hv, hck, hsec)); sendJson(os, new JSONObject().put("ok", true)); }
                else if ("/api/logs/clear".equals(path)) { LogBus.clear(); sendJson(os, new JSONObject().put("ok", true)); }
                else if ("/api/translate".equals(path)) sendJson(os, new JSONObject().put("translated", YtmClient.translateLines(payload.optJSONArray("lines"), payload.optString("target", "pl"))));
                else if ("/api/artist/analyze-all".equals(path)) { String an = payload.optString("name"), bid = payload.optString("browse_id"); new Thread(() -> worker.crawlFullArtist(an, bid)).start(); sendJson(os, new JSONObject().put("ok", true)); }
                else if ("/api/queue/save".equals(path)) { String qn = payload.optString("name", "Kolejka APK"); JSONArray qt = payload.optJSONArray("tracks"); db.saveQueueSnapshot(qn, qt != null ? qt.toString() : "[]"); sendJson(os, new JSONObject().put("ok", true).put("name", qn)); }
                else if ("/api/ab-test".equals(path)) sendJson(os, engine.generateAbTest(payload, db));
                else if ("/api/ab-vote".equals(path)) { db.saveAbVote(payload.optString("seed_id"), payload.optString("winner"), payload.optString("pro_side")); sendJson(os, new JSONObject().put("ok", true).put("phase5", db.getPhase5Metrics(engine))); }
                else if ("/api/session-cache".equals(path)) { FileOutputStream fos = new FileOutputStream(sessionCacheFile); fos.write(bodyStr.getBytes("UTF-8")); fos.close(); sendJson(os, new JSONObject().put("ok", true)); }
                else if ("/api/session-cache/clear".equals(path)) { if (sessionCacheFile.exists()) sessionCacheFile.delete(); sendJson(os, new JSONObject().put("ok", true)); }
                else if ("/api/playlists/custom".equals(path)) {
                    String pid = payload.optString("id", "pl_" + System.currentTimeMillis());
                    JSONArray trs = payload.optJSONArray("tracks");
                    db.saveCustomPlaylist(pid, payload.optString("title", "Nowa playlista"), payload.optString("description", ""), payload.optString("privacy", "private"), payload.optString("yt_id", ""), trs != null ? trs.toString() : "[]");
                    sendJson(os, new JSONObject().put("ok", true).put("id", pid));
                } else if ("/api/playlists/custom/delete".equals(path)) {
                    db.deleteCustomPlaylist(payload.optString("id", ""));
                    sendJson(os, new JSONObject().put("ok", true));
                } else sendJson(os, new JSONObject().put("error", "404"), 404);
            }
            sock.close();
        } catch (Throwable ignored) { try { sock.close(); } catch (Throwable ignored2) {} }
    }



    private final Map<String, Object> audioFileLocks = new HashMap<>();

    private Object getAudioLock(String vid) {
        synchronized (audioFileLocks) {
            Object lk = audioFileLocks.get(vid);
            if (lk == null) { lk = new Object(); audioFileLocks.put(vid, lk); }
            return lk;
        }
    }

    private File ensureYtAudioCached(String rawVid) {
        String vid = rawVid == null ? "" : rawVid.replaceAll("[^a-zA-Z0-9_-]", "");
        if (vid.isEmpty()) return null;
        File doneFile = new File(ctx.getCacheDir(), "yt_" + vid + ".done");
        File cacheFile = new File(ctx.getCacheDir(), "yt_" + vid + ".audio");
        if (doneFile.exists() && cacheFile.exists() && cacheFile.length() > 16384) return cacheFile;

        synchronized (getAudioLock(vid)) {
            if (doneFile.exists() && cacheFile.exists() && cacheFile.length() > 16384) return cacheFile;
            YtmClient.StreamInfo si = YtmClient.resolveAudioStream(vid);
            if (si == null || si.url == null) return null;

            File tmp = new File(ctx.getCacheDir(), "yt_" + vid + ".tmp");
            for (int attempt = 0; attempt < 2; attempt++) {
                try {
                    FileOutputStream fos = new FileOutputStream(tmp);
                    long offset = 0L;
                    long totalKnown = si.contentLength;
                    long chunk = 1048576L;
                    boolean ok = true;
                    while (offset < 35_000_000L) {
                        long end = totalKnown > 0 ? Math.min(totalKnown - 1, offset + chunk - 1) : (offset + chunk - 1);
                        HttpURLConnection c = (HttpURLConnection) new URL(si.url).openConnection();
                        c.setInstanceFollowRedirects(true);
                        c.setConnectTimeout(8000); c.setReadTimeout(15000);
                        c.setRequestProperty("User-Agent", si.userAgent);
                        c.setRequestProperty("Range", "bytes=" + offset + "-" + end);
                        int code = c.getResponseCode();
                        if (code == 403 || code == 410) {
                            ok = false; break;
                        }
                        if (code != 200 && code != 206) {
                            if (offset > 0 && code == 416) break;
                            ok = false; break;
                        }
                        String cr = c.getHeaderField("Content-Range");
                        if (cr != null && cr.contains("/")) {
                            try {
                                String totStr = cr.substring(cr.indexOf('/') + 1).trim();
                                if (!"*".equals(totStr)) totalKnown = Long.parseLong(totStr);
                            } catch (Throwable ignored) {}
                        }
                        InputStream is = c.getInputStream();
                        byte[] buf = new byte[16384]; int r; long got = 0;
                        while ((r = is.read(buf)) != -1) { fos.write(buf, 0, r); got += r; }
                        is.close();
                        offset += got;
                        if (got == 0) break;
                        if (totalKnown > 0 && offset >= totalKnown) break;
                        if (code == 200) break;
                    }
                    fos.close();
                    if (ok && tmp.length() > 16384) {
                        if (cacheFile.exists()) cacheFile.delete();
                        tmp.renameTo(cacheFile);
                        new FileOutputStream(doneFile).close();
                        return cacheFile;
                    }
                    if (tmp.exists()) tmp.delete();
                    if (attempt == 0) {
                        YtmClient.invalidateStreamCache(vid);
                        si = YtmClient.resolveAudioStream(vid);
                        if (si == null || si.url == null) break;
                    }
                } catch (Throwable e) {
                    if (tmp.exists()) tmp.delete();
                }
            }
        }
        return null;
    }

    private void serveYtAudioStream(OutputStream os, String rawVid, String rangeHdr) throws IOException {
        File cf = ensureYtAudioCached(rawVid);
        if (cf != null && cf.exists() && cf.length() > 16384) {
            serveLocalAudioFile(os, cf.getAbsolutePath(), rangeHdr);
            return;
        }
        sendBytes(os, 404, "text/plain", "no_stream".getBytes("UTF-8"));
    }

    private JSONObject getTrackBeatsPayload(String vid, String artist, String title, String localUrl) {
        JSONObject cached = db.getTrackBeatsCache(vid);
        if (cached != null) return cached;
        File srcFile = null;
        File tempFile = null;
        try {
            if (localUrl != null && localUrl.contains("/api/local-file")) {
                int idx = localUrl.indexOf("path=");
                if (idx >= 0) {
                    // Walidacja jak w /api/local-file: tylko pliki z biblioteki muzyki.
                    srcFile = resolveAllowedLocalFile(URLDecoder.decode(localUrl.substring(idx + 5), "UTF-8"));
                }
            }
            if ((srcFile == null || !srcFile.exists()) && !vid.isEmpty() && !vid.startsWith("local_")) {
                srcFile = ensureYtAudioCached(vid);
                if (srcFile == null) {
                    String[] pv = AudioAnalyzer.findPreview(artist, title);
                    if (pv != null) {
                        tempFile = new File(ctx.getCacheDir(), "beats_tmp_" + System.nanoTime() + ".audio");
                        HttpURLConnection c = (HttpURLConnection) new URL(pv[0]).openConnection();
                        c.setInstanceFollowRedirects(true); c.setConnectTimeout(8000); c.setReadTimeout(15000);
                        if (c.getResponseCode() == 200) {
                            InputStream is = c.getInputStream(); FileOutputStream fos = new FileOutputStream(tempFile);
                            byte[] buf = new byte[16384]; int r;
                            while ((r = is.read(buf)) != -1) fos.write(buf, 0, r);
                            fos.close(); is.close();
                            srcFile = tempFile;
                        }
                    }
                }
            }
            if (srcFile != null && srcFile.exists()) {
                JSONObject res = AudioAnalyzer.analyzeBeatsAndSpectrum(ctx, vid, srcFile);
                if (res.optJSONArray("beats") != null) db.saveTrackBeatsCache(vid, res);
                return res;
            }
        } catch (Throwable ignored) {
        } finally {
            if (tempFile != null && tempFile.exists()) tempFile.delete();
        }
        return new JSONObject();
    }

    private JSONObject getAnalyzedArtistsPayload() {
        JSONObject out = new JSONObject();
        try {
            Map<String, List<JSONObject>> grouped = new LinkedHashMap<>();
            Map<String, String> displayNames = new HashMap<>();
            if (engine.ready) synchronized (engine) {
                for (int i = engine.n - 1; i >= 0; i--) {
                    JSONObject m = engine.metaList.get(i);
                    String artRaw = m.optString("artist", "").trim();
                    if (artRaw.isEmpty()) artRaw = "Nieznany";
                    String key = artRaw.toLowerCase();
                    displayNames.putIfAbsent(key, artRaw);
                    List<JSONObject> list = grouped.get(key);
                    if (list == null) { list = new ArrayList<>(); grouped.put(key, list); }
                    String vid = m.optString("id");
                    list.add(new JSONObject()
                        .put("id", vid)
                        .put("title", m.optString("title"))
                        .put("artist", displayNames.get(key))
                        .put("thumb", engine.getThumb(vid))
                        .put("fallbackThumb", "https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg")
                        .put("bpm", Math.round(engine.bpm[i]))
                        .put("camelot", engine.camelot[i])
                        .put("energy_pct", Math.round(engine.energy[i] * 100f)));
                }
            }
            List<Map.Entry<String, List<JSONObject>>> entries = new ArrayList<>(grouped.entrySet());
            entries.sort((a, b) -> {
                int cmp = Integer.compare(b.getValue().size(), a.getValue().size());
                return cmp != 0 ? cmp : displayNames.get(a.getKey()).compareToIgnoreCase(displayNames.get(b.getKey()));
            });
            JSONArray arr = new JSONArray();
            for (Map.Entry<String, List<JSONObject>> e : entries) {
                JSONArray trs = new JSONArray();
                for (JSONObject t : e.getValue()) trs.put(t);
                arr.put(new JSONObject()
                    .put("name", displayNames.get(e.getKey()))
                    .put("count", trs.length())
                    .put("tracks", trs));
            }
            out.put("total_artists", arr.length()).put("total_tracks", engine.ready ? engine.n : 0).put("artists", arr);
        } catch (Throwable ignored) {}
        return out;
    }

    private JSONObject searchArtistsPayload(String q) {
        JSONObject out = new JSONObject();
        try {
            String query = q == null ? "" : q.trim();
            JSONArray arr = new JSONArray();
            if (!query.isEmpty()) {
                Map<String, Integer> localCnt = new HashMap<>();
                if (engine.ready) synchronized (engine) {
                    for (int i = 0; i < engine.n; i++) {
                        String ak = engine.metaList.get(i).optString("artist", "").toLowerCase().trim();
                        if (!ak.isEmpty()) localCnt.put(ak, localCnt.getOrDefault(ak, 0) + 1);
                    }
                }
                Map<String, JSONObject> found = new LinkedHashMap<>();
                JSONArray songs = YtmClient.searchYtm(query, engine).optJSONArray("songs");
                if (songs != null) {
                    for (int i = 0; i < songs.length(); i++) {
                        JSONObject s = songs.optJSONObject(i);
                        if (s == null) continue;
                        String an = s.optString("artist", "").trim();
                        if (an.isEmpty() || "Nieznany".equalsIgnoreCase(an)) continue;
                        String ak = an.toLowerCase();
                        if (!found.containsKey(ak)) {
                            found.put(ak, new JSONObject()
                                .put("name", an)
                                .put("thumb", s.optString("thumb", ""))
                                .put("indexed_count", localCnt.getOrDefault(ak, 0)));
                        }
                    }
                }
                String qk = query.toLowerCase();
                if (!found.containsKey(qk)) {
                    arr.put(new JSONObject().put("name", query).put("thumb", "").put("indexed_count", localCnt.getOrDefault(qk, 0)));
                }
                for (JSONObject o : found.values()) arr.put(o);
            }
            out.put("artists", arr);
        } catch (Throwable ignored) {}
        return out;
    }

    private JSONObject recommendWithOnlineFallback(JSONObject payload) {
        JSONObject rec = engine.recommendPro(payload, db);
        try {
            int limit = Math.max(1, Math.min(24, payload.optInt("limit", 6)));
            JSONArray trs = rec.optJSONArray("tracks");
            if (trs == null) { trs = new JSONArray(); rec.put("tracks", trs); }
            int poolSize = rec.optInt("pool_size", trs.length());
            double maxFit = rec.optDouble("max_fit", 0.7);
            // Aplikacja jest zrodlem prawdy: YTM Radio wlaczamy tylko gdy lokalny silnik
            // nie jest gotowy albo nie zwrocil zadnego utworu. Suwaki sesji (discovery/energy/bpm)
            // sa zawsze przekazywane do lokalnego silnika w engine.recommendPro(...).
            boolean needOnline = !engine.ready || trs.length() == 0;
            if (!needOnline) return rec;

            Set<String> excl = new HashSet<>();
            for (int i = 0; i < trs.length(); i++) {
                JSONObject t = trs.optJSONObject(i);
                if (t != null) excl.add(t.optString("id"));
            }
            for (String key : new String[]{"recent_ids", "played_ids", "queued_ids"}) {
                JSONArray a = payload.optJSONArray(key);
                if (a != null) for (int i = 0; i < a.length(); i++) excl.add(a.optString(i));
            }
            String currId = payload.optString("current_id", "");
            String rejId = payload.optString("rejected_id", "");
            if (!currId.isEmpty()) excl.add(currId);
            if (!rejId.isEmpty()) excl.add(rejId);

            Set<String> banned = new HashSet<>();
            JSONArray ba = db.getTasteContext().optJSONArray("banned_artists");
            if (ba != null) for (int i = 0; i < ba.length(); i++) banned.add(ba.optString(i).toLowerCase());

            List<JSONObject> cands = new ArrayList<>();
            String seedVid = !currId.isEmpty() && !currId.equals(rejId) ? currId : payload.optString("transition_from_id", "");
            if (!seedVid.isEmpty()) cands.addAll(YtmClient.getWatchPlaylist(seedVid, 16));
            if (cands.isEmpty()) {
                String q = payload.optString("prompt", "").trim();
                if (q.isEmpty()) q = payload.optString("current_artist", "").trim();
                if (q.isEmpty()) q = "electronic chill beats";
                JSONArray sr = YtmClient.searchYtm(q, engine).optJSONArray("songs");
                if (sr != null) for (int i = 0; i < sr.length(); i++) if (sr.optJSONObject(i) != null) cands.add(sr.optJSONObject(i));
            }

            int addedOnline = 0;
            int maxAdd = limit;

            for (JSONObject c : cands) {
                if (addedOnline >= maxAdd) break;
                String vid = c.optString("id", "");
                String art = c.optString("artist", "").toLowerCase().trim();
                if (vid.isEmpty() || !excl.add(vid) || banned.contains(art)) continue;
                c.put("fallbackThumb", "https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg");
                c.put("reason", "en".equalsIgnoreCase(payload.optString("lang", "pl")) ? "Online discovery (YTM Radio)" : "Odkrywanie online (YTM Radio)");
                c.put("ai_why", new JSONObject().put("source", "ytm_radio_online").put("seed_id", seedVid).put("pool_size", poolSize));
                if (trs.length() < limit) {
                    trs.put(c);
                } else {
                    trs.put(trs.length() - 1, c);
                }
                if (!seedVid.isEmpty()) c.put("_parent_id", seedVid);
                c.put("_source_tag", "radio-online");
                worker.enqueue(c);
                addedOnline++;
            }
            if (addedOnline > 0) LogBus.add("AI", "Uzupelniono kolejke online (+" + addedOnline + " z YTM Radio -> do analizy w tle)");
        } catch (Throwable ignored) {}
        return rec;
    }

    private void serveAsset(OutputStream os, String path) throws IOException {
        String name = "/".equals(path) ? "index.html" : (path.startsWith("/") ? path.substring(1) : path);
        String mime = name.endsWith(".html") ? "text/html; charset=utf-8" : (name.endsWith(".js") ? "application/javascript; charset=utf-8" : (name.endsWith(".json") ? "application/json; charset=utf-8" : (name.endsWith(".png") ? "image/png" : "application/octet-stream")));
        try {
            InputStream is = ctx.getAssets().open(name); ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[16384]; int r; while ((r = is.read(buf)) != -1) bos.write(buf, 0, r); is.close();
            sendBytes(os, 200, mime, bos.toByteArray());
        } catch (Throwable e) { sendBytes(os, 404, "text/plain", "Not found".getBytes("UTF-8")); }
    }

    private JSONArray listLocalAudio() {
        JSONArray arr = new JSONArray();
        for (File d : new File[]{ Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC), Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS) }) {
            if (d != null && d.isDirectory()) scanDir(d, arr);
        }
        return arr;
    }

    private void scanDir(File dir, JSONArray arr) {
        File[] files = dir.listFiles(); if (files == null) return;
        for (File f : files) {
            if (arr.length() >= 250) return;
            if (f.isDirectory()) { if (!"PulseMusic".equals(f.getName()) && !"NextMusic".equals(f.getName())) scanDir(f, arr); }
            else {
                String n = f.getName().toLowerCase();
                if (n.endsWith(".mp3") || n.endsWith(".flac") || n.endsWith(".m4a") || n.endsWith(".ogg") || n.endsWith(".wav") || n.endsWith(".opus")) {
                    try {
                        String base = f.getName().substring(0, f.getName().lastIndexOf('.')); String[] pts = base.split(" - ", 2);
                        arr.put(new JSONObject().put("id", "local_" + Math.abs(f.getAbsolutePath().hashCode())).put("title", pts.length == 2 ? pts[1].trim() : base).put("artist", pts.length == 2 ? pts[0].trim() : "Lokalna biblioteka").put("audioUrl", "/api/local-file?path=" + URLEncoder.encode(f.getAbsolutePath(), "UTF-8")).put("thumb", "/icon-192.png").put("fallbackThumb", "/icon-192.png"));
                    } catch (Throwable ignored) {}
                }
            }
        }
    }

    /** Zwraca plik tylko jesli lezy w publicznym katalogu muzyki (MUSIC/DOWNLOADS) lub cache aplikacji. */
    private File resolveAllowedLocalFile(String rawPath) {
        if (rawPath == null || rawPath.isEmpty()) return null;
        try {
            File f = new File(rawPath).getCanonicalFile();
            if (!f.isFile()) return null;
            File[] roots = new File[]{
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC).getCanonicalFile(),
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS).getCanonicalFile(),
                ctx.getCacheDir().getCanonicalFile(),
            };
            String fp = f.getPath();
            for (File r : roots) {
                if (r == null) continue;
                String rp = r.getPath();
                if (fp.equals(rp) || fp.startsWith(rp + File.separator)) return f;
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private void serveLocalAudioFile(OutputStream os, String pathStr, String rangeHdr) throws IOException {
        File f = new File(pathStr); if (!f.exists() || !f.isFile()) { sendBytes(os, 404, "text/plain", "404".getBytes("UTF-8")); return; }
        String n = f.getName().toLowerCase(), mime = n.endsWith(".flac") ? "audio/flac" : ((n.endsWith(".m4a") || n.endsWith(".audio")) ? "audio/mp4" : (n.endsWith(".ogg") ? "audio/ogg" : "audio/mpeg"));
        long size = f.length(), start = 0, end = size - 1; boolean partial = false;
        if (rangeHdr != null && rangeHdr.startsWith("bytes=")) {
            try {
                String spec = rangeHdr.substring(6).split(",")[0].trim();
                String[] p = spec.split("-", -1);
                if (p.length > 0 && !p[0].isEmpty()) {
                    start = Long.parseLong(p[0]);
                    if (p.length > 1 && !p[1].isEmpty()) end = Math.min(size - 1, Long.parseLong(p[1]));
                } else if (p.length > 1 && !p[1].isEmpty()) {
                    // suffix range: bytes=-N -> ostatnie N bajtow
                    long suffix = Math.min(size, Long.parseLong(p[1]));
                    start = size - suffix;
                }
                // Poza zakresem -> 416
                if (start < 0 || start >= size || end < start) {
                    os.write(("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */" + size + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").getBytes("US-ASCII"));
                    os.flush();
                    return;
                }
                partial = true;
            } catch (Throwable bad) {
                start = 0; end = size - 1; partial = false;
            }
        }
        long len = Math.max(0, end - start + 1);
        os.write(("HTTP/1.1 " + (partial ? "206 Partial Content" : "200 OK") + "\r\nContent-Type: " + mime + "\r\nAccept-Ranges: bytes\r\n" + (partial ? ("Content-Range: bytes " + start + "-" + end + "/" + size + "\r\n") : "") + "Content-Length: " + len + "\r\nConnection: close\r\n\r\n").getBytes("US-ASCII"));
        RandomAccessFile raf = new RandomAccessFile(f, "r"); raf.seek(start); byte[] buf = new byte[16384]; long left = len;
        while (left > 0) { int r = raf.read(buf, 0, (int) Math.min(buf.length, left)); if (r == -1) break; os.write(buf, 0, r); left -= r; }
        raf.close(); os.flush();
    }

    private byte[] readFileBytes(File f) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream(); FileInputStream fis = new FileInputStream(f); byte[] b = new byte[8192]; int r;
        while ((r = fis.read(b)) != -1) bos.write(b, 0, r); fis.close(); return bos.toByteArray();
    }
    private void sendJson(OutputStream os, JSONObject obj) throws IOException { sendJson(os, obj, 200); }
    private void sendJson(OutputStream os, JSONObject obj, int status) throws IOException { sendBytes(os, status, "application/json; charset=utf-8", obj.toString().getBytes("UTF-8")); }
    private void sendBytes(OutputStream os, int status, String mime, byte[] data) throws IOException {
        os.write(("HTTP/1.1 " + status + (status == 200 ? " OK" : " Error") + "\r\nContent-Type: " + mime + "\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: " + data.length + "\r\nConnection: close\r\n\r\n").getBytes("US-ASCII"));
        os.write(data); os.flush();
    }
}
