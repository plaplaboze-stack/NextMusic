package com.pulsemusic.host;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.*;
import java.text.SimpleDateFormat;
import java.util.*;

public class AppDatabase extends SQLiteOpenHelper {
    private static AppDatabase instance;
    private final Context appCtx;

    public static synchronized AppDatabase get(Context ctx) {
        if (instance == null) instance = new AppDatabase(ctx.getApplicationContext());
        return instance;
    }

    private AppDatabase(Context ctx) {
        super(ctx, "user_taste.db", null, 1);
        this.appCtx = ctx;
        getWritableDatabase().execSQL("CREATE TABLE IF NOT EXISTS rec_impressions (video_id TEXT PRIMARY KEY, cluster_idx INTEGER, s_mert REAL, s_tim REAL, s_rhy REAL, s_mel REAL, s_dj REAL, s_eng REAL, s_nov REAL, ts INTEGER, processed INTEGER DEFAULT 0)");
        getWritableDatabase().execSQL("CREATE TABLE IF NOT EXISTS cluster_weights (cluster_idx INTEGER PRIMARY KEY, w_mert REAL, w_tim REAL, w_rhy REAL, w_mel REAL, w_dj REAL, w_eng REAL, w_nov REAL, updates INTEGER DEFAULT 0)");
        getWritableDatabase().execSQL("CREATE TABLE IF NOT EXISTS artist_relations (artist_key TEXT, related_key TEXT, weight REAL DEFAULT 1.0, ts INTEGER, PRIMARY KEY (artist_key, related_key))");
        getWritableDatabase().execSQL("CREATE TABLE IF NOT EXISTS crowd_links (source_id TEXT NOT NULL, target_id TEXT NOT NULL, score REAL DEFAULT 0.5, source_tag TEXT DEFAULT 'ytm', ts INTEGER NOT NULL, PRIMARY KEY (source_id, target_id, source_tag))");
        getWritableDatabase().execSQL("CREATE INDEX IF NOT EXISTS idx_crowd_src ON crowd_links(source_id)");
        getWritableDatabase().execSQL("CREATE TABLE IF NOT EXISTS track_crowd_tags (video_id TEXT PRIMARY KEY, tags TEXT DEFAULT '', similar_artists TEXT DEFAULT '', ts INTEGER NOT NULL)");
        getWritableDatabase().execSQL("CREATE TABLE IF NOT EXISTS custom_playlists (id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT, privacy TEXT DEFAULT 'private', yt_id TEXT, tracks_json TEXT NOT NULL, ts INTEGER NOT NULL)");
        getWritableDatabase().execSQL("CREATE TABLE IF NOT EXISTS artist_coplay (artist_a TEXT NOT NULL, artist_b TEXT NOT NULL, weight REAL DEFAULT 1.0, ts INTEGER NOT NULL, PRIMARY KEY (artist_a, artist_b))");
        getWritableDatabase().execSQL("CREATE TABLE IF NOT EXISTS track_beats_cache (video_id TEXT PRIMARY KEY, bpm REAL, duration_ms INTEGER, beats_json TEXT, spec_b64 TEXT, step_ms INTEGER, ts INTEGER, ver INTEGER DEFAULT 2)");
        try { getWritableDatabase().execSQL("ALTER TABLE track_beats_cache ADD COLUMN ver INTEGER DEFAULT 1"); } catch (Throwable ignored) {}
        try { getWritableDatabase().execSQL("ALTER TABLE events ADD COLUMN rating INTEGER DEFAULT 0"); } catch (Throwable ignored) {}
        try { getWritableDatabase().execSQL("ALTER TABLE tracks_cache ADD COLUMN user_rating INTEGER DEFAULT 0"); } catch (Throwable ignored) {}
        try { getWritableDatabase().execSQL("ALTER TABLE events ADD COLUMN play_id TEXT DEFAULT ''"); } catch (Throwable ignored) {}
        try { getWritableDatabase().execSQL("ALTER TABLE tracks_cache ADD COLUMN added_ts INTEGER DEFAULT 0"); } catch (Throwable ignored) {}
        try {
            long initNow = System.currentTimeMillis() / 1000L;
            getWritableDatabase().execSQL("UPDATE tracks_cache SET added_ts = COALESCE(NULLIF(last_played_ts, 0), (SELECT MIN(ts) FROM events WHERE events.video_id = tracks_cache.video_id), ?) WHERE COALESCE(added_ts, 0) = 0", new Object[]{initNow});
        } catch (Throwable ignored) {}
        importInitialSnapshotIfEmpty();
    }

    @Override
    public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, hour INTEGER NOT NULL, event_type TEXT NOT NULL, video_id TEXT, title TEXT, artist TEXT, position_sec REAL DEFAULT 0, duration_sec REAL DEFAULT 0, weight REAL DEFAULT 0, discovery INTEGER DEFAULT 50, energy INTEGER DEFAULT 50, bpm_match INTEGER DEFAULT 50, meta TEXT, play_id TEXT DEFAULT '')");
        db.execSQL("CREATE TABLE IF NOT EXISTS tracks_cache (video_id TEXT PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL, thumb TEXT, fallback_thumb TEXT, source TEXT DEFAULT 'seed', play_count INTEGER DEFAULT 0, skip_early_count INTEGER DEFAULT 0, last_played_ts INTEGER DEFAULT 0, taste_score REAL DEFAULT 0.0, cooldown_until INTEGER DEFAULT 0)");
        db.execSQL("CREATE TABLE IF NOT EXISTS ab_tests (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, seed_id TEXT, winner TEXT NOT NULL, pro_side TEXT NOT NULL)");
        db.execSQL("CREATE TABLE IF NOT EXISTS lyrics_cache (cache_key TEXT PRIMARY KEY, data_json TEXT NOT NULL, ts INTEGER NOT NULL)");
        db.execSQL("CREATE TABLE IF NOT EXISTS favorite_artists (artist_key TEXT PRIMARY KEY, artist_name TEXT, crawled INTEGER DEFAULT 0, ts INTEGER DEFAULT 0)");
        db.execSQL("CREATE TABLE IF NOT EXISTS saved_queues (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, name TEXT, tracks_json TEXT NOT NULL)");
        db.execSQL("CREATE TABLE IF NOT EXISTS worker_pending (video_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL, ts INTEGER NOT NULL)");
    }

    @Override public void onUpgrade(SQLiteDatabase db, int o, int n) {}

    private void importInitialSnapshotIfEmpty() {
        SQLiteDatabase db = getWritableDatabase();
        Cursor c = db.rawQuery("SELECT COUNT(*) FROM tracks_cache", null);
        int cnt = c.moveToFirst() ? c.getInt(0) : 0;
        c.close();
        if (cnt > 0) return;
        try {
            InputStream is = appCtx.getAssets().open("initial_db.json");
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192]; int r;
            while ((r = is.read(buf)) != -1) bos.write(buf, 0, r);
            is.close();
            JSONObject root = new JSONObject(bos.toString("UTF-8"));
            db.beginTransaction();
            try {
                JSONArray tracks = root.optJSONArray("tracks_cache");
                if (tracks != null) for (int i = 0; i < tracks.length(); i++) {
                    JSONObject t = tracks.getJSONObject(i);
                    ContentValues cv = new ContentValues();
                    cv.put("video_id", t.optString("video_id")); cv.put("title", t.optString("title"));
                    cv.put("artist", t.optString("artist")); cv.put("thumb", t.optString("thumb"));
                    cv.put("fallback_thumb", t.optString("fallback_thumb")); cv.put("source", t.optString("source", "seed"));
                    cv.put("play_count", t.optInt("play_count", 0)); cv.put("skip_early_count", t.optInt("skip_early_count", 0));
                    cv.put("last_played_ts", t.optLong("last_played_ts", 0)); cv.put("taste_score", t.optDouble("taste_score", 0.0));
                    cv.put("cooldown_until", t.optLong("cooldown_until", 0));
                    db.insertWithOnConflict("tracks_cache", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                }
                JSONArray evs = root.optJSONArray("events");
                if (evs != null) for (int i = 0; i < evs.length(); i++) {
                    JSONObject e = evs.getJSONObject(i);
                    ContentValues cv = new ContentValues();
                    cv.put("ts", e.optLong("ts")); cv.put("hour", e.optInt("hour")); cv.put("event_type", e.optString("event_type"));
                    cv.put("video_id", e.optString("video_id")); cv.put("title", e.optString("title")); cv.put("artist", e.optString("artist"));
                    cv.put("position_sec", e.optDouble("position_sec")); cv.put("duration_sec", e.optDouble("duration_sec"));
                    cv.put("weight", e.optDouble("weight")); cv.put("discovery", e.optInt("discovery", 45));
                    cv.put("energy", e.optInt("energy", 65)); cv.put("bpm_match", e.optInt("bpm_match", 80));
                    cv.put("meta", e.optString("meta", "{}"));
                    db.insert("events", null, cv);
                }
                JSONArray favs = root.optJSONArray("favorite_artists");
                if (favs != null) for (int i = 0; i < favs.length(); i++) {
                    JSONObject f = favs.getJSONObject(i);
                    ContentValues cv = new ContentValues();
                    cv.put("artist_key", f.optString("artist_key")); cv.put("artist_name", f.optString("artist_name"));
                    cv.put("crawled", f.optInt("crawled", 0)); cv.put("ts", f.optLong("ts", 0));
                    db.insertWithOnConflict("favorite_artists", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                }
                db.setTransactionSuccessful();
                LogBus.add("SYS", "Zaimportowano historie do APK");
            } finally { db.endTransaction(); }
        } catch (Throwable ignored) {}
    }

    private double eventWeight(String evType) {
        if ("skip_early".equals(evType)) return -2.0;
        if ("skip_mid".equals(evType)) return -0.8;
        if ("skip_late".equals(evType)) return 0.3;
        if ("complete".equals(evType)) return 1.0;
        if ("seek_back".equals(evType)) return 3.0;
        if ("queue_add".equals(evType)) return 2.5;
        if ("manual_play".equals(evType)) return 4.0;
        if ("search".equals(evType)) return 0.2;
        if ("skip_dislike".equals(evType)) return -3.0;
        if ("like".equals(evType)) return 3.5;
        if ("save".equals(evType)) return 2.0;
        if ("track_rating".equals(evType)) return 0.0;
        return 0.0;
    }

    public synchronized String recordEvent(JSONObject p) {
        long now = System.currentTimeMillis() / 1000L;
        int hour = Calendar.getInstance().get(Calendar.HOUR_OF_DAY);
        String evType = p.optString("event_type", "play_start");
        String playId = p.optString("play_id", "");
        String vid = p.optString("video_id", ""), title = p.optString("title", ""), artist = p.optString("artist", "");
        String thumb = p.optString("thumb", ""), fb = p.optString("fallback_thumb", "");
        double pos = p.optDouble("position_sec", 0.0), dur = p.optDouble("duration_sec", 0.0);
        int disc = p.optInt("discovery", 45), eng = p.optInt("energy", 65), bpm = p.optInt("bpm_match", 80);
        JSONObject metaObj = p.optJSONObject("meta") != null ? p.optJSONObject("meta") : new JSONObject();

        SQLiteDatabase db = getWritableDatabase();
        String origEv = evType;
        if ("skip_early".equals(evType) && !vid.isEmpty()) {
            Cursor c = db.rawQuery("SELECT taste_score, source FROM tracks_cache WHERE video_id = ?", new String[]{vid});
            if (c.moveToFirst()) {
                if (c.getDouble(0) >= 1.5 || "liked".equals(c.getString(1)) || "playlist".equals(c.getString(1))) {
                    evType = "skip_mood";
                    try { metaObj.put("orig_event", origEv); } catch (Throwable ignored) {}
                }
            }
            c.close();
        }
        String meta = metaObj.toString();

        int rating = Math.max(0, Math.min(10, p.optInt("rating", 0)));
        double w = eventWeight(evType);
        long cdUntil = "skip_heard".equals(evType) ? (now + 14L * 86400L) : ("skip_dislike".equals(evType) ? (now + 180L * 86400L) : 0);
        if ("track_rating".equals(evType) && rating >= 1 && rating <= 10) {
            double[] rMap = {0.0, -4.5, -3.2, -2.0, -1.0, -0.3, 1.5, 2.8, 4.2, 5.8, 7.5};
            w = rMap[rating];
            if (rating == 1) cdUntil = now + 180L * 86400L;
            else if (rating == 2) cdUntil = now + 45L * 86400L;
            else if (rating == 3) cdUntil = now + 7L * 86400L;
        }

        ContentValues ev = new ContentValues();
        ev.put("ts", now); ev.put("hour", hour); ev.put("event_type", evType);
        ev.put("video_id", vid); ev.put("title", title); ev.put("artist", artist);
        ev.put("position_sec", pos); ev.put("duration_sec", dur); ev.put("weight", w);
        ev.put("discovery", disc); ev.put("energy", eng); ev.put("bpm_match", bpm); ev.put("meta", meta);
        ev.put("play_id", playId);
        ev.put("rating", rating);
        db.insert("events", null, ev);

        if (!vid.isEmpty() && !title.isEmpty()) {
            int addP = "play_start".equals(evType) ? 1 : 0;
            int addS = ("skip_early".equals(evType) || "skip_dislike".equals(evType)) ? 1 : 0;
            long lp = ("play_start".equals(evType) || "manual_play".equals(evType)) ? now : 0;
            db.execSQL(
                "INSERT INTO tracks_cache (video_id, title, artist, thumb, fallback_thumb, source, play_count, skip_early_count, last_played_ts, taste_score, cooldown_until, added_ts) VALUES (?, ?, ?, ?, ?, 'live', ?, ?, ?, ?, ?, ?) " +
                "ON CONFLICT(video_id) DO UPDATE SET title = CASE WHEN excluded.title != '' THEN excluded.title ELSE tracks_cache.title END, " +
                "artist = CASE WHEN excluded.artist != '' THEN excluded.artist ELSE tracks_cache.artist END, " +
                "thumb = CASE WHEN excluded.thumb != '' THEN excluded.thumb ELSE tracks_cache.thumb END, " +
                "added_ts = CASE WHEN COALESCE(tracks_cache.added_ts, 0) = 0 THEN excluded.added_ts ELSE tracks_cache.added_ts END, " +
                "play_count = tracks_cache.play_count + ?, skip_early_count = tracks_cache.skip_early_count + ?, " +
                "last_played_ts = CASE WHEN ? > 0 THEN ? ELSE tracks_cache.last_played_ts END, " +
                "taste_score = tracks_cache.taste_score + ?, cooldown_until = MAX(COALESCE(tracks_cache.cooldown_until, 0), ?)",
                new Object[]{vid, title, artist, thumb, fb, addP, addS, lp, w, cdUntil, now, addP, addS, lp, lp, w, cdUntil}
            );
        }
        updateClusterWeightsFromEvent(vid, evType, rating);
        if ("track_rating".equals(evType) && rating > 0 && !vid.isEmpty()) { try { db.execSQL("UPDATE tracks_cache SET user_rating = ? WHERE video_id = ?", new Object[]{rating, vid}); } catch (Throwable ignored) {} }
        if (("play_start".equals(evType) || "manual_play".equals(evType) || "like".equals(evType) || ("track_rating".equals(evType) && rating >= 8)) && !artist.isEmpty()) recordArtistCoplay(artist, now);
        return evType;
    }

    public synchronized int saveSeeds(JSONObject p) {
        JSONArray arr = p.optJSONArray("tracks");
        if (arr == null) return 0;
        SQLiteDatabase db = getWritableDatabase();
        Set<String> seen = new HashSet<>();
        db.beginTransaction();
        try {
            for (int i = 0; i < arr.length(); i++) {
                JSONObject tr = arr.getJSONObject(i);
                String vid = tr.optString("id", "").trim();
                if (vid.isEmpty() || !seen.add(vid)) continue;
                db.execSQL(
                    "INSERT INTO tracks_cache (video_id, title, artist, thumb, fallback_thumb, source, added_ts) VALUES (?, ?, ?, ?, ?, ?, ?) " +
                    "ON CONFLICT(video_id) DO UPDATE SET title=excluded.title, artist=excluded.artist, thumb=CASE WHEN excluded.thumb!='' THEN excluded.thumb ELSE tracks_cache.thumb END, added_ts=CASE WHEN COALESCE(tracks_cache.added_ts, 0)=0 THEN excluded.added_ts ELSE tracks_cache.added_ts END",
                    new Object[]{vid, tr.optString("title", "").trim(), tr.optString("artist", "Nieznany").trim(), tr.optString("thumb"), tr.optString("fallbackThumb"), tr.optString("source", "ytmusic"), System.currentTimeMillis() / 1000L}
                );
            }
            db.setTransactionSuccessful();
        } catch (Throwable ignored) {} finally { db.endTransaction(); }
        return seen.size();
    }

    public synchronized JSONObject getPhase5Metrics(VectorEngine eng) {
        JSONObject out = new JSONObject();
        SQLiteDatabase db = getReadableDatabase();
        int curS = 0, maxS = 0, discP = 0, discT = 0;
        int[] b = new int[4];
        Set<String> nonSeed = new HashSet<>();
        Cursor c0 = db.rawQuery("SELECT video_id FROM tracks_cache WHERE source NOT IN ('liked','playlist')", null);
        while (c0.moveToNext()) nonSeed.add(c0.getString(0));
        c0.close();

        Cursor c1 = db.rawQuery("SELECT video_id, event_type, hour FROM events WHERE event_type IN ('skip_early','skip_mid','skip_late','complete') ORDER BY id ASC", null);
        while (c1.moveToNext()) {
            String vid = c1.getString(0), et = c1.getString(1);
            b[VectorEngine.hourBucketIdx(c1.getInt(2))]++;
            boolean good = "complete".equals(et) || "skip_late".equals(et);
            if (good) { curS++; if (curS > maxS) maxS = curS; } else curS = 0;
            Integer ix = eng.idToIdx.get(vid);
            boolean isD = (eng.ready && ix != null) ? !eng.isSeed[ix] : nonSeed.contains(vid);
            if (isD) { discT++; if (good) discP++; }
        }
        c1.close();
        int plays = scalarInt("SELECT COUNT(*) FROM events WHERE event_type='play_start'");
        int early = scalarInt("SELECT COUNT(*) FROM events WHERE event_type='skip_early'");
        int abTot = scalarInt("SELECT COUNT(*) FROM ab_tests");
        int abWins = scalarInt("SELECT COUNT(*) FROM ab_tests WHERE winner = pro_side");
        try {
            out.put("discovery_success_rate", discT > 0 ? Math.round((discP * 1000.0) / discT) / 10.0 : 0.0);
            out.put("discovery_samples", discT);
            out.put("early_skip_rate", plays > 0 ? Math.round((early * 1000.0) / plays) / 10.0 : 0.0);
            out.put("max_streak", maxS); out.put("cur_streak", curS);
            JSONObject hb = new JSONObject(); hb.put("rano", b[0]); hb.put("dzien", b[1]); hb.put("wieczor", b[2]); hb.put("noc", b[3]);
            out.put("hourly_buckets", hb); out.put("ab_total", abTot); out.put("ab_pro_wins", abWins);
        } catch (Throwable ignored) {}
        return out;
    }

    public synchronized JSONObject getStats(VectorEngine eng, BackgroundWorker w) {
        JSONObject out = new JSONObject();
        int skips = scalarInt("SELECT COUNT(*) FROM events WHERE event_type IN ('skip_early','skip_mid')");
        int plays = scalarInt("SELECT COUNT(*) FROM events WHERE event_type='play_start'");
        JSONArray rec = new JSONArray();
        Cursor c = getReadableDatabase().rawQuery("SELECT ts, hour, event_type, title, artist, round(position_sec, 1) AS pos, weight FROM events ORDER BY id DESC LIMIT 8", null);
        while (c.moveToNext()) {
            try {
                JSONObject o = new JSONObject();
                o.put("ts", c.getLong(0)); o.put("hour", c.getInt(1)); o.put("event_type", c.getString(2));
                o.put("title", c.getString(3)); o.put("artist", c.getString(4)); o.put("pos", c.getDouble(5)); o.put("weight", c.getDouble(6));
                rec.put(o);
            } catch (Throwable ignored) {}
        }
        c.close();
        try {
            out.put("total_events", scalarInt("SELECT COUNT(*) FROM events"));
            out.put("total_tracks", scalarInt("SELECT COUNT(*) FROM tracks_cache"));
            out.put("index_tracks", eng.ready ? eng.n : 0);
            out.put("engine_mode", eng.ready ? "APK Standalone (MERT-330M + MERIT + Camelot)" : "Brak indeksu");
            out.put("time_bucket", VectorEngine.hourBucketName(Calendar.getInstance().get(Calendar.HOUR_OF_DAY)));
            out.put("plays", plays);
            out.put("completions", scalarInt("SELECT COUNT(*) FROM events WHERE event_type IN ('complete','skip_late')"));
            out.put("skip_rate", plays > 0 ? Math.round((skips * 1000.0) / plays) / 10.0 : 0.0);
            out.put("local_onnx", false); out.put("local_added", w.processedCount); out.put("local_queued", w.q.size());
            out.put("battery_pct", w.getBatteryPct()); out.put("battery_charging", w.isCharging());
            out.put("min_battery_pct", w.minBatteryPct); out.put("worker_paused", w.pausedReason);
            out.put("recent_events", rec); out.put("phase5", getPhase5Metrics(eng)); out.put("worker_status", w.getStatus());
        } catch (Throwable ignored) {}
        return out;
    }

    public synchronized JSONObject getRecap(String period, VectorEngine eng) {
        long now = System.currentTimeMillis() / 1000L;
        long days = "month".equals(period) ? 30 : ("quarter".equals(period) ? 90 : ("year".equals(period) ? 365 : ("all".equals(period) ? 36500 : 7)));
        long cutoff = now - days * 86400L;
        List<long[]> playMeta = new ArrayList<>(); List<String> playVids = new ArrayList<>();
        Map<String, Integer> artCnt = new HashMap<>(), trCnt = new HashMap<>(); Map<String, String[]> trInfo = new HashMap<>();
        Cursor c = getReadableDatabase().rawQuery("SELECT ts, hour, event_type, video_id, title, artist, position_sec, duration_sec FROM events WHERE ts >= ? ORDER BY ts ASC", new String[]{String.valueOf(cutoff)});
        double totalSec = 0; int outTot = 0, outGood = 0; long firstTs = now;
        while (c.moveToNext()) {
            long ts = c.getLong(0); if (ts < firstTs) firstTs = ts;
            int h = c.getInt(1); String et = c.getString(2), vid = c.getString(3), tit = c.getString(4), art = c.getString(5);
            double pos = c.getDouble(6), dur = c.getDouble(7);
            if ("play_start".equals(et) && vid != null && !vid.isEmpty()) {
                playMeta.add(new long[]{ts, h}); playVids.add(vid);
                String ac = (art == null || art.isEmpty()) ? "Nieznany" : art.trim();
                artCnt.put(ac, artCnt.getOrDefault(ac, 0) + 1); trCnt.put(vid, trCnt.getOrDefault(vid, 0) + 1);
                trInfo.put(vid, new String[]{tit == null ? "Utwor" : tit, ac});
            } else if ("complete".equals(et) || "skip_late".equals(et) || "skip_mid".equals(et) || "skip_early".equals(et)) {
                outTot++; if ("complete".equals(et) || "skip_late".equals(et)) outGood++;
                if ("complete".equals(et) && dur > 0) totalSec += Math.min(600.0, dur); else if (pos > 0) totalSec += Math.min(600.0, pos);
            }
        }
        c.close();
        if (totalSec < playVids.size() * 30.0 && !playVids.isEmpty()) totalSec = Math.max(totalSec, playVids.size() * 165.0);

        List<Map.Entry<String, Integer>> artL = new ArrayList<>(artCnt.entrySet()); artL.sort((a, b) -> b.getValue().compareTo(a.getValue()));
        JSONArray topA = new JSONArray();
        for (int i = 0; i < Math.min(5, artL.size()); i++) try { topA.put(new JSONObject().put("artist", artL.get(i).getKey()).put("plays", artL.get(i).getValue())); } catch (Throwable ignored) {}

        List<Map.Entry<String, Integer>> trL = new ArrayList<>(trCnt.entrySet()); trL.sort((a, b) -> b.getValue().compareTo(a.getValue()));
        JSONArray topT = new JSONArray();
        for (int i = 0; i < Math.min(5, trL.size()); i++) {
            String vid = trL.get(i).getKey(); String[] info = trInfo.get(vid);
            try { topT.put(new JSONObject().put("id", vid).put("title", info[0]).put("artist", info[1]).put("plays", trL.get(i).getValue()).put("thumb", eng.getThumb(vid)).put("fallbackThumb", "https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg")); } catch (Throwable ignored) {}
        }

        int[] hb = new int[4]; List<Float> bpms = new ArrayList<>(), engs = new ArrayList<>();
        Map<String, Integer> camMap = new HashMap<>(), styleMap = new HashMap<>(); int discCnt = 0;
        for (int i = 0; i < playVids.size(); i++) {
            hb[VectorEngine.hourBucketIdx((int) playMeta.get(i)[1])]++;
            Integer ix = eng.idToIdx.get(playVids.get(i));
            if (eng.ready && ix != null) {
                float b = eng.bpm[ix]; bpms.add(b); engs.add(eng.energy[ix]);
                camMap.put(eng.camelot[ix], camMap.getOrDefault(eng.camelot[ix], 0) + 1);
                if (!eng.isSeed[ix]) discCnt++;
                String g = eng.genres[ix];
                if (g == null || g.isEmpty()) g = b < 95 ? "Chill / Ambient" : (b < 118 ? "Groove / Mid-Tempo" : (b < 134 ? "Electronic / Dance" : "High Tempo"));
                styleMap.put(g, styleMap.getOrDefault(g, 0) + 1);
            }
        }
        List<Map.Entry<String, Integer>> stL = new ArrayList<>(styleMap.entrySet()); stL.sort((a, b) -> b.getValue().compareTo(a.getValue()));
        JSONArray topS = new JSONArray();
        for (int i = 0; i < Math.min(5, stL.size()); i++) try { topS.put(new JSONObject().put("label", stL.get(i).getKey()).put("count", stL.get(i).getValue())); } catch (Throwable ignored) {}

        int nBars = "week".equals(period) ? 7 : ("month".equals(period) ? 10 : 12);
        long span = "all".equals(period) ? Math.max(86400L, now - firstTs) : Math.max(86400L, now - cutoff);
        double step = (double) span / nBars; long startTs = now - span;
        JSONArray series = new JSONArray();
        String[] dN = {"Nd", "Pn", "Wt", "Sr", "Cz", "Pt", "So"}, mN = {"Sty", "Lut", "Mar", "Kwi", "Maj", "Cze", "Lip", "Sie", "Wrz", "Paz", "Lis", "Gru"};
        Calendar cal = Calendar.getInstance();
        for (int i = 0; i < nBars; i++) {
            double bs = startTs + i * step, be = bs + step; int cnt = 0;
            for (long[] pm : playMeta) if (pm[0] >= bs && pm[0] < be + (i == nBars - 1 ? 1 : 0)) cnt++;
            cal.setTimeInMillis((long) ((bs + step * 0.5) * 1000L));
            String lbl = "week".equals(period) ? dN[cal.get(Calendar.DAY_OF_WEEK) - 1] : ("year".equals(period) ? mN[cal.get(Calendar.MONTH)] : new SimpleDateFormat("dd.MM", Locale.US).format(cal.getTime()));
            try { series.put(new JSONObject().put("label", lbl).put("value", cnt)); } catch (Throwable ignored) {}
        }

        int avgB = 120, avgE = 60;
        if (!bpms.isEmpty()) { float sb = 0, se = 0; for (float b : bpms) sb += b; for (float e : engs) se += e; avgB = Math.round(sb / bpms.size()); avgE = Math.round((se / engs.size()) * 100f); }
        String topC = "8A"; int maxC = -1;
        for (Map.Entry<String, Integer> e : camMap.entrySet()) if (e.getValue() > maxC) { maxC = e.getValue(); topC = e.getKey(); }
        int discPct = playVids.isEmpty() ? 0 : Math.round((discCnt * 100f) / playVids.size());
        int skipFree = outTot == 0 ? 100 : Math.round((outGood * 100f) / outTot);
        String arch = "Koneser Klimatu", archD = "Cenisz spójną barwę dźwięku i płynny przepływ nastroju.";
        if (discPct >= 50) { arch = "Łowca Niszy"; archD = "Często sięgasz po nowych, nieznanych wykonawców spoza głównych list."; }
        else if (hb[3] >= hb[0] && hb[3] >= hb[1] && hb[3] >= hb[2]) { arch = "Nocny Odkrywca"; archD = "Twoje najlepsze sesje muzyczne rozkręcają się późnym wieczorem i w nocy."; }
        else if (avgB >= 124) { arch = "Architekt Pulsu"; archD = "Wybierasz wyraziste tempo i dynamiczne przejścia bez zwalniania."; }

        JSONObject res = new JSONObject();
        try {
            res.put("period", period); res.put("total_plays", playVids.size()); res.put("total_minutes", Math.max(0, Math.round(totalSec / 60.0)));
            res.put("unique_tracks", trCnt.size()); res.put("unique_artists", artCnt.size()); res.put("discovery_pct", discPct);
            res.put("skip_free_pct", skipFree); res.put("avg_bpm", avgB); res.put("avg_energy", avgE); res.put("top_camelot", topC);
            res.put("archetype", arch); res.put("archetype_desc", archD); res.put("top_artists", topA); res.put("top_tracks", topT);
            res.put("top_styles", topS); res.put("series", series);
            JSONObject hbo = new JSONObject(); hbo.put("rano", hb[0]); hbo.put("dzien", hb[1]); hbo.put("wieczor", hb[2]); hbo.put("noc", hb[3]);
            res.put("hourly_buckets", hbo);
        } catch (Throwable ignored) {}
        return res;
    }

    public synchronized Map<String, long[]> getTracksCacheMap() {
        Map<String, long[]> map = new HashMap<>();
        Cursor c = getReadableDatabase().rawQuery("SELECT video_id, play_count, skip_early_count, last_played_ts, COALESCE(cooldown_until,0), taste_score FROM tracks_cache", null);
        while (c.moveToNext()) map.put(c.getString(0), new long[]{c.getLong(1), c.getLong(2), c.getLong(3), c.getLong(4), Math.round(c.getDouble(5) * 100)});
        c.close();
        return map;
    }
    public static class PlaySignal {
        public String videoId;
        public String artist;
        public long ts;
        public int hour;
        public double weight;
        public String outcome;
        public boolean isExplicit;
    }

    private static class PlayAgg { boolean hasLike, hasSave;
        String videoId = "";
        String artist = "";
        long ts = 0;
        int hour = 12;
        boolean hasManual, hasQueue, hasSeekBack, hasComplete, hasSkipLate, hasSkipMid, hasSkipEarly, hasSkipMood, hasSkipDislike, hasStart;
    }

    private List<PlaySignal> buildAggregatedPlaysChronological(int rawLimit) {
        List<PlayAgg> groups = new ArrayList<>();
        Map<String, PlayAgg> byPid = new HashMap<>();
        Map<String, PlayAgg> legacyByVid = new HashMap<>();
        List<String[]> rows = new ArrayList<>();

        Cursor c = getReadableDatabase().rawQuery(
            "SELECT ts, hour, event_type, video_id, artist, COALESCE(play_id, '') FROM events WHERE video_id != '' ORDER BY id DESC LIMIT ?",
            new String[]{String.valueOf(rawLimit)}
        );
        while (c.moveToNext()) {
            rows.add(new String[]{
                String.valueOf(c.getLong(0)),
                String.valueOf(c.getInt(1)),
                c.getString(2),
                c.getString(3),
                c.getString(4) == null ? "" : c.getString(4),
                c.getString(5) == null ? "" : c.getString(5)
            });
        }
        c.close();
        Collections.reverse(rows);

        for (String[] r : rows) {
            long ts = Long.parseLong(r[0]);
            int hr = Integer.parseInt(r[1]);
            String et = r[2], vid = r[3], art = r[4], pid = r[5];
            PlayAgg g = null;
            if (!pid.isEmpty()) {
                g = byPid.get(pid);
                if (g == null) {
                    g = new PlayAgg();
                    g.videoId = vid;
                    g.artist = art;
                    g.ts = ts;
                    g.hour = hr;
                    byPid.put(pid, g);
                    groups.add(g);
                }
            } else {
                g = legacyByVid.get(vid);
                boolean startNew = (g == null) || "play_start".equals(et) || "manual_play".equals(et) || (ts - g.ts > 900);
                if (startNew) {
                    g = new PlayAgg();
                    g.videoId = vid;
                    g.artist = art;
                    g.ts = ts;
                    g.hour = hr;
                    legacyByVid.put(vid, g);
                    groups.add(g);
                }
            }
            if (!art.isEmpty()) g.artist = art;
            if (ts >= g.ts) { g.ts = ts; g.hour = hr; }
            if ("manual_play".equals(et)) g.hasManual = true;
            else if ("queue_add".equals(et)) g.hasQueue = true;
            else if ("like".equals(et)) g.hasLike = true;
            else if ("save".equals(et)) g.hasSave = true;
            else if ("seek_back".equals(et)) g.hasSeekBack = true;
            else if ("complete".equals(et)) g.hasComplete = true;
            else if ("skip_late".equals(et)) g.hasSkipLate = true;
            else if ("skip_mid".equals(et)) g.hasSkipMid = true;
            else if ("skip_early".equals(et)) g.hasSkipEarly = true;
            else if ("skip_mood".equals(et)) g.hasSkipMood = true;
            else if ("skip_dislike".equals(et)) g.hasSkipDislike = true;
            else if ("play_start".equals(et)) g.hasStart = true;
        }

        List<PlaySignal> out = new ArrayList<>(groups.size());
        for (PlayAgg g : groups) {
            PlaySignal ps = new PlaySignal();
            ps.videoId = g.videoId;
            ps.artist = g.artist;
            ps.ts = g.ts;
            ps.hour = g.hour;
            ps.isExplicit = g.hasManual || g.hasQueue || g.hasSeekBack || g.hasLike || g.hasSave;
            if (g.hasSkipDislike) { ps.outcome = "skip_dislike"; ps.weight = -1.40; }
            else if (g.hasSkipMood) { ps.outcome = "skip_mood"; ps.weight = -1.15; }
            else if (g.hasSkipEarly) { ps.outcome = "skip_early"; ps.weight = -0.90; }
            else if (g.hasSkipMid) { ps.outcome = "skip_mid"; ps.weight = -0.35; }
            else {
                double pw = 0.0;
                if (g.hasManual) pw += 1.25;
                if (g.hasQueue) pw += 0.90;
                if (g.hasLike) pw += 1.20;
                if (g.hasSave) pw += 0.85;
                if (g.hasSeekBack) pw += 1.10;
                if (g.hasComplete) pw += 0.90;
                else if (g.hasSkipLate) pw += 0.50;
                if (pw == 0.0 && g.hasStart) pw = 0.08;
                ps.weight = Math.min(1.85, pw);
                ps.outcome = g.hasComplete ? "complete" : (g.hasSkipLate ? "skip_late" : (g.hasSeekBack ? "seek_back" : (g.hasManual ? "manual_play" : "play_start")));
            }
            out.add(ps);
        }
        return out;
    }

    public synchronized List<PlaySignal> getPlayAggregatedSignals(int limitPlays) {
        List<PlaySignal> chron = buildAggregatedPlaysChronological(Math.max(160, limitPlays * 3));
        Collections.reverse(chron);
        return chron.size() > limitPlays ? new ArrayList<>(chron.subList(0, limitPlays)) : chron;
    }

    public synchronized Map<String, Map<String, Float>> getMarkovTransitions() {
        Map<String, Map<String, Float>> trans = new HashMap<>();
        List<PlaySignal> chron = buildAggregatedPlaysChronological(260);
        for (int i = 0; i + 1 < chron.size(); i++) {
            PlaySignal a = chron.get(i), b = chron.get(i + 1);
            if (a.videoId.equals(b.videoId) || (b.ts - a.ts) > 900 || a.weight <= 0.15) continue;
            float delta = 0f;
            if (b.weight >= 0.45) delta = 0.09f;
            else if ("skip_early".equals(b.outcome) || "skip_dislike".equals(b.outcome)) delta = -0.22f;
            if (delta != 0f) {
                Map<String, Float> row = trans.get(a.videoId);
                if (row == null) { row = new HashMap<>(); trans.put(a.videoId, row); }
                float prev = row.containsKey(b.videoId) ? row.get(b.videoId) : 0f;
                row.put(b.videoId, Math.max(-0.35f, Math.min(0.18f, prev + delta)));
            }
        }
        return trans;
    }

    public synchronized List<String[]> getRecentEventsForRec() {
        List<String[]> list = new ArrayList<>();
        Cursor c = getReadableDatabase().rawQuery("SELECT video_id, event_type, weight FROM events WHERE video_id != '' ORDER BY id DESC LIMIT 18", null);
        while (c.moveToNext()) list.add(new String[]{c.getString(0), c.getString(1), String.valueOf(c.getDouble(2))});
        c.close();
        return list;
    }

    public synchronized List<String[]> getTimeEvents(int bucketIdx) {
        List<String[]> list = new ArrayList<>();
        String cond = bucketIdx == 0 ? "hour BETWEEN 5 AND 10" : (bucketIdx == 1 ? "hour BETWEEN 11 AND 16" : (bucketIdx == 2 ? "hour BETWEEN 17 AND 21" : "(hour >= 22 OR hour <= 4)"));
        Cursor c = getReadableDatabase().rawQuery("SELECT video_id, weight FROM events WHERE " + cond + " AND video_id != '' AND event_type != 'skip_mood' AND weight != 0 ORDER BY id DESC LIMIT 30", null);
        while (c.moveToNext()) list.add(new String[]{c.getString(0), String.valueOf(c.getDouble(1))});
        c.close();
        return list;
    }

    public synchronized int getRecentPlaysCount() {
        Cursor c = getReadableDatabase().rawQuery("SELECT COUNT(*) FROM events WHERE event_type='play_start' AND ts > ?", new String[]{String.valueOf(System.currentTimeMillis() / 1000L - 5400L)});
        int cnt = c.moveToFirst() ? c.getInt(0) : 0; c.close(); return cnt;
    }

    public synchronized JSONObject getTasteContext() {
        JSONObject out = new JSONObject(); JSONArray top = new JSONArray(), searches = new JSONArray(), banned = new JSONArray();
        Cursor c1 = getReadableDatabase().rawQuery("SELECT video_id, title, artist FROM tracks_cache WHERE COALESCE(cooldown_until,0) <= ? ORDER BY taste_score DESC, play_count DESC LIMIT 12", new String[]{String.valueOf(System.currentTimeMillis() / 1000L)});
        while (c1.moveToNext()) try { top.put(new JSONObject().put("video_id", c1.getString(0)).put("title", c1.getString(1)).put("artist", c1.getString(2))); } catch (Throwable ignored) {}
        c1.close();
        Cursor c2 = getReadableDatabase().rawQuery("SELECT DISTINCT lower(artist) FROM tracks_cache WHERE artist != '' AND ((skip_early_count >= 4 AND taste_score < -2.0) OR cooldown_until > ?)", new String[]{String.valueOf(System.currentTimeMillis() / 1000L + 30L * 86400L)});
        while (c2.moveToNext()) banned.put(c2.getString(0));
        c2.close();
        Cursor c3 = getReadableDatabase().rawQuery("SELECT meta FROM events WHERE event_type='search' ORDER BY id DESC LIMIT 6", null);
        while (c3.moveToNext()) try { String q = new JSONObject(c3.getString(0)).optString("query", ""); if (!q.isEmpty()) searches.put(q); } catch (Throwable ignored) {}
        c3.close();
        try { out.put("top_tracks", top); out.put("banned_artists", banned); out.put("searches", searches); } catch (Throwable ignored) {}
        return out;
    }
    public synchronized int[] checkOrMarkArtist(String action, String artistName) {
        String akey = artistName == null ? "" : artistName.toLowerCase().trim();
        if (akey.isEmpty()) return new int[]{0, 0};
        if ("mark_crawled".equals(action)) {
            getWritableDatabase().execSQL("INSERT INTO favorite_artists (artist_key, artist_name, crawled, ts) VALUES (?, ?, 1, ?) ON CONFLICT(artist_key) DO UPDATE SET crawled=1, ts=excluded.ts", new Object[]{akey, artistName, System.currentTimeMillis() / 1000L});
            return new int[]{0, 1};
        }
        int crawled = 0; Cursor c1 = getReadableDatabase().rawQuery("SELECT crawled FROM favorite_artists WHERE artist_key=?", new String[]{akey});
        if (c1.moveToFirst()) crawled = c1.getInt(0); c1.close();
        int cnt = 0; Cursor c2 = getReadableDatabase().rawQuery("SELECT COUNT(DISTINCT video_id) FROM tracks_cache WHERE lower(artist) LIKE ? AND skip_early_count=0", new String[]{"%" + akey + "%"});
        if (c2.moveToFirst()) cnt = c2.getInt(0); c2.close();
        return new int[]{cnt, crawled};
    }
    public synchronized JSONArray getFavoriteCandidates() {
        JSONArray arr = new JSONArray(); Set<String> cr = new HashSet<>();
        Cursor c0 = getReadableDatabase().rawQuery("SELECT artist_key FROM favorite_artists WHERE crawled=1", null);
        while (c0.moveToNext()) cr.add(c0.getString(0)); c0.close();
        Cursor c = getReadableDatabase().rawQuery("SELECT artist, COUNT(DISTINCT video_id) AS cnt FROM tracks_cache WHERE skip_early_count=0 AND artist != '' GROUP BY lower(artist) ORDER BY cnt DESC LIMIT 10", null);
        while (c.moveToNext()) try { String a = c.getString(0); arr.put(new JSONObject().put("artist", a).put("count", c.getInt(1)).put("crawled", cr.contains(a.toLowerCase().trim()))); } catch (Throwable ignored) {}
        c.close(); return arr;
    }
    public synchronized void saveAbVote(String seedId, String winner, String proSide) {
        if (!("A".equals(winner) || "B".equals(winner))) return;
        ContentValues cv = new ContentValues(); cv.put("ts", System.currentTimeMillis() / 1000L); cv.put("seed_id", seedId); cv.put("winner", winner); cv.put("pro_side", proSide);
        getWritableDatabase().insert("ab_tests", null, cv);
    }
    public synchronized String getLyricsCache(String key) {
        Cursor c = getReadableDatabase().rawQuery("SELECT data_json FROM lyrics_cache WHERE cache_key=?", new String[]{key});
        String out = c.moveToFirst() ? c.getString(0) : null; c.close(); return out;
    }
    public synchronized void putLyricsCache(String key, String json) {
        ContentValues cv = new ContentValues(); cv.put("cache_key", key); cv.put("data_json", json); cv.put("ts", System.currentTimeMillis() / 1000L);
        getWritableDatabase().insertWithOnConflict("lyrics_cache", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
    }
    public synchronized void saveQueueSnapshot(String name, String json) {
        ContentValues cv = new ContentValues(); cv.put("ts", System.currentTimeMillis() / 1000L); cv.put("name", name); cv.put("tracks_json", json);
        getWritableDatabase().insert("saved_queues", null, cv);
    }
    public synchronized void queueDb(String op, String vid, JSONObject item) {
        if ("add".equals(op) && vid != null && item != null) {
            ContentValues cv = new ContentValues(); cv.put("video_id", vid); cv.put("payload_json", item.toString()); cv.put("ts", System.currentTimeMillis() / 1000L);
            getWritableDatabase().insertWithOnConflict("worker_pending", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
        } else if ("del".equals(op) && vid != null) getWritableDatabase().delete("worker_pending", "video_id=?", new String[]{vid});
    }
    public synchronized List<JSONObject> loadPendingQueue() {
        List<JSONObject> list = new ArrayList<>();
        Cursor c = getReadableDatabase().rawQuery("SELECT payload_json FROM worker_pending ORDER BY ts ASC", null);
        while (c.moveToNext()) try { list.add(new JSONObject(c.getString(0))); } catch (Throwable ignored) {}
        c.close(); return list;
    }

    public synchronized JSONArray getCustomPlaylists() {
        JSONArray arr = new JSONArray();
        Cursor c = getReadableDatabase().rawQuery("SELECT id, title, description, privacy, yt_id, tracks_json, ts FROM custom_playlists ORDER BY ts DESC", null);
        while (c.moveToNext()) {
            try {
                JSONArray tracks = new JSONArray(c.getString(5));
                String thumb = tracks.length() > 0 ? tracks.getJSONObject(0).optString("thumb", "") : "";
                arr.put(new JSONObject()
                    .put("id", c.getString(0))
                    .put("title", c.getString(1))
                    .put("description", c.getString(2))
                    .put("privacy", c.getString(3))
                    .put("yt_id", c.getString(4) == null ? "" : c.getString(4))
                    .put("thumb", thumb)
                    .put("count", tracks.length())
                    .put("tracks", tracks)
                    .put("ts", c.getLong(6)));
            } catch (Throwable ignored) {}
        }
        c.close();
        return arr;
    }

    public synchronized void saveCustomPlaylist(String id, String title, String desc, String privacy, String ytId, String tracksJson) {
        ContentValues cv = new ContentValues();
        cv.put("id", id); cv.put("title", title); cv.put("description", desc == null ? "" : desc);
        cv.put("privacy", privacy == null ? "private" : privacy);
        cv.put("yt_id", ytId == null ? "" : ytId);
        cv.put("tracks_json", tracksJson == null ? "[]" : tracksJson);
        cv.put("ts", System.currentTimeMillis() / 1000L);
        getWritableDatabase().insertWithOnConflict("custom_playlists", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
    }

    public synchronized void deleteCustomPlaylist(String id) {
        getWritableDatabase().delete("custom_playlists", "id=?", new String[]{id});
    }

    public synchronized void saveRecImpression(String vid, int clusterIdx, float sMert, float sTim, float sRhy, float sMel, float sDj, float sEng, float sNov) {
        if (vid == null || vid.isEmpty()) return;
        try {
            ContentValues cv = new ContentValues();
            cv.put("video_id", vid); cv.put("cluster_idx", clusterIdx);
            cv.put("s_mert", sMert); cv.put("s_tim", sTim); cv.put("s_rhy", sRhy); cv.put("s_mel", sMel);
            cv.put("s_dj", sDj); cv.put("s_eng", sEng); cv.put("s_nov", sNov);
            cv.put("ts", System.currentTimeMillis() / 1000L); cv.put("processed", 0);
            getWritableDatabase().insertWithOnConflict("rec_impressions", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
        } catch (Throwable ignored) {}
    }

    public synchronized float[] getClusterWeights(int clusterIdx) {
        float[] w = new float[]{0.45f, 0.20f, 0.15f, 0.10f, 0.28f, 0.20f, 0.25f};
        try {
            Cursor c = getReadableDatabase().rawQuery("SELECT w_mert, w_tim, w_rhy, w_mel, w_dj, w_eng, w_nov FROM cluster_weights WHERE cluster_idx = ?", new String[]{String.valueOf(clusterIdx)});
            if (c.moveToFirst()) {
                for (int i = 0; i < 7; i++) w[i] = (float) c.getDouble(i);
            }
            c.close();
        } catch (Throwable ignored) {}
        return w;
    }

    private void updateClusterWeightsFromEvent(String vid, String evType, int rating) {
        if (vid == null || vid.isEmpty()) return;
        double reward = 0.0;
        if ("seek_back".equals(evType)) reward = 1.0;
        else if ("like".equals(evType)) reward = 0.90;
        else if ("save".equals(evType)) reward = 0.70;
        else if ("complete".equals(evType)) reward = 0.80;
        else if ("skip_late".equals(evType)) reward = 0.30;
        else if ("skip_mid".equals(evType)) reward = -0.40;
        else if ("skip_early".equals(evType)) reward = -0.90;
        else if ("skip_dislike".equals(evType)) reward = -1.0;
        else if ("track_rating".equals(evType)) reward = rating >= 6 ? ((rating - 5.0) / 5.0) : ((rating - 5.0) / 4.5);
        else return;

        long now = System.currentTimeMillis() / 1000L;
        SQLiteDatabase db = getWritableDatabase();
        Cursor c = db.rawQuery("SELECT cluster_idx, s_mert, s_tim, s_rhy, s_mel, s_dj, s_eng, s_nov FROM rec_impressions WHERE video_id = ? AND processed = 0 AND ts > ?", new String[]{vid, String.valueOf(now - 7200L)});
        if (!c.moveToFirst()) { c.close(); return; }
        int cIdx = c.getInt(0);
        double[] sVal = new double[7];
        for (int i = 0; i < 7; i++) sVal[i] = c.getDouble(i + 1);
        c.close();
        db.execSQL("UPDATE rec_impressions SET processed = 1 WHERE video_id = ?", new Object[]{vid});

        float[] w = getClusterWeights(cIdx);
        double[] defW = {0.45, 0.20, 0.15, 0.10, 0.28, 0.20, 0.25};
        double[] minW = {0.25, 0.06, 0.06, 0.04, 0.10, 0.08, 0.05};
        double[] maxW = {0.65, 0.40, 0.40, 0.35, 0.48, 0.38, 0.40};
        double lr = 0.028;
        for (int i = 0; i < 7; i++) {
            double nw = 0.985 * w[i] + 0.015 * defW[i] + lr * reward * (sVal[i] - 0.55);
            w[i] = (float) Math.max(minW[i], Math.min(maxW[i], nw));
        }

        int upd = 1;
        Cursor cu = db.rawQuery("SELECT updates FROM cluster_weights WHERE cluster_idx = ?", new String[]{String.valueOf(cIdx)});
        if (cu.moveToFirst()) upd = cu.getInt(0) + 1;
        cu.close();

        ContentValues cv = new ContentValues();
        cv.put("cluster_idx", cIdx);
        cv.put("w_mert", w[0]); cv.put("w_tim", w[1]); cv.put("w_rhy", w[2]); cv.put("w_mel", w[3]);
        cv.put("w_dj", w[4]); cv.put("w_eng", w[5]); cv.put("w_nov", w[6]);
        cv.put("updates", upd);
        db.insertWithOnConflict("cluster_weights", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
    }

    public synchronized void saveArtistRelations(String artistName, List<String> relatedNames) {
        if (artistName == null || relatedNames == null || relatedNames.isEmpty()) return;
        String ak = artistName.toLowerCase().trim();
        if (ak.isEmpty()) return;
        long now = System.currentTimeMillis() / 1000L;
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            for (String rel : relatedNames) {
                String rk = rel == null ? "" : rel.toLowerCase().trim();
                if (rk.isEmpty() || rk.equals(ak)) continue;
                ContentValues cv = new ContentValues();
                cv.put("artist_key", ak); cv.put("related_key", rk); cv.put("weight", 1.0); cv.put("ts", now);
                db.insertWithOnConflict("artist_relations", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
            }
            db.setTransactionSuccessful();
        } catch (Throwable ignored) {} finally { db.endTransaction(); }
    }

    public synchronized Set<String> getRelatedArtists(List<String> artists) {
        Set<String> out = new HashSet<>();
        if (artists == null || artists.isEmpty()) return out;
        try {
            StringBuilder sb = new StringBuilder();
            List<String> args = new ArrayList<>();
            for (int i = 0; i < Math.min(5, artists.size()); i++) {
                String a = artists.get(i).toLowerCase().trim();
                if (a.isEmpty()) continue;
                if (sb.length() > 0) sb.append(",");
                sb.append("?"); args.add(a);
            }
            if (args.isEmpty()) return out;
            Cursor c = getReadableDatabase().rawQuery("SELECT related_key FROM artist_relations WHERE artist_key IN (" + sb.toString() + ")", args.toArray(new String[0]));
            while (c.moveToNext()) out.add(c.getString(0));
            c.close();
        } catch (Throwable ignored) {}
        return out;
    }

    public synchronized void saveCrowdLinks(String sourceId, List<String> targetIds, String sourceTag, float baseScore) {
        if (sourceId == null || sourceId.isEmpty() || targetIds == null || targetIds.isEmpty()) return;
        long now = System.currentTimeMillis() / 1000L;
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            int n = Math.min(20, targetIds.size());
            for (int i = 0; i < n; i++) {
                String tid = targetIds.get(i);
                if (tid == null || tid.isEmpty() || tid.equals(sourceId)) continue;
                float sc = baseScore * (1.0f - 0.45f * i / Math.max(1, n));
                ContentValues cv = new ContentValues();
                cv.put("source_id", sourceId); cv.put("target_id", tid);
                cv.put("score", sc); cv.put("source_tag", sourceTag); cv.put("ts", now);
                db.insertWithOnConflict("crowd_links", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
            }
            db.setTransactionSuccessful();
        } catch (Throwable ignored) {} finally { db.endTransaction(); }
    }

    public synchronized void savePlaylistCooccurrence(List<String> videoIds, String sourceTag) {
        if (videoIds == null || videoIds.size() < 2) return;
        long now = System.currentTimeMillis() / 1000L;
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            int n = Math.min(14, videoIds.size());
            for (int i = 0; i < n; i++) {
                String a = videoIds.get(i);
                if (a == null || a.isEmpty()) continue;
                for (int j = i + 1; j < Math.min(n, i + 4); j++) {
                    String b = videoIds.get(j);
                    if (b == null || b.isEmpty() || a.equals(b)) continue;
                    float sc = 0.48f - 0.06f * (j - i - 1);
                    ContentValues cv1 = new ContentValues();
                    cv1.put("source_id", a); cv1.put("target_id", b); cv1.put("score", sc); cv1.put("source_tag", sourceTag); cv1.put("ts", now);
                    db.insertWithOnConflict("crowd_links", null, cv1, SQLiteDatabase.CONFLICT_REPLACE);
                    ContentValues cv2 = new ContentValues();
                    cv2.put("source_id", b); cv2.put("target_id", a); cv2.put("score", sc); cv2.put("source_tag", sourceTag); cv2.put("ts", now);
                    db.insertWithOnConflict("crowd_links", null, cv2, SQLiteDatabase.CONFLICT_REPLACE);
                }
            }
            db.setTransactionSuccessful();
        } catch (Throwable ignored) {} finally { db.endTransaction(); }
    }

    public synchronized Map<String, Float> getCrowdScoresForSeeds(List<String> seedIds) {
        Map<String, Float> out = new HashMap<>();
        if (seedIds == null || seedIds.isEmpty()) return out;
        try {
            StringBuilder sb = new StringBuilder();
            List<String> args = new ArrayList<>();
            for (int i = 0; i < Math.min(5, seedIds.size()); i++) {
                String id = seedIds.get(i);
                if (id == null || id.isEmpty()) continue;
                if (sb.length() > 0) sb.append(",");
                sb.append("?"); args.add(id);
            }
            if (args.isEmpty()) return out;
            Cursor c = getReadableDatabase().rawQuery(
                "SELECT target_id, MAX(score), COUNT(*) FROM crowd_links WHERE source_id IN (" + sb.toString() + ") GROUP BY target_id",
                args.toArray(new String[0])
            );
            while (c.moveToNext()) {
                float mx = (float) c.getDouble(1);
                int cnt = c.getInt(2);
                out.put(c.getString(0), Math.min(1.0f, mx + 0.12f * (cnt - 1)));
            }
            c.close();
        } catch (Throwable ignored) {}
        return out;
    }

    public synchronized boolean hasTrackCrowdTags(String vid) {
        if (vid == null || vid.isEmpty()) return true;
        try {
            Cursor c = getReadableDatabase().rawQuery("SELECT 1 FROM track_crowd_tags WHERE video_id = ?", new String[]{vid});
            boolean ex = c.moveToFirst();
            c.close();
            return ex;
        } catch (Throwable ignored) { return false; }
    }

    public synchronized void saveTrackCrowdTags(String vid, String tags, String simArtists) {
        if (vid == null || vid.isEmpty()) return;
        try {
            ContentValues cv = new ContentValues();
            cv.put("video_id", vid);
            cv.put("tags", tags == null ? "" : tags);
            cv.put("similar_artists", simArtists == null ? "" : simArtists);
            cv.put("ts", System.currentTimeMillis() / 1000L);
            getWritableDatabase().insertWithOnConflict("track_crowd_tags", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
        } catch (Throwable ignored) {}
    }

    public synchronized Map<String, String> getTrackCrowdTagsMap() {
        Map<String, String> map = new HashMap<>();
        try {
            Cursor c = getReadableDatabase().rawQuery("SELECT video_id, tags || ' ' || similar_artists FROM track_crowd_tags WHERE tags != '' OR similar_artists != ''", null);
            while (c.moveToNext()) map.put(c.getString(0), c.getString(1));
            c.close();
        } catch (Throwable ignored) {}
        return map;
    }


    public synchronized List<String[]> getCircularTimeEvents(int curHour) {
        List<String[]> list = new ArrayList<>();
        try {
            Cursor c = getReadableDatabase().rawQuery(
                "SELECT video_id, weight, hour FROM events WHERE video_id != '' AND event_type != 'skip_mood' AND weight != 0 ORDER BY id DESC LIMIT 120",
                null
            );
            while (c.moveToNext()) {
                int h = c.getInt(2);
                int diff = Math.min(Math.abs(h - curHour), 24 - Math.abs(h - curHour));
                double g = Math.exp(-(diff * diff) / (2.0 * 2.5 * 2.5));
                if (g >= 0.12) {
                    list.add(new String[]{c.getString(0), String.valueOf(c.getDouble(1) * g)});
                }
            }
            c.close();
        } catch (Throwable ignored) {}
        return list;
    }

    private void recordArtistCoplay(String artist, long now) {
        String ak = artist == null ? "" : artist.toLowerCase().trim();
        if (ak.isEmpty() || "nieznany".equals(ak)) return;
        try {
            SQLiteDatabase db = getWritableDatabase();
            Cursor c = db.rawQuery(
                "SELECT lower(artist) FROM events WHERE event_type IN ('play_start','manual_play','complete') AND ts >= ? AND artist != '' AND lower(artist) != ? ORDER BY id DESC LIMIT 1",
                new String[]{String.valueOf(now - 2700L), ak}
            );
            if (c.moveToFirst()) {
                String pk = c.getString(0).trim();
                if (!pk.isEmpty() && !"nieznany".equals(pk) && !pk.equals(ak)) {
                    db.execSQL("INSERT INTO artist_coplay (artist_a, artist_b, weight, ts) VALUES (?, ?, 1.0, ?) ON CONFLICT(artist_a, artist_b) DO UPDATE SET weight = MIN(20.0, artist_coplay.weight + 1.0), ts = excluded.ts", new Object[]{ak, pk, now});
                    db.execSQL("INSERT INTO artist_coplay (artist_a, artist_b, weight, ts) VALUES (?, ?, 1.0, ?) ON CONFLICT(artist_a, artist_b) DO UPDATE SET weight = MIN(20.0, artist_coplay.weight + 1.0), ts = excluded.ts", new Object[]{pk, ak, now});
                }
            }
            c.close();
        } catch (Throwable ignored) {}
    }

    public synchronized Map<String, Float> getCoplayArtists(List<String> recentArtists) {
        Map<String, Float> out = new HashMap<>();
        if (recentArtists == null || recentArtists.isEmpty()) return out;
        try {
            StringBuilder sb = new StringBuilder();
            List<String> args = new ArrayList<>();
            for (int i = 0; i < Math.min(4, recentArtists.size()); i++) {
                String a = recentArtists.get(i).toLowerCase().trim();
                if (a.isEmpty()) continue;
                if (sb.length() > 0) sb.append(",");
                sb.append("?"); args.add(a);
            }
            if (args.isEmpty()) return out;
            Cursor c = getReadableDatabase().rawQuery("SELECT artist_b, MAX(weight) FROM artist_coplay WHERE artist_a IN (" + sb.toString() + ") GROUP BY artist_b", args.toArray(new String[0]));
            while (c.moveToNext()) out.put(c.getString(0), Math.min(1.0f, (float) c.getDouble(1) * 0.16f));
            c.close();
        } catch (Throwable ignored) {}
        return out;
    }


    public synchronized void registerIndexedTrack(JSONObject tr, long addedTs) {
        if (tr == null) return;
        String vid = tr.optString("id", tr.optString("video_id", "")).trim();
        if (vid.isEmpty()) return;
        try {
            getWritableDatabase().execSQL(
                "INSERT INTO tracks_cache (video_id, title, artist, thumb, fallback_thumb, source, added_ts) VALUES (?, ?, ?, ?, ?, 'analyzed', ?) " +
                "ON CONFLICT(video_id) DO UPDATE SET added_ts = CASE WHEN COALESCE(tracks_cache.added_ts, 0) = 0 THEN excluded.added_ts ELSE tracks_cache.added_ts END",
                new Object[]{vid, tr.optString("title", ""), tr.optString("artist", "Nieznany"), tr.optString("thumb", ""), tr.optString("fallbackThumb", ""), addedTs}
            );
        } catch (Throwable ignored) {}
    }

    public synchronized void deleteTracksByIds(Collection<String> ids) {
        if (ids == null || ids.isEmpty()) return;
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            for (String vid : ids) {
                if (vid == null || vid.isEmpty()) continue;
                db.delete("tracks_cache", "video_id=?", new String[]{vid});
                db.delete("crowd_links", "source_id=? OR target_id=?", new String[]{vid, vid});
                db.delete("track_crowd_tags", "video_id=?", new String[]{vid});
                db.delete("rec_impressions", "video_id=?", new String[]{vid});
            }
            db.setTransactionSuccessful();
        } catch (Throwable ignored) {} finally { db.endTransaction(); }
    }

    public synchronized Set<String> findAndDeleteStaleUnplayed(long maxAgeSeconds) {
        Set<String> stale = new HashSet<>();
        long cutoff = (System.currentTimeMillis() / 1000L) - maxAgeSeconds;
        try {
            Cursor c = getReadableDatabase().rawQuery(
                "SELECT video_id FROM tracks_cache WHERE play_count = 0 AND last_played_ts = 0 AND taste_score <= 0.0 AND source NOT IN ('liked', 'playlist') AND added_ts > 0 AND added_ts <= ?",
                new String[]{String.valueOf(cutoff)}
            );
            while (c.moveToNext()) {
                String vid = c.getString(0);
                if (vid != null && !vid.isEmpty()) stale.add(vid);
            }
            c.close();
            if (!stale.isEmpty()) deleteTracksByIds(stale);
        } catch (Throwable ignored) {}
        return stale;
    }


    public synchronized JSONObject getTrackBeatsCache(String vid) {
        if (vid == null || vid.isEmpty()) return null;
        try {
            Cursor c = getReadableDatabase().rawQuery("SELECT bpm, duration_ms, beats_json, spec_b64, step_ms FROM track_beats_cache WHERE video_id = ? AND COALESCE(ver, 1) >= 2", new String[]{vid});
            if (c.moveToFirst()) {
                JSONObject o = new JSONObject()
                    .put("id", vid)
                    .put("bpm", c.getDouble(0))
                    .put("duration_ms", c.getLong(1))
                    .put("beats", new JSONArray(c.getString(2)))
                    .put("spec_b64", c.getString(3))
                    .put("step_ms", c.getInt(4));
                c.close();
                return o;
            }
            c.close();
        } catch (Throwable ignored) {}
        return null;
    }

    public synchronized void saveTrackBeatsCache(String vid, JSONObject o) {
        if (vid == null || o == null || o.optJSONArray("beats") == null) return;
        try {
            ContentValues cv = new ContentValues();
            cv.put("video_id", vid);
            cv.put("bpm", o.optDouble("bpm", 120.0));
            cv.put("duration_ms", o.optLong("duration_ms", 0L));
            cv.put("beats_json", o.optJSONArray("beats").toString());
            cv.put("spec_b64", o.optString("spec_b64", ""));
            cv.put("step_ms", o.optInt("step_ms", 45));
            cv.put("ver", 2);
            cv.put("ts", System.currentTimeMillis() / 1000L);
            getWritableDatabase().insertWithOnConflict("track_beats_cache", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
        } catch (Throwable ignored) {}
    }

    public synchronized Map<String, Integer> getUserRatingsMap() {
        Map<String, Integer> m = new HashMap<>();
        try {
            Cursor c = getReadableDatabase().rawQuery("SELECT video_id, user_rating FROM tracks_cache WHERE COALESCE(user_rating, 0) > 0", null);
            while (c.moveToNext()) m.put(c.getString(0), c.getInt(1));
            c.close();
        } catch (Throwable ignored) {}
        return m;
    }

    private int scalarInt(String sql) {
        Cursor c = getReadableDatabase().rawQuery(sql, null); int v = c.moveToFirst() ? c.getInt(0) : 0; c.close(); return v;
    }

    public synchronized JSONObject getAiInspector(VectorEngine eng, BackgroundWorker w) {
        JSONObject out = new JSONObject();
        long now = System.currentTimeMillis() / 1000L;
        try {
            out.put("stats", getStats(eng, w));
            out.put("overview", eng.getOverview());
            out.put("last_decision", eng.lastRecSnapshot != null ? eng.lastRecSnapshot : new JSONObject());
            out.put("favorite_candidates", getFavoriteCandidates());

            JSONArray rules = new JSONArray();
            Object[][] ruleRows = new Object[][]{
                {"manual_play", "Reczny wybor utworu", "+4.0", "+1.25", "—", "0d"},
                {"like", "Polubienie utworu", "+3.5", "+1.20", "+0.90", "0d"},
                {"seek_back", "Cofniecie odsluchu (>4s)", "+3.0", "+1.10", "+1.00", "0d"},
                {"queue_add", "Dodanie do kolejki / Jako nastepny", "+2.5", "+0.90", "—", "0d"},
                {"save", "Zapis w bibliotece", "+2.0", "+0.85", "+0.70", "0d"},
                {"complete", "Pelny odsluch (>=85% lub koniec)", "+1.0", "+0.90", "+0.80", "0d"},
                {"skip_late", "Pozny skip (>=78%)", "+0.3", "+0.50", "+0.30", "0d"},
                {"search", "Wyszukiwanie", "+0.2", "—", "—", "0d"},
                {"skip_mid", "Srodkowy skip (18s..78%)", "-0.8", "-0.35", "-0.40", "0d"},
                {"skip_early", "Wczesny skip (<10% / 6-18s)", "-2.0", "-0.90", "-0.90", "0d (lub -> skip_mood na lubianym)"},
                {"skip_mood", "Inny nastroj (tylko ta sesja)", "0.0", "-1.15", "—", "1h w sesji (zmienia klaster)"},
                {"skip_heard", "Juz znam", "0.0", "—", "—", "14 dni"},
                {"skip_dislike", "Nie lubie", "-3.0", "-1.40", "-1.00", "180 dni"},
                {"track_rating", "Ocena 1..10", "-4.5 .. +7.5", "—", "-0.89 .. +1.0", "1=180d, 2=45d, 3=7d"}
            };
            for (Object[] rr : ruleRows) {
                rules.put(new JSONObject()
                    .put("event", rr[0]).put("label", rr[1])
                    .put("cache_delta", rr[2]).put("session_weight", rr[3])
                    .put("cluster_reward", rr[4]).put("cooldown", rr[5]));
            }
            out.put("rules", rules);

            JSONArray ledger = new JSONArray();
            Cursor cL = getReadableDatabase().rawQuery(
                "SELECT e.ts, e.hour, e.event_type, e.video_id, e.title, e.artist, round(e.position_sec,1), round(e.duration_sec,1), e.weight, e.rating, e.meta, " +
                "COALESCE(tc.taste_score, 0), COALESCE(tc.cooldown_until, 0) " +
                "FROM events e LEFT JOIN tracks_cache tc ON tc.video_id = e.video_id " +
                "ORDER BY e.id DESC LIMIT 30", null);
            while (cL.moveToNext()) {
                try {
                    long cd = cL.getLong(12);
                    int cdDays = cd > now ? (int) Math.ceil((cd - now) / 86400.0) : 0;
                    String origEv = "";
                    try { origEv = new JSONObject(cL.getString(10)).optString("orig_event", ""); } catch (Throwable ignored) {}
                    ledger.put(new JSONObject()
                        .put("ts", cL.getLong(0))
                        .put("hour", cL.getInt(1))
                        .put("event_type", cL.getString(2))
                        .put("orig_event", origEv)
                        .put("video_id", cL.getString(3))
                        .put("title", cL.getString(4))
                        .put("artist", cL.getString(5))
                        .put("pos", cL.getDouble(6))
                        .put("dur", cL.getDouble(7))
                        .put("weight", cL.getDouble(8))
                        .put("rating", cL.getInt(9))
                        .put("taste_score", Math.round(cL.getDouble(11) * 100.0) / 100.0)
                        .put("cooldown_days", cdDays));
                } catch (Throwable ignored) {}
            }
            cL.close();
            out.put("recent_ledger", ledger);

            JSONArray cwArr = new JSONArray();
            try {
                Cursor cW = getReadableDatabase().rawQuery("SELECT * FROM cluster_weights ORDER BY cluster_idx ASC", null);
                int idxC = cW.getColumnIndex("cluster_idx");
                int iM = cW.getColumnIndex("w_mert"), iT = cW.getColumnIndex("w_tim"), iR = cW.getColumnIndex("w_rhy"),
                    iMl = cW.getColumnIndex("w_mel"), iD = cW.getColumnIndex("w_dj"), iE = cW.getColumnIndex("w_eng"),
                    iN = cW.getColumnIndex("w_nov"), iU = cW.getColumnIndex("updates");
                while (cW.moveToNext()) {
                    cwArr.put(new JSONObject()
                        .put("cluster_idx", idxC >= 0 ? cW.getInt(idxC) : 0)
                        .put("w_mert", iM >= 0 ? Math.round(cW.getDouble(iM) * 1000.0) / 1000.0 : 0.45)
                        .put("w_tim", iT >= 0 ? Math.round(cW.getDouble(iT) * 1000.0) / 1000.0 : 0.20)
                        .put("w_rhy", iR >= 0 ? Math.round(cW.getDouble(iR) * 1000.0) / 1000.0 : 0.15)
                        .put("w_mel", iMl >= 0 ? Math.round(cW.getDouble(iMl) * 1000.0) / 1000.0 : 0.10)
                        .put("w_dj", iD >= 0 ? Math.round(cW.getDouble(iD) * 1000.0) / 1000.0 : 0.28)
                        .put("w_eng", iE >= 0 ? Math.round(cW.getDouble(iE) * 1000.0) / 1000.0 : 0.20)
                        .put("w_nov", iN >= 0 ? Math.round(cW.getDouble(iN) * 1000.0) / 1000.0 : 0.25)
                        .put("updates", iU >= 0 ? cW.getInt(iU) : 0));
                }
                cW.close();
            } catch (Throwable ignored) {}
            out.put("cluster_weights", cwArr);

            JSONArray loved = new JSONArray();
            Cursor cTop = getReadableDatabase().rawQuery(
                "SELECT video_id, title, artist, taste_score, play_count, COALESCE(user_rating, 0) FROM tracks_cache WHERE taste_score > 0 ORDER BY taste_score DESC LIMIT 8", null);
            while (cTop.moveToNext()) {
                loved.put(new JSONObject()
                    .put("id", cTop.getString(0)).put("title", cTop.getString(1)).put("artist", cTop.getString(2))
                    .put("taste_score", Math.round(cTop.getDouble(3) * 100.0) / 100.0)
                    .put("play_count", cTop.getInt(4)).put("rating", cTop.getInt(5)));
            }
            cTop.close();
            out.put("top_loved", loved);

            JSONArray cds = new JSONArray();
            Cursor cCd = getReadableDatabase().rawQuery(
                "SELECT video_id, title, artist, taste_score, cooldown_until, COALESCE(user_rating, 0) FROM tracks_cache WHERE cooldown_until > ? ORDER BY cooldown_until DESC LIMIT 12",
                new String[]{String.valueOf(now)});
            while (cCd.moveToNext()) {
                int days = (int) Math.ceil((cCd.getLong(4) - now) / 86400.0);
                cds.put(new JSONObject()
                    .put("id", cCd.getString(0)).put("title", cCd.getString(1)).put("artist", cCd.getString(2))
                    .put("taste_score", Math.round(cCd.getDouble(3) * 100.0) / 100.0)
                    .put("days_left", days).put("rating", cCd.getInt(5)));
            }
            cCd.close();
            out.put("cooldowns", cds);
            out.put("banned_artists", getTasteContext().optJSONArray("banned_artists"));
        } catch (Throwable ignored) {}
        return out;
    }
}
