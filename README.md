# NextMusic

An autonomous Android music player featuring an on-device **PRO v5** vector recommendation engine, Camelot harmonic DJ mixing, Crowd Wisdom enrichment, and an very original Apple-inspired **Liquid Glass** *the audience claps loudly with delight*.

## Key Features

- **On-Device Vector Engine (`VectorEngine.java`):**
  - Uses 1024D MERT audio embeddings alongside MERIT subspaces (timbre, rhythm, melody) and dynamic Auto-Attention weighting based on recent session coherence.
  - Self-learning per-cluster weights (Contextual Bandit stored in SQLite) that adapt to your listening habits over time.
- **Harmonic DJ Mixing & Beam Search (`B = 4`):**
  - Evaluates transitions strictly from the actual preceding track (`prev → candidate`, including manually queued songs) using Camelot wheel compatibility (`8A ↔ 8B`, adjacent keys), BPM matching (including `0.5×` and `2×` tempo ratios), session trajectory trends, and adaptive energy waves.
- **Smart Skips & Taste Memory (`AppDatabase.java`):**
  - Play-level telemetry aggregation via `play_id` (combining `play_start`, `seek_back`, `complete`, and skip signals into a single play outcome).
  - **Gram-Schmidt orthogonal projection** + non-linear Repulsion Field for `Different mood` / `Skip` events—removes only the unwanted difference without collapsing the active genre cone.
  - Continuous 72-hour Ebbinghaus fatigue curve, Rediscovery bonus after 14+ days, distance-based artist spacing, and Markov transition memory.
- **Crowd Wisdom & Online Safety Net:**
  - Asynchronous background enrichment via YouTube Music (`youtubei/v1/next` + community playlists) and MusicBrainz / ListenBrainz tags & similar artists (no API key required).
  - Optional Last.fm API key support and optional custom Community Transition Server URL.
  - Automatic YouTube Music Radio fallback whenever the local vector index runs low, automatically queuing fetched tracks for background audio analysis.
- **On-Device Audio Analyzer (`AudioAnalyzer.java` + `BackgroundWorker.java`):**
  - Extracts BPM, Camelot key, energy, loudness, spectral `brightness`, `vocalness`, and `percussive` ratio in the background with battery-threshold protection and live `.bin` index expansion.
- **Bilingual Liquid Glass UI (EN / PL):**
  - Built with React Liquid Glass components (`GlassCard`, `GlassTabs`, `GlassButton`, `GlassSlideToConfirm`, `GlassDropdownMenu`, `GlassDialog`).
  - Supports **Guest Mode** (zero API keys required), local audio playback (`MP3`, `FLAC`, etc.), background playback via `MediaSession`, synced lyrics, and live mood filters.

## Repository Structure

- `android-apk/` — Android Java host server, SQLite taste store, vector engine, audio analyzer, manifest, and frontend assets
- `web-ui/` — React / TypeScript sources (`src/app.tsx` and `liquid-glass` UI components)
- `python-backend/` — Optional Python server (`server.py`) with PRO v5 parity
- `scripts/build-apk.sh` — Standalone APK build script for Termux

## Building the APK (Termux)

Make sure Android SDK tools (`aapt2`, `d8`, `apksigner`, `android-34.jar`) and `esbuild` are available, then run:

    ./scripts/build-apk.sh

REQUIRES Google OAuth Client ID (Private YouTube Playlist Sync)

Search, playback, lyrics, local audio files, Crowd Wisdom, and AI recommendations work immediately in **Guest Mode** without any API key or login.

If you want to import and sync your private YouTube Music playlists and liked songs:
1. Open [Google Cloud Console](https://console.cloud.google.com) and create a new project (e.g. `NextMusic`).
2. Go to **APIs & Services → Library**, search for **YouTube Data API v3**, and click **Enable**.
3. Open **Google Auth Platform** (or *OAuth consent screen*):
   - Under **Branding**, set the app name (`NextMusic`) and your contact/support email.
   - Under **Audience**, select **External**, then add your Gmail address under **Test users**.
4. Go to **Clients → Create Client**, select **Web application**, and add `http://localhost:8000` to both **Authorized JavaScript origins** and **Authorized redirect URIs**.
5. Copy the generated **Client ID** (`...apps.googleusercontent.com`) and paste it into NextMusic (**Client ID** on the Welcome screen or in **Settings**).
The search engine in the cloud console is helpful in this regard.
