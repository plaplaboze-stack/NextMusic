import json
import os
import queue
import random
import re
import subprocess
import tempfile
import threading
import time
import wave
from collections import deque
from datetime import datetime
import numpy as np
import requests

try:
    from ytmusicapi import YTMusic
    HAS_YTM = True
except Exception:
    HAS_YTM = False

try:
    import onnxruntime as ort
    HAS_ORT = True
except Exception:
    HAS_ORT = False

MAJOR_PROFILE = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR_PROFILE = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
CAMELOT_MAJOR = ["8B", "3B", "10B", "5B", "12B", "7B", "2B", "9B", "4B", "11B", "6B", "1B"]
CAMELOT_MINOR = ["5A", "12A", "7A", "2A", "9A", "4A", "11A", "6A", "1A", "8A", "3A", "10A"]


def clean_text(s):
    s = re.sub(r"[\(\[].*?[\)\]]", " ", str(s))
    s = re.sub(r"\b(feat\.?|ft\.?|official|video|audio|lyrics|hd|4k)\b", " ", s, flags=re.I)
    return re.sub(r"\s+", " ", s).strip()


def find_preview(artist, title):
    ca, ct = clean_text(artist), clean_text(title)
    if not ct:
        return None, 0.4
    fw = ca.lower().split()[0] if ca else ""
    for q in (f'artist:"{ca}" track:"{ct}"', f"{ca} {ct}"):
        try:
            r = requests.get("https://api.deezer.com/search", params={"q": q, "limit": 3}, timeout=6)
            if r.status_code == 200:
                for it in r.json().get("data", []):
                    prev = it.get("preview")
                    if prev and (not fw or fw in (it.get("artist") or {}).get("name", "").lower()):
                        return prev, float(min(1.0, (it.get("rank") or 300000) / 900000.0))
        except Exception:
            pass
    try:
        r = requests.get("https://itunes.apple.com/search", params={"term": f"{ca} {ct}", "entity": "song", "limit": 2}, timeout=6)
        if r.status_code == 200:
            for it in r.json().get("results", []):
                if it.get("previewUrl") and (not fw or fw in it.get("artistName", "").lower()):
                    return it["previewUrl"], 0.5
    except Exception:
        pass
    return None, 0.4


def decode_wav_24k(url):
    with tempfile.NamedTemporaryFile(suffix=".audio", delete=False) as tmp:
        p_in = tmp.name
    p_wav = p_in + ".wav"
    try:
        r = requests.get(url, timeout=8)
        if r.status_code != 200:
            return None
        with open(p_in, "wb") as f:
            f.write(r.content)
        subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "quiet", "-i", p_in, "-ac", "1", "-ar", "24000", "-f", "wav", p_wav],
            check=True, timeout=15
        )
        with wave.open(p_wav, "rb") as wf:
            raw = wf.readframes(wf.getnframes())
        return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    except Exception:
        return None
    finally:
        for p in (p_in, p_wav):
            if os.path.exists(p):
                os.remove(p)


def analyze_dj_numpy(y, sr=24000):
    rms = float(np.sqrt(np.mean(y ** 2)) + 1e-9)
    loud_db = float(20.0 * np.log10(rms))
    hop = 512
    n_frames = len(y) // hop
    bpm, energy = 120.0, 0.5
    if n_frames > 40:
        frames = y[: n_frames * hop].reshape(n_frames, hop)
        f_rms = np.sqrt(np.mean(frames ** 2, axis=1) + 1e-9)
        flux = np.maximum(0.0, np.diff(f_rms))
        energy = float(np.clip((rms * 4.2 + float(np.mean(flux)) * 12.0) / 2.0, 0.05, 1.0))
        flux_z = flux - np.mean(flux)
        ac = np.correlate(flux_z, flux_z, mode="full")[len(flux_z) - 1 :]
        fps = sr / hop
        l_min, l_max = max(1, int(fps * 60.0 / 175.0)), min(len(ac) - 1, int(fps * 60.0 / 65.0))
        if l_max > l_min:
            best_lag = l_min + int(np.argmax(ac[l_min : l_max + 1]))
            bpm = float(60.0 * fps / best_lag)

    n_fft = 4096
    win = np.hanning(n_fft)
    freqs = np.fft.rfftfreq(n_fft, 1.0 / sr)
    valid = (freqs >= 65.0) & (freqs <= 1800.0)
    midi = (np.round(69.0 + 12.0 * np.log2(freqs[valid] / 440.0)).astype(int)) % 12
    chroma = np.zeros(12, dtype=np.float32)
    step = max(1, (len(y) - n_fft) // 18)
    for start in range(0, max(1, len(y) - n_fft), step):
        mag = np.abs(np.fft.rfft(y[start : start + n_fft] * win))[valid]
        np.add.at(chroma, midi, mag)

    best_c, cam = -999.0, "8A"
    if np.sum(chroma) > 0:
        for shift in range(12):
            mc = float(np.corrcoef(chroma, np.roll(MAJOR_PROFILE, shift))[0, 1])
            nc = float(np.corrcoef(chroma, np.roll(MINOR_PROFILE, shift))[0, 1])
            if mc > best_c: best_c, cam = mc, CAMELOT_MAJOR[shift]
            if nc > best_c: best_c, cam = nc, CAMELOT_MINOR[shift]
    return bpm, cam, energy, loud_db


class LocalIndexerWorker:
    def __init__(self, base_dir, engine, engine_lock, taste_context_fn=None, log_fn=None, artist_db_fn=None, queue_db_fn=None):
        self.base_dir = base_dir
        self.engine = engine
        self.engine_lock = engine_lock
        self.taste_context_fn = taste_context_fn
        self.artist_db_fn = artist_db_fn
        self.queue_db_fn = queue_db_fn
        self.log = log_fn or (lambda tag, msg: None)
        self.cfg_path = os.path.join(base_dir, "worker_config.json")
        self.onnx_path = os.path.join(base_dir, "mert330_merit_int8.onnx")
        self.ort_sess = None
        self.q = queue.Queue(maxsize=2000)
        self.pending_lock = threading.Lock()
        self.pending_items = []
        self.recent_results = deque(maxlen=60)
        self.failed_items = deque(maxlen=30)
        self.seen_ids = set()
        self.processed_count = 0
        self.unsaved = 0
        self.last_added = ""
        self.current_track = ""
        self.current_stage = ""
        self.active = False
        self.artist_progress = {}
        self.crawled_artists = set()
        self.battery_pct = None
        self.battery_charging = False
        cfg = self._load_cfg()
        self.min_battery_pct = int(cfg.get("min_battery_pct", 20))
        self.batch_size = int(cfg.get("batch_size", 5))
        self.continuous = bool(cfg.get("continuous", False))
        self.paused_reason = ""
        self.yt = YTMusic() if HAS_YTM else None

        if HAS_ORT and os.path.exists(self.onnx_path):
            try:
                opts = ort.SessionOptions()
                opts.intra_op_num_threads = 4
                self.ort_sess = ort.InferenceSession(self.onnx_path, opts, providers=["CPUExecutionProvider"])
                self.log("WORKER", "Zaladowano model ONNX (mert330_merit_int8.onnx)")
            except Exception as e:
                self.log("ERR", f"Blad ladowania ONNX: {e}")
        else:
            self.log("WORKER", f"Tryb lekki bez ONNX (ytmusicapi={'OK' if HAS_YTM else 'BRAK'}, prog={self.min_battery_pct}%, paczka={self.batch_size})")

        if self.queue_db_fn:
            for saved_it in self.queue_db_fn("load"):
                self.enqueue(saved_it)
        threading.Thread(target=self._loop, daemon=True).start()

    def _load_cfg(self):
        try:
            if os.path.exists(self.cfg_path):
                with open(self.cfg_path, "r", encoding="utf-8") as f:
                    return json.load(f)
        except Exception:
            pass
        return {"min_battery_pct": 20, "batch_size": 5}

    def _save_cfg(self):
        try:
            with open(self.cfg_path, "w", encoding="utf-8") as f:
                json.dump({"min_battery_pct": self.min_battery_pct, "batch_size": self.batch_size,
            "continuous": self.continuous}, f)
        except Exception as e:
            self.log("ERR", f"Zapis konfiguracji: {e}")

    def update_config(self, battery_pct=None, charging=None, min_battery_pct=None, batch_size=None, continuous=None):
        old_paused = self.paused_reason
        if battery_pct is not None:
            self.battery_pct = int(battery_pct)
        if charging is not None:
            self.battery_charging = bool(charging)
        if min_battery_pct is not None:
            self.min_battery_pct = max(0, min(80, int(min_battery_pct)))
            self._save_cfg()
            self.log("WORKER", f"Ustawiono prog baterii: {self.min_battery_pct}%")
        if continuous is not None:
            self.continuous = bool(continuous)
            self._save_cfg()
            self.log('WORKER', f'Analiza ciagla: {self.continuous}')
        if batch_size is not None:
            self.batch_size = max(1, min(20, int(batch_size)))
            self._save_cfg()
            self.log("WORKER", f"Ustawiono rozmiar paczki analizy: {self.batch_size} utw.")
        self._check_battery_allowed()
        if self.paused_reason and self.paused_reason != old_paused:
            self.log("WORKER", self.paused_reason)

    def _check_battery_allowed(self):
        pct = self.battery_pct
        if pct is None:
            try:
                with open("/sys/class/power_supply/battery/capacity", "r") as f:
                    pct = int(f.read().strip())
            except Exception:
                pass
        if pct is not None and not self.battery_charging and self.min_battery_pct > 0 and pct < self.min_battery_pct:
            self.paused_reason = f"Wstrzymano (bateria {pct}% < {self.min_battery_pct}%)"
            return False
        self.paused_reason = ""
        return True

    def enqueue(self, track):
        vid = track.get("id") or track.get("video_id")
        if not vid or vid in self.seen_ids:
            return
        # Najpierw probujemy wrzucic do kolejki; dopiero po sukcesie oznaczamy jako widziany.
        # Wczesniej przy queue.Full vid trafial do seen_ids i utwor przepadal na zawsze.
        try:
            self.q.put_nowait(track)
        except queue.Full:
            return
        self.seen_ids.add(vid)
        with self.pending_lock:
            if self.queue_db_fn: self.queue_db_fn("add", vid, track)
            self.pending_items.append({
                "id": vid,
                "title": track.get("title", ""),
                "artist": track.get("artist", "Nieznany"),
                "thumb": track.get("thumb", ""),
                "source": track.get("_source_tag", "odkrywanie"),
            })

    def check_and_crawl_favorite_artist(self, artist_name):
        if not artist_name or artist_name.lower() in ("nieznany", "lokalna biblioteka", ""):
            return
        akey = artist_name.lower().strip()
        if akey in self.crawled_artists or not self.artist_db_fn:
            return
        cnt, already_done = self.artist_db_fn("check", artist_name)
        if already_done:
            self.crawled_artists.add(akey)
            return
        if cnt >= 15:
            self.crawled_artists.add(akey)
            self.log("WORKER", f"Polubiles {cnt} utworow artysty {artist_name} (>=15) -> analizuje cala biblioteke!")
            threading.Thread(target=self.crawl_full_artist_library, args=(artist_name,), daemon=True).start()

    def bootstrap_from_artists(self, artists, top_n=20):
        """Cold-start: analizuj biblioteki artystow w kolejnosci waznosci (najwiecej polubionych -> najmniej).

        artists: lista stringow lub dictow {name, freq}. Zwraca liczbe dodanych utworow.
        Uzywa istniejacej crawl_full_artist_library, ale iteruje sekwencyjnie i honoruje battery.
        """
        if not artists:
            return 0
        names = []
        for a in artists:
            if isinstance(a, dict):
                n = str(a.get("name") or "").strip()
            else:
                n = str(a).strip()
            if n and n.lower() not in ("nieznany", "lokalna biblioteka", ""):
                names.append(n)
        seen, ordered = set(), []
        for n in names:
            k = n.lower()
            if k in seen:
                continue
            seen.add(k)
            ordered.append(n)
        total = 0
        for i, name in enumerate(ordered[:top_n]):
            if not self._check_battery_allowed():
                self.log("WORKER", f"Cold-start: przerwano na {name} ({self.paused_reason})")
                break
            k = name.lower()
            if k in self.crawled_artists:
                continue
            self.log("WORKER", f"Cold-start {i+1}/{min(len(ordered), top_n)}: analizuje {name}")
            try:
                added = self.crawl_full_artist_library(name)
                total += int(added or 0)
            except Exception as e:
                self.log("ERR", f"Cold-start {name}: {e}")
        self.log("WORKER", f"Cold-start: dodano {total} utworow z {min(len(ordered), top_n)} artystow")
        return total

    def crawl_full_artist_library(self, artist_name, browse_id=None):
        if self.yt is None or not self._check_battery_allowed():
            return 0
        akey = artist_name.lower().strip()
        self.crawled_artists.add(akey)
        try:
            bid = browse_id
            if not bid:
                s = self.yt.search(artist_name, filter="artists", limit=1)
                if s and s[0].get("browseId"):
                    bid = s[0]["browseId"]
            if not bid:
                return 0
            info = self.yt.get_artist(bid)
            real_name = info.get("name") or artist_name
            collected, seen_v = [], set()

            def add_song(vid, title, thumb=""):
                if not vid or not title or vid in seen_v:
                    return
                seen_v.add(vid)
                collected.append({
                    "id": vid, "title": title, "artist": real_name,
                    "thumb": thumb or f"https://i.ytimg.com/vi/{vid}/maxresdefault.jpg",
                    "_from_full_artist": akey, "_source_tag": f"dyskografia: {real_name}"
                })

            for s in (info.get("songs") or {}).get("results", []):
                th = (s.get("thumbnails") or [{}])[-1].get("url", "")
                add_song(s.get("videoId"), s.get("title"), th)

            for sec_key in ("albums", "singles"):
                for alb in (info.get(sec_key) or {}).get("results", [])[:20]:
                    abid = alb.get("browseId")
                    if not abid:
                        continue
                    try:
                        adata = self.yt.get_album(abid)
                        ath = (adata.get("thumbnails") or [{}])[-1].get("url", "")
                        for tr in adata.get("tracks", []):
                            add_song(tr.get("videoId"), tr.get("title"), ath)
                    except Exception:
                        pass

            with self.engine_lock:
                existing = set(self.engine.id_to_idx.keys()) | self.seen_ids
            to_queue = [c for c in collected if c["id"] not in existing]
            self.artist_progress[akey] = {"name": real_name, "total": len(to_queue), "done": 0}
            for c in to_queue:
                self.enqueue(c)
            if self.artist_db_fn:
                self.artist_db_fn("mark_crawled", real_name)
            self.log("WORKER", f"Pelna biblioteka {real_name}: dodano {len(to_queue)} nowych utworow do analizy")
            return len(to_queue)
        except Exception as e:
            self.log("ERR", f"Blad pobierania biblioteki {artist_name}: {e}")
            return 0

    def smart_discover(self, seed_track=None, batch_size=None):
        if batch_size is None:
            batch_size = self.batch_size
        if self.yt is None:
            self.log("ERR", "Brak ytmusicapi — nie mozna szukac nowych utworow")
            return 0
        if not self._check_battery_allowed():
            self.log("WORKER", f"Pominieto odkrywanie: {self.paused_reason}")
            return 0

        ctx = self.taste_context_fn() if self.taste_context_fn else {"top_tracks": [], "searches": [], "banned_artists": set()}
        banned = ctx.get("banned_artists", set())
        with self.engine_lock:
            existing_ids = set(self.engine.id_to_idx.keys()) | self.seen_ids

        found = []
        def try_add(vid, title, artist, thumb="", parent_id="", src_tag="rekomendacja"):
            if not vid or not title or vid in existing_ids:
                return False
            if artist and artist.lower() in banned:
                return False
            existing_ids.add(vid)
            found.append({
                "id": vid, "title": str(title).strip(),
                "artist": str(artist or "Nieznany").replace(" - Topic", "").strip(),
                "thumb": thumb or f"https://i.ytimg.com/vi/{vid}/maxresdefault.jpg",
                "_parent_id": parent_id,
                "_source_tag": src_tag,
            })
            return len(found) >= batch_size

        seeds = []
        if seed_track and (seed_track.get("id") or seed_track.get("video_id")):
            seeds.append(seed_track)
        rest_seeds = list(ctx.get("top_tracks", []))
        random.shuffle(rest_seeds)
        seeds.extend(rest_seeds)

        for sd in seeds[:3]:
            if len(found) >= batch_size:
                break
            svid = sd.get("id") or sd.get("video_id")
            try:
                wp = self.yt.get_watch_playlist(videoId=svid, limit=25)
                tracks = wp.get("tracks", [])[2:]
                random.shuffle(tracks)
                for item in tracks:
                    art = ((item.get("artists") or [{}])[0]).get("name", "Nieznany")
                    thumbs = item.get("thumbnail") or []
                    th_url = (thumbs[-1].get("url", "") if thumbs and isinstance(thumbs[-1], dict) else "")
                    if try_add(item.get("videoId"), item.get("title"), art, th_url, svid, f"z: {sd.get('title','')[:18]}"):
                        break
            except Exception as e:
                self.log("ERR", f"watch_playlist blad: {e}")

        if len(found) < batch_size and seeds:
            try:
                sd = seeds[0]
                s_res = self.yt.search(sd.get("artist", ""), filter="artists", limit=1)
                if s_res and s_res[0].get("browseId"):
                    art_info = self.yt.get_artist(s_res[0]["browseId"])
                    rels = (art_info.get("related") or {}).get("results", [])
                    random.shuffle(rels)
                    for rel in rels[:3]:
                        if len(found) >= batch_size or not rel.get("browseId"):
                            break
                        r_info = self.yt.get_artist(rel["browseId"])
                        for song in (r_info.get("songs") or {}).get("results", []):
                            thumbs = song.get("thumbnails") or []
                            th_url = (thumbs[-1].get("url", "") if thumbs and isinstance(thumbs[-1], dict) else "")
                            if try_add(song.get("videoId"), song.get("title"), rel.get("title", ""), th_url, sd.get("id") or sd.get("video_id") or "", "podobny artysta"):
                                break
            except Exception as e:
                self.log("ERR", f"related artists blad: {e}")

        for q in ctx.get("searches", [])[:2]:
            if len(found) >= batch_size:
                break
            try:
                res = self.yt.search(q, filter="songs", limit=10)
                random.shuffle(res)
                for item in res:
                    art = ((item.get("artists") or [{}])[0]).get("name", "Nieznany")
                    thumbs = item.get("thumbnails") or []
                    th_url = (thumbs[-1].get("url", "") if thumbs and isinstance(thumbs[-1], dict) else "")
                    if try_add(item.get("videoId"), item.get("title"), art, th_url, "", f"szukane: {q}"):
                        break
            except Exception:
                pass

        for tr in found:
            self.enqueue(tr)
        if found:
            self.log("WORKER", f"Odkryto +{len(found)} nowych kandydatow (kolejka={self.q.qsize()})")
        return len(found)

    def get_status(self):
        with self.engine_lock:
            tot = len(self.engine.meta) if self.engine.ready else 0
        return {
            "active": self.active,
            "current_track": self.current_track,
            "current_stage": self.current_stage,
            "queue_size": self.q.qsize(),
            "processed_session": self.processed_count,
            "total_index": tot,
            "onnx_active": bool(self.ort_sess),
            "paused_reason": self.paused_reason,
            "last_added": self.last_added,
            "batch_size": self.batch_size,
            "continuous": self.continuous,
            "min_battery_pct": self.min_battery_pct,
            "battery_pct": self.battery_pct,
            "battery_charging": self.battery_charging,
            "artist_progress": list(self.artist_progress.values()),
        }

    def get_pending_snapshot(self, limit=40):
        with self.pending_lock:
            return list(self.pending_items[:limit])

    def _pop_pending(self, vid):
        with self.pending_lock:
            for i, it in enumerate(self.pending_items):
                if it["id"] == vid:
                    self.pending_items.pop(i)
                    if self.queue_db_fn: self.queue_db_fn("del", vid)
                    break

    def _loop(self):
        while True:
            track = self.q.get()
            vid = track.get("id") or track.get("video_id")
            self._pop_pending(vid)
            self.active = True
            self.current_track = f"{track.get('artist', '')} - {track.get('title', '')}"
            self.current_stage = "Oczekiwanie..."
            logged_pause = False
            while not self._check_battery_allowed():
                self.current_stage = self.paused_reason
                if not logged_pause:
                    self.log("WORKER", self.paused_reason)
                    logged_pause = True
                time.sleep(5.0)
            try:
                self._process_one(track)
            except Exception as e:
                self.failed_items.appendleft({
                    "id": vid, "title": track.get("title", ""), "artist": track.get("artist", ""),
                    "reason": f"Blad: {str(e)[:60]}", "time": datetime.now().strftime("%H:%M:%S")
                })
                self.log("ERR", f"Blad analizy {track.get('title', '')}: {e}")
            finally:
                akey = track.get("_from_full_artist")
                if akey and akey in self.artist_progress:
                    self.artist_progress[akey]["done"] += 1

            if self.q.empty():
                with self.engine_lock:
                    indexed_now = len(self.engine.meta)
                if self.continuous and self._check_battery_allowed() and indexed_now < 2500:
                    added = self.smart_discover(None, self.batch_size)
                    if added > 0:
                        continue
                self.active = False
                self.current_track = ""
                self.current_stage = ""
                if self.unsaved > 0:
                    with self.engine_lock:
                        self._persist()
                    self.unsaved = 0
            time.sleep(0.7)

    def _process_one(self, track):
        vid = track.get("id") or track.get("video_id")
        if not vid:
            return
        with self.engine_lock:
            if not self.engine.ready or vid in self.engine.id_to_idx:
                return

        label = f"{track.get('artist', '')} - {track.get('title', '')}"
        self.current_stage = "Szukanie probki audio..."
        url, pop = find_preview(track.get("artist", ""), track.get("title", ""))
        if not url:
            self.failed_items.appendleft({
                "id": vid, "title": track.get("title", ""), "artist": track.get("artist", ""),
                "reason": "Brak probki w Deezer/iTunes", "time": datetime.now().strftime("%H:%M:%S")
            })
            self.log("WORKER", f"Brak probki audio: {label}")
            return

        self.current_stage = "Dekodowanie WAV 24kHz..."
        y = decode_wav_24k(url)
        if y is None or len(y) < 24000 * 5:
            self.failed_items.appendleft({
                "id": vid, "title": track.get("title", ""), "artist": track.get("artist", ""),
                "reason": "Uszkodzony lub krotki plik audio", "time": datetime.now().strftime("%H:%M:%S")
            })
            return

        self.current_stage = "Analiza BPM i tonacji Camelota..."
        bpm, cam, energy, loud_db = analyze_dj_numpy(y, 24000)
        v_mert = v_mel = v_rhy = v_tim = None
        mode_tag = "Lekki (NumPy + sasiad)"

        if self.ort_sess is not None:
            self.current_stage = "Ekstrakcja MERT-330M + MERIT (ONNX)..."
            clip = y[: 24000 * 20]
            clip = (clip - np.mean(clip)) / (np.std(clip) + 1e-7)
            outs = self.ort_sess.run(None, {"audio": clip[None, :].astype(np.float32)})
            v_mert, v_mel, v_rhy, v_tim = outs[0][0], outs[1][0], outs[2][0], outs[3][0]
            mode_tag = "ONNX (MERT-330M + MERIT)"
        else:
            with self.engine_lock:
                parent_idx = self.engine.id_to_idx.get(track.get("_parent_id"))
                if parent_idx is not None:
                    v_mert = self.engine.mert[parent_idx].copy()
                    if self.engine.mel is not None: v_mel = self.engine.mel[parent_idx].copy()
                    if self.engine.rhy is not None: v_rhy = self.engine.rhy[parent_idx].copy()
                    if self.engine.tim is not None: v_tim = self.engine.tim[parent_idx].copy()
                elif self.engine.clusters:
                    v_mert = self.engine.clusters[0].copy()

        if v_mert is not None:
            self.current_stage = "Zapis do wektorow..."
            cluster_num, cluster_pct = self._append_to_engine(track, vid, v_mert, v_mel, v_rhy, v_tim, bpm, cam, energy, loud_db, pop)
            self.recent_results.appendleft({
                "id": vid,
                "title": track.get("title", ""),
                "artist": track.get("artist", "Nieznany"),
                "thumb": track.get("thumb", f"https://i.ytimg.com/vi/{vid}/maxresdefault.jpg"),
                "bpm": round(float(bpm), 1),
                "camelot": cam,
                "energy_pct": round(float(energy) * 100),
                "loudness_db": round(float(loud_db), 1),
                "popularity_pct": round(float(pop) * 100),
                "mode": mode_tag,
                "cluster_num": cluster_num,
                "cluster_pct": cluster_pct,
                "time_str": datetime.now().strftime("%H:%M:%S"),
            })
            self.log("WORKER", f"Dodano ({mode_tag}): {label} [{round(bpm)} BPM, {cam}]")

    def _append_to_engine(self, track, vid, v_mert, v_mel, v_rhy, v_tim, bpm, cam, energy, loud_db, pop):
        def norm1(v):
            v = v.astype(np.float32)
            return v / (np.linalg.norm(v) + 1e-9)

        cluster_num, cluster_pct = 1, 0
        with self.engine_lock:
            if vid in self.engine.id_to_idx:
                return 1, 0
            vn = norm1(v_mert)
            if self.engine.clusters:
                cs = [float(np.dot(vn, c)) for c in self.engine.clusters]
                best_c = int(np.argmax(cs))
                cluster_num = best_c + 1
                cluster_pct = round(max(0.0, min(1.0, cs[best_c])) * 100)

            idx = len(self.engine.meta)
            self.engine.id_to_idx[vid] = idx
            self.engine.meta.append({
                "id": vid, "title": track.get("title", ""), "artist": track.get("artist", "Nieznany"),
                "thumb": track.get("thumb", f"https://i.ytimg.com/vi/{vid}/maxresdefault.jpg"),
                "genre": "", "year": "", "is_seed": False
            })
            self.engine.mert = np.vstack([self.engine.mert, vn[None, :]])
            if self.engine.mel is not None:
                m_add = norm1(v_mel) if v_mel is not None else np.zeros(self.engine.mel.shape[1], dtype=np.float32)
                self.engine.mel = np.vstack([self.engine.mel, m_add[None, :]])
            if self.engine.rhy is not None:
                r_add = norm1(v_rhy) if v_rhy is not None else np.zeros(self.engine.rhy.shape[1], dtype=np.float32)
                self.engine.rhy = np.vstack([self.engine.rhy, r_add[None, :]])
            if self.engine.tim is not None:
                t_add = norm1(v_tim) if v_tim is not None else np.zeros(self.engine.tim.shape[1], dtype=np.float32)
                self.engine.tim = np.vstack([self.engine.tim, t_add[None, :]])
            if self.engine.mulan is not None:
                self.engine.mulan = np.vstack([self.engine.mulan, np.zeros((1, self.engine.mulan.shape[1]), dtype=np.float32)])

            self.engine.bpm = np.append(self.engine.bpm, np.float32(bpm))
            self.engine.camelot.append(cam)
            self.engine.energy = np.append(self.engine.energy, np.float32(energy))
            self.engine.loudness = np.append(self.engine.loudness, np.float32(loud_db))
            self.engine.popularity = np.append(self.engine.popularity, np.float32(pop))
            self.engine.is_seed = np.append(self.engine.is_seed, False)

            self.processed_count += 1
            self.unsaved += 1
            self.last_added = f"{track.get('artist', '')} - {track.get('title', '')}"
            if self.unsaved >= 2:
                self._persist()
                self.unsaved = 0
        return cluster_num, cluster_pct

    def _persist(self):
        idx_path = os.path.join(self.base_dir, "music_index.npz")
        meta_path = os.path.join(self.base_dir, "music_meta.json")
        save_kw = {
            "mert": self.engine.mert.astype(np.float16),
            "bpm": self.engine.bpm, "camelot": np.array(self.engine.camelot),
            "energy": self.engine.energy, "loudness_db": self.engine.loudness,
            "popularity": self.engine.popularity,
        }
        if self.engine.mel is not None: save_kw["merit_mel"] = self.engine.mel.astype(np.float16)
        if self.engine.rhy is not None: save_kw["merit_rhy"] = self.engine.rhy.astype(np.float16)
        if self.engine.tim is not None: save_kw["merit_tim"] = self.engine.tim.astype(np.float16)
        if self.engine.mulan is not None: save_kw["mulan"] = self.engine.mulan.astype(np.float16)
        np.savez_compressed(idx_path, **save_kw)
        with open(meta_path, "w", encoding="utf-8") as f:
            json.dump(self.engine.meta, f, ensure_ascii=False)
        self.log("WORKER", f"Zapisano indeks na dysk (lacznie {len(self.engine.meta)} utworow)")
