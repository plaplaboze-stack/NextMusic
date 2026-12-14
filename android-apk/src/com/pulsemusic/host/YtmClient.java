package com.pulsemusic.host;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.util.*;
import java.util.concurrent.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class YtmClient {
    private static final String YT_CONTEXT = "{\"context\":{\"client\":{\"clientName\":\"WEB_REMIX\",\"clientVersion\":\"1.20250115.01.00\",\"hl\":\"en\",\"gl\":\"US\"}}}";
    private static final Map<String, Object[]> THUMB_CACHE = new LinkedHashMap<String, Object[]>(16, 0.75f, true) {
        @Override protected boolean removeEldestEntry(Map.Entry<String, Object[]> e) { return size() > 220; }
    };

    private static String httpPostJson(String urlStr, String jsonBody) {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(urlStr).openConnection();
            c.setRequestMethod("POST"); c.setDoOutput(true); c.setConnectTimeout(7000); c.setReadTimeout(9000);
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/128.0.0.0");
            c.setRequestProperty("Origin", "https://music.youtube.com");
            OutputStream os = c.getOutputStream(); os.write(jsonBody.getBytes("UTF-8")); os.close();
            if (c.getResponseCode() != 200) return null;
            return readAll(c.getInputStream());
        } catch (Throwable ignored) { return null; }
    }

    private static String httpGet(String urlStr) {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(urlStr).openConnection();
            c.setConnectTimeout(6000); c.setReadTimeout(8000);
            c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36");
            if (c.getResponseCode() != 200) return null;
            return readAll(c.getInputStream());
        } catch (Throwable ignored) { return null; }
    }

    private static String readAll(InputStream is) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream(); byte[] buf = new byte[8192]; int r;
        while ((r = is.read(buf)) != -1) bos.write(buf, 0, r); is.close();
        return bos.toString("UTF-8");
    }

    public static synchronized Object[] fetchThumb(Context ctx, String vid, String u) {
        String key = vid + "::" + u;
        if (THUMB_CACHE.containsKey(key)) return THUMB_CACHE.get(key);
        List<String> cands = new ArrayList<>();
        if (u != null && u.startsWith("http")) cands.add(u);
        if (vid != null && !vid.isEmpty() && !vid.startsWith("local_")) {
            cands.add("https://i.ytimg.com/vi/" + vid + "/sddefault.jpg");
            cands.add("https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg");
            cands.add("https://i.ytimg.com/vi/" + vid + "/mqdefault.jpg");
        }
        for (String url : cands) {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(5000); c.setReadTimeout(6000);
                c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0");
                if (c.getResponseCode() == 200) {
                    InputStream is = c.getInputStream(); ByteArrayOutputStream bos = new ByteArrayOutputStream();
                    byte[] buf = new byte[8192]; int r; while ((r = is.read(buf)) != -1) bos.write(buf, 0, r); is.close();
                    byte[] data = bos.toByteArray();
                    if (data.length > 1600) {
                        String mime = c.getContentType(); if (mime == null) mime = "image/jpeg"; if (mime.contains(";")) mime = mime.split(";")[0];
                        Object[] val = new Object[]{mime, data}; THUMB_CACHE.put(key, val); return val;
                    }
                }
            } catch (Throwable ignored) {}
        }
        try {
            InputStream is = ctx.getAssets().open("icon-192.png"); ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192]; int r; while ((r = is.read(buf)) != -1) bos.write(buf, 0, r); is.close();
            return new Object[]{"image/png", bos.toByteArray()};
        } catch (Throwable ignored) { return null; }
    }

    private static void collectRenderers(Object node, String key, List<JSONObject> out) {
        if (node instanceof JSONObject) {
            JSONObject obj = (JSONObject) node;
            if (obj.has(key)) { JSONObject item = obj.optJSONObject(key); if (item != null) out.add(item); }
            Iterator<String> it = obj.keys(); while (it.hasNext()) collectRenderers(obj.opt(it.next()), key, out);
        } else if (node instanceof JSONArray) {
            JSONArray arr = (JSONArray) node; for (int i = 0; i < arr.length(); i++) collectRenderers(arr.opt(i), key, out);
        }
    }

    private static String runsText(JSONObject obj) {
        if (obj == null) return "";
        JSONArray runs = obj.optJSONArray("runs");
        if (runs == null) return obj.optString("simpleText", "");
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < runs.length(); i++) {
            JSONObject r = runs.optJSONObject(i);
            if (r != null) sb.append(r.optString("text", ""));
        }
        return sb.toString().trim();
    }

    private static String lastThumb(JSONObject renderer) {
        JSONObject th = renderer.optJSONObject("thumbnail"); if (th == null) return "";
        JSONObject mt = th.optJSONObject("musicThumbnailRenderer"); if (mt == null) return "";
        JSONObject inner = mt.optJSONObject("thumbnail"); if (inner == null) return "";
        JSONArray arr = inner.optJSONArray("thumbnails");
        if (arr != null && arr.length() > 0) {
            JSONObject last = arr.optJSONObject(arr.length() - 1);
            if (last != null) return last.optString("url", "");
        }
        return "";
    }

    public static List<JSONObject> getWatchPlaylist(String vid, int limit) {
        List<JSONObject> out = new ArrayList<>();
        try {
            JSONObject body = new JSONObject(YT_CONTEXT).put("videoId", vid).put("isAudioOnly", true);
            String raw = httpPostJson("https://music.youtube.com/youtubei/v1/next?prettyPrint=false", body.toString());
            if (raw == null) return out;
            List<JSONObject> items = new ArrayList<>(); collectRenderers(new JSONObject(raw), "playlistPanelVideoRenderer", items);
            for (JSONObject it : items) {
                String v = it.optString("videoId", ""); if (v.isEmpty()) continue;
                String title = runsText(it.optJSONObject("title")), artist = runsText(it.optJSONObject("longBylineText"));
                if (artist.contains("•")) artist = artist.split("•")[0].trim();
                out.add(new JSONObject().put("id", v).put("title", title).put("artist", artist.isEmpty() ? "Nieznany" : artist).put("thumb", "https://i.ytimg.com/vi/" + v + "/maxresdefault.jpg"));
                if (out.size() >= limit) break;
            }
        } catch (Throwable ignored) {}
        return out;
    }

    public static JSONObject searchYtm(String query, VectorEngine eng) {
        JSONObject res = new JSONObject(); JSONArray songs = new JSONArray(), artists = new JSONArray(), albums = new JSONArray();
        try {
            String rSongs = httpPostJson("https://music.youtube.com/youtubei/v1/search?prettyPrint=false", new JSONObject(YT_CONTEXT).put("query", query).put("params", "EgWKAQIIAWoMEAMQBBAJEAoQBRAV").toString());
            if (rSongs != null) {
                List<JSONObject> items = new ArrayList<>(); collectRenderers(new JSONObject(rSongs), "musicResponsiveListItemRenderer", items);
                Set<String> seen = new HashSet<>();
                for (JSONObject it : items) {
                    JSONObject pid = it.optJSONObject("playlistItemData"); if (pid == null) continue;
                    String vid = pid.optString("videoId", ""); if (vid.isEmpty() || !seen.add(vid)) continue;
                    JSONArray cols = it.optJSONArray("flexColumns"); String title = "", artist = "Nieznany";
                    if (cols != null && cols.length() >= 1) { JSONObject c0 = cols.optJSONObject(0).optJSONObject("musicResponsiveListItemFlexColumnRenderer"); title = runsText(c0 != null ? c0.optJSONObject("text") : null); }
                    if (cols != null && cols.length() >= 2) { JSONObject c1 = cols.optJSONObject(1).optJSONObject("musicResponsiveListItemFlexColumnRenderer"); String sub = runsText(c1 != null ? c1.optJSONObject("text") : null); artist = sub.contains("•") ? sub.split("•")[0].trim() : sub; }
                    String th = lastThumb(it);
                    JSONObject s = new JSONObject().put("id", vid).put("title", title).put("artist", artist).put("thumb", !th.isEmpty() ? th : "https://i.ytimg.com/vi/" + vid + "/maxresdefault.jpg").put("fallbackThumb", "https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg");
                    Integer ix = eng.idToIdx.get(vid); if (eng.ready && ix != null) s.put("bpm", Math.round(eng.bpm[ix])).put("camelot", eng.camelot[ix]).put("indexed", true);
                    songs.put(s); if (songs.length() >= 15) break;
                }
            }
            String rArt = httpPostJson("https://music.youtube.com/youtubei/v1/search?prettyPrint=false", new JSONObject(YT_CONTEXT).put("query", query).put("params", "EgWKAQIgAWoMEAMQBBAJEAoQBRAV").toString());
            if (rArt != null) {
                List<JSONObject> items = new ArrayList<>(); collectRenderers(new JSONObject(rArt), "musicResponsiveListItemRenderer", items);
                for (JSONObject it : items) {
                    JSONObject nav = it.optJSONObject("navigationEndpoint"), br = nav != null ? nav.optJSONObject("browseEndpoint") : null;
                    String bid = br != null ? br.optString("browseId", "") : ""; if (!bid.startsWith("UC")) continue;
                    JSONArray cols = it.optJSONArray("flexColumns"); String nm = "";
                    if (cols != null && cols.length() >= 1) { JSONObject c0 = cols.optJSONObject(0).optJSONObject("musicResponsiveListItemFlexColumnRenderer"); nm = runsText(c0 != null ? c0.optJSONObject("text") : null); }
                    artists.put(new JSONObject().put("browseId", bid).put("name", nm).put("thumb", lastThumb(it)));
                    if (artists.length() >= 6) break;
                }
            }
        } catch (Throwable ignored) {}
        if (artists.length() == 0) {
            try {
                String dz = httpGet("https://api.deezer.com/search/artist?limit=5&q=" + URLEncoder.encode(query, "UTF-8"));
                if (dz != null) {
                    JSONArray arr = new JSONObject(dz).optJSONArray("data");
                    if (arr != null) for (int i = 0; i < arr.length(); i++) {
                        JSONObject d = arr.optJSONObject(i);
                        if (d != null) artists.put(new JSONObject().put("browseId", "DZ_" + d.optLong("id")).put("name", d.optString("name")).put("thumb", d.optString("picture_medium")));
                    }
                }
            } catch (Throwable ignored) {}
        }
        try { res.put("songs", songs).put("artists", artists).put("albums", albums); } catch (Throwable ignored) {}
        return res;
    }

    private static final Map<String, String> VIEWS_CACHE = Collections.synchronizedMap(new LinkedHashMap<String, String>(64, 0.75f, true) {
        @Override protected boolean removeEldestEntry(Map.Entry<String, String> e) { return size() > 600; }
    });

    private static String fmtViewsPl(String raw) {
        if (raw == null) return "";
        String s = raw.replace("\u00a0", " ").trim();
        if (s.isEmpty()) return "";
        if (s.matches("\\d+")) {
            try {
                long n = Long.parseLong(s);
                if (n >= 1_000_000_000L) return String.format(Locale.US, "%.1f", n / 1e9).replace('.', ',') + " mld wyśw.";
                if (n >= 1_000_000L) {
                    String val = n < 10_000_000L ? String.format(Locale.US, "%.1f", n / 1e6).replace('.', ',') : String.valueOf(Math.round(n / 1e6));
                    return val + " mln wyśw.";
                }
                if (n >= 1_000L) return Math.round(n / 1e3) + " tys. wyśw.";
                return n + " wyśw.";
            } catch (Throwable ignored) {}
        }
        Matcher m = Pattern.compile("([\\d.,]+)\\s*([BMKbmktT])").matcher(s);
        if (m.find()) {
            String num = m.group(1).replace('.', ',');
            String suf = m.group(2).toUpperCase(Locale.US);
            if ("B".equals(suf)) return num + " mld wyśw.";
            if ("M".equals(suf)) return num + " mln wyśw.";
            if ("K".equals(suf) || "T".equals(suf)) return num + " tys. wyśw.";
        }
        if (s.toLowerCase(Locale.US).contains("mln") || s.toLowerCase(Locale.US).contains("mld") || s.toLowerCase(Locale.US).contains("tys")) {
            return s.replaceAll("(?i)odtworze[nń]|wyświetle[nń]|plays|views", "wyśw.").trim();
        }
        return "";
    }

    private static String extractViewsFromCols(JSONArray cols) {
        if (cols == null) return "";
        for (int i = 1; i < cols.length(); i++) {
            JSONObject col = cols.optJSONObject(i);
            if (col == null) continue;
            JSONObject r = col.optJSONObject("musicResponsiveListItemFlexColumnRenderer");
            String txt = runsText(r != null ? r.optJSONObject("text") : null);
            if (txt == null || txt.isEmpty()) continue;
            String[] parts = txt.split("\\s*[•·]\\s*");
            for (String part : parts) {
                String p = part.trim();
                if (p.matches(".*(?i)(plays|views|odtworz|wyśw|\\d+\\s*[BMKbmktT]).*") && !p.matches("^\\d+:\\d{2}$")) {
                    String fm = fmtViewsPl(p);
                    if (!fm.isEmpty()) return fm;
                }
            }
        }
        return "";
    }

    private static void enrichViewsParallel(List<JSONObject> items, int limit) {
        if (items == null || items.isEmpty()) return;
        List<JSONObject> missing = new ArrayList<>();
        int cap = Math.min(limit, items.size());
        for (int i = 0; i < cap; i++) {
            JSONObject it = items.get(i);
            String vid = it.optString("id", "");
            if (vid.isEmpty() || !it.optString("views", "").isEmpty()) continue;
            String cached = VIEWS_CACHE.get(vid);
            if (cached != null) {
                if (!cached.isEmpty()) try { it.put("views", cached); } catch (Throwable ignored) {}
            } else if (missing.size() < 15) {
                missing.add(it);
            }
        }
        if (missing.isEmpty()) return;
        ExecutorService ex = Executors.newFixedThreadPool(Math.min(6, missing.size()));
        try {
            for (final JSONObject it : missing) {
                ex.submit(() -> {
                    String vid = it.optString("id", "");
                    if (vid.isEmpty()) return;
                    try {
                        String body = new JSONObject(YT_CONTEXT).put("videoId", vid).toString();
                        String raw = httpPostJson("https://music.youtube.com/youtubei/v1/player?prettyPrint=false", body);
                        if (raw != null) {
                            JSONObject vd = new JSONObject(raw).optJSONObject("videoDetails");
                            String vc = vd != null ? vd.optString("viewCount", "") : "";
                            String fm = fmtViewsPl(vc);
                            VIEWS_CACHE.put(vid, fm);
                            if (!fm.isEmpty()) it.put("views", fm);
                        }
                    } catch (Throwable ignored) {}
                });
            }
            ex.shutdown();
            ex.awaitTermination(3200, TimeUnit.MILLISECONDS);
        } catch (Throwable ignored) {
        } finally {
            ex.shutdownNow();
        }
    }

    private static void collectArtistSongsFromRoot(JSONObject root, String realName, VectorEngine eng, Set<String> seenV, JSONArray songs, List<JSONObject> songObjs, int maxSongs) {
        if (root == null) return;
        List<JSONObject> listItems = new ArrayList<>();
        collectRenderers(root, "musicResponsiveListItemRenderer", listItems);
        for (JSONObject it : listItems) {
            if (songs.length() >= maxSongs) break;
            try {
            JSONObject pid = it.optJSONObject("playlistItemData");
            if (pid == null) continue;
            String vid = pid.optString("videoId", "");
            if (vid.isEmpty() || !seenV.add(vid)) continue;
            JSONArray cols = it.optJSONArray("flexColumns");
            String t = "";
            if (cols != null && cols.length() >= 1) {
                JSONObject c0 = cols.optJSONObject(0).optJSONObject("musicResponsiveListItemFlexColumnRenderer");
                t = runsText(c0 != null ? c0.optJSONObject("text") : null);
            }
            String v = extractViewsFromCols(cols);
            JSONObject so = new JSONObject()
                .put("id", vid)
                .put("title", t)
                .put("artist", realName)
                .put("views", v)
                .put("thumb", "https://i.ytimg.com/vi/" + vid + "/maxresdefault.jpg")
                .put("fallbackThumb", "https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg");
            if (eng != null && eng.ready) {
                Integer ix = eng.idToIdx.get(vid);
                if (ix != null) so.put("bpm", Math.round(eng.bpm[ix])).put("camelot", eng.camelot[ix]).put("indexed", true);
            }
            songs.put(so);
            songObjs.add(so);
            } catch (Throwable ignored) {}
        }
    }

    public static JSONObject getArtistPanel(String name, String browseId, AppDatabase db, VectorEngine eng) {
        JSONObject out = new JSONObject();
        try {
            String bid = browseId;
            if ((bid == null || bid.isEmpty() || bid.startsWith("DZ_")) && name != null && !name.isEmpty()) {
                JSONArray arts = searchYtm(name, eng).optJSONArray("artists");
                if (arts != null && arts.length() > 0) {
                    String cand = arts.optJSONObject(0).optString("browseId", "");
                    if (cand.startsWith("UC")) bid = cand;
                }
            }
            String realName = name != null ? name : "Wykonawca", thumb = "", subs = "", desc = "";
            JSONArray songs = new JSONArray(), albums = new JSONArray(), related = new JSONArray();
            List<JSONObject> songObjs = new ArrayList<>();
            List<String> relNames = new ArrayList<>();
            Set<String> seenV = new HashSet<>();

            if (bid != null && bid.startsWith("UC")) {
                String raw = httpPostJson("https://music.youtube.com/youtubei/v1/browse?prettyPrint=false", new JSONObject(YT_CONTEXT).put("browseId", bid).toString());
                if (raw != null) {
                    JSONObject root = new JSONObject(raw), hdr = root.optJSONObject("header");
                    JSONObject mh = hdr != null ? hdr.optJSONObject("musicImmersiveHeaderRenderer") : null;
                    if (mh == null && hdr != null) mh = hdr.optJSONObject("musicVisualHeaderRenderer");
                    if (mh != null) {
                        realName = runsText(mh.optJSONObject("title"));
                        desc = runsText(mh.optJSONObject("description"));
                        thumb = lastThumb(mh);
                        if (thumb.isEmpty()) {
                            JSONObject th = mh.optJSONObject("thumbnail");
                            if (th != null && th.optJSONObject("musicThumbnailRenderer") != null) {
                                JSONArray ta = th.optJSONObject("musicThumbnailRenderer").optJSONObject("thumbnail").optJSONArray("thumbnails");
                                if (ta != null && ta.length() > 0) thumb = ta.optJSONObject(ta.length() - 1).optString("url", "");
                            }
                        }
                    }

                    collectArtistSongsFromRoot(root, realName, eng, seenV, songs, songObjs, 25);

                    if (songs.length() < 25) {
                        List<JSONObject> shelves = new ArrayList<>();
                        collectRenderers(root, "musicShelfRenderer", shelves);
                        for (JSONObject sh : shelves) {
                            JSONObject be = sh.optJSONObject("bottomEndpoint");
                            JSONObject br = be != null ? be.optJSONObject("browseEndpoint") : null;
                            if (br == null) continue;
                            String sBid = br.optString("browseId", "");
                            if (sBid.isEmpty()) continue;
                            if (sBid.startsWith("VL") || sBid.startsWith("MPAD") || sBid.startsWith("OLAK")) {
                                JSONObject req = new JSONObject(YT_CONTEXT).put("browseId", sBid);
                                String pr = br.optString("params", "");
                                if (!pr.isEmpty()) req.put("params", pr);
                                String sRaw = httpPostJson("https://music.youtube.com/youtubei/v1/browse?prettyPrint=false", req.toString());
                                if (sRaw != null) collectArtistSongsFromRoot(new JSONObject(sRaw), realName, eng, seenV, songs, songObjs, 25);
                                if (songs.length() >= 15) break;
                            }
                        }
                    }

                    List<JSONObject> twoRows = new ArrayList<>();
                    collectRenderers(root, "musicTwoRowItemRenderer", twoRows);
                    for (JSONObject tr : twoRows) {
                        JSONObject nav = tr.optJSONObject("navigationEndpoint"), br = nav != null ? nav.optJSONObject("browseEndpoint") : null;
                        String itemBid = br != null ? br.optString("browseId", "") : "", t = runsText(tr.optJSONObject("title")), sub = runsText(tr.optJSONObject("subtitle")), rth = "";
                        JSONObject trTh = tr.optJSONObject("thumbnailRenderer");
                        if (trTh != null && trTh.optJSONObject("musicThumbnailRenderer") != null) {
                            JSONArray ta = trTh.optJSONObject("musicThumbnailRenderer").optJSONObject("thumbnail").optJSONArray("thumbnails");
                            if (ta != null && ta.length() > 0) rth = ta.optJSONObject(ta.length() - 1).optString("url", "");
                        }
                        if (itemBid.startsWith("MPRE") && albums.length() < 8) albums.put(new JSONObject().put("browseId", itemBid).put("title", t).put("year", sub).put("thumb", rth));
                        else if (itemBid.startsWith("UC") && related.length() < 8) {
                            related.put(new JSONObject().put("browseId", itemBid).put("name", t).put("thumb", rth));
                            relNames.add(t);
                        }
                    }
                }
            }

            if (songs.length() < 10) {
                JSONArray fb = searchYtm(realName, eng).optJSONArray("songs");
                if (fb != null) {
                    for (int i = 0; i < fb.length() && songs.length() < 25; i++) {
                        JSONObject s = fb.optJSONObject(i);
                        if (s == null) continue;
                        String vid = s.optString("id", "");
                        if (vid.isEmpty() || !seenV.add(vid)) continue;
                        songs.put(s);
                        songObjs.add(s);
                    }
                }
            }

            enrichViewsParallel(songObjs, 20);

            if (db != null && !relNames.isEmpty()) db.saveArtistRelations(realName, relNames);
            int[] dbStat = db.checkOrMarkArtist("check", realName);
            int idxCnt = 0;
            String ak = realName.toLowerCase();
            if (eng != null && eng.ready) for (JSONObject m : eng.metaList) if (m.optString("artist").toLowerCase().contains(ak)) idxCnt++;
            out.put("name", realName).put("browseId", bid != null ? bid : "").put("subscribers", subs)
               .put("description", desc.length() > 320 ? desc.substring(0, 320) : desc).put("thumb", thumb)
               .put("discovered_count", dbStat[0]).put("threshold", 15).put("crawled", dbStat[1] == 1).put("indexed_count", idxCnt)
               .put("songs", songs).put("albums", albums).put("related", related);
        } catch (Throwable e) { try { out.put("error", "Blad profilu: " + e.getMessage()); } catch (Throwable ignored) {} }
        return out;
    }

    public static JSONObject getAlbumTracks(String browseId) {
        return getAlbumTracks(browseId, null);
    }

    public static JSONObject getAlbumTracks(String browseId, VectorEngine eng) {
        JSONObject out = new JSONObject(); JSONArray tracks = new JSONArray();
        List<JSONObject> trackObjs = new ArrayList<>();
        String albTitle = "Album", albArtist = "", albThumb = "";
        try {
            String raw = httpPostJson("https://music.youtube.com/youtubei/v1/browse?prettyPrint=false", new JSONObject(YT_CONTEXT).put("browseId", browseId).toString());
            if (raw != null) {
                JSONObject root = new JSONObject(raw);
                List<JSONObject> hdrs = new ArrayList<>();
                collectRenderers(root, "musicResponsiveHeaderRenderer", hdrs);
                if (hdrs.isEmpty()) collectRenderers(root, "musicDetailHeaderRenderer", hdrs);
                if (!hdrs.isEmpty()) {
                    JSONObject h0 = hdrs.get(0);
                    String ht = runsText(h0.optJSONObject("title"));
                    if (!ht.isEmpty()) albTitle = ht;
                    String ha = runsText(h0.optJSONObject("straplineTextOne"));
                    if (ha.isEmpty()) ha = runsText(h0.optJSONObject("subtitle"));
                    if (!ha.isEmpty()) albArtist = ha.split("\\s*[•·]\\s*")[0].trim();
                    albThumb = lastThumb(h0);
                }

                List<JSONObject> items = new ArrayList<>();
                collectRenderers(root, "musicResponsiveListItemRenderer", items);
                for (JSONObject it : items) {
                    JSONObject pid = it.optJSONObject("playlistItemData");
                    if (pid == null) continue;
                    String vid = pid.optString("videoId", "");
                    if (vid.isEmpty()) continue;
                    JSONArray cols = it.optJSONArray("flexColumns");
                    String title = "";
                    if (cols != null && cols.length() >= 1) {
                        JSONObject c0 = cols.optJSONObject(0).optJSONObject("musicResponsiveListItemFlexColumnRenderer");
                        title = runsText(c0 != null ? c0.optJSONObject("text") : null);
                    }
                    String trArtist = albArtist.isEmpty() ? albTitle : albArtist;
                    if (cols != null && cols.length() >= 2) {
                        JSONObject c1 = cols.optJSONObject(1).optJSONObject("musicResponsiveListItemFlexColumnRenderer");
                        String aTxt = runsText(c1 != null ? c1.optJSONObject("text") : null);
                        if (!aTxt.isEmpty() && !aTxt.matches(".*(?i)(plays|views|odtworz|wyśw).*") && !aTxt.matches("^\\d+:\\d{2}$")) {
                            trArtist = aTxt.split("\\s*[•·]\\s*")[0].trim();
                        }
                    }
                    String v = extractViewsFromCols(cols);
                    JSONObject trObj = new JSONObject()
                        .put("id", vid)
                        .put("title", title)
                        .put("artist", trArtist)
                        .put("views", v)
                        .put("thumb", "https://i.ytimg.com/vi/" + vid + "/maxresdefault.jpg")
                        .put("fallbackThumb", !albThumb.isEmpty() ? albThumb : ("https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg"));
                    if (eng != null && eng.ready) {
                        Integer ix = eng.idToIdx.get(vid);
                        if (ix != null) trObj.put("bpm", Math.round(eng.bpm[ix])).put("camelot", eng.camelot[ix]).put("indexed", true);
                    }
                    tracks.put(trObj);
                    trackObjs.add(trObj);
                }
            }
            enrichViewsParallel(trackObjs, 25);
            out.put("title", albTitle).put("artist", albArtist).put("thumb", albThumb).put("tracks", tracks);
        } catch (Throwable ignored) {}
        return out;
    }
    public static List<List<String>> fetchCommunityPlaylistTracks(String query, int maxPlaylists) {
        List<List<String>> out = new ArrayList<>();
        if (query == null || query.trim().isEmpty()) return out;
        try {
            String raw = httpPostJson("https://music.youtube.com/youtubei/v1/search?prettyPrint=false",
                new JSONObject(YT_CONTEXT).put("query", query + " playlist").toString());
            if (raw == null) return out;
            List<JSONObject> rows = new ArrayList<>();
            collectRenderers(new JSONObject(raw), "musicResponsiveListItemRenderer", rows);
            Set<String> seenPl = new HashSet<>();
            for (JSONObject it : rows) {
                JSONObject nav = it.optJSONObject("navigationEndpoint");
                JSONObject br = nav != null ? nav.optJSONObject("browseEndpoint") : null;
                String bid = br != null ? br.optString("browseId", "") : "";
                if (!bid.startsWith("VL") || !seenPl.add(bid)) continue;
                String plRaw = httpPostJson("https://music.youtube.com/youtubei/v1/browse?prettyPrint=false",
                    new JSONObject(YT_CONTEXT).put("browseId", bid).toString());
                if (plRaw == null) continue;
                List<JSONObject> trs = new ArrayList<>();
                collectRenderers(new JSONObject(plRaw), "musicResponsiveListItemRenderer", trs);
                List<String> vids = new ArrayList<>();
                for (JSONObject tr : trs) {
                    JSONObject pid = tr.optJSONObject("playlistItemData");
                    if (pid == null) continue;
                    String v = pid.optString("videoId", "");
                    if (!v.isEmpty()) vids.add(v);
                    if (vids.size() >= 14) break;
                }
                if (vids.size() >= 3) out.add(vids);
                if (out.size() >= maxPlaylists) break;
            }
        } catch (Throwable ignored) {}
        return out;
    }

    public static String[] fetchListenBrainzAndLastFmCrowd(String artist, String title, String lastFmKey) {
        Set<String> tags = new LinkedHashSet<>();
        Set<String> simArtists = new LinkedHashSet<>();
        String ca = AudioAnalyzer.cleanQuery(artist), ct = AudioAnalyzer.cleanQuery(title);
        if (ct.isEmpty()) return new String[]{"", ""};

        // 1. MusicBrainz + ListenBrainz (100% darmowe, bez klucza)
        try {
            String q = URLEncoder.encode("recording:\"" + ct + "\"" + (ca.isEmpty() ? "" : (" AND artist:\"" + ca + "\"")), "UTF-8");
            HttpURLConnection c = (HttpURLConnection) new URL("https://musicbrainz.org/ws/2/recording/?query=" + q + "&limit=1&fmt=json").openConnection();
            c.setConnectTimeout(4500); c.setReadTimeout(5000);
            c.setRequestProperty("User-Agent", "NextMusic/2.0 (https://github.com/nextmusic)");
            if (c.getResponseCode() == 200) {
                JSONObject mb = new JSONObject(readAll(c.getInputStream()));
                JSONArray recs = mb.optJSONArray("recordings");
                if (recs != null && recs.length() > 0) {
                    JSONObject r0 = recs.getJSONObject(0);
                    String mbid = r0.optString("id", "");
                    JSONArray mbTags = r0.optJSONArray("tags");
                    if (mbTags != null) for (int i = 0; i < Math.min(8, mbTags.length()); i++) {
                        String tn = mbTags.getJSONObject(i).optString("name", "").trim().toLowerCase();
                        if (!tn.isEmpty()) tags.add(tn);
                    }
                    if (!mbid.isEmpty()) {
                        String lbRaw = httpGet("https://labs.api.listenbrainz.org/similar-recordings/json?algorithm=session_based_days_9000_session_300_contribution_5_threshold_15_limit_50_skip_30&recording_mbids=" + URLEncoder.encode(mbid, "UTF-8"));
                        if (lbRaw != null && lbRaw.trim().startsWith("[")) {
                            JSONArray arr = new JSONArray(lbRaw);
                            for (int i = 0; i < Math.min(12, arr.length()); i++) {
                                JSONObject item = arr.optJSONObject(i);
                                if (item == null) continue;
                                String sa = item.optString("artist_credit_name", "").trim();
                                if (!sa.isEmpty() && !sa.equalsIgnoreCase(ca)) simArtists.add(sa);
                            }
                        }
                    }
                }
            }
        } catch (Throwable ignored) {}

        // 2. Opcjonalny Last.fm API Key (dla posiadaczy klucza Pro/legacy)
        if (lastFmKey != null && !lastFmKey.trim().isEmpty() && !ca.isEmpty()) {
            try {
                String k = URLEncoder.encode(lastFmKey.trim(), "UTF-8");
                String eA = URLEncoder.encode(ca, "UTF-8"), eT = URLEncoder.encode(ct, "UTF-8");
                String tRaw = httpGet("https://ws.audioscrobbler.com/2.0/?method=track.getTopTags&artist=" + eA + "&track=" + eT + "&api_key=" + k + "&format=json");
                if (tRaw != null) {
                    JSONArray ta = new JSONObject(tRaw).optJSONObject("toptags") != null ? new JSONObject(tRaw).optJSONObject("toptags").optJSONArray("tag") : null;
                    if (ta != null) for (int i = 0; i < Math.min(8, ta.length()); i++) {
                        String tn = ta.getJSONObject(i).optString("name", "").trim().toLowerCase();
                        if (!tn.isEmpty()) tags.add(tn);
                    }
                }
                String sRaw = httpGet("https://ws.audioscrobbler.com/2.0/?method=artist.getSimilar&artist=" + eA + "&limit=8&api_key=" + k + "&format=json");
                if (sRaw != null) {
                    JSONArray sa = new JSONObject(sRaw).optJSONObject("similarartists") != null ? new JSONObject(sRaw).optJSONObject("similarartists").optJSONArray("artist") : null;
                    if (sa != null) for (int i = 0; i < sa.length(); i++) {
                        String nm = sa.getJSONObject(i).optString("name", "").trim();
                        if (!nm.isEmpty()) simArtists.add(nm);
                    }
                }
            } catch (Throwable ignored) {}
        }

        return new String[]{ String.join(",", tags), String.join(",", simArtists) };
    }

    public static void pushCommunityTransition(String baseUrl, String fromId, String toId, double reward) {
        if (baseUrl == null || baseUrl.trim().isEmpty() || fromId == null || toId == null || fromId.isEmpty() || toId.isEmpty() || fromId.equals(toId)) return;
        try {
            String u = baseUrl.trim().replaceAll("/+$", "") + "/transition";
            httpPostJson(u, new JSONObject().put("from_id", fromId).put("to_id", toId).put("reward", reward).toString());
        } catch (Throwable ignored) {}
    }

    public static List<String> fetchCommunityTransitions(String baseUrl, String videoId) {
        List<String> out = new ArrayList<>();
        if (baseUrl == null || baseUrl.trim().isEmpty() || videoId == null || videoId.isEmpty()) return out;
        try {
            String u = baseUrl.trim().replaceAll("/+$", "") + "/similar?video_id=" + URLEncoder.encode(videoId, "UTF-8");
            String raw = httpGet(u);
            if (raw != null) {
                JSONArray arr = new JSONObject(raw).optJSONArray("tracks");
                if (arr != null) for (int i = 0; i < arr.length(); i++) {
                    String id = arr.optString(i, "");
                    if (!id.isEmpty()) out.add(id);
                }
            }
        } catch (Throwable ignored) {}
        return out;
    }

    public static JSONObject getLyrics(String artist, String title, String videoId, AppDatabase db) {
        String ca = AudioAnalyzer.cleanQuery(artist), ct = AudioAnalyzer.cleanQuery(title), ckey = ca.toLowerCase() + "::" + ct.toLowerCase();
        String cached = db.getLyricsCache(ckey);
        if (cached != null) try { return new JSONObject(cached); } catch (Throwable ignored) {}
        JSONObject res = new JSONObject(); JSONArray synced = new JSONArray(), plain = new JSONArray(); String source = "brak";
        try {
            if (!ct.isEmpty()) {
                String body = httpGet("https://lrclib.net/api/get?artist_name=" + URLEncoder.encode(ca, "UTF-8") + "&track_name=" + URLEncoder.encode(ct, "UTF-8"));
                JSONObject best = body != null ? new JSONObject(body) : null;
                if (best == null || (best.optString("syncedLyrics").isEmpty() && best.optString("plainLyrics").isEmpty())) {
                    String sBody = httpGet("https://lrclib.net/api/search?q=" + URLEncoder.encode(ca + " " + ct, "UTF-8"));
                    if (sBody != null) { JSONArray arr = new JSONArray(sBody); if (arr.length() > 0) best = arr.optJSONObject(0); }
                }
                if (best != null) {
                    String sy = best.optString("syncedLyrics", ""), pl = best.optString("plainLyrics", "");
                    if (!sy.isEmpty()) {
                        Pattern pat = Pattern.compile("\\[(\\d+):(\\d+(?:\\.\\d+)?)\\]");
                        for (String line : sy.split("\\r?\\n")) {
                            Matcher m = pat.matcher(line); String txt = pat.matcher(line).replaceAll("").trim();
                            if (!txt.isEmpty() && m.find()) {
                                double sec = Integer.parseInt(m.group(1)) * 60.0 + Double.parseDouble(m.group(2));
                                synced.put(new JSONObject().put("time", sec).put("text", txt)); plain.put(txt);
                            }
                        }
                        source = "LRCLIB (sync)";
                    } else if (!pl.isEmpty()) {
                        for (String line : pl.split("\\r?\\n")) if (!line.trim().isEmpty()) plain.put(line.trim());
                        source = "LRCLIB";
                    }
                }
            }
            res.put("synced", synced).put("plain", plain).put("source", source);
            if (plain.length() > 0) db.putLyricsCache(ckey, res.toString());
        } catch (Throwable ignored) {}
        return res;
    }

    public static JSONArray translateLines(JSONArray lines, String target) {
        JSONArray out = new JSONArray(); if (lines == null || lines.length() == 0) return out;
        for (int i = 0; i < lines.length(); i += 25) {
            int end = Math.min(lines.length(), i + 25); StringBuilder sb = new StringBuilder();
            for (int j = i; j < end; j++) { if (j > i) sb.append("\n"); sb.append(lines.optString(j, "")); }
            boolean ok = false;
            try {
                String raw = httpGet("https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=" + URLEncoder.encode(target, "UTF-8") + "&dt=t&q=" + URLEncoder.encode(sb.toString(), "UTF-8"));
                if (raw != null) {
                    JSONArray top = new JSONArray(raw).optJSONArray(0); StringBuilder tr = new StringBuilder();
                    if (top != null) for (int k = 0; k < top.length(); k++) tr.append(top.optJSONArray(k).optString(0, ""));
                    String[] parts = tr.toString().split("\\r?\\n");
                    if (parts.length == (end - i)) { for (String p : parts) out.put(p.trim()); ok = true; }
                }
            } catch (Throwable ignored) {}
            if (!ok) for (int j = i; j < end; j++) out.put(lines.optString(j, ""));
        }
        return out;
    }

    public static class StreamInfo {
        public String url, mimeType, userAgent;
        public long contentLength, durationMs, fetchedAt;
    }

    private static final Map<String, StreamInfo> STREAM_CACHE = Collections.synchronizedMap(new LinkedHashMap<String, StreamInfo>(32, 0.75f, true) {
        @Override protected boolean removeEldestEntry(Map.Entry<String, StreamInfo> e) { return size() > 48; }
    });

    public static void invalidateStreamCache(String vid) {
        if (vid != null) STREAM_CACHE.remove(vid);
    }

    public static StreamInfo resolveAudioStream(String vid) {
        if (vid == null || vid.isEmpty() || vid.startsWith("local_")) return null;
        StreamInfo cached = STREAM_CACHE.get(vid);
        if (cached != null && (System.currentTimeMillis() - cached.fetchedAt) < 5400_000L) return cached;

        String[][] clients = {
            {"IOS", "20.10.4", "Apple", "iPhone16,2", "iOS", "18.3.1", "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_1 like Mac OS X)", "0", "5"},
            {"ANDROID", "20.10.38", "Google", "Pixel 8", "Android", "14", "com.google.android.youtube/20.10.38 (Linux; U; Android 14; en_US) gzip", "34", "3"},
            {"VISIONOS", "1.02", "Apple", "RealityDevice14,1", "visionOS", "26.0", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15", "0", "101"},
            {"ANDROID_VR", "1.71.26", "Oculus", "Quest 3", "Android", "12L", "com.google.android.apps.youtube.vr.oculus/1.71.26 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip", "32", "28"}
        };

        for (String[] cl : clients) {
            try {
                JSONObject clientObj = new JSONObject()
                    .put("clientName", cl[0])
                    .put("clientVersion", cl[1])
                    .put("deviceMake", cl[2])
                    .put("deviceModel", cl[3])
                    .put("osName", cl[4])
                    .put("osVersion", cl[5])
                    .put("hl", "en")
                    .put("gl", "US");
                int sdk = Integer.parseInt(cl[7]);
                if (sdk > 0) clientObj.put("androidSdkVersion", sdk);

                JSONObject body = new JSONObject()
                    .put("context", new JSONObject().put("client", clientObj))
                    .put("videoId", vid)
                    .put("contentCheckOk", true)
                    .put("racyCheckOk", true);

                HttpURLConnection c = (HttpURLConnection) new URL("https://www.youtube.com/youtubei/v1/player?prettyPrint=false").openConnection();
                c.setRequestMethod("POST"); c.setDoOutput(true); c.setConnectTimeout(6500); c.setReadTimeout(8000);
                c.setRequestProperty("Content-Type", "application/json");
                c.setRequestProperty("User-Agent", cl[6]);
                c.setRequestProperty("X-YouTube-Client-Name", cl[8]);
                c.setRequestProperty("X-YouTube-Client-Version", cl[1]);
                c.setRequestProperty("Origin", "https://www.youtube.com");
                OutputStream os = c.getOutputStream(); os.write(body.toString().getBytes("UTF-8")); os.close();
                if (c.getResponseCode() != 200) continue;
                String raw = readAll(c.getInputStream());
                JSONObject root = new JSONObject(raw);
                JSONObject ps = root.optJSONObject("playabilityStatus");
                if (ps != null && !"OK".equals(ps.optString("status"))) continue;
                JSONObject sd = root.optJSONObject("streamingData");
                if (sd == null) continue;

                JSONArray adaptive = sd.optJSONArray("adaptiveFormats");
                JSONObject bestAudio = null;
                int bestScore = -1;
                if (adaptive != null) {
                    for (int i = 0; i < adaptive.length(); i++) {
                        JSONObject f = adaptive.optJSONObject(i);
                        if (f == null) continue;
                        String u = f.optString("url", "");
                        String mime = f.optString("mimeType", "").toLowerCase(Locale.US);
                        if (u.isEmpty() || !mime.startsWith("audio/")) continue;
                        int br = f.optInt("bitrate", 0);
                        int sc = (mime.contains("audio/mp4") ? 1000000 : 100000) + Math.min(br, 320000);
                        if (sc > bestScore) { bestScore = sc; bestAudio = f; }
                    }
                }
                if (bestAudio == null) {
                    JSONArray fmts = sd.optJSONArray("formats");
                    if (fmts != null) {
                        for (int i = 0; i < fmts.length(); i++) {
                            JSONObject f = fmts.optJSONObject(i);
                            if (f == null) continue;
                            String u = f.optString("url", "");
                            if (!u.isEmpty()) { bestAudio = f; break; }
                        }
                    }
                }
                if (bestAudio != null) {
                    StreamInfo si = new StreamInfo();
                    si.url = bestAudio.optString("url");
                    String m = bestAudio.optString("mimeType", "audio/mp4");
                    if (m.contains(";")) m = m.split(";")[0].trim();
                    si.mimeType = m;
                    si.userAgent = cl[6];
                    si.contentLength = Long.parseLong(bestAudio.optString("contentLength", "0"));
                    si.durationMs = Long.parseLong(bestAudio.optString("approxDurationMs", "0"));
                    si.fetchedAt = System.currentTimeMillis();
                    STREAM_CACHE.put(vid, si);
                    LogBus.add("AUDIO", "Strumien " + cl[0] + " dla " + vid + " (" + si.mimeType + ")");
                    return si;
                }
            } catch (Throwable ignored) {}
        }
        return null;
    }

    private static String sha1Hex(String s) {
        try {
            java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-1");
            byte[] dig = md.digest(s.getBytes("UTF-8"));
            StringBuilder sb = new StringBuilder();
            for (byte b : dig) sb.append(String.format(Locale.US, "%02x", b & 0xff));
            return sb.toString();
        } catch (Throwable e) { return ""; }
    }

    private static String extractCookieVal(String cookies, String key) {
        if (cookies == null) return "";
        for (String part : cookies.split(";")) {
            String p = part.trim();
            int eq = p.indexOf('=');
            if (eq > 0 && p.substring(0, eq).trim().equals(key)) return p.substring(eq + 1).trim();
        }
        return "";
    }

    private static String genCpn() {
        String chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        Random r = new Random();
        StringBuilder sb = new StringBuilder(16);
        for (int i = 0; i < 16; i++) sb.append(chars.charAt(r.nextInt(chars.length())));
        return sb.toString();
    }

    public static String reportYtMusicHistory(String vid, String cookieStr, double watchSec) {
        if (vid == null || vid.isEmpty() || vid.startsWith("local_")) return "skip_local";
        if (cookieStr == null || cookieStr.trim().isEmpty()) return "no_cookies";
        String sapisid = extractCookieVal(cookieStr, "__Secure-3PAPISID");
        if (sapisid.isEmpty()) sapisid = extractCookieVal(cookieStr, "SAPISID");
        if (sapisid.isEmpty()) sapisid = extractCookieVal(cookieStr, "__Secure-1PAPISID");
        if (sapisid.isEmpty()) return "no_sapisid";

        try {
            long ts = System.currentTimeMillis() / 1000L;
            String auth = "SAPISIDHASH " + ts + "_" + sha1Hex(ts + " " + sapisid + " https://music.youtube.com");
            String cpn = genCpn();
            JSONObject body = new JSONObject(YT_CONTEXT)
                .put("videoId", vid)
                .put("cpn", cpn)
                .put("playbackContext", new JSONObject().put("contentPlaybackContext", new JSONObject().put("html5Preference", "HTML5_PREF_WANTS")));

            HttpURLConnection c = (HttpURLConnection) new URL("https://music.youtube.com/youtubei/v1/player?prettyPrint=false").openConnection();
            c.setRequestMethod("POST"); c.setDoOutput(true); c.setConnectTimeout(6000); c.setReadTimeout(7000);
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("Cookie", cookieStr);
            c.setRequestProperty("Authorization", auth);
            c.setRequestProperty("X-Origin", "https://music.youtube.com");
            c.setRequestProperty("Origin", "https://music.youtube.com");
            c.setRequestProperty("X-Goog-AuthUser", "0");
            c.setRequestProperty("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/128.0.0.0");
            OutputStream os = c.getOutputStream(); os.write(body.toString().getBytes("UTF-8")); os.close();
            if (c.getResponseCode() != 200) return "player_http_" + c.getResponseCode();
            JSONObject root = new JSONObject(readAll(c.getInputStream()));
            JSONObject pt = root.optJSONObject("playbackTracking");
            if (pt == null) return "no_tracking";
            String pbUrl = pt.optJSONObject("videostatsPlaybackUrl") != null ? pt.optJSONObject("videostatsPlaybackUrl").optString("baseUrl", "") : "";
            String wtUrl = pt.optJSONObject("videostatsWatchtimeUrl") != null ? pt.optJSONObject("videostatsWatchtimeUrl").optString("baseUrl", "") : "";
            if (pbUrl.isEmpty()) return "no_pb_url";

            long dur = Math.max(30L, Long.parseLong(root.optJSONObject("videoDetails") != null ? root.optJSONObject("videoDetails").optString("lengthSeconds", "180") : "180"));
            long cmt = Math.max(1L, Math.min(dur, Math.round(watchSec)));
            String sep = pbUrl.contains("?") ? "&" : "?";
            String fullPb = pbUrl + sep + "ver=2&cpn=" + URLEncoder.encode(cpn, "UTF-8") + "&el=detailpage&ps=music&len=" + dur + "&cmt=" + cmt;
            int code = hitTrackingUrl(fullPb, cookieStr, auth);

            if (!wtUrl.isEmpty()) {
                String wSep = wtUrl.contains("?") ? "&" : "?";
                String fullWt = wtUrl + wSep + "ver=2&cpn=" + URLEncoder.encode(cpn, "UTF-8") + "&el=detailpage&ps=music&len=" + dur + "&st=0&et=" + cmt + "&cmt=" + cmt + "&state=playing";
                hitTrackingUrl(fullWt, cookieStr, auth);
            }
            if (code == 200 || code == 204) {
                LogBus.add("YTM-HIST", "Zsynchronizowano z Historia YT Music: " + vid);
                return "ok";
            }
            return "track_http_" + code;
        } catch (Throwable e) { return "err_" + e.getMessage(); }
    }

    private static int hitTrackingUrl(String urlStr, String cookies, String auth) {
        try {
            HttpURLConnection g = (HttpURLConnection) new URL(urlStr).openConnection();
            g.setConnectTimeout(5000); g.setReadTimeout(6000);
            g.setRequestProperty("Cookie", cookies);
            g.setRequestProperty("Authorization", auth);
            g.setRequestProperty("Origin", "https://music.youtube.com");
            g.setRequestProperty("Referer", "https://music.youtube.com/");
            g.setRequestProperty("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/128.0.0.0");
            int code = g.getResponseCode();
            try { g.getInputStream().close(); } catch (Throwable ignored) {}
            return code;
        } catch (Throwable ignored) { return 0; }
    }

}
