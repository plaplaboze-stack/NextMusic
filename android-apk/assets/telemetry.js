(function () {
  if (window.__pulseTelemetryV3) return;
  window.__pulseTelemetryV3 = true;

  const st = document.createElement('style');
  st.textContent = `
    .track-reason{font-size:11px;color:#ff8a9b;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .event-log{border-radius:18px;padding:12px;display:flex;flex-direction:column;gap:8px;margin-bottom:18px}
    .event-row{display:flex;justify-content:space-between;align-items:center;gap:10px;font-size:12px;padding-bottom:6px;border-bottom:1px solid rgba(255,255,255,0.06)}
    .event-row:last-child{border-bottom:none;padding-bottom:0}
    .ev-badge{padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;background:rgba(255,255,255,0.1);flex-shrink:0}
    .ev-badge.neg{background:rgba(255,46,76,0.24);color:#ff8a9b}
    .ev-badge.pos{background:rgba(29,185,84,0.24);color:#74f29e}
    .engine-pill{display:inline-block;padding:4px 10px;border-radius:999px;font-size:11px;font-weight:700;background:rgba(29,185,84,0.2);color:#74f29e;border:1px solid rgba(29,185,84,0.35);margin-top:4px}
  `;
  document.head.appendChild(st);

  let lastPos = 0, allPlaylistTracks = [], aiStats = null;
  let queueRevision = 0;
  let pendingEventPromise = Promise.resolve();
  let qItemSeq = 0, batchSeq = 0, playSeq = 0;

  function genPlayId() {
    return 'p_' + Date.now().toString(36) + '_' + (++playSeq);
  }

  function tagQueueTrack(tr, origin = 'playlist', batchId = '') {
    if (!tr || typeof tr !== 'object') return tr;
    if (!tr.queueItemId) tr.queueItemId = 'qi_' + (++qItemSeq);
    if (!tr.origin) tr.origin = origin;
    if (batchId && !tr.recommendationBatchId) tr.recommendationBatchId = batchId;
    return tr;
  }

  window.__tagQueueTrack = tagQueueTrack;
  window.__bumpQueueRevision = () => (++queueRevision);

  setInterval(() => {
    if (!state.isSeeking) {
      const t = Number(window.__pmRealTimeSec?.() || 0);
      if (t > 0 || window.__pmUsingNativePlayer) lastPos = t;
    }
  }, 400);

  function sendEvent(eventType, track, extra = {}) {
    const p = (async () => {
      try {
        const pos = Number.isFinite(extra.position_sec) ? extra.position_sec : (window.__pmRealTimeSec?.() || 0);
        const dur = Number.isFinite(extra.duration_sec) ? extra.duration_sec : (window.__pmRealDurSec?.() || 0);
        const res = await fetch('/api/event', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            event_type: eventType,
            play_id: extra.play_id || track?.playId || '',
            video_id: track?.id || '',
            title: track?.title || '',
            artist: track?.artist || '',
            thumb: track?.thumb || '',
            fallback_thumb: track?.fallbackThumb || '',
            position_sec: pos,
            duration_sec: dur,
            discovery: state.aiSettings.discovery,
            energy: state.aiSettings.energy,
            bpm_match: state.aiSettings.bpmMatch,
            mood: (window.__activeHomeMood && window.__activeHomeMood !== 'Wszystko') ? window.__activeHomeMood : '',
          prompt: window.__pulseAiPrompt || '',
            meta: extra.meta || {}
          })
        });
        if (res.ok) {
          const d = await res.json();
          if (d.stats) { aiStats = d.stats; window.aiStats = aiStats; }
        }
      } catch {}
    })();
    pendingEventPromise = p;
    return p;
  }

  async function fetchStats() {
    try {
      const res = await fetch('/api/stats');
      if (res.ok) { aiStats = await res.json(); window.aiStats = aiStats; }
    } catch {}
  }

  async function syncSeedsToServer(downloadJson = false) {
    const combined = [
      ...(state.likedTracks || []).map(t => ({ ...t, source: 'liked' })),
      ...allPlaylistTracks.map(t => ({ ...t, source: 'playlist' })),
      ...(state.quickPicks || []).map(t => ({ ...t, source: 'quickpick' }))
    ];
    if (!combined.length) {
      if (downloadJson) showToast('Połącz YT Music lub włącz Demo, aby wyeksportować utwory.');
      return;
    }
    try {
      const res = await fetch('/api/seeds', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tracks: combined, subscriptions: state.subscriptions || [] })
      });
      if (res.ok) {
        const data = await res.json();
        await fetchStats();
        if (downloadJson) showToast(`Zapisano my_seeds.json (${data.total_tracks} utworów)`);
      }
    } catch {}
    if (downloadJson) {
      const blob = new Blob([JSON.stringify({ tracks: combined, subscriptions: state.subscriptions || [] }, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'my_seeds.json';
      a.click();
    }
  }

  async function fetchAiRecommendations(optsOrReplace = false) {
    const opts = (typeof optsOrReplace === 'object' && optsOrReplace !== null)
      ? optsOrReplace
      : { replaceAiTail: Boolean(optsOrReplace) };
    const replaceAiTail = Boolean(opts.replaceAiTail);
    const skipTrigger = opts.skipTrigger || (replaceAiTail ? 'refresh' : 'prefetch');
    const rejectedId = opts.rejectedId || '';
    const forceCurrentRejected = Boolean(opts.forceCurrentRejected);

    const reqRev = ++queueRevision;
    try {
      await pendingEventPromise;
    } catch {}
    if (reqRev !== queueRevision) return false;

    try {
      const curIdx = state.currentIndex;
      const curr = curIdx >= 0 ? state.queue[curIdx] : null;
      const tail = curIdx >= 0 ? state.queue.slice(curIdx + 1) : state.queue.slice();
      const preservedTail = replaceAiTail ? tail.filter(t => t.origin !== 'ai') : tail;
      const transitionFrom = replaceAiTail
        ? (preservedTail.length ? preservedTail[preservedTail.length - 1] : (forceCurrentRejected ? null : curr))
        : (state.queue.length ? state.queue[state.queue.length - 1] : curr);

      const playedSlice = curIdx >= 0 ? state.queue.slice(Math.max(0, curIdx - 11), curIdx + 1) : [];
      const playedIds = playedSlice.map(t => t.id).filter(Boolean);
      const queuedIds = preservedTail.map(t => t.id).filter(Boolean);
      const recentIds = Array.from(new Set([...playedIds, ...queuedIds, ...(rejectedId ? [rejectedId] : [])]));
      const recentArtists = playedSlice.slice().reverse().map(t => t.artist).filter(Boolean).slice(0, 10);

      const res = await fetch('/api/recommend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          current_id: forceCurrentRejected ? '' : (curr?.id || ''),
          current_artist: forceCurrentRejected ? '' : (curr?.artist || ''),
          transition_from_id: transitionFrom?.id || '',
          transition_from_artist: transitionFrom?.artist || '',
          played_ids: playedIds,
          queued_ids: queuedIds,
          recent_ids: recentIds,
          recent_artists: recentArtists,
          rejected_id: rejectedId,
          skip_trigger: skipTrigger,
          queue_revision: reqRev,
          discovery: state.aiSettings.discovery,
          energy: state.aiSettings.energy,
          bpm_match: state.aiSettings.bpmMatch,
          prompt: window.__pulseAiPrompt || '',
          lang: window.__getLang?.() || 'pl',
          limit: (replaceAiTail && curIdx < 0) ? 6 : 4
        })
      });
      if (!res.ok) return false;
      const data = await res.json();
      if (reqRev !== queueRevision) return false;

      const batchId = 'batch_' + (++batchSeq);
      const recs = (data.tracks || []).map(r => tagQueueTrack({ ...r }, 'ai', batchId));
      if (!recs.length) return false;

      if (replaceAiTail && state.currentIndex >= 0) {
        const head = state.queue.slice(0, state.currentIndex + 1);
        const manualTail = state.queue.slice(state.currentIndex + 1).filter(t => t.origin !== 'ai');
        const keepIds = new Set([...head, ...manualTail].map(t => t.id));
        if (rejectedId) keepIds.add(rejectedId);
        const fresh = recs.filter(r => !keepIds.has(r.id));
        state.queue = [...head, ...manualTail, ...(fresh.length ? fresh : recs)];
      } else if (replaceAiTail) {
        state.queue = recs;
      } else {
        const existing = new Set(state.queue.map(q => q.id));
        const fresh = recs.filter(r => !existing.has(r.id));
        state.queue = [...state.queue, ...(fresh.length ? fresh : recs)];
      }

      if (skipTrigger !== 'skip_early') {
        showToast(`${window.__t ? window.__t(`Dobrano ${recs.length} utworów`, `Queued ${recs.length} tracks`) : `Dobrano ${recs.length} utworów`} (${data.engine?.includes('pro') ? 'PRO v5' : window.__t?.('Lokalna baza', 'Local DB') || 'Lokalna baza'})`);
      }
      render();
      window.dispatchEvent(new Event('pm-queue-updated'));
      window.dispatchEvent(new CustomEvent('pm-np-sync'));
      return true;
    } catch {
      return false;
    }
  }

  let consecutiveSkips = 0;
  function reportPreviousOutcome() {
    if (state.currentIndex < 0) return null;
    const prev = state.queue[state.currentIndex];
    if (!prev || prev._outcomeReported) return null;
    prev._outcomeReported = true;

    const isNative = Boolean(window.__pmUsingNativePlayer);
    const pState = (!isNative && ytPlayer?.getPlayerState) ? ytPlayer.getPlayerState() : -1;
    const pos = isNative
      ? Number(window.__pmRealTimeSec?.() || lastPos || 0)
      : Number(ytPlayer?.getCurrentTime ? ytPlayer.getCurrentTime() : (window.__pmRealTimeSec?.() || lastPos || 0));
    const dur = isNative
      ? Number(window.__pmRealDurSec?.() || 0)
      : Number(ytPlayer?.getDuration ? ytPlayer.getDuration() : (window.__pmRealDurSec?.() || 0));

    const isComplete = (pState === 0) || (dur > 8 && (pos / dur) >= 0.85) || (dur > 20 && (dur - pos) <= 10);
    const earlyThresh = dur > 15 ? Math.max(6.0, Math.min(18.0, dur * 0.10)) : 6.0;
    let ev = '';
    if (isComplete) {
      ev = 'complete';
      consecutiveSkips = 0;
      sendEvent('complete', prev, { play_id: prev.playId || '', position_sec: dur > 0 ? dur : pos, duration_sec: dur });
    } else if (pos > 0.3) {
      if (pos <= earlyThresh) { ev = 'skip_early'; consecutiveSkips++; }
      else if (dur > 0 && (pos / dur) >= 0.78) { ev = 'skip_late'; consecutiveSkips = 0; }
      else { ev = 'skip_mid'; consecutiveSkips++; }
      sendEvent(ev, prev, { play_id: prev.playId || '', position_sec: pos, duration_sec: dur });
    }
    return ev ? { eventType: ev, track: prev, consecutiveSkips } : null;
  }
  window.__reportPreviousOutcome = reportPreviousOutcome;
  window.__shouldRefreshTailForSkip = (prevOut) => {
    if (!prevOut) return false;
    return (prevOut.eventType === 'skip_early' && prevOut.track?.origin === 'ai') || (prevOut.consecutiveSkips >= 2);
  };

  const origPlayTrackList = window.playTrackList;
  window.playTrackList = function (tracks, index) {
    queueRevision++;
    reportPreviousOutcome();
    const isPlaylist = Boolean(tracks?._isPlaylist) || (window.state?.view === 'playlist' && !tracks?.[index]?._singlePick);
    const pickedRaw = tracks?.[index];
    let finalList, finalIdx;
    if (isPlaylist && (tracks || []).length > 1) {
      finalList = (tracks || []).map(t => tagQueueTrack({ ...t }, t.origin || 'playlist', t.recommendationBatchId || ''));
      finalIdx = index;
    } else if (pickedRaw) {
      finalList = [tagQueueTrack({ ...pickedRaw }, 'manual', '')];
      finalIdx = 0;
    } else {
      return;
    }
    const picked = finalList[finalIdx];
    if (picked) {
      picked.playId = genPlayId();
      picked._outcomeReported = false;
      picked._playStartedOnce = false;
      sendEvent('manual_play', picked, { play_id: picked.playId, position_sec: 0, duration_sec: 0 });
    }
    const prevIdx = state.currentIndex;
    state.currentIndex = -1;
    origPlayTrackList.call(this, finalList, finalIdx);
    if (state.currentIndex === -1) state.currentIndex = prevIdx;
    if (!isPlaylist || finalList.length <= 1) {
      fetchAiRecommendations({ replaceAiTail: true, skipTrigger: 'seed_pick' });
    }
  };

  const origPlayQueueIndex = window.playQueueIndex;
  window.playQueueIndex = function (idx) {
    let prevOut = null;
    if (state.currentIndex >= 0) prevOut = reportPreviousOutcome();
    origPlayQueueIndex.call(this, idx);
    const tr = state.queue[idx];
    if (tr) {
      tagQueueTrack(tr, tr.origin || 'playlist');
      tr._outcomeReported = false;
      if (!tr.playId || tr._playStartedOnce) tr.playId = genPlayId();
      tr._playStartedOnce = true;
      sendEvent('play_start', tr, { play_id: tr.playId, position_sec: 0, duration_sec: 0 });
      if (tr.target_volume && typeof ytReady !== 'undefined' && ytReady && ytPlayer?.setVolume) {
        ytPlayer.setVolume(tr.target_volume);
      }
    }
    if (window.__shouldRefreshTailForSkip?.(prevOut)) {
      fetchAiRecommendations({ replaceAiTail: true, skipTrigger: 'skip_early', rejectedId: prevOut.track.id });
    } else if (state.queue.length - 1 - idx <= 2) {
      fetchAiRecommendations({ replaceAiTail: false, skipTrigger: 'prefetch' });
    }
  };

  const origAddToQueue = window.addToQueue;
  window.addToQueue = function (track) {
    queueRevision++;
    const tagged = track ? tagQueueTrack({ ...track }, 'manual') : track;
    origAddToQueue.call(this, tagged);
    if (tagged) sendEvent('queue_add', tagged);
  };

  const origSeekToPct = window.seekToPct;
  window.seekToPct = function (pct) {
    const dur = ytPlayer?.getDuration ? ytPlayer.getDuration() : 0;
    const newPos = (pct / 100) * dur;
    const tr = state.queue[state.currentIndex];
    if (lastPos - newPos > 4.0 && tr) {
      sendEvent('seek_back', tr, { play_id: tr.playId || '', position_sec: newPos, duration_sec: dur });
    }
    origSeekToPct.call(this, pct);
  };

  const origHandleSearch = window.handleSearch;
  window.handleSearch = function (q) {
    const query = (q ?? document.getElementById('global-search')?.value ?? '').trim();
    if (query) sendEvent('search', null, { meta: { query } });
    return origHandleSearch.apply(this, arguments);
  };

  const origRefresh = window.refreshAllUserData;
  window.refreshAllUserData = async function () {
    await origRefresh.apply(this, arguments);
    allPlaylistTracks = [];
    for (const pl of (state.playlists || []).slice(0, 5)) {
      try {
        const data = await apiFetch(`https://www.googleapis.com/youtube/v3/playlistItems?part=snippet,contentDetails&playlistId=${encodeURIComponent(pl.id)}&maxResults=40`);
        allPlaylistTracks.push(...parsePlaylistItems(data.items || []));
      } catch {}
    }
    await syncSeedsToServer(false);
  };

  const origDemo = window.loadDemoMode;
  window.loadDemoMode = async function () {
    origDemo.apply(this, arguments);
    await syncSeedsToServer(false);
  };

  const origRender = window.render;
  window.render = function () {
    origRender.apply(this, arguments);
    const vp = document.getElementById('viewport');
    if (!vp) return;

    if (state.view === 'ai-queue') {

      vp.querySelectorAll('.track-item').forEach((el, i) => {
        const reason = state.queue[i]?.reason;
        const meta = el.querySelector('.track-meta');
        if (reason && meta && !meta.querySelector('.track-reason')) {
          const d = document.createElement('div');
          d.className = 'track-reason';
          d.textContent = reason;
          meta.appendChild(d);
        }
      });
    }

    if (state.view === 'profile') {
      if (!aiStats) fetchStats().then(() => { if (state.view === 'profile') window.render(); });
      const st = aiStats || { total_tracks: 0, total_events: 0, skip_rate: 0, completions: 0, index_tracks: 0, recent_events: [] };
      const box = document.createElement('div');
      box.innerHTML = `
        <div class="section-header" style="margin-top:20px">
          <div class="section-title">Pamięć lokalnego AI (${st.index_tracks || 0} w indeksie PRO)</div>
          <button class="btn btn-accent" style="padding:7px 12px" id="btn-export-seeds">Eksportuj my_seeds.json</button>
        </div>
        <div class="stats-grid">
          <div class="stat-card ios27-glass"><div class="stat-label">Zapisane utwory</div><div class="stat-val">${st.total_tracks}</div></div>
          <div class="stat-card ios27-glass"><div class="stat-label">Zdarzenia gustu</div><div class="stat-val">${st.total_events}</div></div>
          <div class="stat-card ios27-glass"><div class="stat-label">Skip Rate</div><div class="stat-val">${st.skip_rate}%</div></div>
          <div class="stat-card ios27-glass"><div class="stat-label">Dosłuchane</div><div class="stat-val">${st.completions}</div></div>
        </div>
        <div class="section-header"><div class="section-title">Ostatnie mikro-sygnały</div></div>
        <div class="event-log ios27-glass">
          ${st.recent_events?.length ? st.recent_events.map(ev => `
            <div class="event-row">
              <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1">
                <strong>${escapeHtml(ev.title || ev.event_type)}</strong>
                <span style="color:var(--ios27-text-secondary)"> (${ev.pos}s)</span>
              </div>
              <span class="ev-badge ${ev.weight < 0 ? 'neg' : ev.weight > 0 ? 'pos' : ''}">${escapeHtml(ev.event_type)} (${ev.weight >= 0 ? '+' : ''}${ev.weight})</span>
            </div>`).join('') : '<div style="font-size:12px;color:var(--ios27-text-secondary)">Odtwórz lub pomiń utwór, aby zobaczyć zapis gustu.</div>'}
        </div>`;
      vp.appendChild(box);
      document.getElementById('btn-export-seeds').onclick = () => syncSeedsToServer(true);
    }
  };

  window.sendEvent = sendEvent;
  window.syncSeedsToServer = syncSeedsToServer;
  window.fetchAiRecommendations = fetchAiRecommendations;
  fetchStats();
})();

// --- BATERIA + SLIDER W USTAWIENIACH + INTELIGENTNE +5 ---
(function () {
  if (window.__pulseBatteryAddon) return;
  window.__pulseBatteryAddon = true;

  let battPct = null;
  let battCharging = false;

  let lastFmKey = localStorage.getItem('pm_lastfm_key') || '';
  let communityUrl = localStorage.getItem('pm_comm_url') || '';

  async function pushWorkerConfig(sendBattLimit = false) {
    try {
      const payload = {
        battery_pct: battPct,
        charging: battCharging,
        lastfm_api_key: lastFmKey,
        community_url: communityUrl
      };
      if (sendBattLimit && localStorage.getItem('pm_min_batt') !== null) {
        payload.min_battery_pct = Number(localStorage.getItem('pm_min_batt'));
      }
      await fetch('/api/worker-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } catch {}
  }

  async function discoverBatchNow() {
    const curr = state.queue[state.currentIndex];
    try {
      const res = await fetch('/api/discover-now', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seed: curr || null, count: 5 })
      });
      if (res.ok) {
        const d = await res.json();
        if (d.stats?.worker_paused) {
          showToast(d.stats.worker_paused);
        } else {
          showToast('Dodano +' + (d.queued || 0) + ' nowych utworów do analizy w tle');
        }
        render();
      }
    } catch {}
  }

  if (navigator.getBattery) {
    navigator.getBattery().then((bat) => {
      const upd = () => {
        battPct = Math.round(bat.level * 100);
        battCharging = Boolean(bat.charging);
        pushWorkerConfig();
      };
      upd();
      bat.addEventListener('levelchange', upd);
      bat.addEventListener('chargingchange', upd);
    }).catch(() => {});
  } else {
    pushWorkerConfig();
  }

  function injectSettingsSlider() {
    const modal = document.querySelector('#config-modal .modal');
    const actions = modal?.querySelector('.modal-actions');
    if (!modal || !actions || modal.querySelector('#sl-battery')) return;
    let minBatt = Number(localStorage.getItem('pm_min_batt') ?? 20);
    const wrap = document.createElement('div');
    wrap.style.cssText = 'margin-top:16px;padding-top:14px;border-top:1px solid rgba(255,255,255,0.1)';
    wrap.innerHTML = `
      <div id="cfg-lang-row" style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px"><span style="font-size:13px;font-weight:600">${window.__t?.('Język / Language', 'Language / Język') || 'Język'}</span><button type="button" class="mini-btn ios27-pill" id="btn-cfg-toggle-lang">${window.__getLang?.() === 'en' ? 'English' : 'Polski'}</button></div>
      <div class="slider-row-head">
        <span>${window.__t?.('Próg baterii dla analizy AI w tle', 'Battery threshold for background AI') || 'Próg baterii dla analizy AI w tle'}</span>
        <span class="slider-val-badge" id="lbl-min-batt">${minBatt === 0 ? 'Wył.' : minBatt + '%'}</span>
      </div>
      <div id="sl-battery"></div>
      <div style="font-size:11px;color:var(--ios27-text-secondary);margin-top:4px;margin-bottom:12px">
        Gdy bateria spadnie poniżej tego progu (bez ładowarki), pobieranie i analiza nowych utworów w tle zatrzyma się.
      </div>
      <div class="field" style="margin-top:8px">
        <div style="font-size:12px;font-weight:600;margin-bottom:2px">${window.__t?.('Klucz Last.fm API (opcjonalny, do tagów i podobnych)', 'Last.fm API Key (optional, tags & similar)') || 'Klucz Last.fm API'}</div>
        <input id="inp-lastfm-key" type="text" placeholder="opcjonalny klucz Last.fm..." value="${escapeHtml(lastFmKey)}" />
      </div>
      <div class="field" style="margin-top:10px">
        <div style="font-size:12px;font-weight:600;margin-bottom:2px">${window.__t?.('Serwer społeczności (opcjonalny URL chmury)', 'Community Server (optional cloud URL)') || 'Serwer społeczności'}</div>
        <input id="inp-comm-url" type="text" placeholder="https://twoj-worker.workers.dev" value="${escapeHtml(communityUrl)}" />
      </div>
    `;
    modal.insertBefore(wrap, actions);
    const lBtn = document.getElementById('btn-cfg-toggle-lang');
    if (lBtn) lBtn.onclick = () => { const nxt = window.__getLang?.() === 'en' ? 'pl' : 'en'; window.__setLang?.(nxt); lBtn.textContent = nxt === 'en' ? 'English' : 'Polski'; };
    const lfmInp = document.getElementById('inp-lastfm-key');
    const commInp = document.getElementById('inp-comm-url');
    if (lfmInp) lfmInp.onchange = () => { lastFmKey = lfmInp.value.trim(); localStorage.setItem('pm_lastfm_key', lastFmKey); pushWorkerConfig(); showToast('Zapisano klucz Last.fm'); };
    if (commInp) commInp.onchange = () => { communityUrl = commInp.value.trim(); localStorage.setItem('pm_comm_url', communityUrl); pushWorkerConfig(); showToast('Zapisano adres serwera społeczności'); };
    if (typeof createIos27Slider === 'function') {
      createIos27Slider(document.getElementById('sl-battery'), {
        min: 0, max: 80, value: minBatt,
        onInput: (v) => {
          minBatt = v;
          document.getElementById('lbl-min-batt').textContent = v === 0 ? 'Wył.' : (v + '%');
        },
        onChange: (v) => {
          minBatt = v;
          localStorage.setItem('pm_min_batt', String(v));
          pushWorkerConfig();
          showToast(v === 0 ? 'Ochrona baterii wyłączona' : 'Próg baterii AI: ' + v + '%');
        }
      });
    }
  }

  const origOpenCfg = window.openConfigModal;
  window.openConfigModal = function () {
    origOpenCfg.apply(this, arguments);
    injectSettingsSlider();
  };

  const origRender2 = window.render;
  window.render = function () {
    origRender2.apply(this, arguments);
    const vp = document.getElementById('viewport');
    if (!vp) return;
    if (state.view === 'ai-queue') {}
  };
})();

// --- LOGI W USTAWIENIACH ---
(function () {
  if (window.__pulseLogsAddon) return;
  window.__pulseLogsAddon = true;

  const uiLogs = [];
  function pushUiLog(tag, msg) {
    const ts = new Date().toTimeString().slice(0, 8);
    uiLogs.push(`[${ts}] [${tag}] ${msg}`);
    if (uiLogs.length > 50) uiLogs.shift();
  }
  window.addEventListener('error', (e) => pushUiLog('UI-ERR', e.message || 'Blad skryptu'));
  window.addEventListener('unhandledrejection', (e) => pushUiLog('UI-ERR', String(e.reason || 'Promise error')));

  const st = document.createElement('style');
  st.textContent = `
    .logs-box{background:rgba(6,6,9,0.78);border:1px solid rgba(255,255,255,0.12);border-radius:14px;padding:12px;height:52dvh;overflow-y:auto;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:1.5;user-select:text;-webkit-user-select:text;display:flex;flex-direction:column;gap:4px}
    .log-line{word-break:break-word;color:#d4d4d8}
    .log-line.err{color:#ff8a9b}
    .log-line.worker{color:#74f29e}
    .log-line.ai{color:#93c5fd}
    .log-line.sys{color:#fde68a}
  `;
  document.head.appendChild(st);

  let pollTimer = null;

  function ensureLogsModal() {
    if (document.getElementById('logs-modal')) return;
    const m = document.createElement('div');
    m.id = 'logs-modal';
    m.className = 'modal-backdrop';
    m.innerHTML = `
      <div class="modal ios27-glass" style="max-width:540px">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
          <h2 style="margin:0">Logi systemu i AI</h2>
          <button class="icon-circle-btn ios27-pill" id="btn-close-logs" style="width:32px;height:32px" aria-label="Zamknij">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
          </button>
        </div>
        <div class="logs-box" id="logs-content">Ladowanie logow...</div>
        <div class="modal-actions" style="justify-content:space-between">
          <button class="btn ios27-pill btn-ghost" id="btn-clear-logs">Wyczyść</button>
          <div style="display:flex;gap:8px">
            <button class="btn ios27-pill btn-ghost" id="btn-copy-logs">Kopiuj</button>
            <button class="btn btn-accent" id="btn-refresh-logs">Odśwież</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(m);
    m.addEventListener('click', (e) => { if (e.target === m) closeLogsModal(); });
    document.getElementById('btn-close-logs').onclick = closeLogsModal;
    document.getElementById('btn-refresh-logs').onclick = loadLogs;
    document.getElementById('btn-clear-logs').onclick = async () => {
      uiLogs.length = 0;
      await fetch('/api/logs/clear', { method: 'POST', headers: {'Content-Type':'application/json'}, body: '{}' }).catch(() => {});
      loadLogs();
    };
    document.getElementById('btn-copy-logs').onclick = async () => {
      const text = document.getElementById('logs-content').innerText;
      try {
        await navigator.clipboard.writeText(text);
        showToast('Skopiowano logi do schowka');
      } catch {
        showToast('Zaznacz tekst ręcznie w oknie logów');
      }
    };
  }

  async function loadLogs() {
    const box = document.getElementById('logs-content');
    if (!box) return;
    let lines = [];
    try {
      const res = await fetch('/api/logs');
      if (res.ok) {
        const d = await res.json();
        lines = d.lines || [];
      }
    } catch {
      lines = ['[UI-ERR] Brak polaczenia z /api/logs (sprawdz server.py)'];
    }
    const all = [...lines, ...uiLogs];
    if (!all.length) {
      box.innerHTML = '<div class="log-line">Brak wpisow w logach.</div>';
      return;
    }
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    box.innerHTML = all.map((ln) => {
      let cls = '';
      if (ln.includes('[ERR]') || ln.includes('[UI-ERR]')) cls = 'err';
      else if (ln.includes('[WORKER]')) cls = 'worker';
      else if (ln.includes('[AI]')) cls = 'ai';
      else if (ln.includes('[SYS]')) cls = 'sys';
      return `<div class="log-line ${cls}">${escapeHtml(ln)}</div>`;
    }).join('');
    if (atBottom) box.scrollTop = box.scrollHeight;
  }

  window.openLogsModal = openLogsModal;
  function openLogsModal() {
    ensureLogsModal();
    document.getElementById('logs-modal').classList.add('open');
    loadLogs();
    clearInterval(pollTimer);
    pollTimer = setInterval(loadLogs, 2500);
  }

  function closeLogsModal() {
    const m = document.getElementById('logs-modal');
    if (m) m.classList.remove('open');
    clearInterval(pollTimer);
  }

  function injectLogsButtonIntoSettings() {
    const actions = document.querySelector('#config-modal .modal-actions');
    if (!actions || actions.querySelector('#btn-open-logs')) return;
    const btn = document.createElement('button');
    btn.id = 'btn-open-logs';
    btn.className = 'btn ios27-pill btn-ghost';
    btn.textContent = 'Logi';
    btn.onclick = () => {
      closeConfigModal();
      openLogsModal();
    };
    actions.insertBefore(btn, actions.firstChild);
  }

  const origOpenCfg2 = window.openConfigModal;
  window.openConfigModal = function () {
    origOpenCfg2.apply(this, arguments);
    injectLogsButtonIntoSettings();
  };
})();

// --- FAZA 4: POLE TEKSTOWE AI & SZYBKIE FILTRY ---
(function () {
  if (window.__pulsePhase4Addon) return;
  window.__pulsePhase4Addon = true;
  window.__pulseAiPrompt = localStorage.getItem('pm_ai_prompt') || '';

  const origRender4 = window.render;
  window.render = function () {
    origRender4.apply(this, arguments);
    const vp = document.getElementById('viewport');
    if (!vp || state.view !== 'ai-queue') return;

    const slidersPanel = vp.querySelector('.sliders-panel');
    if (slidersPanel && !vp.querySelector('#ai-prompt-box')) {
      const box = document.createElement('div');
      box.id = 'ai-prompt-box';
      box.className = 'ios27-glass';
      box.style.cssText = 'border-radius:20px;padding:14px;margin-bottom:16px;display:flex;flex-direction:column;gap:10px';
      box.innerHTML = `
        <div style="font-size:13px;font-weight:700">${window.__t?.('Kierunek sesji (opcjonalny opis)', 'Session direction (optional)') || 'Kierunek sesji'}</div>
        <div style="display:flex;gap:8px">
          <input id="ai-prompt-input" type="text" placeholder="${window.__t?.('np. bez wokalu, szybszy bas, noc...', 'e.g. no vocals, faster bass, night...') || 'np. bez wokalu...'}"
            value="${escapeHtml(window.__pulseAiPrompt)}"
            style="flex:1;min-width:0;padding:9px 13px;border-radius:999px;border:1px solid rgba(255,255,255,0.14);background:rgba(0,0,0,0.45);color:#fff;font-size:13px;outline:none" />
          <button class="btn btn-accent" id="btn-apply-prompt" style="padding:8px 13px">${window.__t?.('Ustaw', 'Apply') || 'Ustaw'}</button>
          ${window.__pulseAiPrompt ? `<button class="mini-btn ios27-pill" id="btn-clear-prompt">Reset</button>` : ''}
        </div>
        <div class="chips-row" style="margin:0;padding-bottom:0">
          ${(window.__getLang?.() === 'en' ? ['No vocals', 'Faster bass', 'Calm down', 'Night synth'] : ['Bez wokalu', 'Szybszy bas', 'Wyciszenie', 'Nocny synth']).map(tag => `
            <button class="chip ios27-pill ai-preset-chip ${window.__pulseAiPrompt.toLowerCase() === tag.toLowerCase() ? 'active' : ''}" data-p="${tag}">${tag}</button>
          `).join('')}
        </div>
      `;
      slidersPanel.parentNode.insertBefore(box, slidersPanel);

      const apply = (val) => {
        const _rawP = String(val || '').trim();
        const _enPMap = { 'No vocals': 'bez wokalu', 'Faster bass': 'szybszy bas', 'Calm down': 'wyciszenie', 'Night synth': 'nocny synth' };
        window.__pulseAiPrompt = _enPMap[_rawP] || _rawP;
        localStorage.setItem('pm_ai_prompt', window.__pulseAiPrompt);
        fetchAiRecommendations(true);
      };
      document.getElementById('btn-apply-prompt').onclick = () => apply(document.getElementById('ai-prompt-input').value);
      document.getElementById('ai-prompt-input').onkeydown = (e) => { if (e.key === 'Enter') { e.target.blur(); apply(e.target.value); } };
      const clr = document.getElementById('btn-clear-prompt');
      if (clr) clr.onclick = () => apply('');
      box.querySelectorAll('.ai-preset-chip').forEach(ch => {
        ch.onclick = () => apply(ch.dataset.p);
      });
    }
  };
})();

// --- FAZA 5: METRYKI JAKOSCI ---
(function () {
  if (window.__pulsePhase5Addon) return;
  window.__pulsePhase5Addon = true;

  const origRender5 = window.render;
  window.render = function () {
    origRender5.apply(this, arguments);
    const vp = document.getElementById('viewport');
    if (!vp) return;

    if (state.view === 'profile' && window.aiStats?.phase5) {
      const p5 = window.aiStats.phase5;
      if (!vp.querySelector('#p5-metrics')) {
        const sec = document.createElement('div');
        sec.id = 'p5-metrics';
        const hb = p5.hourly_buckets || { rano: 0, dzien: 0, wieczor: 0, noc: 0 };
        const maxH = Math.max(1, hb.rano, hb.dzien, hb.wieczor, hb.noc);
        sec.innerHTML = `
          <div class="section-header" style="margin-top:6px"><div class="section-title">Metryki jakości (Faza 5)</div></div>
          <div class="stats-grid">
            <div class="stat-card ios27-glass"><div class="stat-label">Discovery Success</div><div class="stat-val">${p5.discovery_success_rate}%</div></div>
            <div class="stat-card ios27-glass"><div class="stat-label">Max passa bez skipu</div><div class="stat-val">${p5.max_streak}</div></div>
            <div class="stat-card ios27-glass" style="grid-column:span 2"><div class="stat-label">Wczesne skipy (&lt;5s)</div><div class="stat-val">${p5.early_skip_rate}%</div></div>
          </div>
          <div class="ios27-glass" style="border-radius:18px;padding:14px;margin-bottom:18px">
            <div style="font-size:12px;font-weight:700;margin-bottom:10px">Aktywność wg pory dnia</div>
            <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px;align-items:end;height:66px">
              ${['rano','dzien','wieczor','noc'].map(k => `
                <div style="display:flex;flex-direction:column;align-items:center;gap:4px">
                  <div style="width:100%;height:${Math.max(8, Math.round((hb[k]/maxH)*42))}px;border-radius:6px;background:linear-gradient(180deg,var(--ios27-accent),var(--ios27-accent-2))"></div>
                  <span style="font-size:10px;color:var(--ios27-text-secondary)">${k} (${hb[k]})</span>
                </div>`).join('')}
            </div>
          </div>`;
        const logHdr = Array.from(vp.querySelectorAll('.section-header')).find(el => el.textContent.includes('Ostatnie mikro-sygnały'));
        if (logHdr) logHdr.parentNode.insertBefore(sec, logHdr);
        else vp.appendChild(sec);
      }
    }
  };
})();

// --- MOJE PODSUMOWANIE + PELNE ODTWARZANIE W TLE (MediaSession + Native Audio) ---
(function () {
  if (window.__pulseRecapBgV2) return;
  window.__pulseRecapBgV2 = true;

  const st = document.createElement('style');
  st.textContent = `
    .recap-modal{position:fixed;inset:0;z-index:95;background:#07070b;display:none;flex-direction:column;padding:14px 16px calc(20px + env(safe-area-inset-bottom));overflow:hidden}
    .recap-modal.open{display:flex}
    .recap-bg-glow{position:absolute;inset:-20%;pointer-events:none;z-index:0;transition:background 0.5s ease;filter:blur(50px);opacity:0.65}
    .recap-top{position:relative;z-index:2;display:flex;flex-direction:column;gap:10px}
    .recap-bars{display:grid;grid-template-columns:repeat(5,1fr);gap:5px}
    .recap-bar-seg{height:3px;border-radius:999px;background:rgba(255,255,255,0.22);overflow:hidden;cursor:pointer}
    .recap-bar-seg.done,.recap-bar-seg.active{background:rgba(255,255,255,0.92)}
    .recap-header-row{display:flex;justify-content:space-between;align-items:center;gap:8px}
    .recap-periods{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none}
    .recap-periods::-webkit-scrollbar{display:none}
    .recap-per-btn{padding:6px 12px;border-radius:999px;border:1px solid rgba(255,255,255,0.16);background:rgba(255,255,255,0.08);color:#d4d4d8;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap}
    .recap-per-btn.active{background:#fff;color:#000;border-color:#fff}
    .recap-stage{position:relative;z-index:2;flex:1;overflow-y:auto;display:flex;flex-direction:column;justify-content:center;padding:12px 2px}
    .recap-slide{display:flex;flex-direction:column;gap:14px;animation:recapFade .28s ease}
    @keyframes recapFade{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}
    .recap-kicker{font-size:11px;text-transform:uppercase;letter-spacing:.12em;font-weight:800;color:#ff8a9b}
    .recap-big-num{font-size:52px;font-weight:900;letter-spacing:-2px;line-height:1;background:linear-gradient(135deg,#fff 35%,#ff7a90);-webkit-background-clip:text;-webkit-text-fill-color:transparent}
    .recap-card{border-radius:22px;padding:16px}
    .recap-list-row{display:flex;align-items:center;gap:10px;padding:7px 8px;border-radius:12px;background:rgba(255,255,255,0.05);cursor:pointer}
    .recap-list-row img{width:42px;height:42px;border-radius:8px;object-fit:cover;flex-shrink:0}
    .recap-nav-row{position:relative;z-index:2;display:flex;justify-content:space-between;align-items:center;padding-top:10px}
  `;
  document.head.appendChild(st);

  // ==========================================================
  // 1. NATYWNY SILNIK <audio> + KOTWICA TLA + MediaSession API
  // ==========================================================
  const nativeAudio = document.createElement('audio');
  nativeAudio.preload = 'auto';
  nativeAudio.style.display = 'none';
  document.body.appendChild(nativeAudio);

  // Cicha 1-sekundowa kotwica PCM WAV utrzymująca sesję multimedialną Chrome przy zablokowanym ekranie
  function buildSilentWavUrl() {
    const sr = 8000, len = 8000, buf = new ArrayBuffer(44 + len), v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + len, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
    w(36, 'data'); v.setUint32(40, len, true);
    for (let i = 0; i < len; i++) v.setUint8(44 + i, 128);
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  }
  const keepAliveAudio = document.createElement('audio');
  keepAliveAudio.src = buildSilentWavUrl();
  keepAliveAudio.loop = true;
  keepAliveAudio.volume = 0.01;
  document.body.appendChild(keepAliveAudio);

  let usingNativeAudio = false;
  let localTracks = [];
  window.__getLocalTracks = () => localTracks;

  async function fetchLocalTracks() {
    try {
      const r = await fetch('/api/local-tracks');
      if (r.ok) {
        const d = await r.json();
        localTracks = d.tracks || [];
      }
    } catch {}
  }
  fetchLocalTracks();

  function updateMediaSession(track, duration = 0, position = 0) {
    if (!('mediaSession' in navigator) || !track) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title || 'NextMusic',
        artist: track.artist || 'YouTube Music',
        album: usingNativeAudio ? 'NextMusic Lokalnie' : 'NextMusic AI',
        artwork: [
          { src: track.fallbackThumb || track.thumb || '/icon-192.png', sizes: '480x360', type: 'image/jpeg' },
          { src: track.thumb || '/icon-512.png', sizes: '512x512', type: 'image/png' }
        ]
      });
      navigator.mediaSession.setActionHandler('play', () => {
        if (usingNativeAudio) nativeAudio.play().catch(() => {});
        else if (ytReady && ytPlayer) ytPlayer.playVideo();
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        if (usingNativeAudio) nativeAudio.pause();
        else if (ytReady && ytPlayer) ytPlayer.pauseVideo();
      });
      navigator.mediaSession.setActionHandler('previoustrack', () => { if (typeof prevTrack === 'function') prevTrack(); });
      navigator.mediaSession.setActionHandler('nexttrack', () => { if (typeof nextTrack === 'function') nextTrack(); });
      navigator.mediaSession.setActionHandler('seekto', (d) => {
        if (d.seekTime == null) return;
        if (usingNativeAudio) nativeAudio.currentTime = d.seekTime;
        else if (ytReady && ytPlayer) ytPlayer.seekTo(d.seekTime, true);
      });
      if (duration > 0 && 'setPositionState' in navigator.mediaSession) {
        navigator.mediaSession.setPositionState({
          duration: duration,
          playbackRate: 1.0,
          position: Math.min(duration, Math.max(0, position))
        });
      }
    } catch {}
  }

  nativeAudio.addEventListener('play', () => {
    state.isPlaying = true;
    updatePlayIcons();
    if ('mediaSession' in navigator) try { navigator.mediaSession.playbackState = 'playing'; } catch {}
  });
  nativeAudio.addEventListener('pause', () => {
    if (!usingNativeAudio) return;
    state.isPlaying = false;
    updatePlayIcons();
    if ('mediaSession' in navigator) try { navigator.mediaSession.playbackState = 'paused'; } catch {}
  });
  nativeAudio.addEventListener('timeupdate', () => {
    if (!usingNativeAudio || state.isSeeking) return;
    const curr = nativeAudio.currentTime || 0, dur = nativeAudio.duration || 0;
    const pct = dur > 0 ? (curr / dur) * 100 : 0;
    document.getElementById('time-curr').textContent = formatTime(curr);
    document.getElementById('np-curr').textContent = formatTime(curr);
    document.getElementById('time-total').textContent = formatTime(dur);
    document.getElementById('np-total').textContent = formatTime(dur);
    document.getElementById('m-progress-fill').style.width = pct + '%';
    const tr = state.queue[state.currentIndex];
    if (tr && dur > 0) updateMediaSession(tr, dur, curr);
  });
  nativeAudio.addEventListener('ended', () => {
    if (usingNativeAudio) nextTrack();
  });

  // Podtrzymuj połączenie przy wygaszeniu/zminimalizowaniu
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && state.isPlaying && !usingNativeAudio) {
      keepAliveAudio.play().catch(() => {});
      setTimeout(() => {
        try {
          if (state.isPlaying && ytReady && ytPlayer?.getPlayerState && ytPlayer.getPlayerState() === 2) {
            ytPlayer.playVideo();
          }
        } catch {}
      }, 250);
    }
  });

  const origPlayIdxBg = window.playQueueIndex;
  window.playQueueIndex = function (idx) {
    const tr = state.queue[idx];
    if (tr && tr.audioUrl) {
      usingNativeAudio = true;
      if (ytReady && ytPlayer?.pauseVideo) try { ytPlayer.pauseVideo(); } catch {}
      keepAliveAudio.pause();
      state.currentIndex = idx;
      ['p-cover','m-cover','np-cover'].forEach(id => { const el = document.getElementById(id); if (el) el.src = tr.thumb || '/icon-192.png'; });
      ['p-title','m-title','np-title'].forEach(id => { const el = document.getElementById(id); if (el) el.textContent = tr.title; });
      ['p-artist','m-artist','np-artist'].forEach(id => { const el = document.getElementById(id); if (el) el.textContent = tr.artist; });
      nativeAudio.src = tr.audioUrl;
      nativeAudio.play().catch(() => {});
      updateMediaSession(tr);
      render();
      return;
    }

    usingNativeAudio = false;
    nativeAudio.pause();
    origPlayIdxBg.apply(this, arguments);
    if (tr) {
      keepAliveAudio.play().catch(() => {});
      updateMediaSession(tr);
    }
  };

  const origTogglePlayBg = window.togglePlay;
  window.togglePlay = function () {
    if (usingNativeAudio) {
      nativeAudio.paused ? nativeAudio.play().catch(() => {}) : nativeAudio.pause();
      return;
    }
    origTogglePlayBg.apply(this, arguments);
  };

  const origSeekBg = window.seekToPct;
  window.seekToPct = function (pct) {
    if (usingNativeAudio && nativeAudio.duration) {
      nativeAudio.currentTime = (pct / 100) * nativeAudio.duration;
      return;
    }
    origSeekBg.apply(this, arguments);
  };

  const origUpdIcons = window.updatePlayIcons;
  window.updatePlayIcons = function () {
    origUpdIcons.apply(this, arguments);
    if (!usingNativeAudio) {
      if (state.isPlaying) keepAliveAudio.play().catch(() => {});
      else keepAliveAudio.pause();
    }
    if ('mediaSession' in navigator) {
      try { navigator.mediaSession.playbackState = state.isPlaying ? 'playing' : 'paused'; } catch {}
    }
    const tr = state.queue[state.currentIndex];
    if (tr && !usingNativeAudio && ytReady && ytPlayer?.getDuration) {
      updateMediaSession(tr, ytPlayer.getDuration() || 0, ytPlayer.getCurrentTime() || 0);
    }
  };

  // Sekcja plików lokalnych wyłącznie w zakładce "Lokalne" + przełącznik Chmura / Lokalne
  window.__pmLibTab = window.__pmLibTab || 'cloud';
  window.__applyLibTab = () => {
    const isLocal = window.__pmLibTab === 'local';
    const cloudPane = document.getElementById('pm-lib-cloud-pane');
    const localPane = document.getElementById('pm-lib-local-pane');
    const fabMount = document.getElementById('lib-fab-mount');
    if (cloudPane) cloudPane.style.display = isLocal ? 'none' : 'block';
    if (localPane) localPane.style.display = isLocal ? 'block' : 'none';
    if (fabMount) fabMount.style.display = (window.state?.view === 'library' && !isLocal) ? '' : 'none';
    if (isLocal && localPane) window.__applyAutoMarquee?.(localPane);
  };
  window.__setLibTab = (tab) => {
    window.__pmLibTab = (tab === 'local') ? 'local' : 'cloud';
    window.__applyLibTab();
  };

  const origRenderBg = window.render;
  window.render = function () {
    origRenderBg.apply(this, arguments);
    const vp = document.getElementById('viewport');
    if (!vp || state.view !== 'library') return;
    const localPane = document.getElementById('pm-lib-local-pane');
    if (localPane && !localPane.querySelector('#local-audio-sec')) {
      const sec = document.createElement('div');
      sec.id = 'local-audio-sec';
      if (localTracks.length) {
        sec.innerHTML = `
          <div class="section-header" style="margin-top:4px">
            <div>
              <div class="section-title">${window.__t?.('Pliki lokalne', 'Local files') || 'Pliki lokalne'}</div>
              <div class="section-sub">${localTracks.length} ${window.__t?.('utworów z pamięci telefonu · grają w tle', 'audio files · background playback') || 'utworów'}</div>
            </div>
            <button class="btn btn-accent" style="padding:7px 12px" id="btn-play-local">${window.__t?.('Odtwórz wszystkie', 'Play all') || 'Odtwórz wszystkie'}</button>
          </div>
          <div class="track-list">
            ${localTracks.map((t, i) => `
              <div class="track-item ios27-glass local-tr-row" data-lidx="${i}">
                <div class="track-item-left">
                  <span class="track-num">${i + 1}</span>
                  <img src="/icon-192.png" alt=""/>
                  <div class="track-meta">
                    <div class="track-name pm-mq-wrap"><span class="pm-mq-inner">${escapeHtml(t.title)}</span></div>
                    <div class="track-artist pm-mq-wrap"><span class="pm-mq-inner">${escapeHtml(t.artist)}</span></div>
                  </div>
                </div>
              </div>`).join('')}
          </div>`;
        localPane.appendChild(sec);
        document.getElementById('btn-play-local').onclick = () => { const l = [...localTracks]; l._isPlaylist = true; playTrackList(l, 0); };
        sec.querySelectorAll('.local-tr-row').forEach(el => {
          el.onclick = () => { const t = localTracks[Number(el.dataset.lidx)]; if (t) playTrackList([{ ...t, _singlePick: true }], 0); };
        });
      } else {
        sec.innerHTML = `<div class="ios27-glass" style="border-radius:18px;padding:18px;text-align:center;color:var(--ios27-text-secondary);font-size:13px">${window.__t?.('Brak plików audio w pamięci telefonu.', 'No local audio files found.') || 'Brak plików audio.'}</div>`;
        localPane.appendChild(sec);
      }
    }
    window.__applyLibTab();
    window.dispatchEvent(new Event('pm-view-sync'));
  };

})();

// --- BRAVE BACKGROUND NEXT-TRACK FIX ---
(function () {
  if (window.__pulseBraveFix) return;
  window.__pulseBraveFix = true;

  let userWantedPlay = false;
  let retries = 0;

  const origPQI = window.playQueueIndex;
  window.playQueueIndex = function () {
    userWantedPlay = true;
    retries = 0;
    return origPQI.apply(this, arguments);
  };

  const origTP = window.togglePlay;
  window.togglePlay = function () {
    userWantedPlay = !state.isPlaying;
    retries = 0;
    return origTP.apply(this, arguments);
  };

  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.setActionHandler('pause', () => {
        userWantedPlay = false;
        if (ytReady && ytPlayer) ytPlayer.pauseVideo();
      });
      navigator.mediaSession.setActionHandler('play', () => {
        userWantedPlay = true;
        retries = 0;
        if (ytReady && ytPlayer) ytPlayer.playVideo();
      });
    } catch {}
  }

  const attachTimer = setInterval(() => {
    if (typeof ytPlayer !== 'undefined' && ytPlayer && typeof ytPlayer.addEventListener === 'function') {
      clearInterval(attachTimer);
      ytPlayer.addEventListener('onStateChange', (e) => {
        // Jeśli w tle po zmianie utworu Brave zatrzymał odtwarzacz w CUED(5) / PAUSED(2) / UNSTARTED(-1)
        if (userWantedPlay && document.visibilityState === 'hidden' && [2, 5, -1].includes(e.data) && retries < 4) {
          retries++;
          setTimeout(() => {
            try { if (userWantedPlay) ytPlayer.playVideo(); } catch {}
          }, 250 * retries);
        } else if (e.data === 1) {
          retries = 0;
        }
      });
    }
  }, 500);
})();

// --- PHASE6_FEATURES_START ---
(function () {
  if (window.__pulsePhase6) return;
  window.__pulsePhase6 = true;

  const st = document.createElement('style');
  st.textContent = `
    .ql-sheet{position:fixed;inset:0;z-index:90;background:linear-gradient(180deg,#231624 0%,#08080c 62%);display:none;flex-direction:column;padding:12px 14px calc(16px + env(safe-area-inset-bottom))}
    .ql-sheet.open{display:flex}
    .ql-mini-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border-radius:16px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1)}
    .ql-mini-left{display:flex;align-items:center;gap:10px;flex:1;min-width:0}
    .ql-mini-left img{width:44px;height:44px;border-radius:10px;object-fit:cover;flex-shrink:0}
    .ql-tabs{display:flex;gap:8px;margin:10px 0 6px;align-items:center;justify-content:space-between}
    .ql-tab-pills{display:flex;gap:6px;background:rgba(255,255,255,0.08);padding:4px;border-radius:999px}
    .ql-tab-btn{padding:6px 14px;border-radius:999px;border:none;background:transparent;color:var(--ios27-text-secondary);font-size:12px;font-weight:700;cursor:pointer}
    .ql-tab-btn.active{background:#fff;color:#000}
    .ql-body{flex:1;overflow-y:auto;padding-bottom:74px;-webkit-overflow-scrolling:touch}
    .lyrics-scroll{display:flex;flex-direction:column;gap:16px;padding:18px 8px 60px}
    .lyric-line{font-size:21px;font-weight:700;line-height:1.35;color:rgba(255,255,255,0.38);transition:color 0.25s,transform 0.25s;cursor:pointer;transform-origin:left center}
    .lyric-line.active{color:#ffffff;transform:scale(1.03)}
    .lyric-tr{font-size:14px;font-weight:500;color:#fca5a5;margin-top:4px;line-height:1.35}
    .lyrics-float-bar{position:fixed;left:50%;bottom:calc(18px + env(safe-area-inset-bottom));transform:translateX(-50%);display:flex;gap:10px;padding:6px 10px;border-radius:999px;background:rgba(24,24,32,0.78);backdrop-filter:blur(24px);border:1px solid rgba(255,255,255,0.18);box-shadow:0 12px 32px rgba(0,0,0,0.6);z-index:92}
    .lyr-ico-btn{width:42px;height:42px;border-radius:50%;border:none;background:rgba(255,255,255,0.09);color:#fff;display:grid;place-items:center;cursor:pointer}
    .lyr-ico-btn.active{background:var(--ios27-accent);color:#fff}
    .artist-sheet{position:fixed;inset:0;z-index:130 !important;background:#07070a;display:none;flex-direction:column;overflow:hidden;transition:background 0.45s ease}
    .artist-float-back{position:absolute;top:calc(14px + env(safe-area-inset-top));left:14px;z-index:25;width:38px;height:38px;border-radius:50%;background:rgba(16,16,22,0.58);backdrop-filter:blur(18px) saturate(180%);-webkit-backdrop-filter:blur(18px) saturate(180%);border:1px solid rgba(255,255,255,0.22);color:#fff;display:grid;place-items:center;cursor:pointer;box-shadow:0 6px 18px rgba(0,0,0,0.45)}
    .artist-float-back:active{transform:scale(0.92)}
    .artist-h-row{display:flex;align-items:stretch;overflow-x:auto;gap:12px;padding:2px 0 12px;scrollbar-width:none;-webkit-overflow-scrolling:touch;touch-action:pan-x}
    .artist-h-row::-webkit-scrollbar{display:none}
    .artist-h-card{flex:0 0 136px !important;width:136px !important;min-width:136px !important;max-width:136px !important;overflow:hidden;display:flex;flex-direction:column}
    .artist-h-card img{width:100% !important;height:116px !important;aspect-ratio:1/1 !important;object-fit:cover !important;border-radius:12px;flex-shrink:0;margin-bottom:9px}
    .artist-h-card.round{flex:0 0 112px !important;width:112px !important;min-width:112px !important;max-width:112px !important}
    .artist-h-card.round img{height:92px !important;border-radius:50% !important}
    .track-item-left{min-width:0 !important;flex:1 !important;overflow:hidden !important}
    .track-item-left img{width:48px !important;height:48px !important;min-width:48px !important;max-width:48px !important;object-fit:cover !important;flex-shrink:0 !important}
    .track-num{width:24px !important;min-width:24px !important;text-align:center !important;flex-shrink:0 !important}
    .pm-mq-wrap{overflow:hidden !important;white-space:nowrap !important;text-overflow:clip !important;display:block !important}
    .pm-mq-wrap.is-overflowing{-webkit-mask-image:linear-gradient(to right,transparent 0%,#000 3%,#000 92%,transparent 100%);mask-image:linear-gradient(to right,transparent 0%,#000 3%,#000 92%,transparent 100%)}
    .pm-mq-inner{display:inline-flex;align-items:center;gap:6px;white-space:nowrap;will-change:transform}
    .pm-mq-wrap.is-overflowing .pm-mq-inner{animation:pmMarquee var(--mq-dur,9s) linear infinite}
    @keyframes pmMarquee{0%,18%{transform:translateX(0)}62%,78%{transform:translateX(calc(-1 * var(--mq-shift,0px)))}95%,100%{transform:translateX(0)}}
    .artist-more-btn{width:32px;height:32px;border-radius:50%;background:rgba(255,255,255,0.10);border:1px solid rgba(255,255,255,0.18);color:#fff;display:grid;place-items:center;cursor:pointer;transition:transform 0.22s ease,background 0.18s ease}
    .artist-more-btn.expanded svg{transform:rotate(90deg)}
    .artist-sheet.open{display:flex}
    .artist-scroll{flex:1;overflow-y:auto;padding:0 16px 40px;-webkit-overflow-scrolling:touch}
    .artist-hero{position:relative;height:292px;margin:0 -16px 16px;overflow:hidden;display:flex;align-items:flex-end;padding:calc(74px + env(safe-area-inset-top)) 18px 20px}
    .artist-top-scrim{position:absolute;top:0;left:0;right:0;height:calc(64px + env(safe-area-inset-top));z-index:20;pointer-events:none;opacity:0;transition:opacity 0.22s ease;background:linear-gradient(180deg,rgba(7,7,10,0.92) 0%,rgba(7,7,10,0.58) 65%,transparent 100%);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px)}
    .artist-sheet.scrolled .artist-top-scrim{opacity:1}
    .artist-hero img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;filter:brightness(0.62)}
    .artist-hero::after{content:"";position:absolute;inset:0;background:linear-gradient(to top,rgba(7,7,10,0.88) 4%,rgba(7,7,10,0.28) 55%,transparent 100%)}
    .artist-hero-cnt{position:relative;z-index:2;width:100%}
    .status-banner{border-radius:14px;padding:10px 12px;font-size:12px;display:flex;flex-direction:column;gap:4px;margin-bottom:12px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.12)}
    .status-dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:#74f29e;margin-right:6px}
    .status-dot.paused{background:#ff8a9b}
    .q-reorder-btns{display:flex;gap:4px;align-items:center;flex-shrink:0}
    .clickable-artist{text-decoration:underline;text-decoration-color:rgba(255,255,255,0.25);text-underline-offset:2px;cursor:pointer}
    .badge-bpm{font-size:10px;padding:2px 6px;border-radius:6px;background:rgba(255,255,255,0.1);color:#d4d4d8;margin-left:6px}
  `;
  document.head.appendChild(st);

  // ==========================================================
    window.__applyAutoMarquee = (root) => {
    if (!root) return;
    requestAnimationFrame(() => {
      root.querySelectorAll('.pm-mq-wrap').forEach((wrap) => {
        const inner = wrap.querySelector('.pm-mq-inner');
        if (!inner) return;
        wrap.classList.remove('is-overflowing');
        wrap.style.removeProperty('--mq-shift');
        wrap.style.removeProperty('--mq-dur');
        const diff = inner.scrollWidth - wrap.clientWidth;
        if (diff > 3) {
          wrap.style.setProperty('--mq-shift', `${diff + 12}px`);
          wrap.style.setProperty('--mq-dur', `${Math.max(6.5, (diff + 12) / 22).toFixed(1)}s`);
          wrap.classList.add('is-overflowing');
        }
      });
    });
  };

// 1. STAN ANALIZ W CZASIE RZECZYWISTYM
  // ==========================================================
  let workerStatus = null;
  async function pollWorkerStatus() {
    try {
      const r = await fetch('/api/worker-status');
      if (r.ok) {
        workerStatus = await r.json();
        updateStatusBoxes();
      }
    } catch {}
  }

  function renderStatusHtml(ws) {
    if (!ws) return '';
    const dotCls = ws.paused_reason ? 'status-dot paused' : 'status-dot';
    const headline = ws.paused_reason
      ? ws.paused_reason
      : (ws.active ? `Analizuję: ${escapeHtml(ws.current_track)}` : `Gotowy · w indeksie ${ws.total_index} utworów (${ws.onnx_active ? 'ONNX' : 'tryb lekki'})`);
    const sub = `W kolejce: ${ws.queue_size} · Dodano w sesji: +${ws.processed_session}`;
    const fullArts = (ws.artist_progress || []).map(a => `${escapeHtml(a.name)}: ${a.done}/${a.total}`).join(' · ');
    return `
      <div><span class="${dotCls}"></span><strong>Stan analiz:</strong> ${headline}</div>
      <div style="color:var(--ios27-text-secondary);font-size:11px">${sub}${fullArts ? ' · Pełne biblioteki: ' + fullArts : ''}</div>
    `;
  }

  function updateStatusBoxes() {
    document.querySelectorAll('.live-worker-status').forEach(el => {
      el.innerHTML = renderStatusHtml(workerStatus);
    });
  }
  setInterval(() => {
    if (state.view === 'ai-queue' || state.view === 'profile' || document.getElementById('ql-sheet')?.classList.contains('open') || document.getElementById('artist-sheet')?.classList.contains('open')) {
      pollWorkerStatus();
    }
  }, 2500);
  pollWorkerStatus();

  // ==========================================================
  // 2. ZMODYFIKOWANA KOLEJKA + TEKST + TŁUMACZENIE PL
  // ==========================================================
  let qlMode = 'queue'; // 'queue' | 'lyrics'
  let qlFilter = 'Wszystko';
  let currentLyrics = null;
  let translatedLines = null;
  let showTranslation = false;
  let autoScrollLyrics = true;
  let lastLyricsTrackId = '';

  function ensureQlSheet() {
    if (document.getElementById('ql-sheet')) return;
    const sh = document.createElement('div');
    sh.id = 'ql-sheet';
    sh.className = 'ql-sheet';
    sh.innerHTML = `
      <div class="ql-mini-head">
        <div class="ql-mini-left">
          <img id="ql-cover" src="/icon-192.png" alt=""/>
          <div style="min-width:0;flex:1">
            <div id="ql-title" style="font-size:14px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">NextMusic</div>
            <div id="ql-artist" class="clickable-artist" style="font-size:12px;color:var(--ios27-text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></div>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:4px">
          <button class="ctrl-btn" id="ql-prev" style="color:#fff"><svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg></button>
          <button class="ctrl-btn" id="ql-play" style="color:#fff"><svg id="ql-play-ico" viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg></button>
          <button class="ctrl-btn" id="ql-next" style="color:#fff"><svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg></button>
          <button class="icon-circle-btn ios27-pill" id="ql-close" style="width:32px;height:32px;margin-left:4px" aria-label="Zamknij">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
          </button>
        </div>
      </div>
      <div class="ql-tabs">
        <div class="ql-tab-pills">
          <button class="ql-tab-btn active" data-m="queue">Kolejka</button>
          <button class="ql-tab-btn" data-m="lyrics">Tekst</button>
        </div>
        <button class="mini-btn ios27-pill" id="ql-save-btn">+ Zapisz</button>
      </div>
      <div class="ql-body" id="ql-body"></div>
      <div class="lyrics-float-bar" id="lyrics-float-bar" style="display:none">
        <button class="lyr-ico-btn" id="lyr-copy" title="Kopiuj tekst"><svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/></svg></button>
        <button class="lyr-ico-btn" id="lyr-trans" title="Tłumacz na polski"><svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M12.87 15.07l-2.54-2.51.03-.03A17.52 17.52 0 0014.07 6H17V4h-7V2H8v2H1v1.99h11.17C11.5 7.92 10.44 9.75 9 11.35 8.07 10.32 7.3 9.19 6.69 8h-2c.73 1.63 1.73 3.17 2.98 4.56l-5.09 5.02L4 19l5-5 3.11 3.11.76-2.04zM18.5 10h-2L12 22h2l1.12-3h4.75L21 22h2l-4.5-12zm-2.62 7l1.62-4.33L19.12 17h-3.24z"/></svg></button>
        <button class="lyr-ico-btn active" id="lyr-sync" title="Auto-przewijanie"><svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46A7.93 7.93 0 0020 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74A7.93 7.93 0 004 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z"/></svg></button>
        <button class="lyr-ico-btn" id="lyr-refresh" title="Odśwież tekst"><svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M17.65 6.35A7.958 7.958 0 0012 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0112 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/></svg></button>
      </div>`;
    document.body.appendChild(sh);

    document.getElementById('ql-close').onclick = () => sh.classList.remove('open');
    document.getElementById('ql-prev').onclick = () => prevTrack();
    document.getElementById('ql-play').onclick = () => togglePlay();
    document.getElementById('ql-next').onclick = () => nextTrack();
    document.getElementById('ql-artist').onclick = () => {
      const tr = state.queue[state.currentIndex];
      if (tr?.artist) openArtistPanel(tr.artist);
    };
    document.getElementById('ql-save-btn').onclick = async () => {
      if (!state.queue.length) return;
      await fetch('/api/queue/save', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tracks: state.queue })
      }).catch(() => {});
      showToast('Zapisano kolejkę lokalnie');
    };

    sh.querySelectorAll('.ql-tab-btn').forEach(b => {
      b.onclick = () => { qlMode = b.dataset.m; renderQlSheet(); };
    });

    document.getElementById('lyr-copy').onclick = async () => {
      const txt = (currentLyrics?.plain || []).join('\n');
      if (txt) try { await navigator.clipboard.writeText(txt); showToast('Skopiowano tekst'); } catch {}
    };
    document.getElementById('lyr-trans').onclick = async () => {
      showTranslation = !showTranslation;
      document.getElementById('lyr-trans').classList.toggle('active', showTranslation);
      if (showTranslation && !translatedLines && currentLyrics?.plain?.length) {
        showToast('Tłumaczę tekst na polski...');
        try {
          const r = await fetch('/api/translate', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ lines: currentLyrics.plain, target: 'pl' })
          });
          if (r.ok) { const d = await r.json(); translatedLines = d.translated || null; }
        } catch {}
      }
      renderQlSheet();
    };
    document.getElementById('lyr-sync').onclick = () => {
      autoScrollLyrics = !autoScrollLyrics;
      document.getElementById('lyr-sync').classList.toggle('active', autoScrollLyrics);
    };
    document.getElementById('lyr-refresh').onclick = () => loadLyricsForCurrent(true);
  }

  window.__onTrackChangedForLyrics = function () {
    lastLyricsTrackId = '';
    currentLyrics = null;
    translatedLines = null;
    const sh = document.getElementById('ql-sheet');
    if (sh && sh.classList.contains('open') && qlMode === 'lyrics') {
      loadLyricsForCurrent(true);
    }
  };
  async function loadLyricsForCurrent(force = false) {
    const tr = state.queue[state.currentIndex];
    if (!tr) return;
    if (!force && lastLyricsTrackId === tr.id && currentLyrics) return;
    lastLyricsTrackId = tr.id;
    currentLyrics = null;
    translatedLines = null;
    if (showTranslation && currentLyrics?.plain?.length && !translatedLines) {
      try {
        const tr = await fetch('/api/translate', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lines: currentLyrics.plain, target: 'pl' })
        });
        if (tr.ok) { const td = await tr.json(); translatedLines = td.translated || null; }
      } catch {}
    }
    if (showTranslation && currentLyrics?.plain?.length && !translatedLines) {
      try {
        const tr = await fetch('/api/translate', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lines: currentLyrics.plain, target: 'pl' })
        });
        if (tr.ok) { const td = await tr.json(); translatedLines = td.translated || null; }
      } catch {}
    }
    if (qlMode === 'lyrics') renderQlSheet();
    try {
      const r = await fetch(`/api/lyrics?artist=${encodeURIComponent(tr.artist)}&title=${encodeURIComponent(tr.title)}&video_id=${encodeURIComponent(tr.id)}`);
      if (r.ok) currentLyrics = await r.json();
    } catch {}
    if (showTranslation && currentLyrics?.plain?.length && !translatedLines) {
      try {
        const tr = await fetch('/api/translate', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lines: currentLyrics.plain, target: 'pl' })
        });
        if (tr.ok) { const td = await tr.json(); translatedLines = td.translated || null; }
      } catch {}
    }
    if (showTranslation && currentLyrics?.plain?.length && !translatedLines) {
      try {
        const tr = await fetch('/api/translate', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lines: currentLyrics.plain, target: 'pl' })
        });
        if (tr.ok) { const td = await tr.json(); translatedLines = td.translated || null; }
      } catch {}
    }
    if (qlMode === 'lyrics') renderQlSheet();
  }

  function applyQueueFilter(filterName) {
    qlFilter = filterName;
    if (filterName === 'Wszystko') return renderQlSheet();
    if (filterName === 'Znane') state.aiSettings.discovery = 15;
    else if (filterName === 'Nisza') state.aiSettings.discovery = 85;
    else if (filterName === 'Płynne BPM') state.aiSettings.bpmMatch = 95;
    else if (filterName === 'Energia+') state.aiSettings.energy = 85;
    else if (filterName === 'Spokojnie') state.aiSettings.energy = 25;
    window.__pulseAiPrompt = filterName === 'Wszystko' ? '' : (filterName === 'Energia+' ? 'energia mocniej' : (filterName === 'Spokojnie' ? 'spokojnie relaks' : ''));
    fetchAiRecommendations(true).then(() => renderQlSheet());
  }

  function renderQlSheet() {
    const sh = document.getElementById('ql-sheet');
    if (!sh || !sh.classList.contains('open')) return;
    const tr = state.queue[state.currentIndex];
    if (tr) {
      document.getElementById('ql-cover').src = tr.fallbackThumb || tr.thumb || '/icon-192.png';
      document.getElementById('ql-title').textContent = tr.title;
      document.getElementById('ql-artist').textContent = tr.artist;
    }
    document.getElementById('ql-play-ico').innerHTML = state.isPlaying
      ? '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>' : '<path d="M8 5v14l11-7z"/>';

    sh.querySelectorAll('.ql-tab-btn').forEach(b => b.classList.toggle('active', b.dataset.m === qlMode));
    document.getElementById('lyrics-float-bar').style.display = qlMode === 'lyrics' ? 'flex' : 'none';
    document.getElementById('ql-save-btn').style.display = qlMode === 'queue' ? 'inline-flex' : 'none';

    const body = document.getElementById('ql-body');
    if (qlMode === 'queue') {
      const filters = ['Wszystko', 'Znane', 'Nisza', 'Płynne BPM', 'Energia+', 'Spokojnie'];
      const curIdx = Math.max(0, state.currentIndex);
      const historyPart = state.queue.slice(0, curIdx + 1);
      const upNextPart = state.queue.slice(curIdx + 1);

      body.innerHTML = `
        <div class="status-banner live-worker-status">${renderStatusHtml(workerStatus)}</div>
        <div class="track-list" style="margin-bottom:12px">
          ${historyPart.map((t, i) => `
            <div class="track-item ios27-glass ${i === state.currentIndex ? 'playing' : ''}" data-qplay="${i}">
              <div class="track-item-left">
                <span class="track-num">${i === state.currentIndex ? '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>' : i + 1}</span>
                <img src="${escapeHtml(t.fallbackThumb || t.thumb)}" alt=""/>
                <div class="track-meta">
                  <div class="track-name">${escapeHtml(t.title)}</div>
                  <div class="track-artist clickable-artist" data-art="${escapeHtml(t.artist)}">${escapeHtml(t.artist)}</div>
                  ${t.reason ? `<div class="track-reason">${escapeHtml(t.reason)}</div>` : ''}
                </div>
              </div>
            </div>`).join('')}
        </div>
        <div class="chips-row">${filters.map(f => `<button class="chip ios27-pill ql-f-chip ${qlFilter === f ? 'active' : ''}" data-f="${f}">${f}</button>`).join('')}</div>
        <div class="track-list">
          ${upNextPart.map((t, off) => {
            const realIdx = curIdx + 1 + off;
            return `
              <div class="track-item ios27-glass" data-qplay="${realIdx}">
                <div class="track-item-left">
                  <img src="${escapeHtml(t.fallbackThumb || t.thumb)}" alt=""/>
                  <div class="track-meta">
                    <div class="track-name">${escapeHtml(t.title)}</div>
                    <div class="track-artist clickable-artist" data-art="${escapeHtml(t.artist)}">${escapeHtml(t.artist)}</div>
                    ${t.reason ? `<div class="track-reason">${escapeHtml(t.reason)}</div>` : ''}
                  </div>
                </div>
                <div class="q-reorder-btns">
                  <button class="mini-btn ios27-pill q-up" data-idx="${realIdx}" style="padding:5px 8px">↑</button>
                  <button class="mini-btn ios27-pill q-dn" data-idx="${realIdx}" style="padding:5px 8px">↓</button>
                </div>
              </div>`;
          }).join('') || '<div style="font-size:13px;color:var(--ios27-text-secondary);padding:12px">Brak następnych utworów — kliknij Dobierz AI lub wybierz filtr powyżej.</div>'}
        </div>`;

      body.querySelectorAll('.ql-f-chip').forEach(c => { c.onclick = () => applyQueueFilter(c.dataset.f); });
      body.querySelectorAll('[data-qplay]').forEach(row => {
        row.onclick = (e) => {
          if (e.target.closest('.q-reorder-btns') || e.target.closest('.clickable-artist')) return;
          playQueueIndex(Number(row.dataset.qplay));
          renderQlSheet();
        };
      });
      body.querySelectorAll('.clickable-artist').forEach(a => {
        a.onclick = (e) => { e.stopPropagation(); openArtistPanel(a.dataset.art); };
      });
      body.querySelectorAll('.q-up').forEach(b => {
        b.onclick = (e) => {
          e.stopPropagation();
          const i = Number(b.dataset.idx);
          if (i > state.currentIndex + 1) {
            [state.queue[i - 1], state.queue[i]] = [state.queue[i], state.queue[i - 1]];
            renderQlSheet();
          }
        };
      });
      body.querySelectorAll('.q-dn').forEach(b => {
        b.onclick = (e) => {
          e.stopPropagation();
          const i = Number(b.dataset.idx);
          if (i < state.queue.length - 1) {
            [state.queue[i + 1], state.queue[i]] = [state.queue[i], state.queue[i + 1]];
            renderQlSheet();
          }
        };
      });
    } else {
      if (!currentLyrics) {
        body.innerHTML = '<div style="padding:40px 12px;text-align:center;color:var(--ios27-text-secondary)">Szukam tekstu utworu...</div>';
        loadLyricsForCurrent(false);
        return;
      }
      if (!currentLyrics.plain?.length) {
        body.innerHTML = '<div style="padding:40px 12px;text-align:center;color:var(--ios27-text-secondary)">Nie znaleziono tekstu dla tego utworu.</div>';
        return;
      }
      const lines = currentLyrics.synced?.length ? currentLyrics.synced : currentLyrics.plain.map(t => ({ time: -1, text: t }));
      body.innerHTML = `
        <div style="font-size:11px;color:var(--ios27-text-secondary);padding:6px 8px 0">Źródło: ${escapeHtml(currentLyrics.source)}</div>
        <div class="lyrics-scroll" id="lyrics-scroll-box">
          ${lines.map((ln, i) => `
            <div class="lyric-line" data-ltime="${ln.time}" data-lidx="${i}">
              <div>${escapeHtml(ln.text)}</div>
              ${showTranslation && translatedLines?.[i] ? `<div class="lyric-tr">${escapeHtml(translatedLines[i])}</div>` : ''}
            </div>`).join('')}
        </div>`;

      body.querySelectorAll('.lyric-line').forEach(el => {
        el.onclick = () => {
          const t = Number(el.dataset.ltime);
          if (t >= 0 && ytReady && ytPlayer?.seekTo) {
            ytPlayer.seekTo(t, true);
          }
        };
      });
    }
  }

  function openQlSheet(mode = 'queue') {
    ensureQlSheet();
    qlMode = mode;
    document.getElementById('ql-sheet').classList.add('open');
    if (mode === 'lyrics') loadLyricsForCurrent(false);
    renderQlSheet();
  }

  // Sync tekstu obslugiwany przez jeden plynny silnik ponizej

  // Dodaj przyciski "Kolejka" i "Tekst" w #np-modal oraz uaktualnij otwieranie
  const npBottom = null;
  if (npBottom && !document.getElementById('np-btn-lyrics')) {
    npBottom.style.gap = '10px';
    npBottom.innerHTML = `
      <button class="btn ios27-pill btn-ghost" id="np-btn-queue">Kolejka</button>
      <button class="btn ios27-pill btn-ghost" id="np-btn-lyrics">Tekst</button>
      
    `;
    document.getElementById('np-btn-queue').onclick = () => { openNowPlaying(false); openQlSheet('queue'); };
    document.getElementById('np-btn-lyrics').onclick = () => { openNowPlaying(false); openQlSheet('lyrics'); };
    
  }
  const npArtistEl = document.getElementById('np-artist');
  if (npArtistEl) {
    npArtistEl.classList.add('clickable-artist');
    npArtistEl.onclick = () => {
      const tr = state.queue[state.currentIndex];
      if (tr?.artist) openArtistPanel(tr.artist);
    };
  }

  // ==========================================================
  // 3. PANEL WYKONAWCY + AUTO-ANALIZA OD 15 UTWORÓW
  // ==========================================================
  function ensureArtistSheet() {
    if (document.getElementById('artist-sheet')) return;
    const as = document.createElement('div');
    as.id = 'artist-sheet';
    as.className = 'artist-sheet';
    as.innerHTML = `
      <button class="artist-float-back" id="btn-close-artist" aria-label="Wróć">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M15.41 7.41L14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></svg>
      </button>
      <div class="artist-scroll" id="artist-scroll"></div>`;
    document.body.appendChild(as);
    document.getElementById('btn-close-artist').onclick = () => as.classList.remove('open');
  }

  async function openArtistPanel(name, browseId = '') {
    ensureArtistSheet();
    const sh = document.getElementById('artist-sheet');
    const sc = document.getElementById('artist-scroll');
    sh.classList.add('open');
    sc.innerHTML = '<div style="padding:40px;text-align:center;color:var(--ios27-text-secondary)">Ładowanie profilu wykonawcy...</div>';

    try {
      const r = await fetch(`/api/artist?name=${encodeURIComponent(name)}&browse_id=${encodeURIComponent(browseId)}`);
      const d = await r.json();
      if (d.error) { sc.innerHTML = `<div style="padding:30px;text-align:center">${escapeHtml(d.error)}</div>`; return; }

      window.__currentArtistSongs = d.songs || [];

      // Deterministyczny + wyciagany ze zdjecia gradient wykonawcy
      const applyArtistGradient = (r1, g1, b1, r2, g2, b2) => {
        sh.style.background = `
          radial-gradient(circle at 18% 8%, rgba(${r1},${g1},${b1},0.42), transparent 52%),
          radial-gradient(circle at 86% 28%, rgba(${r2},${g2},${b2},0.34), transparent 48%),
          radial-gradient(circle at 38% 88%, rgba(${r1},${g1},${b1},0.20), transparent 50%),
          #07070a`;
      };
      let h = 2166136261;
      const artStr = String(d.name || 'Artist');
      for (let i = 0; i < artStr.length; i++) h = Math.imul(h ^ artStr.charCodeAt(i), 16777619);
      const hue1 = Math.abs(h) % 360;
      const hue2 = (hue1 + 48) % 360;
      const hslToRgb = (hue, sat, light) => {
        const a = sat * Math.min(light, 1 - light);
        const f = (n) => {
          const k = (n + hue / 30) % 12;
          return Math.round(255 * (light - a * Math.max(Math.min(k - 3, 9 - k, 1), -1)));
        };
        return [f(0), f(8), f(4)];
      };
      const [fr1, fg1, fb1] = hslToRgb(hue1, 0.72, 0.56);
      const [fr2, fg2, fb2] = hslToRgb(hue2, 0.68, 0.50);
      applyArtistGradient(fr1, fg1, fb1, fr2, fg2, fb2);

      if (d.thumb) {
        const im = new Image();
        im.onload = () => {
          try {
            const cv = document.createElement('canvas');
            cv.width = 16; cv.height = 16;
            const cx = cv.getContext('2d');
            if (!cx) return;
            cx.drawImage(im, 0, 0, 16, 16);
            const data = cx.getImageData(0, 0, 16, 16).data;
            let best1 = null, best2 = null, s1 = -1, s2 = -1;
            for (let i = 0; i < data.length; i += 4) {
              const r = data[i], g = data[i+1], b = data[i+2];
              const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
              const l = (mx + mn) / 510;
              if (l < 0.12 || l > 0.88) continue;
              const sat = mx === mn ? 0 : (mx - mn) / (1 - Math.abs(2 * l - 1)) / 255;
              const score = sat * 2.2 + (1 - Math.abs(l - 0.5));
              if (score > s1) { s2 = s1; best2 = best1; s1 = score; best1 = [r, g, b]; }
              else if (score > s2 && (!best1 || Math.hypot(r-best1[0], g-best1[1], b-best1[2]) > 55)) { s2 = score; best2 = [r, g, b]; }
            }
            if (best1) {
              const p2 = best2 || [Math.min(255, best1[0]+35), Math.max(0, best1[1]-20), Math.min(255, best1[2]+45)];
              applyArtistGradient(best1[0], best1[1], best1[2], p2[0], p2[1], p2[2]);
            }
          } catch {}
        };
        im.src = `/api/thumb?u=${encodeURIComponent(d.thumb)}`;
      }

      sc.innerHTML = `
        <div class="artist-hero">
          <img src="${escapeHtml(d.thumb || '/icon-192.png')}" alt=""/>
          <div class="artist-hero-cnt">
            <div style="font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:#ff8a9b;font-weight:800">${escapeHtml(d.subscribers ? d.subscribers + ' subskrybentów' : 'YouTube Music')}</div>
            <h1 style="font-size:30px;font-weight:900;letter-spacing:-0.8px;margin-top:2px">${escapeHtml(d.name)}</h1>
          </div>
        </div>

        ${d.description ? `<p style="font-size:12px;color:var(--ios27-text-secondary);line-height:1.45;margin-bottom:16px">${escapeHtml(d.description)}</p>` : ''}

        <div class="section-header" style="align-items:center">
          <div class="section-title">${window.__t?.('Popularne utwory', 'Popular tracks') || 'Popularne utwory'}</div>
          ${(d.songs || []).length > 5 ? `
            <button class="artist-more-btn" id="btn-artist-more-songs" aria-label="Pokaż więcej">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" style="transition:transform 0.22s ease"><path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/></svg>
            </button>` : ''}
        </div>
        <div class="track-list" id="artist-popular-list" style="margin-bottom:20px"></div>

        ${d.albums?.length ? `
          <div class="section-header"><div class="section-title">${window.__t?.('Albumy i single', 'Albums & singles') || 'Albumy i single'}</div></div>
          <div class="artist-h-row" style="margin-bottom:20px">
            ${d.albums.map((a) => `
              <div class="media-card ios27-glass artist-h-card a-alb-card" data-bid="${escapeHtml(a.browseId)}">
                <img src="${escapeHtml(a.thumb)}" alt=""/>
                <div class="media-title pm-mq-wrap"><span class="pm-mq-inner">${escapeHtml(a.title)}</span></div>
                <div class="media-sub">${escapeHtml(a.year || 'Album')}</div>
              </div>`).join('')}
          </div>` : ''}

        ${d.related?.length ? `
          <div class="section-header"><div class="section-title">${window.__t?.('Podobni wykonawcy', 'Related artists') || 'Podobni wykonawcy'}</div></div>
          <div class="artist-h-row">
            ${d.related.map(r => `
              <div class="media-card round ios27-glass artist-h-card round a-rel-card" data-name="${escapeHtml(r.name)}" data-bid="${escapeHtml(r.browseId)}">
                <img src="${escapeHtml(r.thumb)}" alt=""/>
                <div class="media-title pm-mq-wrap" style="text-align:center"><span class="pm-mq-inner">${escapeHtml(r.name)}</span></div>
              </div>`).join('')}
          </div>` : ''}
      `;
      let showAllPopular = false;
      const renderPopularList = () => {
        const listEl = document.getElementById('artist-popular-list');
        if (!listEl) return;
        const subset = showAllPopular ? (d.songs || []) : (d.songs || []).slice(0, 5);
        listEl.innerHTML = subset.length ? subset.map((t, i) => `
          <div class="track-item ios27-glass a-song-row" data-i="${i}">
            <div class="track-item-left">
              <span class="track-num">${i + 1}</span>
              <img src="${escapeHtml(t.fallbackThumb || t.thumb)}" alt=""/>
              <div class="track-meta">
                <div class="track-name pm-mq-wrap"><span class="pm-mq-inner">${escapeHtml(t.title)}</span></div>
                <div class="track-artist pm-mq-wrap"><span class="pm-mq-inner"><span>${escapeHtml(t.artist)}</span>${t.indexed ? `<span class="badge-bpm" style="margin-left:0">${t.bpm} BPM · ${t.camelot}</span>` : ''}${t.views ? `<span class="badge-bpm" style="margin-left:0">${escapeHtml(t.views)}</span>` : ''}</span></div>
              </div>
            </div>
            <button class="mini-btn ios27-pill a-song-q" data-i="${i}">+ Kolejka</button>
          </div>`).join('') : '<div style="font-size:13px;color:var(--ios27-text-secondary);padding:8px 4px">Brak popularnych utworów.</div>';

        listEl.querySelectorAll('.a-song-row').forEach(el => {
          el.onclick = (e) => {
            if (e.target.closest('.a-song-q')) return;
            playTrackList([{ ...d.songs[Number(el.dataset.i)], _singlePick: true }], 0);
          };
        });
        listEl.querySelectorAll('.a-song-q').forEach(b => {
          b.onclick = (e) => { e.stopPropagation(); addToQueue(d.songs[Number(b.dataset.i)]); };
        });
        window.__applyAutoMarquee?.(listEl);
      };
      renderPopularList();

      const moreBtn = document.getElementById('btn-artist-more-songs');
      if (moreBtn) {
        moreBtn.onclick = () => {
          showAllPopular = !showAllPopular;
          moreBtn.classList.toggle('expanded', showAllPopular);
          renderPopularList();
        };
      }
      window.__applyAutoMarquee?.(sc);
      sc.querySelectorAll('.a-alb-card').forEach(el => {
        el.onclick = () => openAlbumByBrowseId(el.dataset.bid);
      });
      sc.querySelectorAll('.a-rel-card').forEach(el => {
        el.onclick = () => openArtistPanel(el.dataset.name, el.dataset.bid);
      });
    } catch {
      sc.innerHTML = '<div style="padding:30px;text-align:center">Błąd połączenia z serwerem</div>';
    }
  }

  async function openAlbumByBrowseId(bid) {
    try {
      showToast('Ładowanie albumu...');
      const r = await fetch(`/api/album?browse_id=${encodeURIComponent(bid)}`);
      const d = await r.json();
      if (d.tracks?.length) {
        document.getElementById('artist-sheet')?.classList.remove('open');
        window.openNowPlaying?.(false);
        state.activePlaylist = { id: bid, title: d.title || 'Album', thumb: d.thumb, tracks: d.tracks };
        navigate('playlist');
      }
    } catch {}
  }

  // ==========================================================
  // 4. LEPSZE WYSZUKIWANIE (YTMUSICAPI: ARTYŚCI + ALBUMY + UTWORY)
  // ==========================================================
  let richSearch = null;
  const origHandleSearch6 = window.handleSearch;
  window.handleSearch = async function (customQuery) {
    const q = (customQuery ?? document.getElementById('global-search')?.value ?? '').trim();
    if (!q) return;
    sendEvent('search', null, { meta: { query: q } });
    try {
      showToast(`Szukam: "${q}"...`);
      const r = await fetch(`/api/search-ytm?q=${encodeURIComponent(q)}`);
      if (r.ok) {
        const d = await r.json();
        if (d.songs?.length || d.artists?.length) {
          richSearch = d;
          state.searchResults = d.songs || [];
          navigate('explore');
          return;
        }
      }
    } catch {}
    return origHandleSearch6.apply(this, arguments);
  };

  // Ulepsz renderowanie Odkrywaj, AI i klikalnych artystów
  const origRender6 = window.render;
  window.render = function () {
    origRender6.apply(this, arguments);
    const vp = document.getElementById('viewport');
    if (!vp) return;

    

    // Rozbuduj zakładkę Odkrywaj o Wykonawców i Albumy
    if (state.view === 'explore' && richSearch) {
      if (richSearch.artists?.length && !vp.querySelector('#rich-artists-sec')) {
        const sec = document.createElement('div');
        sec.id = 'rich-artists-sec';
        sec.innerHTML = `
          <div class="section-header" style="margin-top:4px"><div class="section-title">Wykonawcy</div></div>
          <div class="chips-row" style="gap:12px">
            ${richSearch.artists.map(a => `
              <div class="ios27-glass r-art-pill" data-name="${escapeHtml(a.name)}" data-bid="${escapeHtml(a.browseId)}"
                style="display:flex;align-items:center;gap:10px;padding:6px 14px 6px 6px;border-radius:999px;cursor:pointer;flex-shrink:0">
                <img src="${escapeHtml(a.thumb || '/icon-192.png')}" style="width:36px;height:36px;border-radius:50%;object-fit:cover" alt=""/>
                <span style="font-size:13px;font-weight:700">${escapeHtml(a.name)}</span>
              </div>`).join('')}
          </div>
          ${richSearch.albums?.length ? `
            <div class="section-header"><div class="section-title">Albumy</div></div>
            <div class="chips-row" style="gap:12px">
              ${richSearch.albums.map(al => `
                <div class="ios27-glass r-alb-pill" data-bid="${escapeHtml(al.browseId)}"
                  style="width:130px;padding:8px;border-radius:14px;cursor:pointer;flex-shrink:0">
                  <img src="${escapeHtml(al.thumb || '/icon-192.png')}" style="width:100%;aspect-ratio:1/1;border-radius:10px;object-fit:cover;margin-bottom:6px" alt=""/>
                  <div style="font-size:12px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(al.title)}</div>
                  <div style="font-size:10px;color:var(--ios27-text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(al.artist)}</div>
                </div>`).join('')}
            </div>` : ''}
          <div class="section-header"><div class="section-title">Utwory</div></div>
        `;
        const firstHdr = vp.querySelector('.section-header');
        if (firstHdr) firstHdr.after(sec);
        sec.querySelectorAll('.r-art-pill').forEach(el => {
          el.onclick = () => openArtistPanel(el.dataset.name, el.dataset.bid);
        });
        sec.querySelectorAll('.r-alb-pill').forEach(el => {
          el.onclick = () => openAlbumByBrowseId(el.dataset.bid);
        });
      }
    }

    
    // Wyświetlenia i auto-przewijanie dla utworów w Albumie / Playliście
    if (state.view === 'playlist' && state.activePlaylist?.tracks?.length) {
      const trs = state.activePlaylist.tracks;
      vp.querySelectorAll('.track-item').forEach((row, idx) => {
        const t = trs[idx];
        if (!t) return;
        const tn = row.querySelector('.track-name');
        if (tn && !tn.classList.contains('pm-mq-wrap')) {
          tn.classList.add('pm-mq-wrap');
          tn.innerHTML = `<span class="pm-mq-inner">${escapeHtml(t.title)}</span>`;
        }
        const ta = row.querySelector('.track-artist');
        if (ta && !ta.classList.contains('pm-mq-wrap')) {
          ta.classList.add('pm-mq-wrap');
          const badges = [
            t.indexed ? `<span class="badge-bpm" style="margin-left:0">${t.bpm} BPM · ${t.camelot}</span>` : '',
            t.views ? `<span class="badge-bpm" style="margin-left:0">${escapeHtml(t.views)}</span>` : ''
          ].filter(Boolean).join('');
          ta.innerHTML = `<span class="pm-mq-inner"><span>${escapeHtml(t.artist)}</span>${badges}</span>`;
        }
      });
      window.__applyAutoMarquee?.(vp);
    }

    // Zrób każdą nazwę artysty w listach utworów klikalną -> Panel wykonawcy
    vp.querySelectorAll('.track-artist').forEach(el => {
      const name = el.textContent.trim();
      if (!name || name === 'Nieznany') return;
      el.classList.add('clickable-artist');
      el.onclick = (e) => { e.stopPropagation(); openArtistPanel(name); };
    });
  };

  window.openArtistPanel = openArtistPanel;
  window.openQlSheet = openQlSheet;
})();


// --- FIX MINIATUREK (/api/thumb) + WYRAZNE PODSWIETLANIE TEKSTU ---
(function () {
  if (window.__pulseThumbLyricsFix) return;
  window.__pulseThumbLyricsFix = true;

  const st = document.createElement('style');
  st.textContent = `
    .lyric-line{font-size:22px;font-weight:700;line-height:1.35;color:rgba(255,255,255,0.30);filter:blur(0.25px);transition:color 0.25s ease,transform 0.25s ease,filter 0.25s ease,text-shadow 0.25s ease;cursor:pointer;transform-origin:left center;padding:4px 8px;border-radius:10px}
    .lyric-line.past{color:rgba(255,255,255,0.22);filter:none}
    .lyric-line.active{color:#ffffff;filter:none;font-weight:800;transform:scale(1.03);background:rgba(255,255,255,0.08);text-shadow:0 0 24px rgba(255,255,255,0.42)}
    .lyric-tr{font-size:14px;font-weight:500;color:#fda4af;margin-top:4px;line-height:1.35}
    .lyric-line.active .lyric-tr{color:#fecdd3}
  `;
  document.head.appendChild(st);

  window.getProxyThumb = function (tr) {
    if (!tr) return '/icon-192.png';
    if (tr.audioUrl) return '/icon-192.png';
    const raw = tr.thumb || tr.fallbackThumb || '';
    const vid = tr.id || '';
    if (!raw && !vid) return '/icon-192.png';
    return `/api/thumb?id=${encodeURIComponent(vid)}&u=${encodeURIComponent(raw)}`;
  };

  // Globalny fallback: jeśli dowolny obrazek nie wczyta się bezpośrednio, przepuść przez /api/thumb
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!img || img.tagName !== 'IMG' || img.dataset.proxied) return;
    const src = img.getAttribute('src') || '';
    if (src.startsWith('http')) {
      img.dataset.proxied = '1';
      img.src = `/api/thumb?u=${encodeURIComponent(src)}`;
    }
  }, true);

  // Podmień bezpośrednie linki w widokach na /api/thumb po renderze i w Kolejce
  function fixImagesInContainer(root, listRef) {
    if (!root) return;
    root.querySelectorAll('img').forEach((img) => {
      const src = img.getAttribute('src') || '';
      if (src.startsWith('http') && !img.dataset.proxied) {
        img.dataset.proxied = '1';
        const row = img.closest('[data-qplay], .track-item, .speed-dial-tile, .media-card');
        let vid = '';
        if (row?.dataset?.qplay && state.queue[Number(row.dataset.qplay)]) {
          vid = state.queue[Number(row.dataset.qplay)].id || '';
        }
        img.src = `/api/thumb?id=${encodeURIComponent(vid)}&u=${encodeURIComponent(src)}`;
      }
    });
  }

  // Przy zmianie utworu zaktualizuj okładki i odśwież tekst jeśli okno tekstu otwarte
  const origPQI6 = window.playQueueIndex;
  window.playQueueIndex = function (idx) {
    origPQI6.apply(this, arguments);
    const tr = state.queue[idx];
    if (tr) {
      const pu = getProxyThumb(tr);
      ['p-cover','m-cover','np-cover','ql-cover'].forEach(id => {
        const el = document.getElementById(id);
        if (el) { el.dataset.proxied = '1'; el.src = pu; }
      });
    }
    const sh = document.getElementById('ql-sheet');
    if (sh && sh.classList.contains('open')) {
      setTimeout(() => {
        const qlBody = document.getElementById('ql-body');
        fixImagesInContainer(qlBody);
      }, 60);
    }
  };

  // Obserwuj zmiany w #ql-body oraz #artist-scroll i podmieniaj miniaturki na lokalne proxy
  const obs = new MutationObserver(() => {
    const qb = document.getElementById('ql-body');
    const qc = document.getElementById('ql-cover');
    const ab = document.getElementById('artist-scroll');
    const vp = document.getElementById('viewport');
    if (qb) fixImagesInContainer(qb);
    if (ab) fixImagesInContainer(ab);
    if (vp) fixImagesInContainer(vp);
    if (qc && qc.getAttribute('src')?.startsWith('http')) {
      const tr = state.queue[state.currentIndex];
      qc.dataset.proxied = '1';
      qc.src = getProxyThumb(tr);
    }
  });
  obs.observe(document.body, { childList: true, subtree: true });

  })();



// --- ANALYSIS_CENTER_START ---
(function () {
  if (window.__pulseAnalysisCenterV2) return;
  window.__pulseAnalysisCenterV2 = true;

  function ensureAnHost() {
    let sh = document.getElementById('an-sheet');
    if (!sh) {
      sh = document.createElement('div');
      sh.id = 'an-sheet';
      sh.style.display = 'none';
      document.body.appendChild(sh);
    }
    return sh;
  }

  function openAnalysisSheet() {
    const sh = ensureAnHost();
    sh.classList.add('open');
    window.dispatchEvent(new CustomEvent('pm-an-sync', { detail: { open: true } }));
  }

  function closeAnalysisSheet() {
    const sh = document.getElementById('an-sheet');
    if (sh) sh.classList.remove('open');
    window.dispatchEvent(new CustomEvent('pm-an-sync', { detail: { open: false } }));
  }

  const origRenderAn = window.render;
  window.render = function () {
    origRenderAn.apply(this, arguments);
    const vp = document.getElementById('viewport');
    if (!vp || state.view !== 'profile') return;
    const expBtn = vp.querySelector('#btn-export-seeds');
    if (expBtn && !vp.querySelector('#btn-open-analysis-prof')) {
      const b = document.createElement('button');
      b.id = 'btn-open-analysis-prof';
      b.className = 'btn ios27-pill btn-ghost';
      b.style.padding = '7px 12px';
      b.textContent = 'Analiza AI';
      b.onclick = openAnalysisSheet;
      expBtn.parentNode.insertBefore(b, expBtn);
    }
  };

  window.openAnalysisSheet = openAnalysisSheet;
  window.closeAnalysisSheet = closeAnalysisSheet;
})();



// --- PHASE7_SMART_SKIP_YT_SYNC ---
(function () {
  if (window.__pulsePhase7) return;
  window.__pulsePhase7 = true;

  // 1. Inteligentny skip (Już znam / Inny nastrój / Nie lubię)
  async function contextSkip(kind) {
    const tr = state.queue[state.currentIndex];
    if (!tr) return;
    const labels = {
      skip_heard: window.__t?.('Oznaczono jako już znane (14 dni przerwy, bez kary)', 'Marked as already known (14-day cooldown)') || 'Już znam',
      skip_mood: window.__t?.('Zmiana nastroju tylko w tej sesji', 'Changed mood for this session') || 'Inny nastrój',
      skip_dislike: window.__t?.('Zablokowano utwór w guście', 'Track blocked from recommendations') || 'Nie lubię'
    };
    window.__bumpQueueRevision?.();
    tr._outcomeReported = true;
    await sendEvent(kind, tr, { play_id: tr.playId || '' });
    showToast(labels[kind] || 'Pominięto');

    const oldIdx = state.currentIndex;
    const nextItem = state.queue[oldIdx + 1];
    if (kind === 'skip_mood' || kind === 'skip_dislike') {
      if (nextItem && nextItem.origin !== 'ai') {
        playQueueIndex(oldIdx + 1);
        fetchAiRecommendations({ replaceAiTail: true, skipTrigger: kind, rejectedId: tr.id });
      } else {
        const ok = await fetchAiRecommendations({ replaceAiTail: true, skipTrigger: kind, rejectedId: tr.id, forceCurrentRejected: true });
        if (ok && state.queue.length > oldIdx + 1) playQueueIndex(oldIdx + 1);
        else nextTrack();
      }
    } else {
      if (ytReady && ytPlayer?.seekTo) try { ytPlayer.seekTo(0, true); } catch {}
      nextTrack();
    }
  }

  // Dodaj przyciski kontekstowego skipa w #np-modal (Teraz odtwarzane)
  const npControls = null;
  if (npControls && !document.getElementById('np-smart-skips')) {
    const row = document.createElement('div');
    row.id = 'np-smart-skips';
    row.style.cssText = 'display:flex;justify-content:center;gap:8px;flex-wrap:wrap;margin-bottom:12px';
    row.innerHTML = `
      <button class="mini-btn ios27-pill" data-sk="skip_heard">${window.__t?.('Już znam', 'Already know') || 'Już znam'}</button>
      <button class="mini-btn ios27-pill" data-sk="skip_mood">${window.__t?.('Inny nastrój', 'Different mood') || 'Inny nastrój'}</button>
      <button class="mini-btn ios27-pill" data-sk="skip_dislike" style="color:#ff8a9b">${window.__t?.('Nie lubię', 'Dislike') || 'Nie lubię'}</button>
    `;
    npControls.after(row);
    row.querySelectorAll('[data-sk]').forEach(b => {
      b.onclick = () => contextSkip(b.dataset.sk);
    });
  }

  // 2. Synchronizacja historii do prywatnej playlisty na Twoim koncie YT Music
  let ytWriteToken = localStorage.getItem('pm_yt_write_tok') || '';
  let ytHistoryPlId = localStorage.getItem('pm_yt_hist_pl') || '';
  let ytSyncEnabled = localStorage.getItem('pm_yt_sync') === '1';

  function enableYtPlaylistSync() {
    if (!state.clientId || !window.google?.accounts?.oauth2) {
      showToast('Najpierw wpisz Client ID i połącz konto Google.');
      return;
    }
    const client = google.accounts.oauth2.initTokenClient({
      client_id: state.clientId,
      scope: 'https://www.googleapis.com/auth/youtube',
      callback: async (resp) => {
        if (resp.error) { showToast('Błąd autoryzacji zapisu YT: ' + resp.error); return; }
        ytWriteToken = resp.access_token;
        localStorage.setItem('pm_yt_write_tok', ytWriteToken);
        ytSyncEnabled = true;
        localStorage.setItem('pm_yt_sync', '1');
        try {
          if (!ytHistoryPlId) {
            const r = await fetch('https://www.googleapis.com/youtube/v3/playlists?part=snippet,status', {
              method: 'POST',
              headers: { 'Authorization': 'Bearer ' + ytWriteToken, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                snippet: { title: 'NextMusic — Historia', description: 'Historia odtworzeń zsynchronizowana z PulseMusic' },
                status: { privacyStatus: 'private' }
              })
            });
            if (r.ok) {
              const d = await r.json();
              ytHistoryPlId = d.id;
              localStorage.setItem('pm_yt_hist_pl', ytHistoryPlId);
            }
          }
          showToast('Włączono synchronizację historii do playlisty „PulseMusic — Historia”!');
          render();
        } catch { showToast('Nie udało się utworzyć playlisty historii.'); }
      }
    });
    client.requestAccessToken({ prompt: 'consent' });
  }

  async function pushTrackToYtHistory(videoId) {
    if (!ytSyncEnabled || !ytWriteToken || !ytHistoryPlId || !videoId || videoId.startsWith('local_')) return;
    try {
      const r = await fetch('https://www.googleapis.com/youtube/v3/playlistItems?part=snippet', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + ytWriteToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          snippet: { playlistId: ytHistoryPlId, resourceId: { kind: 'youtube#video', videoId } }
        })
      });
      if (r.status === 401) {
        ytWriteToken = '';
        showToast('Sesja zapisu historii YT wygasła — kliknij Synchronizuj ponownie w Profilu.');
      }
    } catch {}
  }

  const origPQI7 = window.playQueueIndex;
  window.playQueueIndex = function (idx) {
    origPQI7.apply(this, arguments);
    const tr = state.queue[idx];
    if (tr?.id) pushTrackToYtHistory(tr.id);
  };

  // Dodaj przycisk synchronizacji YT w Profilu + przełącznik Analizy Ciągłej w Analiza AI
  const origRender7 = window.render;
  window.render = function () {
    origRender7.apply(this, arguments);
    const vp = document.getElementById('viewport');
    if (!vp) return;
    if (state.view === 'profile') {
      const expBtn = vp.querySelector('#btn-export-seeds');
      if (expBtn && !vp.querySelector('#btn-yt-sync-hist')) {
        const b = document.createElement('button');
        b.id = 'btn-yt-sync-hist';
        b.className = 'btn ios27-pill btn-ghost';
        b.style.padding = '7px 12px';
        b.textContent = ytSyncEnabled && ytWriteToken ? 'Historia YT: Aktywna' : 'Synchronizuj historię do YT';
        b.onclick = enableYtPlaylistSync;
        expBtn.parentNode.insertBefore(b, expBtn);
      }
    }
  };

  // Dopnij przełącznik "Analiza ciągła" do karty Analizy AI przy obserwowaniu #an-scroll
  const anObs = new MutationObserver(() => {
    const btnBatch = document.getElementById('an-btn-batch');
    if (btnBatch && !document.getElementById('an-btn-cont')) {
      const isCont = Boolean(window.__lastAnContinuous);
      const b = document.createElement('div');
      b.id = 'an-btn-cont';
      btnBatch.after(b);
      if (typeof window.createGlassSwitch === 'function') {
        window.createGlassSwitch(b, {
          checked: isCont, label: 'Analiza ciągła',
          onChange: async (nextVal) => {
            window.__lastAnContinuous = nextVal;
            await fetch('/api/worker-config', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ continuous: nextVal }) });
            if (nextVal) await fetch('/api/discover-now', { method: 'POST', headers: {'Content-Type':'application/json'}, body: '{}' });
            showToast(nextVal ? 'Włączono analizę ciągłą w tle' : 'Wyłączono analizę ciągłą');
          }
        });
      }
    }
  });
  anObs.observe(document.body, { childList: true, subtree: true });

  // Zapamiętuj stan continuous z odpowiedzi /api/analysis-details
  const origFetch = window.fetch;
  window.fetch = async function (url) {
    const res = await origFetch.apply(this, arguments);
    if (typeof url === 'string' && url.includes('/api/analysis-details') && res.ok) {
      res.clone().json().then(d => {
        window.__lastAnContinuous = Boolean(d?.status?.continuous);
      }).catch(() => {});
    }
    return res;
  };
})();


// --- PHASE8_SINGLE_SESSION_PERSIST_AUTH ---
(function () {
  if (window.__pulsePhase8) return;
  window.__pulsePhase8 = true;

  // ==========================================================
  // 1. TYLKO JEDNA AKTYWNA SESJA HTML NARAZ
  // ==========================================================
  const MY_SID = Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  const LOCK_KEY = 'pm_active_session_v1';
  const ch = ('BroadcastChannel' in window) ? new BroadcastChannel('pulsemusic_single_session') : null;
  window.__pulseSessionYielded = false;

  const st = document.createElement('style');
  st.textContent = `
    .session-sleep-overlay{position:fixed;inset:0;z-index:200;background:rgba(7,7,10,0.92);backdrop-filter:blur(28px);-webkit-backdrop-filter:blur(28px);display:none;flex-direction:column;align-items:center;justify-content:center;padding:24px;text-align:center}
    .session-sleep-overlay.open{display:flex}
  `;
  document.head.appendChild(st);

  function ensureSleepOverlay() {
    if (document.getElementById('session-sleep-overlay')) return;
    const ov = document.createElement('div');
    ov.id = 'session-sleep-overlay';
    ov.className = 'session-sleep-overlay';
    ov.innerHTML = `
      <div class="ios27-glass" style="max-width:360px;border-radius:24px;padding:24px;display:flex;flex-direction:column;gap:14px">
        <div style="font-size:18px;font-weight:800">Otwarto nową sesję NextMusic</div>
        <div style="font-size:13px;color:var(--ios27-text-secondary);line-height:1.45">
          Aktywna może być tylko jedna karta aplikacji, aby nie dublować dźwięku i analizy AI. Ta karta została uśpiona.
        </div>
        <button class="btn btn-accent" id="btn-reclaim-session" style="justify-content:center">Przejmij sesję tutaj</button>
      </div>`;
    document.body.appendChild(ov);
    document.getElementById('btn-reclaim-session').onclick = () => claimSession();
  }

  function yieldSession() {
    if (window.__pulseSessionYielded) return;
    window.__pulseSessionYielded = true;
    try { if (window.ytPlayer?.pauseVideo) window.ytPlayer.pauseVideo(); } catch {}
    document.querySelectorAll('audio').forEach(a => { try { a.pause(); } catch {} });
    state.isPlaying = false;
    if (typeof updatePlayIcons === 'function') try { updatePlayIcons(); } catch {}
    ensureSleepOverlay();
    document.getElementById('session-sleep-overlay').classList.add('open');
  }

  function claimSession() {
    window.__pulseSessionYielded = false;
    const ov = document.getElementById('session-sleep-overlay');
    if (ov) ov.classList.remove('open');
    localStorage.setItem(LOCK_KEY, JSON.stringify({ sid: MY_SID, ts: Date.now() }));
    if (ch) try { ch.postMessage({ type: 'CLAIM', sid: MY_SID }); } catch {}
  }

  if (ch) {
    ch.onmessage = (e) => {
      if (e.data?.type === 'CLAIM' && e.data.sid !== MY_SID) yieldSession();
    };
  }
  window.addEventListener('storage', (e) => {
    if (e.key === LOCK_KEY && e.newValue) {
      try {
        const d = JSON.parse(e.newValue);
        if (d.sid && d.sid !== MY_SID) yieldSession();
      } catch {}
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      try {
        const cur = JSON.parse(localStorage.getItem(LOCK_KEY) || '{}');
        if (cur.sid && cur.sid !== MY_SID) yieldSession();
      } catch {}
    }
  });
  // Nowo otwarta karta natychmiast przejmuje sesję i usypia poprzednie
  claimSession();

  // ==========================================================
  // 2. TRWAŁE LOGOWANIE GOOGLE (BEZ CIĄGŁEGO ŁĄCZENIA)
  // ==========================================================
  const TOK_KEY = 'pm_oauth_tok_v1';
  const EXP_KEY = 'pm_oauth_exp_v1';
  const EMAIL_KEY = 'pm_user_email_v1';
  const CACHE_KEY = 'pm_yt_session_cache_v1';

  function saveAuthAndCache() {
    try {
      if (state.profile?.email) localStorage.setItem(EMAIL_KEY, state.profile.email);
      const snap = {
        profile: state.profile,
        channel: state.channel,
        playlists: state.playlists || [],
        likedTracks: state.likedTracks || [],
        quickPicks: state.quickPicks || [],
        subscriptions: state.subscriptions || [],
        saved_at: Date.now()
      };
      localStorage.setItem(CACHE_KEY, JSON.stringify(snap));
      fetch('/api/session-cache', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(snap)
      }).catch(() => {});
    } catch {}
  }

  function applySessionSnap(snap) {
    if (!snap || (!snap.profile && !snap.channel && !snap.playlists?.length)) return false;
    state.profile = snap.profile || state.profile;
    state.channel = snap.channel || state.channel;
    if (snap.playlists?.length) state.playlists = snap.playlists;
    if (snap.likedTracks?.length) state.likedTracks = snap.likedTracks;
    if (snap.quickPicks?.length) state.quickPicks = snap.quickPicks;
    if (snap.subscriptions?.length) state.subscriptions = snap.subscriptions;
    if (snap.saved_at) {
      try {
        localStorage.setItem('pm_qp_saved_at', String(snap.saved_at));
        window.__pmQPState = { savedAt: Number(snap.saved_at) };
      } catch {}
    }
    // Przywróć ważny token (jeśli ma < 1h)
    const tok = localStorage.getItem(TOK_KEY);
    const exp = Number(localStorage.getItem(EXP_KEY) || 0);
    if (tok && exp > Date.now() + 30000) {
      state.accessToken = tok;
    } else if (state.profile || state.channel) {
      // Ustaw znacznik "sesja z pamięci", żeby nie pokazywało ekranu "Połącz z YouTube Music"
      state.accessToken = state.accessToken || 'cached_session';
    }
    if (typeof updateAuthHeader === 'function') updateAuthHeader();
    if (typeof render === 'function') render();
    return true;
  }

  // Natychmiast przy starcie przywróć sesję z localStorage, a potem sprawdź kopię w server.py
  try {
    const localSnap = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (localSnap) applySessionSnap(localSnap);
  } catch {}
  fetch('/api/session-cache').then(r => r.ok ? r.json() : null).then(d => {
    if (d && (d.profile || d.channel) && !state.profile) applySessionSnap(d);
    try { window.__pmMaybeRefreshQuickPicks?.(); } catch {}
  }).catch(() => {});

  // Auto-odswiez Szybki wybor gdy cache jest przestarzaly (np. apka uruchomiona 4 dni pozniej).
  window.__pmMaybeRefreshQuickPicks = function () {
    try {
      if (window.__pmQPRefreshPending) return;
      const qp = state.quickPicks || [];
      if (!qp.length) return;
      const savedAt = Number(window.__pmQPState?.savedAt || localStorage.getItem('pm_qp_saved_at') || 0);
      const ageMs = Date.now() - savedAt;
      const stale = !savedAt || ageMs > 45 * 60 * 1000;
      if (!stale) return;
      if (typeof window.refreshQuickPicks !== 'function') return;
      window.__pmQPRefreshPending = true;
      setTimeout(() => {
        try { window.refreshQuickPicks(); } catch {}
        window.__pmQPRefreshPending = false;
      }, 900);
    } catch {}
  };
  setTimeout(() => { try { window.__pmMaybeRefreshQuickPicks?.(); } catch {} }, 1400);

  window.addEventListener('pm-quickpicks-updated', () => {
    try {
      const t = Date.now();
      localStorage.setItem('pm_qp_saved_at', String(t));
      window.__pmQPState = { savedAt: t };
      saveAuthAndCache();
    } catch {}
  });

  // Zabezpiecz apiFetch przed fałszywym tokenem 'cached_session' -> ciche odświeżenie lub zachowanie cache
  const origApiFetch = window.apiFetch;
  if (origApiFetch) {
    window.apiFetch = async function (url) {
      if (state.accessToken === 'cached_session') {
        const realTok = localStorage.getItem(TOK_KEY);
        const exp = Number(localStorage.getItem(EXP_KEY) || 0);
        if (realTok && exp > Date.now() + 20000) {
          state.accessToken = realTok;
        } else {
          // Wymuś ciche odnowienie tokenu przy pierwszym wywołaniu API po >1h
          throw new Error('TOKEN_EXPIRED_SILENT');
        }
      }
      return origApiFetch.apply(this, arguments);
    };
  }

  // Przechwyć initTokenClient z Google GIS, aby zapamiętać expires_in i używać login_hint + prompt: ''
  function hookGoogleOAuth() {
    if (!window.google?.accounts?.oauth2 || window.google.accounts.oauth2.__pmHooked) return false;
    const origInit = window.google.accounts.oauth2.initTokenClient;
    window.google.accounts.oauth2.initTokenClient = function (cfg) {
      const savedEmail = localStorage.getItem(EMAIL_KEY) || '';
      const wrappedCfg = { ...cfg };
      if (!wrappedCfg.login_hint && savedEmail) wrappedCfg.login_hint = savedEmail;
      if (wrappedCfg.prompt === undefined) wrappedCfg.prompt = '';
      const origCb = wrappedCfg.callback;
      wrappedCfg.callback = async (resp) => {
        if (resp && resp.access_token) {
          const expMs = Date.now() + ((Number(resp.expires_in) || 3599) - 90) * 1000;
          localStorage.setItem(TOK_KEY, resp.access_token);
          localStorage.setItem(EXP_KEY, String(expMs));
        }
        if (origCb) await origCb(resp);
        saveAuthAndCache();
      };
      const client = origInit.call(this, wrappedCfg);
      const origReq = client.requestAccessToken;
      client.requestAccessToken = function (overrideCfg) {
        const ov = { ...(overrideCfg || {}) };
        // Nie wymuszaj prompt: 'consent' jeśli użytkownik już był kiedyś połączony
        if (ov.prompt === 'consent' && localStorage.getItem(EMAIL_KEY)) {
          ov.prompt = '';
        }
        if (!ov.login_hint && localStorage.getItem(EMAIL_KEY)) {
          ov.login_hint = localStorage.getItem(EMAIL_KEY);
        }
        return origReq.call(this, ov);
      };
      return client;
    };
    window.google.accounts.oauth2.__pmHooked = true;
    return true;
  }

  const gTimer = setInterval(() => {
    if (hookGoogleOAuth()) {
      clearInterval(gTimer);
      if (typeof window.initGoogleAuth === 'function') window.initGoogleAuth();
    }
  }, 150);

  // Gdy token wygasł i user klika playlistę / odświeżenie -> szybkie ciche dociągnięcie nowego tokenu
  const origConnect = window.connectGoogle;
  window.connectGoogle = function () {
    hookGoogleOAuth();
    if (typeof window.initGoogleAuth === 'function') window.initGoogleAuth();
    const tok = localStorage.getItem(TOK_KEY);
    const exp = Number(localStorage.getItem(EXP_KEY) || 0);
    if (tok && exp > Date.now() + 30000) {
      state.accessToken = tok;
      if (typeof window.refreshAllUserData === 'function') window.refreshAllUserData();
      return;
    }
    return origConnect.apply(this, arguments);
  };

  const origRefresh8 = window.refreshAllUserData;
  window.refreshAllUserData = async function () {
    if (state.accessToken === 'cached_session') {
      window.connectGoogle();
      return;
    }
    await origRefresh8.apply(this, arguments);
    saveAuthAndCache();
  };

  const origOpenPl8 = window.openPlaylist;
  window.openPlaylist = async function (pl) {
    if (state.accessToken === 'cached_session') {
      showToast('Odświeżam sesję Google, kliknij ponownie za sekundę...');
      window.connectGoogle();
      return;
    }
    return origOpenPl8.apply(this, arguments);
  };

  const origLogout8 = window.logout;
  window.logout = function () {
    localStorage.removeItem(TOK_KEY);
    localStorage.removeItem(EXP_KEY);
    localStorage.removeItem(EMAIL_KEY);
    localStorage.removeItem(CACHE_KEY);
    localStorage.removeItem('pm_qp_saved_at');
    window.__pmQPState = null;
    fetch('/api/session-cache/clear', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
    return origLogout8.apply(this, arguments);
  };
})();


// --- MOST DO DEDYKOWANEJ APLIKACJI ANDROID (PulseNative -> ViPER Session) ---
(function () {
  if (window.__pulseNativeBridge) return;
  window.__pulseNativeBridge = true;
  function pushNative() {
    if (!window.PulseNative?.syncState) return;
    const tr = state.queue[state.currentIndex];
    try {
      window.PulseNative.syncState(tr?.title || 'NextMusic', tr?.artist || '', Boolean(state.isPlaying));
    } catch {}
  }
  const origPQI = window.playQueueIndex;
  window.playQueueIndex = function () {
    const r = origPQI.apply(this, arguments);
    setTimeout(pushNative, 80);
    return r;
  };
  const origUI = window.updatePlayIcons;
  window.updatePlayIcons = function () {
    const r = origUI.apply(this, arguments);
    pushNative();
    return r;
  };
})();
// --- PHASE9_UX_UPGRADES ---
(function () {
  if (window.__pulsePhase9) return;
  window.__pulsePhase9 = true;

  const st = document.createElement('style');
  st.textContent = `
    .home-mix-track {
      display: flex;
      overflow-x: auto;
      scroll-snap-type: x mandatory;
      gap: 12px;
      scrollbar-width: none;
      -webkit-overflow-scrolling: touch;
      touch-action: pan-x pan-y;
      padding-right: 12px;
    }
    .home-mix-track::-webkit-scrollbar { display: none; }
    .home-mix-col {
      flex: 0 0 88%;
      scroll-snap-align: start;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .home-mix-row {
      display: flex;
      align-items: center;
      gap: 11px;
      padding: 6px 8px;
      border-radius: 14px;
      cursor: pointer;
    }
    .home-mix-row img {
      width: 50px;
      height: 50px;
      border-radius: 10px;
      object-fit: cover;
      flex-shrink: 0;
    }
    .np-drag-pill {
      width: 38px;
      height: 4px;
      border-radius: 999px;
      background: rgba(255,255,255,0.34);
      margin: 0 auto 10px;
      flex-shrink: 0;
    }
    
    #ql-sheet.lyrics-mode {
      border-radius: 26px 26px 0 0 !important;
      box-shadow: inset 0 1px 0 rgba(255,255,255,0.25) !important;
    }
  `;
  document.head.appendChild(st);

  // 1. SKŁADANKI NA BAZIE UTWORU NA EKRANIE GŁÓWNYM
  let homeMixTracks = [];
  window.__setHomeMixTracks = (arr) => { homeMixTracks = Array.isArray(arr) ? arr : []; };
  window.__getHomeMixTracks = () => (homeMixTracks.length ? homeMixTracks : (state.quickPicks || []).slice(0, 12));
  let loadingMix = false;

  async function loadHomeMix(force = false) {
    if (loadingMix || (!force && homeMixTracks.length >= 8)) return;
    loadingMix = true;
    try {
      const curr = state.queue?.[state.currentIndex] || state.quickPicks?.[0];
      const r = await fetch('/api/recommend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mood: window.__activeHomeMood || 'Wszystko',
          current_id: curr?.id || '',
          current_artist: curr?.artist || '',
          recent_ids: [],
          discovery: state.aiSettings?.discovery ?? 45,
          energy: state.aiSettings?.energy ?? 65,
          bpm_match: state.aiSettings?.bpmMatch ?? 80,
          lang: window.__getLang?.() || 'pl',
          limit: 12
        })
      });
      if (r.ok) {
        const d = await r.json();
        if (d.tracks?.length) {
          homeMixTracks = d.tracks;
          if (state.view === 'home') renderHomeMixDom();
        }
      }
    } catch {} finally {
      loadingMix = false;
    }
  }

  function renderHomeMixDom() {
    const vp = document.getElementById('viewport');
    if (!vp || state.view !== 'home') return;
    let sec = document.getElementById('home-mix-section');
    const source = homeMixTracks.length ? homeMixTracks : (state.quickPicks?.length ? state.quickPicks : (typeof DEMO_TRACKS !== 'undefined' ? DEMO_TRACKS : [])).slice(0, 12);
    if (!source.length) return;

    if (!sec) {
      sec = document.createElement('div');
      sec.id = 'home-mix-section';
      vp.appendChild(sec);
    }

    const cols = [];
    for (let i = 0; i < source.length; i += 4) cols.push(source.slice(i, i + 4));

    sec.innerHTML = `
      <div class="section-header" style="margin-top:22px;align-items:center">
        <div class="section-title" style="font-size:20px;line-height:1.15">${window.__t?.('Składanki na bazie utworu', 'Mixes based on track') || 'Składanki na bazie utworu'}</div>
        <button class="mini-btn ios27-pill" id="btn-play-home-mix">${window.__t?.('Odtwórz wszystko', 'Play all') || 'Odtwórz wszystko'}</button>
      </div>
      <div class="home-mix-track">
        ${cols.map((col, cIdx) => `
          <div class="home-mix-col">
            ${col.map((tr, rIdx) => {
              const gIdx = cIdx * 4 + rIdx;
              const pu = window.getProxyThumb ? window.getProxyThumb(tr) : (tr.fallbackThumb || tr.thumb || '/icon-192.png');
              return `
                <div class="home-mix-row ios27-glass" data-mixidx="${gIdx}">
                  <img src="${escapeHtml(pu)}" alt="" />
                  <div style="flex:1;min-width:0">
                    <div class="track-name">${escapeHtml(tr.title)}</div>
                    <div class="track-artist">${escapeHtml(tr.artist)}${tr.reason ? ' · ' + escapeHtml(tr.reason.split('·')[0].trim()) : ''}</div>
                  </div>
                  <button class="mini-btn ios27-pill home-mix-q" data-mixidx="${gIdx}" style="padding:5px 9px">+</button>
                </div>`;
            }).join('')}
          </div>
        `).join('')}
      </div>`;

    document.getElementById('btn-play-home-mix').onclick = () => { const l = [...source]; l._isPlaylist = true; playTrackList(l, 0); };
    sec.querySelectorAll('.home-mix-row').forEach(el => {
      el.onclick = (e) => {
        if (e.target.closest('.home-mix-q')) return;
        playTrackList([{ ...source[Number(el.dataset.mixidx)], _singlePick: true }], 0);
      };
    });
    sec.querySelectorAll('.home-mix-q').forEach(b => {
      b.onclick = (e) => {
        e.stopPropagation();
        addToQueue(source[Number(b.dataset.mixidx)]);
      };
    });
  }

  const origRender9 = window.render;
  window.render = function () {
    origRender9.apply(this, arguments);
    if (state.view === 'home') {
      renderHomeMixDom();
      if (!homeMixTracks.length) loadHomeMix(false);
    }
    const cfgB = document.getElementById('btn-top-config');
    if (cfgB) cfgB.style.display = (state.accessToken || state.isDemo) ? 'none' : 'grid';
  };

  // 2. MENU PROFILU (Logi systemu)
  const origToggleProf9 = window.toggleProfileMenu;
  window.toggleProfileMenu = function (force) {
    origToggleProf9.apply(this, arguments);
    const dd = document.getElementById('profile-dropdown');
    if (!dd || dd.querySelector('#dd-open-logs')) return;
    const b = document.createElement('button');
    b.id = 'dd-open-logs';
    b.className = 'dropdown-item';
    b.textContent = 'Logi systemu';
    b.onclick = () => { window.toggleProfileMenu(false); if (window.openLogsModal) window.openLogsModal(); };
    dd.insertBefore(b, dd.lastElementChild?.previousElementSibling || null);
  };

  // 3. PŁYNNE ZAMYKANIE GESTEM W DÓŁ (z czyszczeniem inline transform)
  function attachSwipeDown(el, onClose, scrollSel) {
    if (!el || el.dataset.swipeDownBoundV4) return;
    el.dataset.swipeDownBoundV4 = '1';
    let startY = 0, startX = 0, curY = 0, startTime = 0, tracking = false, dragging = false;

    const isInteractive = (target) => {
      if (!target) return false;
      return Boolean(target.closest('button, a, input, textarea, select, [role="slider"], [role="tablist"], [role="tab"], [role="radio"]'));
    };

    el.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1 || isInteractive(e.target)) return;
      startY = curY = e.touches[0].clientY;
      startX = e.touches[0].clientX;
      startTime = Date.now();
      tracking = true;
      dragging = false;
    }, { passive: true, capture: true });

    el.addEventListener('touchmove', (e) => {
      if (!tracking || e.touches.length !== 1) return;
      const y = e.touches[0].clientY;
      const x = e.touches[0].clientX;
      const dy = y - startY;
      const dx = x - startX;

      if (!dragging) {
        if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 10) { tracking = false; return; }
        if (dy <= 0.5) {
          if (dy < -4) tracking = false;
          return;
        }
        const inHandle = Boolean(e.target.closest('.ql-drag-handle, .ql-header, .ql-now-mini, .np-header, .np-drag-pill'));
        const sc = scrollSel ? (e.target.closest(scrollSel) || el.querySelector(scrollSel)) : null;
        if (!inHandle && sc && sc.scrollTop > 1) {
          tracking = false;
          return;
        }
        dragging = true;
        el.style.setProperty('transition', 'none', 'important');
      }

      if (e.cancelable) e.preventDefault();
      curY = y;
      const scale = Math.max(0.91, 1 - dy / 2300);
      el.style.setProperty('transform', `translate3d(0, ${dy}px, 0) scale(${scale})`, 'important');
      el.style.setProperty('border-radius', `${Math.min(34, dy / 5)}px`, 'important');
    }, { passive: false, capture: true });

    const finish = () => {
      if (!tracking) return;
      tracking = false;
      if (!dragging) return;
      dragging = false;
      const dy = curY - startY;
      const dt = Math.max(1, Date.now() - startTime);
      const vel = dy / dt;
      el.style.setProperty('transition', 'transform 0.28s cubic-bezier(0.22, 1.15, 0.36, 1), border-radius 0.25s ease, opacity 0.22s ease', 'important');
      if (dy > 62 || (dy > 20 && vel > 0.30)) {
        el.style.setProperty('transform', 'translate3d(0, calc(100% - 90px), 0) scale(0.92)', 'important');
        el.style.setProperty('opacity', '0', 'important');
        setTimeout(() => {
          onClose();
          el.style.removeProperty('transition');
          el.style.removeProperty('transform');
          el.style.removeProperty('border-radius');
          el.style.removeProperty('opacity');
        }, 210);
      } else {
        el.style.setProperty('transform', 'translate3d(0, 0, 0) scale(1)', 'important');
        el.style.setProperty('border-radius', '0px', 'important');
        setTimeout(() => {
          if (!dragging) {
            el.style.removeProperty('transition');
            el.style.removeProperty('transform');
            el.style.removeProperty('border-radius');
          }
        }, 290);
      }
    };
    el.addEventListener('touchend', finish, { passive: true, capture: true });
    el.addEventListener('touchcancel', finish, { passive: true, capture: true });
  }

  window.__smoothCloseNpModal = function () {
    const npEl = document.getElementById('np-modal');
    if (!npEl) return openNowPlaying(false);
    npEl.style.setProperty('transition', 'transform 0.28s cubic-bezier(0.22, 1.1, 0.36, 1), border-radius 0.25s ease, opacity 0.22s ease', 'important');
    npEl.style.setProperty('transform', 'translate3d(0, calc(100% - 110px), 0) scale(0.92)', 'important');
    npEl.style.setProperty('border-radius', '28px', 'important');
    npEl.style.setProperty('opacity', '0', 'important');
    setTimeout(() => {
      openNowPlaying(false);
      npEl.style.removeProperty('transition');
      npEl.style.removeProperty('transform');
      npEl.style.removeProperty('border-radius');
      npEl.style.removeProperty('opacity');
    }, 230);
  };

  const npModal = document.getElementById('np-modal');
  if (npModal) {
    if (!npModal.querySelector('.np-drag-pill')) {
      const pill = document.createElement('div');
      pill.className = 'np-drag-pill';
      npModal.insertBefore(pill, npModal.firstChild);
    }
    // swipe #np-modal obsluguje React NowPlayingHost (nie blokuje karuzeli 3D)
  }

  const qlSheetEl = document.getElementById('ql-sheet');
  if (qlSheetEl) {
    if (!qlSheetEl.querySelector('.ql-drag-handle')) {
      const h = document.createElement('div');
      h.className = 'ql-drag-handle';
      h.innerHTML = '<div class="ql-drag-handle-pill"></div>';
      qlSheetEl.insertBefore(h, qlSheetEl.firstChild);
    }
    attachSwipeDown(qlSheetEl, () => {
      if (typeof window.closeQlSheet === 'function') window.closeQlSheet();
      else if (document.getElementById('ql-close')) document.getElementById('ql-close').click();
      else qlSheetEl.classList.remove('open');
    }, '#ql-body');
  }

  // 4. ZAPAMIĘTYWANIE STANU TŁUMACZENIA TEKSTU
  document.addEventListener('click', (e) => {
    if (e.target.closest('#lyr-trans')) {
      setTimeout(() => {
        const active = document.getElementById('lyr-trans')?.classList.contains('active');
        localStorage.setItem('pm_auto_tr', active ? '1' : '0');
      }, 50);
    }
  });
  const origPQI9 = window.playQueueIndex;
  if (origPQI9) {
    window.playQueueIndex = function () {
      const r = origPQI9.apply(this, arguments);
      if (localStorage.getItem('pm_auto_tr') === '1') {
        setTimeout(() => {
          const b = document.getElementById('lyr-trans');
          if (b && !b.classList.contains('active')) b.click();
        }, 900);
      }
      return r;
    };
  }
})();

// --- PHASE10_MOOD_AI_HOME ---
(function () {
  if (window.__pulsePhase10) return;
  window.__pulsePhase10 = true;

  window.__activeHomeMood = 'Wszystko';
  window.__baseQuickPicks = null;

  function captureBaseQuickPicks() {
    if (!window.__baseQuickPicks && state.quickPicks?.length && (window.__activeHomeMood || 'Wszystko') === 'Wszystko') {
      window.__baseQuickPicks = [...state.quickPicks];
    }
  }

  const origRefresh10 = window.refreshAllUserData;
  if (origRefresh10) {
    window.refreshAllUserData = async function () {
      const r = await origRefresh10.apply(this, arguments);
      if (state.quickPicks?.length && (window.__activeHomeMood || 'Wszystko') === 'Wszystko') {
        window.__baseQuickPicks = [...state.quickPicks];
      }
      return r;
    };
  }

  const hookRender10 = window.render;
  window.render = function () {
    captureBaseQuickPicks();
    hookRender10.apply(this, arguments);
  };
})();

// --- PHASE11_MOOD_COLORS_AND_NICHE ---
(function () {
  if (window.__pulsePhase11Clean) return;
  window.__pulsePhase11Clean = true;

  const MOOD_GRADIENTS = {
    'Wszystko': `
      radial-gradient(circle at 14% 8%, rgba(255, 46, 76, 0.36), transparent 45%),
      radial-gradient(circle at 86% 24%, rgba(79, 70, 229, 0.28), transparent 44%),
      radial-gradient(circle at 35% 88%, rgba(255, 122, 69, 0.22), transparent 46%)`,
    'Relaks': `
      radial-gradient(circle at 18% 12%, rgba(37, 99, 235, 0.56), transparent 52%),
      radial-gradient(circle at 84% 30%, rgba(14, 165, 233, 0.44), transparent 48%),
      radial-gradient(circle at 42% 88%, rgba(56, 189, 248, 0.28), transparent 50%)`,
    'Energia': `
      radial-gradient(circle at 18% 12%, rgba(250, 204, 21, 0.50), transparent 52%),
      radial-gradient(circle at 82% 28%, rgba(245, 158, 11, 0.44), transparent 48%),
      radial-gradient(circle at 40% 88%, rgba(251, 146, 60, 0.28), transparent 50%)`,
    'Focus': `
      radial-gradient(circle at 16% 12%, rgba(20, 184, 166, 0.46), transparent 50%),
      radial-gradient(circle at 85% 28%, rgba(16, 185, 129, 0.36), transparent 46%),
      radial-gradient(circle at 38% 88%, rgba(30, 64, 175, 0.34), transparent 48%)`,
    'Synthwave': `
      radial-gradient(circle at 16% 12%, rgba(217, 70, 239, 0.50), transparent 50%),
      radial-gradient(circle at 84% 28%, rgba(139, 92, 246, 0.44), transparent 48%),
      radial-gradient(circle at 38% 88%, rgba(236, 72, 153, 0.30), transparent 48%)`,
    'Workout': `
      radial-gradient(circle at 16% 12%, rgba(239, 68, 68, 0.54), transparent 50%),
      radial-gradient(circle at 84% 28%, rgba(249, 115, 22, 0.42), transparent 48%),
      radial-gradient(circle at 40% 88%, rgba(234, 179, 8, 0.24), transparent 48%)`
  };

  const oldRing = document.getElementById('mood-wave-ring');
  if (oldRing) oldRing.remove();

  const st = document.createElement('style');
  st.textContent = `
    #mood-bg-layer {
      position: fixed;
      inset: 0;
      z-index: 0;
      pointer-events: none;
      background: #07070a;
      overflow: hidden;
    }
    .mood-bg-pane {
      position: absolute;
      inset: 0;
      opacity: 0;
      will-change: clip-path, opacity;
    }
    .mood-bg-pane.base-active { opacity: 1; z-index: 1; clip-path: none; }
    .mood-bg-pane.wave-top { opacity: 1; z-index: 2; }
    body > .app-shell { position: relative; z-index: 5; }

    /* Aureola/błysk na guzikach */
    .lg2-halo-btn {
      position: relative;
      overflow: hidden;
      transition: transform 0.26s cubic-bezier(0.22, 1.45, 0.36, 1), filter 0.18s ease;
    }
    .lg2-halo-btn.is-pressed { transform: scale(1.055); filter: brightness(1.14); }
    .lg2-glow-ripple {
      position: absolute;
      width: 110px;
      height: 110px;
      margin-left: -55px;
      margin-top: -55px;
      border-radius: 50%;
      pointer-events: none;
      background: radial-gradient(circle, rgba(255,255,255,0.52) 0%, rgba(255,255,255,0.16) 42%, transparent 72%);
      transform: scale(0.2);
      opacity: 0;
      animation: lg2Glow 0.50s cubic-bezier(0.16, 1, 0.3, 1) forwards;
    }
    @keyframes lg2Glow {
      0% { transform: scale(0.2); opacity: 0.92; }
      35% { transform: scale(1.2); opacity: 0.72; }
      100% { transform: scale(1.85); opacity: 0; }
    }

    /* Kompaktowe powiadomienie */
    #toast { display: none !important; }
    #pm-clean-toast {
      position: fixed;
      top: 66px;
      left: 50%;
      transform: translateX(-50%) translateY(-10px);
      padding: 9px 16px;
      border-radius: 999px;
      font-size: 12.5px;
      font-weight: 700;
      color: #ffffff;
      background: rgba(24, 24, 32, 0.84);
      backdrop-filter: blur(20px) saturate(180%);
      -webkit-backdrop-filter: blur(20px) saturate(180%);
      border: 1px solid rgba(255,255,255,0.18);
      box-shadow: 0 8px 24px rgba(0,0,0,0.48);
      z-index: 220;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.22s ease, transform 0.24s cubic-bezier(0.22,1.3,0.36,1);
      max-width: 88vw;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    #pm-clean-toast.show {
      opacity: 1;
      transform: translateX(-50%) translateY(0);
    }
  `;
  document.head.appendChild(st);

  let cleanToast = document.getElementById('pm-clean-toast');
  if (!cleanToast) {
    cleanToast = document.createElement('div');
    cleanToast.id = 'pm-clean-toast';
    document.body.appendChild(cleanToast);
  }
  window.showToast = function (msg) {
    cleanToast.textContent = String(msg);
    cleanToast.classList.add('show');
    clearTimeout(cleanToast._t);
    cleanToast._t = setTimeout(() => cleanToast.classList.remove('show'), 2600);
  };

  // Delegacja aureoli na kliknięcie (bez MutationObservera na całym body!)
  document.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.btn, .mini-btn, .icon-circle-btn, .chip, .ctrl-play, .np-play-btn, .recap-per-btn, .lyr-ico-btn');
    if (!el) return;
    el.classList.add('lg2-halo-btn', 'is-pressed');
    const r = el.getBoundingClientRect();
    const rip = document.createElement('span');
    rip.className = 'lg2-glow-ripple';
    rip.style.left = (e.clientX - r.left) + 'px';
    rip.style.top = (e.clientY - r.top) + 'px';
    el.appendChild(rip);
    setTimeout(() => { rip.remove(); el.classList.remove('is-pressed'); }, 480);
  }, true);

  let bgLayer = document.getElementById('mood-bg-layer');
  if (!bgLayer) {
    bgLayer = document.createElement('div');
    bgLayer.id = 'mood-bg-layer';
    document.body.insertBefore(bgLayer, document.body.firstChild);
  }
  bgLayer.innerHTML = '';
  Object.keys(MOOD_GRADIENTS).forEach((m) => {
    const pane = document.createElement('div');
    pane.className = 'mood-bg-pane' + ((window.__activeHomeMood || 'Wszystko') === m ? ' base-active' : '');
    pane.dataset.mood = m;
    pane.style.backgroundImage = MOOD_GRADIENTS[m];
    bgLayer.appendChild(pane);
  });

  let waveRaf = null;
  let lastTap = { x: window.innerWidth * 0.5, y: 110 };
  document.addEventListener('pointerdown', (e) => {
    const chip = e.target.closest('.chips-row .chip, .chips-row button');
    if (chip) lastTap = { x: e.clientX, y: e.clientY };
  }, true);

  function collectWaveTargets(cx, cy) {
    const els = Array.from(document.querySelectorAll('#viewport .chips-row button, #viewport .chip, #viewport .speed-dial-tile, #viewport .home-mix-row, #viewport .section-header, .mobile-mini-player'));
    return els.map(el => {
      const r = el.getBoundingClientRect();
      const ex = r.left + r.width * 0.5, ey = r.top + r.height * 0.5;
      const dx = ex - cx, dy = ey - cy, dist = Math.hypot(dx, dy) || 1;
      return { el, dist, ux: dx / dist, uy: dy / dist };
    });
  }

  function triggerMoodColorWave(mood, cx, cy) {
    const targetMood = MOOD_GRADIENTS[mood] ? mood : 'Wszystko';
    const nextPane = bgLayer.querySelector(`.mood-bg-pane[data-mood="${targetMood}"]`);
    if (!nextPane) return;

    if (waveRaf) { cancelAnimationFrame(waveRaf); waveRaf = null; }
    const currentBase = bgLayer.querySelector('.mood-bg-pane.base-active');
    bgLayer.querySelectorAll('.mood-bg-pane').forEach(p => {
      p.classList.remove('wave-top');
      if (p !== currentBase) { p.classList.remove('base-active'); p.style.clipPath = ''; }
    });

    nextPane.classList.remove('base-active');
    nextPane.classList.add('wave-top');
    nextPane.style.clipPath = `circle(0px at ${cx}px ${cy}px)`;

    const maxR = Math.hypot(Math.max(cx, window.innerWidth - cx), Math.max(cy, window.innerHeight - cy)) + 80;
    let targets = collectWaveTargets(cx, cy);
    let lastScanCount = targets.length;
    const startTs = performance.now();
    const duration = 880;

    function step(now) {
      const t = Math.min(1, (now - startTs) / duration);
      const eased = 1 - Math.pow(1 - t, 2.6);
      const R = eased * maxR;

      nextPane.style.clipPath = `circle(${R.toFixed(1)}px at ${cx}px ${cy}px)`;

      const curCount = document.querySelectorAll('#viewport .speed-dial-tile, #viewport .home-mix-row').length;
      if (Math.abs(curCount - lastScanCount) > 0 && t < 0.65) {
        targets.forEach(item => { item.el.style.transform = ''; item.el.style.transition = ''; });
        targets = collectWaveTargets(cx, cy);
        lastScanCount = curCount;
      }

      const sigma = 52;
      for (let i = 0; i < targets.length; i++) {
        const it = targets[i];
        const delta = it.dist - R;
        if (Math.abs(delta) < 135) {
          const amp = Math.exp(-(delta * delta) / (2 * sigma * sigma)) * (1 - t * 0.35);
          const push = 13 * amp, sc = 1 + 0.06 * amp;
          it.el.style.transition = 'none';
          it.el.style.transform = `translate3d(${(it.ux * push).toFixed(1)}px, ${(it.uy * push).toFixed(1)}px, 0) scale(${sc.toFixed(4)})`;
        } else if (it.el.style.transform) {
          it.el.style.transition = 'transform 0.34s cubic-bezier(0.22, 1.35, 0.36, 1)';
          it.el.style.transform = '';
        }
      }

      if (t < 1) {
        waveRaf = requestAnimationFrame(step);
      } else {
        waveRaf = null;
        bgLayer.querySelectorAll('.mood-bg-pane').forEach(p => {
          p.classList.remove('base-active', 'wave-top');
          p.style.clipPath = '';
        });
        nextPane.classList.add('base-active');
        targets.forEach(it => {
          it.el.style.transition = 'transform 0.34s cubic-bezier(0.22, 1.35, 0.36, 1)';
          it.el.style.transform = '';
        });
      }
    }
    waveRaf = requestAnimationFrame(step);
  }

  window.selectHomeMood = async function (mood, silent = false) {
    const chosen = mood || 'Wszystko';
    if (!window.__baseQuickPicks && state.quickPicks?.length && (window.__activeHomeMood || 'Wszystko') === 'Wszystko') {
      window.__baseQuickPicks = [...state.quickPicks];
    }
    window.__activeHomeMood = chosen;

    if (!silent) {
      triggerMoodColorWave(chosen, lastTap.x, lastTap.y);
    } else {
      bgLayer.querySelectorAll('.mood-bg-pane').forEach(p => {
        p.classList.toggle('base-active', p.dataset.mood === chosen);
        p.classList.remove('wave-top');
        p.style.clipPath = '';
      });
    }

    document.querySelectorAll('.chips-row .chip').forEach(ch => {
      ch.classList.toggle('active', ch.textContent.trim() === chosen);
    });

    const moodPrompts = {
      'Wszystko': '',
      'Relaks': 'relaks spokojnie wolniej chill ambient',
      'Energia': 'energia mocniej szybciej dance club',
      'Focus': 'focus spokojniej bez wokalu instrumental',
      'Synthwave': 'synthwave retro electro night',
      'Workout': 'workout energia mocniej szybciej bas'
    };

    try {
      const curr = state.queue?.[state.currentIndex] || window.__baseQuickPicks?.[0];
      const disc = state.aiSettings?.discovery ?? 45;
      const res = await fetch('/api/recommend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mood: chosen,
          prompt: moodPrompts[chosen] || '',
          current_id: chosen === 'Wszystko' ? (curr?.id || '') : '',
          current_artist: chosen === 'Wszystko' ? (curr?.artist || '') : '',
          recent_ids: [],
          discovery: disc,
          energy: state.aiSettings?.energy ?? 65,
          bpm_match: state.aiSettings?.bpmMatch ?? 80,
          lang: window.__getLang?.() || 'pl',
          limit: 30
        })
      });
      if (res.ok) {
        const d = await res.json();
        const tracks = d.tracks || [];
        if (tracks.length) {
          // Szybki wybor jest zawsze ukladany przez lokalny silnik rekomendacji
          // (zaleznie od suwakow sesji: discovery/energy/bpm_match). Nie przywracamy
          // starych __baseQuickPicks, zeby zmiana suwakow realnie zmieniala szybki wybor.
          state.quickPicks = tracks.slice(0, 18);
          window.__setHomeMixTracks?.(tracks.slice(18, 30).length ? tracks.slice(18, 30) : tracks.slice(0, 12));
          if (state.view === 'home') render();
          if (!silent) showToast(chosen === 'Wszystko' ? `Widok główny (Nisza ${disc}%)` : `${chosen} · Nisza ${disc}%`);
          return;
        }
      }
    } catch {}
    if (state.view === 'home') render();
  };

  window.__onNiszaChanged = function () {
    window.selectHomeMood(window.__activeHomeMood || 'Wszystko', true);
  };
})();

// --- PŁYNNE ROZWIJANIE WYSZUKIWARKI NA CAŁY GÓRNY PASEK ---
(function () {
  if (window.__pulseSearchExpand) return;
  window.__pulseSearchExpand = true;
  const sb = document.querySelector('.search-box');
  const inp = document.getElementById('global-search');
  const bar = document.querySelector('.ios27-toolbar-uniform');
  if (!sb || !inp || !bar) return;

  inp.placeholder = 'Szukaj...';
  sb.addEventListener('click', () => inp.focus());
  inp.addEventListener('focus', () => {
    sb.classList.add('expanded');
    bar.classList.add('search-active');
    inp.placeholder = 'Szukaj utworów, wykonawców...';
  });
  inp.addEventListener('blur', () => {
    sb.classList.remove('expanded');
    bar.classList.remove('search-active');
    inp.placeholder = 'Szukaj...';
  });
})();
// --- PHASE12_LYRICS_SCROLL_FIX ---
(function () {
  if (window.__pulsePhase12LyricsV2) return;
  window.__pulsePhase12LyricsV2 = true;

  window.__lyrHoldUntil = 0;
  window.__lastLyrScrolledEl = null;

  const holdScroll = () => { window.__lyrHoldUntil = Date.now() + 5000; };

  ['touchstart', 'touchmove', 'wheel'].forEach(ev => {
    document.addEventListener(ev, (e) => {
      if (e.target.closest('#lyrics-scroll-box, #ql-body')) holdScroll();
    }, { passive: true, capture: true });
  });

  function findScrollableAncestor(el) {
    let cur = el.parentElement;
    while (cur && cur !== document.body) {
      const st = getComputedStyle(cur);
      if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && cur.scrollHeight > cur.clientHeight + 6) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return document.getElementById('ql-body') || document.getElementById('lyrics-scroll-box');
  }

  const origScrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function () {
    const insideLyrics = this.closest?.('#lyrics-scroll-box, #ql-body');
    if (insideLyrics) {
      if (Date.now() < window.__lyrHoldUntil) return;
      if (window.__lastLyrScrolledEl === this) return;
      window.__lastLyrScrolledEl = this;
      const scroller = findScrollableAncestor(this);
      if (scroller && scroller.scrollHeight > scroller.clientHeight + 6) {
        const sRect = scroller.getBoundingClientRect();
        const eRect = this.getBoundingClientRect();
        const targetTop = scroller.scrollTop + (eRect.top - sRect.top) - (sRect.height * 0.36) + (eRect.height * 0.5);
        scroller.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
      }
      return;
    }
    return origScrollIntoView.apply(this, arguments);
  };

  // Kliknięcie linijki tekstu przewija utwór do jej czasu (jeśli ma timestamp)
  document.addEventListener('click', (e) => {
    const line = e.target.closest('#lyrics-scroll-box [data-time], #lyrics-scroll-box [data-t], #lyrics-scroll-box .lyr-line');
    if (!line) return;
    const rawT = line.getAttribute('data-time') ?? line.getAttribute('data-t') ?? line.getAttribute('data-sec');
    const sec = rawT !== null ? Number(rawT) : NaN;
    if (Number.isFinite(sec) && sec >= 0) {
      window.__lyrHoldUntil = 0;
      window.__lastLyrScrolledEl = null;
      try { window.ytPlayer?.seekTo?.(sec, true); } catch {}
      const aud = document.querySelector('audio');
      if (aud) try { aud.currentTime = sec; } catch {}
      if (window.state) window.state.lastTime = sec;
    }
  });

  const origPQI12 = window.playQueueIndex;
  if (origPQI12) {
    window.playQueueIndex = function () {
      window.__lastLyrScrolledEl = null;
      window.__lyrHoldUntil = 0;
      return origPQI12.apply(this, arguments);
    };
  }
})();

// --- PHASE13_NATIVE_MEDIA ---
(function () {
  if (window.__pulsePhase13Media) return;
  window.__pulsePhase13Media = true;

  function getPlaybackInfo() {
    const curr = window.state?.queue?.[window.state?.currentIndex] || null;
    const title = curr?.title || document.getElementById('np-title')?.textContent?.trim() || 'NextMusic';
    const artist = curr?.artist || document.getElementById('np-artist')?.textContent?.trim() || '';
    const thumb = curr ? (window.getProxyThumb ? window.getProxyThumb(curr) : (curr.fallbackThumb || curr.thumb || '')) : '';
    const aud = document.querySelector('audio');
    let playing = Boolean(window.state?.isPlaying);
    let dur = 0, pos = 0;
    try {
      if (window.ytPlayer && typeof window.ytPlayer.getPlayerState === 'function') {
        const st = window.ytPlayer.getPlayerState();
        if (st === 1) playing = true;
        else if (st === 2) playing = false;
        dur = Number(window.ytPlayer.getDuration?.() || 0);
        pos = Number(window.ytPlayer.getCurrentTime?.() || 0);
      }
    } catch {}
    if (aud && !aud.paused) {
      playing = true;
      dur = Number(aud.duration || dur || 0);
      pos = Number(aud.currentTime || pos || 0);
    }
    return { title, artist, thumb, playing, durMs: Math.round((dur || 0) * 1000), posMs: Math.round((pos || 0) * 1000) };
  }

  let lastSig = '';
  function syncNativeMedia(force = false) {
    const info = getPlaybackInfo();
    if (!info.title || info.title === 'Wybierz utwór') return;
    const sig = `${info.title}|${info.artist}|${info.playing}|${Math.floor(info.posMs / 3000)}`;
    if (!force && sig === lastSig) return;
    lastSig = sig;
    try {
      window.PulseAndroidMedia?.updateMedia(info.title, info.artist, info.thumb || '', info.playing, info.durMs, info.posMs);
    } catch {}
    try {
      if ('mediaSession' in navigator) {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: info.title,
          artist: info.artist,
          artwork: info.thumb ? [{ src: info.thumb, sizes: '512x512', type: 'image/jpeg' }] : []
        });
        navigator.mediaSession.playbackState = info.playing ? 'playing' : 'paused';
      }
    } catch {}
  }

  window.__onNativeMediaCmd = function (cmd, seekMs) {
    const info = getPlaybackInfo();
    if (cmd === 'play' && !info.playing) {
      if (typeof window.togglePlay === 'function') window.togglePlay();
      else document.querySelector('.ctrl-play, .np-play-btn')?.click();
    } else if (cmd === 'pause' && info.playing) {
      if (typeof window.togglePlay === 'function') window.togglePlay();
      else document.querySelector('.ctrl-play, .np-play-btn')?.click();
    } else if (cmd === 'next') {
      if (typeof window.nextTrack === 'function') window.nextTrack();
      else document.querySelector('[onclick*="nextTrack"]')?.click();
    } else if (cmd === 'prev') {
      if (typeof window.prevTrack === 'function') window.prevTrack();
      else document.querySelector('[onclick*="prevTrack"]')?.click();
    } else if (cmd === 'seek') {
      const sec = Math.max(0, Number(seekMs || 0) / 1000);
      try { window.ytPlayer?.seekTo?.(sec, true); } catch {}
      const aud = document.querySelector('audio');
      if (aud) try { aud.currentTime = sec; } catch {}
    }
    setTimeout(() => syncNativeMedia(true), 180);
  };

  try {
    if ('mediaSession' in navigator) {
      navigator.mediaSession.setActionHandler('play', () => window.__onNativeMediaCmd('play', 0));
      navigator.mediaSession.setActionHandler('pause', () => window.__onNativeMediaCmd('pause', 0));
      navigator.mediaSession.setActionHandler('nexttrack', () => window.__onNativeMediaCmd('next', 0));
      navigator.mediaSession.setActionHandler('previoustrack', () => window.__onNativeMediaCmd('prev', 0));
    }
  } catch {}

  setInterval(() => syncNativeMedia(false), 1200);
})();
// --- PHASE14_CONTROLS_AND_LYRICS ---
(function () {
  if (window.__pulsePhase14V3) return;
  window.__pulsePhase14V3 = true;
  window.__pmLyricsEngineActive = true;

  const PLAY_SVG = '<svg class="pm-ico-play" viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M8 5.14v14l11-7-11-7z"/></svg>';
  const PAUSE_SVG = '<svg class="pm-ico-pause" viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>';
  const MORPH_HTML = '<span class="pm-pp-morph">' + PLAY_SVG + PAUSE_SVG + '</span>';

  let optimisticPlay = null;
  let optimisticUntil = 0;

  // Cache /api/lyrics w RAM (0ms ładowania i brak migotania)
  const lyricsCache = new Map();
  const origFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : (input?.url || '');
    if (url.includes('/api/lyrics') && (!init || !init.method || init.method === 'GET')) {
      if (lyricsCache.has(url)) {
        return Promise.resolve(new Response(lyricsCache.get(url), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        }));
      }
      return origFetch(input, init).then(async (res) => {
        if (res.ok) {
          try { lyricsCache.set(url, await res.clone().text()); } catch {}
        }
        return res;
      });
    }
    return origFetch(input, init);
  };

  function getRealTimeSec() {
    if (typeof window.__pmRealTimeSec === 'function') return window.__pmRealTimeSec();
    try {
      if (window.ytPlayer && typeof window.ytPlayer.getCurrentTime === 'function') {
        const st = window.ytPlayer.getPlayerState?.();
        const ytT = Number(window.ytPlayer.getCurrentTime() || 0);
        if (st === 1 || st === 2 || ytT > 0) return ytT;
      }
    } catch {}
    const aud = document.querySelector('audio');
    if (aud && aud.src && Number(aud.currentTime) > 0) return Number(aud.currentTime);
    return Number(window.state?.lastTime || 0);
  }

  function isRealPlaying() {
    if (Date.now() < optimisticUntil && optimisticPlay !== null) return optimisticPlay;
    try {
      if (window.ytPlayer && typeof window.ytPlayer.getPlayerState === 'function') {
        const st = window.ytPlayer.getPlayerState();
        if (st === 1 || st === 3) return true;
        if (st === 2 || st === 0) return false;
      }
    } catch {}
    const aud = document.querySelector('audio');
    if (aud && aud.src) return !aud.paused;
    return Boolean(window.state?.isPlaying);
  }

  // Uniwersalne wywołanie Skip / Prev (szuka prawdziwej funkcji lub przycisku w #np-modal)
  function triggerSkip(dir) {
    const isNext = dir > 0;
    const fnNames = isNext
      ? ['nextTrack', 'playNext', 'skipNext', 'nextSong']
      : ['prevTrack', 'playPrev', 'skipPrev', 'prevSong'];
    for (const fn of fnNames) {
      if (typeof window[fn] === 'function') {
        window[fn]();
        return;
      }
    }
    const sel = isNext
      ? '#np-next, #btn-next, [onclick*="next"], [onclick*="Next"], [aria-label*="Nast"], [title*="Nast"]'
      : '#np-prev, #btn-prev, [onclick*="prev"], [onclick*="Prev"], [aria-label*="Poprz"], [title*="Poprz"]';
    const realBtn = document.querySelector(sel);
    if (realBtn) {
      realBtn.click();
      return;
    }
    // Fallback po kolejce state.queue
    const q = window.state?.queue;
    if (Array.isArray(q) && q.length && typeof window.playQueueIndex === 'function') {
      const cur = Number(window.state.currentIndex ?? 0);
      const target = isNext ? (cur + 1) % q.length : (cur - 1 + q.length) % q.length;
      window.playQueueIndex(target);
    }
  }
  window.__pmTriggerSkip = triggerSkip;

  // Nadpisz __onNativeMediaCmd z Phase 13, żeby powiadomienie też używało pewnego triggerSkip
  const prevCmdHandler = window.__onNativeMediaCmd;
  window.__onNativeMediaCmd = function (cmd, seekMs) {
    if (cmd === 'next') { triggerSkip(1); return; }
    if (cmd === 'prev') { triggerSkip(-1); return; }
    if (prevCmdHandler) prevCmdHandler(cmd, seekMs);
  };

  function ensureMorphButtons() {
    const playing = isRealPlaying();
    document.querySelectorAll('#np-play, .np-play-btn, .ctrl-play, .ql-mini-play').forEach((btn) => {
      if (!btn.querySelector('.pm-pp-morph')) btn.innerHTML = MORPH_HTML;
      if (btn.classList.contains('is-playing') !== playing) btn.classList.toggle('is-playing', playing);
    });
  }

  document.addEventListener('click', (e) => {
    const pp = e.target.closest('#np-play, .np-play-btn, .ctrl-play, .ql-mini-play');
    if (pp) {
      optimisticPlay = !isRealPlaying();
      optimisticUntil = Date.now() + 750;
      ensureMorphButtons();
      return;
    }
    const nxt = e.target.closest('#np-next, [onclick*="next"], [onclick*="Next"], .ql-mini-next');
    if (nxt) {
      nxt.classList.remove('pm-anim-next'); void nxt.offsetWidth; nxt.classList.add('pm-anim-next');
      setTimeout(() => nxt.classList.remove('pm-anim-next'), 380);
      return;
    }
    const prv = e.target.closest('#np-prev, [onclick*="prev"], [onclick*="Prev"], .ql-mini-prev');
    if (prv) {
      prv.classList.remove('pm-anim-prev'); void prv.offsetWidth; prv.classList.add('pm-anim-prev');
      setTimeout(() => prv.classList.remove('pm-anim-prev'), 380);
    }
  }, true);

  function ensureQlMiniHeader() {
    const sh = document.getElementById('ql-sheet');
    const hdr = sh?.querySelector('.ql-header');
    if (!sh || !hdr) return null;
    let mini = sh.querySelector('.ql-now-mini');
    if (!mini) {
      mini = document.createElement('div');
      mini.className = 'ql-now-mini';
      mini.innerHTML = `
        <img class="ql-mini-img" src="/icon-192.png" alt="" />
        <div class="ql-now-mini-meta">
          <div class="ql-now-mini-title">NextMusic</div>
          <div class="ql-now-mini-artist"></div>
        </div>
        <div class="ql-now-mini-ctrls">
          <button type="button" class="ql-mini-btn ql-mini-prev" aria-label="Poprzedni">
            <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>
          </button>
          <button type="button" class="ql-mini-btn ql-mini-play" aria-label="Odtwórz/Pauza">${MORPH_HTML}</button>
          <button type="button" class="ql-mini-btn ql-mini-next" aria-label="Następny">
            <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg>
          </button>
        </div>`;
      hdr.after(mini);
      mini.querySelector('.ql-mini-prev').onclick = () => triggerSkip(-1);
      mini.querySelector('.ql-mini-play').onclick = () => {
        if (typeof window.togglePlay === 'function') window.togglePlay();
        else document.querySelector('#np-play, .np-play-btn, .ctrl-play')?.click();
      };
      mini.querySelector('.ql-mini-next').onclick = () => triggerSkip(1);
    }
    return mini;
  }

  function resolveThumb(curr) {
    if (!curr) return '/icon-192.png';
    if (window.getProxyThumb) {
      const p = window.getProxyThumb(curr);
      if (p) return p;
    }
    return curr.fallbackThumb || curr.thumb || curr.thumbnail || curr.cover || (curr.id ? `/api/thumb?id=${encodeURIComponent(curr.id)}` : '/icon-192.png');
  }

  // Pełna synchronizacja okładki, tytułu i wykonawcy we WSZYSTKICH miejscach (Now Playing, Mini-Player, #ql-sheet)
  function syncAllTrackMeta() {
    const curr = window.state?.queue?.[window.state?.currentIndex];
    if (!curr) return;
    const title = curr.title || curr.name || '';
    const artist = curr.artist || curr.author || curr.channel || '';
    const thumb = resolveThumb(curr);

    // 1. Now Playing (#np-modal)
    const npT = document.getElementById('np-title');
    const npA = document.getElementById('np-artist');
    const npImg = document.querySelector('#np-cover img, #np-art, .np-cover img');
    if (npT && title && npT.textContent !== title) npT.textContent = title;
    if (npA && artist && npA.textContent !== artist) npA.textContent = artist;
    if (npImg && thumb && npImg.getAttribute('src') !== thumb) npImg.src = thumb;

    // 2. Mini-player na dole
    const mpT = document.querySelector('.mobile-mini-player .player-title, .mobile-mini-player .track-name');
    const mpA = document.querySelector('.mobile-mini-player .player-artist, .mobile-mini-player .track-artist');
    const mpImg = document.querySelector('.mobile-mini-player img');
    if (mpT && title && mpT.textContent !== title) mpT.textContent = title;
    if (mpA && artist && mpA.textContent !== artist) mpA.textContent = artist;
    if (mpImg && thumb && mpImg.getAttribute('src') !== thumb) mpImg.src = thumb;

    // 3. Panel Kolejka / Tekst (#ql-sheet)
    const qt = document.getElementById('ql-title');
    const qa = document.getElementById('ql-artist');
    const qimg = document.getElementById('ql-thumb');
    if (qt && title && qt.textContent !== title) qt.textContent = title;
    if (qa && artist && qa.textContent !== artist) qa.textContent = artist;
    if (qimg && thumb && qimg.getAttribute('src') !== thumb) qimg.src = thumb;

    const mini = ensureQlMiniHeader();
    if (mini) {
      const mt = mini.querySelector('.ql-mini-title');
      const ma = mini.querySelector('.ql-mini-artist');
      const mi = mini.querySelector('.ql-mini-img');
      if (mt && title && mt.textContent !== title) mt.textContent = title;
      if (ma && ma.textContent !== artist) ma.textContent = artist;
      if (mi && thumb && mi.getAttribute('src') !== thumb) mi.src = thumb;
    }
  }

  function prefetchLyrics() {
    const q = window.state?.queue || [];
    const idx = Number(window.state?.currentIndex ?? -1);
    [q[idx], q[idx + 1]].forEach(tr => {
      if (!tr || !tr.title) return;
      const u = `/api/lyrics?title=${encodeURIComponent(tr.title)}&artist=${encodeURIComponent(tr.artist || '')}&duration=${Math.round(tr.duration || 0)}`;
      if (!lyricsCache.has(u)) fetch(u).catch(() => {});
    });
  }

  function currentKey() {
    const curr = window.state?.queue?.[window.state?.currentIndex];
    return curr ? `${curr.id || curr.title}|${window.state?.currentIndex}` : '';
  }
  let lastTrackKey = currentKey();
  let lastWhiteLine = null;
  let lastRenderedLyricsKey = '';

  function refreshQlOnTrackChange() {
    syncAllTrackMeta();
    prefetchLyrics();
    lastWhiteLine = null;
    window.__lastLyrScrolledEl = null;
    window.__lyrHoldUntil = 0;
    const sh = document.getElementById('ql-sheet');
    const key = currentKey();
    if (sh && sh.classList.contains('open') && key !== lastRenderedLyricsKey) {
      lastRenderedLyricsKey = key;
      const mode = document.querySelector('.ql-tab-btn.active')?.getAttribute('data-m') || 'queue';
      if (typeof window.openQlSheet === 'function') window.openQlSheet(mode);
    }
  }

  const origPQI14 = window.playQueueIndex;
  if (origPQI14 && !origPQI14.__p14v3) {
    const wPQI = function () {
      const r = origPQI14.apply(this, arguments);
      lastTrackKey = currentKey();
      setTimeout(refreshQlOnTrackChange, 50);
      setTimeout(syncAllTrackMeta, 350);
      return r;
    };
    wPQI.__p14v3 = true;
    window.playQueueIndex = wPQI;
  }

  function syncWhiteLyricsHighlight() {
    const sh = document.getElementById('ql-sheet');
    if (!sh || !sh.classList.contains('open')) return;
    const box = document.getElementById('lyrics-scroll-box');
    if (!box) return;
    const lines = Array.from(box.querySelectorAll('[data-time], [data-t], [data-sec], .lyr-line, .lyric-line'));
    const timed = lines.map(el => {
      const raw = el.getAttribute('data-time') ?? el.getAttribute('data-t') ?? el.getAttribute('data-sec');
      const sec = raw !== null ? Number(raw) : NaN;
      return { el, sec };
    }).filter(x => Number.isFinite(x.sec));
    if (!timed.length) return;

    const nowSec = getRealTimeSec();
    let activeIdx = -1;
    for (let i = 0; i < timed.length; i++) {
      if (timed[i].sec <= nowSec + 0.25) activeIdx = i;
      else break;
    }
    if (activeIdx < 0) return;

    const targetEl = timed[activeIdx].el;
    if (targetEl === lastWhiteLine && targetEl.classList.contains('lyr-active-white')) return;
    lastWhiteLine = targetEl;
    timed.forEach(x => {
      if (x.el !== targetEl) x.el.classList.remove('lyr-active-white', 'active');
    });
    targetEl.classList.add('lyr-active-white', 'active');
    if (Date.now() >= (window.__lyrHoldUntil || 0)) {
      try { targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch {}
    }
  }

  const origOQS14 = window.openQlSheet;
  if (origOQS14 && !origOQS14.__p14v3) {
    const wOQS = function () {
      const r = origOQS14.apply(this, arguments);
      lastRenderedLyricsKey = currentKey();
      setTimeout(syncAllTrackMeta, 20);
      return r;
    };
    wOQS.__p14v3 = true;
    window.openQlSheet = wOQS;
  }

  setInterval(() => {
    ensureMorphButtons();
    syncAllTrackMeta();
    const key = currentKey();
    if (key && key !== lastTrackKey) {
      lastTrackKey = key;
      refreshQlOnTrackChange();
    }
    syncWhiteLyricsHighlight();
  }, 220);
})();





// --- PHASE13_UNIFIED_LYRICS_CONTROLLER ---
(function () {
  if (window.__pulsePhase16) return;
  window.__pulsePhase16 = true;

  const st = document.createElement('style');
  st.textContent = `
    #ql-sheet {
      position: fixed;
      inset: 0;
      z-index: 150 !important;
      padding: 0 !important;
      overflow: hidden !important;
      display: none;
      background: transparent !important;
      pointer-events: none;
      backface-visibility: hidden;
      -webkit-backface-visibility: hidden;
    }
    #ql-sheet.open { display: block !important; }
    #ql-sheet.mode-queue {
      background: linear-gradient(180deg, rgba(22,16,26,0.98) 0%, rgba(9,9,13,0.99) 100%) !important;
      pointer-events: auto;
      display: none;
      flex-direction: column;
      height: 100dvh !important;
      padding: calc(12px + env(safe-area-inset-top)) 14px calc(16px + env(safe-area-inset-bottom)) !important;
    }
    #ql-sheet.mode-queue.open { display: flex !important; }

    .ql-lyr-backdrop {
      position: absolute;
      inset: 0;
      background: linear-gradient(180deg, rgba(14,12,20,0.94) 0%, rgba(7,7,11,0.98) 70%, #060609 100%);
      transition: opacity 0.28s ease, background 0.6s ease;
      pointer-events: auto;
      z-index: 1;
    }
    #ql-sheet.mode-queue .ql-lyr-backdrop { display: none !important; }
    #ql-sheet.lyr-half .ql-lyr-backdrop {
      opacity: 0;
      pointer-events: none;
    }

    .ql-mini-head-lyr {
      position: relative;
      z-index: 2;
      margin: calc(10px + env(safe-area-inset-top)) 14px 0;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 10px;
      border-radius: 18px;
      background: rgba(24, 18, 28, 0.94);
      border: 1px solid rgba(255,255,255,0.16);
      pointer-events: auto;
      flex-shrink: 0;
      transition: opacity 0.24s ease, transform 0.28s ease;
    }
    #ql-sheet.lyr-half .ql-mini-head-lyr {
      opacity: 0;
      transform: translateY(-14px);
      pointer-events: none;
    }
    #ql-sheet.mode-queue .ql-mini-head-lyr {
      margin: 0 0 8px;
    }
    #ql-sheet:not(.mode-queue) .ql-tabs { display: none !important; }

    .ql-sheet-drawer {
      position: absolute;
      left: 0;
      right: 0;
      top: calc(74px + env(safe-area-inset-top));
      bottom: 0;
      z-index: 3;
      display: flex;
      flex-direction: column;
      border-radius: 28px 28px 0 0;
      background: linear-gradient(180deg, rgba(28,20,32,0.97) 0%, rgba(9,9,13,0.99) 100%);
      border-top: 1px solid rgba(255,255,255,0.22);
      box-shadow: 0 -18px 46px rgba(0,0,0,0.72), inset 0 1px 0 rgba(255,255,255,0.26);
      padding: 8px 16px 0;
      overflow: hidden;
      pointer-events: auto;
      transform: translate3d(0, 100%, 0);
      transition: transform 0.34s cubic-bezier(0.22, 1.18, 0.36, 1);
      will-change: transform;
      backface-visibility: hidden;
    }
    #ql-sheet.open:not(.mode-queue) .ql-sheet-drawer {
      transform: translate3d(0, 0px, 0);
    }
    #ql-sheet.open.lyr-half .ql-sheet-drawer {
      transform: translate3d(0, 40dvh, 0);
    }
    #ql-sheet.mode-queue .ql-sheet-drawer {
      position: static !important;
      flex: 1 1 0% !important;
      min-height: 0 !important;
      transform: none !important;
      background: transparent !important;
      border-top: none !important;
      box-shadow: none !important;
      padding: 0 !important;
      display: flex !important;
      flex-direction: column !important;
      overflow: hidden !important;
    }
    #ql-sheet.mode-queue .ql-drawer-grip-bar { display: none; }
    .ql-queue-grip { display: none; width: 40px; height: 4.5px; border-radius: 999px; background: rgba(255,255,255,0.34); margin: 0 auto 10px; flex-shrink: 0; touch-action: none; }
    #ql-sheet.mode-queue .ql-queue-grip { display: block; }
    #ql-sheet.mode-queue .ql-mini-head-lyr, #ql-sheet.mode-queue .ql-tabs { touch-action: none; flex-shrink: 0; }

    #ql-sheet .ql-body, #ql-body {
      flex: 1 1 0% !important;
      min-height: 0 !important;
      overflow-y: auto !important;
      -webkit-overflow-scrolling: touch !important;
      touch-action: pan-y !important;
      padding-bottom: calc(44px + env(safe-area-inset-bottom)) !important;
    }

    .ql-drawer-grip-bar {
      display: flex;
      flex-direction: column;
      align-items: center;
      padding: 2px 0 10px;
      border-bottom: 1px solid rgba(255,255,255,0.08);
      flex-shrink: 0;
      touch-action: none;
      cursor: grab;
    }
    .ql-grip-pill {
      width: 38px;
      height: 4px;
      border-radius: 999px;
      background: rgba(255,255,255,0.34);
      margin-bottom: 10px;
    }
    .ql-drawer-title-row {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .ql-lyr-tools {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
      justify-content: flex-end;
    }
    .ql-lyr-tool-btn {
      height: 30px;
      padding: 0 9px;
      border-radius: 999px;
      border: 1px solid rgba(255,255,255,0.16);
      background: rgba(255,255,255,0.08);
      color: rgba(255,255,255,0.85);
      font-size: 11px;
      font-weight: 700;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      cursor: pointer;
    }
    .ql-lyr-tool-btn.active {
      background: rgba(255,46,76,0.28);
      border-color: rgba(255,105,130,0.55);
      color: #fff;
    }
    .lyrics-float-bar { display: none !important; }
    .lyrics-scroll {
      display: flex !important;
      flex-direction: column !important;
      gap: 10px !important;
      padding: 22px 2px 38vh !important;
    }
    .lyric-line {
      font-size: 22px !important;
      font-weight: 700 !important;
      line-height: 1.42 !important;
      letter-spacing: -0.015em !important;
      color: rgba(255,255,255,0.34) !important;
      filter: none !important;
      transition: color 0.16s ease, background 0.16s ease !important;
      padding: 10px 14px !important;
      border-radius: 16px !important;
      cursor: pointer;
    }
    .lyric-line.past { color: rgba(255,255,255,0.20) !important; }
    .lyric-line.active {
      color: #ffffff !important;
      font-weight: 800 !important;
      background: rgba(255,255,255,0.14) !important;
      box-shadow: inset 0 1px 0 rgba(255,255,255,0.28), 0 8px 24px rgba(0,0,0,0.28) !important;
    }
    .lyric-tr {
      font-size: 14px !important;
      font-weight: 500 !important;
      color: rgba(252,165,165,0.92) !important;
      margin-top: 5px !important;
      line-height: 1.38 !important;
    }
  `;
  document.head.appendChild(st);

  const TRANS_LANGS = ['en', 'pl', 'de', 'es', 'fr', 'uk', 'it', 'pt', 'ja'];
  function getTargetTransLang() {
    const saved = localStorage.getItem('pm_trans_lang');
    if (saved) return saved;
    const appL = window.__getLang?.();
    if (appL) return appL === 'pl' ? 'pl' : 'en';
    const nav = (navigator.language || 'en').slice(0, 2).toLowerCase();
    return TRANS_LANGS.includes(nav) ? nav : 'en';
  }
  function getLyricsNudgeMs() {
    const v = Number(localStorage.getItem('pm_lyrics_nudge_ms') || 0);
    return Number.isFinite(v) ? v : 0;
  }
  window.__getLyricsNudgeMs = getLyricsNudgeMs;

  let uMode = 'queue';
  let uHalf = false;
  let uLyrics = null;
  let uTransLines = null;
  let uShowTrans = localStorage.getItem('pm_auto_tr') === '1';
  let uTransLang = getTargetTransLang();
  let uAutoScroll = true;
  let uTrackId = '';
  let uFetchSeq = 0;
  let uLastActive = -99;

  function applyPaletteToDrawer() {
    const pal = window.__pmCoverPalette;
    const dr = document.getElementById('ql-sheet-drawer');
    const bd = document.getElementById('ql-lyr-backdrop');
    if (pal && dr && uMode === 'lyrics') {
      dr.style.background = `linear-gradient(180deg, rgba(${Math.round(pal.r1 * 0.72)},${Math.round(pal.g1 * 0.72)},${Math.round(pal.b1 * 0.72)},0.96) 0%, rgba(10,9,14,0.98) 100%)`;
    } else if (dr) {
      dr.style.background = '';
    }
    if (pal && bd) {
      bd.style.background = `radial-gradient(circle at 20% 10%, rgba(${pal.r1},${pal.g1},${pal.b1},0.48), transparent 55%), rgba(7,7,11,0.95)`;
    }
  }
  window.addEventListener('pm-cover-palette', applyPaletteToDrawer);

  function ensureCleanQlDom() {
    let sh = document.getElementById('ql-sheet');
    if (sh) sh.remove();
    sh = document.createElement('div');
    sh.id = 'ql-sheet';
    sh.className = 'ql-sheet';
    const isEn = window.__getLang?.() === 'en';
    const nudgeSec = (getLyricsNudgeMs() / 1000).toFixed(1);
    sh.innerHTML = `
      <div class="ql-lyr-backdrop" id="ql-lyr-backdrop"></div>
      <div class="ql-queue-grip" id="ql-queue-grip"></div>
      <div class="ql-mini-head ql-mini-head-lyr" id="ql-mini-head">
        <div class="ql-mini-left">
          <img id="ql-cover" src="/icon-192.png" alt=""/>
          <div style="min-width:0;flex:1">
            <div id="ql-title" style="font-size:14px;font-weight:700;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">NextMusic</div>
            <div id="ql-artist" class="clickable-artist" style="font-size:12px;color:var(--ios27-text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></div>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:4px">
          <button class="ctrl-btn" id="ql-prev" style="color:#fff"><svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg></button>
          <button class="ctrl-btn" id="ql-play" style="color:#fff"><svg id="ql-play-ico" viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg></button>
          <button class="ctrl-btn" id="ql-next" style="color:#fff"><svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg></button>
          <button class="icon-circle-btn ios27-pill" id="ql-close" style="width:32px;height:32px;margin-left:4px" aria-label="Close">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
          </button>
        </div>
      </div>

      <div class="ql-tabs" style="position:relative;z-index:2">
        <div class="ql-tab-pills">
          <button class="ql-tab-btn" data-m="queue">${isEn ? 'Queue' : 'Kolejka'}</button>
          <button class="ql-tab-btn" data-m="lyrics">${isEn ? 'Lyrics' : 'Tekst'}</button>
        </div>
        <button class="mini-btn ios27-pill" id="ql-save-btn">+ ${isEn ? 'Save' : 'Zapisz'}</button>
      </div>

      <div class="ql-sheet-drawer" id="ql-sheet-drawer">
        <div class="ql-drawer-grip-bar" id="ql-drawer-grip">
          <div class="ql-grip-pill"></div>
          <div class="ql-drawer-title-row">
            <span style="font-size:18px;font-weight:800;color:#fff;shrink:0">${isEn ? 'Lyrics' : 'Tekst'}</span>
            <div class="ql-lyr-tools">
              <button type="button" class="ql-lyr-tool-btn" id="ql-u-nudge-m" title="-0.2s">-0.2s</button>
              <span id="ql-u-nudge-val" style="font-size:10.5px;font-weight:700;color:rgba(255,255,255,0.65);min-width:30px;text-align:center">${Number(nudgeSec) > 0 ? '+' + nudgeSec : nudgeSec}s</span>
              <button type="button" class="ql-lyr-tool-btn" id="ql-u-nudge-p" title="+0.2s">+0.2s</button>
              <button type="button" class="ql-lyr-tool-btn ${uAutoScroll ? 'active' : ''}" id="ql-u-auto">${isEn ? 'Auto' : 'Auto'}</button>
              <button type="button" class="ql-lyr-tool-btn ${uShowTrans ? 'active' : ''}" id="ql-u-tr">${isEn ? 'Tr:' : 'Tł:'} ${uTransLang.toUpperCase()}</button>
              <button type="button" class="ql-lyr-tool-btn" id="ql-u-lang" title="Language">${uTransLang.toUpperCase()}</button>
              <button type="button" class="ql-lyr-tool-btn" id="ql-u-copy">${isEn ? 'Copy' : 'Kopiuj'}</button>
              <button type="button" class="icon-circle-btn ios27-pill" id="ql-lyr-x-btn" style="width:30px;height:30px" aria-label="Close">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
              </button>
            </div>
          </div>
        </div>
        <div class="ql-body" id="ql-body"></div>
      </div>`;
    document.body.appendChild(sh);

    const drawer = document.getElementById('ql-sheet-drawer');
    const backdrop = document.getElementById('ql-lyr-backdrop');
    const miniHead = document.getElementById('ql-mini-head');

    const closeSheet = () => {
      if (uMode === 'lyrics') {
        drawer.style.transition = 'transform 0.26s cubic-bezier(0.22,1,0.36,1)';
        drawer.style.transform = 'translate3d(0, 100%, 0)';
        backdrop.style.opacity = '0';
        setTimeout(() => {
          uHalf = false;
          sh.classList.remove('open', 'lyr-half');
          drawer.style.transform = '';
          drawer.style.transition = '';
          backdrop.style.opacity = '';
          miniHead.style.opacity = '';
        }, 220);
      } else {
        sh.style.transition = 'transform 0.26s cubic-bezier(0.22,1,0.36,1)';
        sh.style.transform = 'translate3d(0, 100%, 0)';
        setTimeout(() => {
          uHalf = false;
          sh.classList.remove('open', 'lyr-half');
          sh.style.transform = '';
          sh.style.transition = '';
        }, 220);
      }
    };
    window.closeQlSheet = closeSheet;

    const updateNudge = (deltaMs) => {
      const next = Math.max(-5000, Math.min(5000, getLyricsNudgeMs() + deltaMs));
      localStorage.setItem('pm_lyrics_nudge_ms', String(next));
      const vEl = document.getElementById('ql-u-nudge-val');
      const secStr = (next / 1000).toFixed(1);
      if (vEl) vEl.textContent = `${next > 0 ? '+' : ''}${secStr}s`;
      uLastActive = -99;
    };
    document.getElementById('ql-u-nudge-m').onclick = (e) => { e.stopPropagation(); updateNudge(-200); };
    document.getElementById('ql-u-nudge-p').onclick = (e) => { e.stopPropagation(); updateNudge(200); };

    const runTranslate = async () => {
      if (!uLyrics?.plain?.length) return;
      window.showToast?.((isEn ? 'Translating to ' : 'Tłumaczę na ') + uTransLang.toUpperCase() + '...');
      try {
        const r = await fetch('/api/translate', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lines: uLyrics.plain, target: uTransLang })
        });
        if (r.ok) { const d = await r.json(); uTransLines = d.translated || null; }
      } catch {}
    };

    document.getElementById('ql-u-auto').onclick = (e) => {
      e.stopPropagation();
      uAutoScroll = !uAutoScroll;
      e.currentTarget.classList.toggle('active', uAutoScroll);
      if (uAutoScroll) {
        window.__lyrHoldUntil = 0;
        const act = sh.querySelector('.lyric-line.active');
        if (act) act.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    };
    document.getElementById('ql-u-tr').onclick = async (e) => {
      e.stopPropagation();
      uShowTrans = !uShowTrans;
      localStorage.setItem('pm_auto_tr', uShowTrans ? '1' : '0');
      e.currentTarget.classList.toggle('active', uShowTrans);
      if (uShowTrans && !uTransLines) await runTranslate();
      renderCleanQl();
    };
    document.getElementById('ql-u-lang').onclick = async (e) => {
      e.stopPropagation();
      const idx = TRANS_LANGS.indexOf(uTransLang);
      uTransLang = TRANS_LANGS[(idx + 1) % TRANS_LANGS.length];
      localStorage.setItem('pm_trans_lang', uTransLang);
      e.currentTarget.textContent = uTransLang.toUpperCase();
      const trBtn = document.getElementById('ql-u-tr');
      if (trBtn) trBtn.textContent = `${isEn ? 'Tr:' : 'Tł:'} ${uTransLang.toUpperCase()}`;
      uTransLines = null;
      if (uShowTrans) {
        await runTranslate();
        renderCleanQl();
      } else {
        window.showToast?.((isEn ? 'Translation language: ' : 'Język tłumaczenia: ') + uTransLang.toUpperCase());
      }
    };
    document.getElementById('ql-u-copy').onclick = async (e) => {
      e.stopPropagation();
      const txt = (uLyrics?.plain || []).join('\n');
      if (txt) try { await navigator.clipboard.writeText(txt); window.showToast?.(isEn ? 'Lyrics copied' : 'Skopiowano tekst'); } catch {}
    };

    let qSy = 0, qSx = 0, qCy = 0, qStart = 0, qTrk = false, qDrag = false, qOnTopArea = false;
    sh.addEventListener('touchstart', (e) => {
      if (uMode !== 'queue' || !sh.classList.contains('open') || e.touches.length !== 1) return;
      if (e.target.closest('button, input, .q-reorder-btns')) return;
      const body = document.getElementById('ql-body');
      qOnTopArea = Boolean(e.target.closest('#ql-queue-grip, #ql-mini-head, .ql-tabs'));
      if (!qOnTopArea && body && body.scrollTop > 2) return;
      qSy = qCy = e.touches[0].clientY;
      qSx = e.touches[0].clientX;
      qStart = Date.now();
      qTrk = true;
      qDrag = false;
    }, { passive: true });
    sh.addEventListener('touchmove', (e) => {
      if (!qTrk || uMode !== 'queue' || e.touches.length !== 1) return;
      const dy = e.touches[0].clientY - qSy;
      const dx = e.touches[0].clientX - qSx;
      if (!qDrag) {
        if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 8) { qTrk = false; return; }
        if (dy < -4) { qTrk = false; return; }
        if (dy < 10) return;
        const body = document.getElementById('ql-body');
        if (!qOnTopArea && body && body.scrollTop > 2) { qTrk = false; return; }
        qDrag = true;
        sh.style.transition = 'none';
      }
      if (e.cancelable) e.preventDefault();
      qCy = e.touches[0].clientY;
      sh.style.transform = `translate3d(0, ${Math.max(0, dy)}px, 0)`;
    }, { passive: false });
    const qEnd = () => {
      if (!qTrk) return;
      qTrk = false;
      if (!qDrag) return;
      qDrag = false;
      const dy = qCy - qSy;
      const dt = Math.max(1, Date.now() - qStart);
      if (dy > 80 || (dy > 26 && dy / dt > 0.36)) {
        closeSheet();
      } else {
        sh.style.transition = 'transform 0.28s cubic-bezier(0.22,1.18,0.36,1)';
        sh.style.transform = 'translate3d(0, 0, 0)';
        setTimeout(() => { if (!qDrag) sh.style.transition = ''; }, 290);
      }
    };
    sh.addEventListener('touchend', qEnd, { passive: true });
    sh.addEventListener('touchcancel', qEnd, { passive: true });

    const setHalfState = (half) => {
      uHalf = Boolean(half);
      drawer.style.transform = '';
      drawer.style.transition = '';
      backdrop.style.opacity = '';
      miniHead.style.opacity = '';
      sh.classList.toggle('lyr-half', uMode === 'lyrics' && uHalf);
      setTimeout(() => {
        const act = sh.querySelector('.lyric-line.active');
        if (act) act.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 280);
    };

    document.getElementById('ql-close').onclick = closeSheet;
    document.getElementById('ql-lyr-x-btn').onclick = closeSheet;
    document.getElementById('ql-prev').onclick = () => prevTrack();
    document.getElementById('ql-play').onclick = () => togglePlay();
    document.getElementById('ql-next').onclick = () => nextTrack();
    document.getElementById('ql-artist').onclick = () => {
      const tr = state.queue[state.currentIndex];
      if (tr?.artist && window.openArtistPanel) window.openArtistPanel(tr.artist);
    };
    document.getElementById('ql-save-btn').onclick = async () => {
      if (!state.queue.length) return;
      await fetch('/api/queue/save', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ tracks: state.queue }) }).catch(() => {});
      showToast(isEn ? 'Queue saved' : 'Zapisano kolejkę');
    };
    sh.querySelectorAll('.ql-tab-btn').forEach(b => {
      b.onclick = () => {
        uMode = b.dataset.m;
        if (uMode !== 'lyrics') uHalf = false;
        if (uMode === 'lyrics') loadCleanLyrics(false);
        renderCleanQl();
      };
    });

    const grip = document.getElementById('ql-drawer-grip');
    let sy = 0, cy = 0, startTime = 0, trk = false, moved = false, dragOnGrip = false, startYOffset = 0;

    grip.addEventListener('click', (e) => {
      if (moved || e.target.closest('button')) return;
      setHalfState(!uHalf);
    });

    const getHalfPx = () => Math.round(window.innerHeight * 0.40);

    drawer.addEventListener('touchstart', (e) => {
      if (uMode !== 'lyrics' || !sh.classList.contains('open') || e.touches.length !== 1) return;
      if (e.target.closest('button, input')) return;
      const body = document.getElementById('ql-body');
      dragOnGrip = Boolean(e.target.closest('#ql-drawer-grip'));
      if (!dragOnGrip && body && body.scrollTop > 4) return;
      trk = true; moved = false;
      sy = cy = e.touches[0].clientY;
      startTime = Date.now();
      startYOffset = uHalf ? getHalfPx() : 0;
    }, { passive: true });

    drawer.addEventListener('touchmove', (e) => {
      if (!trk || uMode !== 'lyrics' || e.touches.length !== 1) return;
      const dy = e.touches[0].clientY - sy;
      if (!moved) {
        if (Math.abs(dy) < 6) return;
        const body = document.getElementById('ql-body');
        if (!dragOnGrip && !uHalf && dy < 0) { trk = false; return; }
        if (!dragOnGrip && body && body.scrollTop > 4) { trk = false; return; }
        moved = true;
        drawer.style.transition = 'none';
        backdrop.style.transition = 'none';
        miniHead.style.transition = 'none';
      }
      cy = e.touches[0].clientY;
      if (e.cancelable) e.preventDefault();

      const halfPx = getHalfPx();
      const nextY = Math.max(0, startYOffset + dy);
      drawer.style.transform = `translate3d(0, ${nextY}px, 0)`;
      const fadeP = Math.max(0, Math.min(1, 1 - nextY / halfPx));
      backdrop.style.opacity = String(fadeP);
      miniHead.style.opacity = String(fadeP);
    }, { passive: false });

    const endSw = () => {
      if (!trk) return;
      trk = false;
      if (!moved || uMode !== 'lyrics') return;
      const dy = cy - sy;
      const dt = Math.max(1, Date.now() - startTime);
      const vel = dy / dt;

      const halfPx = getHalfPx();
      const finalY = Math.max(0, startYOffset + dy);
      drawer.style.transition = 'transform 0.32s cubic-bezier(0.22,1.18,0.36,1)';
      backdrop.style.transition = 'opacity 0.26s ease';
      miniHead.style.transition = 'opacity 0.24s ease';

      if (finalY > halfPx + 65 || (dy > 45 && vel > 0.55)) {
        closeSheet();
      } else if (finalY > halfPx * 0.35 && !(uHalf && dy < -35)) {
        setHalfState(true);
      } else {
        setHalfState(false);
      }
    };
    drawer.addEventListener('touchend', endSw, { passive: true });
    drawer.addEventListener('touchcancel', endSw, { passive: true });
  }

  async function loadCleanLyrics(force = false) {
    const tr = state.queue?.[state.currentIndex];
    if (!tr) return;
    if (!force && uTrackId === tr.id && uLyrics) return;
    uTrackId = tr.id;
    uLyrics = null;
    uTransLines = null;
    uLastActive = -99;
    window.__pmCurrentLyrics = { id: tr.id, lines: [], synced: false };
    window.dispatchEvent(new CustomEvent('pm-lyrics-ready'));
    const mySeq = ++uFetchSeq;
    if (uMode === 'lyrics') renderCleanQl();
    try {
      const r = await fetch(`/api/lyrics?artist=${encodeURIComponent(tr.artist || '')}&title=${encodeURIComponent(tr.title || '')}&video_id=${encodeURIComponent(tr.id || '')}`);
      if (r.ok && mySeq === uFetchSeq) {
        uLyrics = await r.json();
        const lines = uLyrics?.synced?.length ? uLyrics.synced : (uLyrics?.plain || []).map(t => ({ time: -1, text: t }));
        window.__pmCurrentLyrics = { id: tr.id, lines, synced: Boolean(uLyrics?.synced?.length) };
        window.dispatchEvent(new CustomEvent('pm-lyrics-ready'));
        if (uShowTrans && uLyrics?.plain?.length) {
          try {
            const trRes = await fetch('/api/translate', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ lines: uLyrics.plain, target: uTransLang })
            });
            if (trRes.ok && mySeq === uFetchSeq) { const d = await trRes.json(); uTransLines = d.translated || null; }
          } catch {}
        }
      }
    } catch {}
    if (mySeq === uFetchSeq && uMode === 'lyrics') renderCleanQl();
  }
  window.__loadCleanLyricsForNp = () => loadCleanLyrics(false);

  function renderCleanQl() {
    const sh = document.getElementById('ql-sheet');
    if (!sh || !sh.classList.contains('open')) return;
    const tr = state.queue?.[state.currentIndex];
    if (tr) {
      const pu = window.getProxyThumb ? window.getProxyThumb(tr) : (tr.fallbackThumb || tr.thumb || '/icon-192.png');
      const cov = document.getElementById('ql-cover');
      const tit = document.getElementById('ql-title');
      const art = document.getElementById('ql-artist');
      if (cov && cov.getAttribute('src') !== pu) cov.src = pu;
      if (tit && tit.textContent !== (tr.title || '')) tit.textContent = tr.title || '';
      if (art && art.textContent !== (tr.artist || '')) art.textContent = tr.artist || '';
    }
    const ico = document.getElementById('ql-play-ico');
    const wantSvg = state.isPlaying
      ? '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>' : '<path d="M8 5v14l11-7z"/>';
    if (ico && ico.innerHTML !== wantSvg) ico.innerHTML = wantSvg;

    sh.classList.toggle('mode-queue', uMode === 'queue');
    sh.classList.toggle('lyr-half', uMode === 'lyrics' && uHalf);
    sh.querySelectorAll('.ql-tab-btn').forEach(b => b.classList.toggle('active', b.dataset.m === uMode));
    document.getElementById('ql-save-btn').style.display = uMode === 'queue' ? 'inline-flex' : 'none';
    applyPaletteToDrawer();

    const body = document.getElementById('ql-body');
    const isEn = window.__getLang?.() === 'en';
    if (uMode === 'queue') {
      const curIdx = Math.max(0, state.currentIndex);
      const historyPart = state.queue.slice(0, curIdx + 1);
      const upNextPart = state.queue.slice(curIdx + 1);
      body.innerHTML = `
        <div class="track-list" style="margin-bottom:12px">
          ${historyPart.map((t, i) => `
            <div class="track-item ios27-glass ${i === state.currentIndex ? 'playing' : ''}" data-qplay="${i}">
              <div class="track-item-left">
                <span class="track-num">${i === state.currentIndex ? '▶' : i + 1}</span>
                <img src="${escapeHtml(window.getProxyThumb ? window.getProxyThumb(t) : (t.fallbackThumb || t.thumb))}" alt=""/>
                <div class="track-meta">
                  <div class="track-name">${escapeHtml(t.title)}</div>
                  <div class="track-artist">${escapeHtml(t.artist)}</div>
                  ${t.reason ? `<div class="track-reason">${escapeHtml(t.reason)}</div>` : ''}
                </div>
              </div>
            </div>`).join('')}
        </div>
        <div class="track-list">
          ${upNextPart.map((t, off) => {
            const rIdx = curIdx + 1 + off;
            return `
              <div class="track-item ios27-glass" data-qplay="${rIdx}">
                <div class="track-item-left">
                  <img src="${escapeHtml(window.getProxyThumb ? window.getProxyThumb(t) : (t.fallbackThumb || t.thumb))}" alt=""/>
                  <div class="track-meta">
                    <div class="track-name">${escapeHtml(t.title)}</div>
                    <div class="track-artist">${escapeHtml(t.artist)}</div>
                    ${t.reason ? `<div class="track-reason">${escapeHtml(t.reason)}</div>` : ''}
                  </div>
                </div>
                <div class="q-reorder-btns">
                  <button class="mini-btn ios27-pill q-up" data-idx="${rIdx}" style="padding:5px 8px">↑</button>
                  <button class="mini-btn ios27-pill q-dn" data-idx="${rIdx}" style="padding:5px 8px">↓</button>
                </div>
              </div>`;
          }).join('') || `<div style="font-size:13px;color:var(--ios27-text-secondary);padding:12px">${isEn ? 'No upcoming tracks in queue.' : 'Brak następnych utworów w kolejce.'}</div>`}
        </div>`;

      body.querySelectorAll('[data-qplay]').forEach(row => {
        row.onclick = (e) => { if (!e.target.closest('.q-reorder-btns')) (window.playQueueIndex || playQueueIndex)(Number(row.dataset.qplay)); };
      });
      body.querySelectorAll('.q-up').forEach(b => {
        b.onclick = (e) => { e.stopPropagation(); const i = Number(b.dataset.idx); if (i > state.currentIndex + 1) { [state.queue[i-1], state.queue[i]] = [state.queue[i], state.queue[i-1]]; renderCleanQl(); } };
      });
      body.querySelectorAll('.q-dn').forEach(b => {
        b.onclick = (e) => { e.stopPropagation(); const i = Number(b.dataset.idx); if (i < state.queue.length - 1) { [state.queue[i+1], state.queue[i]] = [state.queue[i], state.queue[i+1]]; renderCleanQl(); } };
      });
    } else {
      if (!uLyrics) {
        body.innerHTML = `<div style="padding:48px 12px;text-align:center;color:var(--ios27-text-secondary)">${isEn ? 'Searching lyrics for:' : 'Szukam tekstu dla:'} ${escapeHtml(tr?.title || '')}...</div>`;
        return;
      }
      if (!uLyrics.plain?.length) {
        body.innerHTML = `<div style="padding:48px 12px;text-align:center;color:var(--ios27-text-secondary)">${isEn ? 'No lyrics found for:' : 'Brak tekstu dla:'} ${escapeHtml(tr?.title || '')}</div>`;
        return;
      }
      const lines = uLyrics.synced?.length ? uLyrics.synced : uLyrics.plain.map(t => ({ time: -1, text: t }));
      body.innerHTML = `
        <div style="font-size:11px;color:rgba(255,255,255,0.45);padding:10px 14px 0">${uLyrics.synced?.length ? 'Sync · ' : ''}${escapeHtml(uLyrics.source || '')}</div>
        <div class="lyrics-scroll" id="lyrics-scroll-box">
          ${lines.map((ln, i) => `
            <div class="lyric-line" data-ltime="${ln.time}" data-lidx="${i}">
              <div>${escapeHtml(ln.text)}</div>
              ${uShowTrans && uTransLines?.[i] ? `<div class="lyric-tr">${escapeHtml(uTransLines[i])}</div>` : ''}
            </div>`).join('')}
        </div>`;
      uLastActive = -99;
      body.querySelectorAll('.lyric-line').forEach(el => {
        el.onclick = () => {
          const t = Number(el.dataset.ltime);
          if (t >= 0) {
            window.__lyrHoldUntil = 0;
            if (typeof window.seekToSec === 'function') window.seekToSec(t);
            else if (typeof ytReady !== 'undefined' && ytReady && ytPlayer?.seekTo) ytPlayer.seekTo(t, true);
          }
        };
      });
    }
  }

  window.addEventListener('pm-queue-updated', () => {
    const s = document.getElementById('ql-sheet');
    if (s && s.classList.contains('open') && uMode === 'queue') renderCleanQl();
  });

  window.openQlSheet = function (mode = 'queue') {
    ensureCleanQlDom();
    uMode = mode;
    uHalf = false;
    const sh = document.getElementById('ql-sheet');
    const drawer = document.getElementById('ql-sheet-drawer');
    if (uMode === 'queue') {
      sh.style.transition = 'none';
      sh.style.transform = 'translate3d(0, 100%, 0)';
    } else if (drawer) {
      drawer.style.transform = 'translate3d(0, 100%, 0)';
    }
    sh.classList.add('open');
    requestAnimationFrame(() => {
      if (uMode === 'queue') {
        sh.style.transition = 'transform 0.32s cubic-bezier(0.22,1.15,0.36,1)';
        sh.style.transform = 'translate3d(0, 0, 0)';
        setTimeout(() => { sh.style.transition = ''; sh.style.transform = ''; }, 330);
      } else if (drawer) {
        drawer.style.transform = '';
      }
    });
    if (uMode === 'lyrics') loadCleanLyrics(false);
    renderCleanQl();
  };

  setInterval(() => {
    const tr = state.queue?.[state.currentIndex];
    const curId = tr?.id || '';
    if (curId && curId !== uTrackId) {
      loadCleanLyrics(true);
    }

    const sh = document.getElementById('ql-sheet');
    if (!sh || !sh.classList.contains('open')) return;
    if (uMode !== 'lyrics') return;

    const box = document.getElementById('lyrics-scroll-box');
    if (!box) return;
    const els = Array.from(box.querySelectorAll('.lyric-line'));
    if (!els.length) return;

    const nudgeSec = getLyricsNudgeMs() / 1000;
    const basePos = typeof window.__pmSyncedTimeSec === 'function'
      ? window.__pmSyncedTimeSec()
      : (typeof window.__pmRealTimeSec === 'function' ? window.__pmRealTimeSec() : 0);
    const pos = Math.max(0, basePos + nudgeSec);
    const dur = typeof window.__pmRealDurSec === 'function' ? (window.__pmRealDurSec() || 180) : 180;

    const hasExact = Number(els[0].dataset.ltime) >= 0;
    let activeIdx = -1;
    if (hasExact) {
      for (let i = 0; i < els.length; i++) {
        const t = Number(els[i].dataset.ltime);
        if (t >= 0 && pos >= t - 0.14) activeIdx = i;
        else if (t >= 0) break;
      }
    } else if (dur > 10 && pos > 0.2) {
      const sT = dur * 0.05, eT = dur * 0.94;
      const pr = Math.max(0, Math.min(1, (pos - sT) / Math.max(1, eT - sT)));
      activeIdx = Math.min(els.length - 1, Math.floor(pr * els.length));
    }

    if (activeIdx === uLastActive && box.querySelector('.lyric-line.active')) return;
    uLastActive = activeIdx;
    for (let i = 0; i < els.length; i++) {
      els[i].classList.toggle('active', i === activeIdx);
      els[i].classList.toggle('past', activeIdx >= 0 && i < activeIdx);
    }
    if (uAutoScroll && activeIdx >= 0 && els[activeIdx] && Date.now() >= (window.__lyrHoldUntil || 0)) {
      els[activeIdx].scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, 160);
})();


// --- PHASE14_PLAYLIST_CREATOR_AND_LIVE_SYNC ---
(function () {
  if (window.__pulsePhase14V25) return;
  window.__pulsePhase14V25 = true;

  const st = document.createElement('style');
  st.textContent = `
    /* Pływający przycisk + Nowa w Biblioteka + animacja kliknięcia */
    #lib-fab-mount {
      position: fixed;
      right: 16px;
      bottom: calc(84px + env(safe-area-inset-bottom));
      z-index: 48;
      transition: bottom 0.25s ease, transform 0.22s cubic-bezier(0.22, 1.4, 0.36, 1);
    }
    #lib-fab-mount.with-mini { bottom: calc(146px + env(safe-area-inset-bottom)); }
    #lib-fab-mount.fab-anim {
      transform: scale(0.90);
    }
    #lib-fab-mount.fab-bounce {
      animation: fabBounce 0.38s cubic-bezier(0.22, 1.45, 0.36, 1);
    }
    @keyframes fabBounce {
      0% { transform: scale(0.88); }
      45% { transform: scale(1.07); }
      100% { transform: scale(1); }
    }

    
  `;
  document.head.appendChild(st);

  const esc = (s) => String(s || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  let customPlaylists = [];
  let lastSyncedTrackId = '';
  let lastLibSyncTs = 0;

  function getRealToken() {
    const tok = window.state?.accessToken;
    if (tok && tok !== 'cached_session') return tok;
    const saved = localStorage.getItem('pm_oauth_tok_v1');
    const exp = Number(localStorage.getItem('pm_oauth_exp_v1') || 0);
    if (saved && exp > Date.now() + 25000) return saved;
    return '';
  }

  async function loadCustomPlaylists() {
    try {
      const r = await fetch('/api/playlists/custom');
      if (r.ok) customPlaylists = (await r.json()).playlists || [];
    } catch {}
  }
  loadCustomPlaylists();
  window.__getCustomPlaylists = () => customPlaylists;
  window.__reloadCustomPlaylists = loadCustomPlaylists;

  // ==========================================================
  // 2. BEZPRZYCISKOWY LIVE SYNC HISTORII & BIBLIOTEKI W TLE
  // ==========================================================
  async function ensureHistoryPlaylistId(tok) {
    let hid = localStorage.getItem('pm_yt_hist_pl') || '';
    if (hid) return hid;
    const existing = (window.state?.playlists || []).find(pl => (pl.title || '').toLowerCase() === 'nextmusic — historia' || (pl.title || '').toLowerCase() === 'pulsemusic — historia');
    if (existing?.id) {
      localStorage.setItem('pm_yt_hist_pl', existing.id);
      return existing.id;
    }
    try {
      const r = await fetch('https://www.googleapis.com/youtube/v3/playlists?part=snippet,status', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          snippet: { title: 'NextMusic — Historia', description: 'Historia odtworzeń Live Sync z NextMusic' },
          status: { privacyStatus: 'private' }
        })
      });
      if (r.ok) {
        const d = await r.json();
        if (d.id) { localStorage.setItem('pm_yt_hist_pl', d.id); return d.id; }
      }
    } catch {}
    return '';
  }

  async function syncHistoryTrackToYt(tr) {
    if (!tr?.id || tr.id.startsWith('local_') || tr.id === lastSyncedTrackId) return;
    const tok = getRealToken();
    if (!tok) return;
    lastSyncedTrackId = tr.id;
    try {
      const hid = await ensureHistoryPlaylistId(tok);
      if (!hid) return;
      await fetch('https://www.googleapis.com/youtube/v3/playlistItems?part=snippet', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json' },
        body: JSON.stringify({ snippet: { playlistId: hid, resourceId: { kind: 'youtube#video', videoId: tr.id } } })
      });
    } catch {}
  }

  let histTimer = null, queuedHistId = '';
  setInterval(() => {
    const tr = window.state?.queue?.[window.state?.currentIndex];
    if (!tr?.id || !window.state?.isPlaying) return;
    if (tr.id !== queuedHistId) {
      queuedHistId = tr.id;
      clearTimeout(histTimer);
      histTimer = setTimeout(() => {
        const cur = window.state?.queue?.[window.state?.currentIndex];
        if (cur?.id === tr.id && window.state?.isPlaying) syncHistoryTrackToYt(cur);
      }, 7000);
    }
  }, 1500);

  async function syncLibrarySilent() {
    const tok = getRealToken();
    if (!tok) return;
    if (Date.now() - lastLibSyncTs < 30000) return;
    lastLibSyncTs = Date.now();
    if (window.state) window.state.accessToken = tok;
    try {
      await Promise.all([
        typeof window.refreshAllUserData === 'function' ? window.refreshAllUserData() : Promise.resolve(),
        loadCustomPlaylists()
      ]);
      if (window.state?.view === 'library') window.render?.();
    } catch {}
  }

  setTimeout(syncLibrarySilent, 2500);
  setInterval(() => {
    if (document.visibilityState === 'visible') syncLibrarySilent();
  }, 90000);

  // ==========================================================
  // 3. LOGIKA TWORZENIA PLAYLISTY (wywoływana z GlassDialog w React)
  // ==========================================================
  window.__createPulsePlaylist = async function (title, privacy = 'private') {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) return false;
    let ytId = '';
    const tok = getRealToken();
    if (tok) {
      try {
        const r = await fetch('https://www.googleapis.com/youtube/v3/playlists?part=snippet,status', {
          method: 'POST',
          headers: { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            snippet: { title: cleanTitle, description: 'Utworzona w NextMusic' },
            status: { privacyStatus: privacy || 'private' }
          })
        });
        if (r.ok) ytId = (await r.json()).id || '';
      } catch {}
    }

    const pid = ytId || ('local_pl_' + Date.now());
    await fetch('/api/playlists/custom', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: pid, title: cleanTitle, description: '', privacy: privacy || 'private', yt_id: ytId, tracks: [] })
    }).catch(() => {});

    await loadCustomPlaylists();
  window.__getCustomPlaylists = () => customPlaylists;
  window.__reloadCustomPlaylists = loadCustomPlaylists;
    lastLibSyncTs = 0;
    if (ytId) syncLibrarySilent();

    window.state.activePlaylist = { id: pid, title: cleanTitle, description: '', thumb: '', tracks: [] };
    window.navigate?.('playlist');
    window.showToast?.(ytId ? `Utworzono "${cleanTitle}" i zapisano w YT Music` : `Utworzono playlistę "${cleanTitle}"`);
    return true;
  };

  window.openCustomPlaylistByIndex = (idx) => {
    const pl = customPlaylists[idx];
    if (!pl) return;
    window.state.activePlaylist = { id: pl.id, title: pl.title, description: pl.description, thumb: pl.thumb, tracks: pl.tracks || [] };
    window.navigate?.('playlist');
  };

  function syncFabPosition() {
    const fab = document.getElementById('lib-fab-mount');
    if (!fab) return;
    const mp = document.querySelector('.mobile-mini-player');
    const mpVisible = Boolean(mp && mp.offsetHeight > 10 && getComputedStyle(mp).display !== 'none');
    fab.classList.toggle('with-mini', mpVisible);
  }
  setInterval(syncFabPosition, 500);

  // ==========================================================
  // 4. CZYSZCZENIE WIDOKU AI + BIBLIOTEKA FAB
  // ==========================================================
  const origRender14 = window.render;
  window.render = function () {
    origRender14.apply(this, arguments);
    window.dispatchEvent(new Event('pm-view-sync'));
        const vp = document.getElementById('viewport');
    const oldFab = document.getElementById('lib-fab-mount');

    if (window.state?.view !== 'library' && oldFab) oldFab.remove();
    if (!vp) return;

    if (window.state?.view === 'ai-queue') {
      vp.querySelectorAll('.section-header, .section-sub, .ios27-glass, div').forEach(el => {
        if (el.id === 'ai-prompt-box' || el.classList.contains('sliders-panel')) return;
        const txt = (el.textContent || '').trim();
        if (
          txt === 'Silnik Rekomendacji AI' ||
          txt === 'Przeciągnij suwak, aby wyregulować kolejkę' ||
          (txt.startsWith('Stan analiz:') && txt.includes('w indeksie'))
        ) {
          el.style.display = 'none';
        }
      });
      const sh = vp.querySelector('.section-header');
      if (sh && sh.textContent.includes('Silnik Rekomendacji AI') && !sh.querySelector('#btn-ai-pick')) {
        sh.style.display = 'none';
      }
      return;
    }

    if (window.state?.view === 'library') {
      syncLibrarySilent();
      if (!oldFab) {
        const fab = document.createElement('div');
        fab.id = 'lib-fab-mount';
        document.body.appendChild(fab);
        syncFabPosition();
      }
      const grid = vp.querySelector('.cards-grid');
      if (grid && customPlaylists.length && !grid.querySelector('.custom-pl-card')) {
        const ytIds = new Set((window.state?.playlists || []).map(p => p.id));
        customPlaylists.forEach((cpl, i) => {
          if (cpl.yt_id && ytIds.has(cpl.yt_id)) return;
          const card = document.createElement('div');
          card.className = 'media-card ios27-glass custom-pl-card';
          card.innerHTML = `
            <img src="${esc(window.getProxyThumb ? window.getProxyThumb({ id: cpl.tracks?.[0]?.id || '', thumb: cpl.thumb }) : (cpl.thumb || '/icon-192.png'))}" alt="" />
            <div class="media-title">${esc(cpl.title)}</div>
            <div class="media-sub">${cpl.count} utworów</div>`;
          card.onclick = () => window.openCustomPlaylistByIndex(i);
          grid.insertBefore(card, grid.children[1] || null);
        });
      }
    }
  };

})();


// --- PHASE15_TRACK_CONTEXT_SHEET ---
(function () {
  if (window.__pulsePhase15TrackSheetV2) return;
  window.__pulsePhase15TrackSheetV2 = true;

  const st = document.createElement('style');
  st.textContent = `
    .speed-dial-tile, .speed-dial-tile *,
    .home-mix-row, .home-mix-row *,
    .track-item, .track-item *,
    .local-tr-row, .local-tr-row *,
    .a-song-row, .a-song-row *,
    .recap-list-row, .recap-list-row *,
    [data-qplay], [data-qplay] *,
    .mobile-mini-player .m-player-info, .mobile-mini-player .m-player-info * {
      -webkit-touch-callout: none !important;
      -webkit-user-select: none !important;
      user-select: none !important;
      -webkit-user-drag: none !important;
    }
    #pm-track-sheet-bd {
      position: fixed;
      inset: 0;
      z-index: 9985;
      background: rgba(0, 0, 0, 0.58);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      display: none;
      align-items: flex-end;
      justify-content: center;
      opacity: 0;
      transition: opacity 0.24s ease;
    }
    #pm-track-sheet-bd.open { display: flex; }
    #pm-track-sheet-bd.visible { opacity: 1; }

    #pm-track-sheet {
      width: 100%;
      max-width: 540px;
      max-height: 86dvh;
      border-radius: 28px 28px 0 0;
      padding: 10px 16px calc(22px + env(safe-area-inset-bottom));
      background: linear-gradient(180deg, rgba(28, 28, 36, 0.95) 0%, rgba(12, 12, 16, 0.99) 100%);
      backdrop-filter: blur(36px) saturate(190%);
      -webkit-backdrop-filter: blur(36px) saturate(190%);
      border-top: 1px solid rgba(255, 255, 255, 0.22);
      box-shadow: 0 -18px 50px rgba(0, 0, 0, 0.72), inset 0 1px 0 rgba(255, 255, 255, 0.22);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      transform: translate3d(0, 100%, 0);
      transition: transform 0.34s cubic-bezier(0.22, 1.15, 0.36, 1);
      will-change: transform;
    }
    #pm-track-sheet-bd.visible #pm-track-sheet {
      transform: translate3d(0, 0, 0);
    }
    .pm-ts-grip {
      width: 40px;
      height: 4.5px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.32);
      margin: 0 auto 12px;
      flex-shrink: 0;
    }
    .pm-ts-head {
      display: flex;
      align-items: center;
      gap: 12px;
      padding-bottom: 14px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.10);
      flex-shrink: 0;
    }
    .pm-ts-cover {
      width: 54px;
      height: 54px;
      border-radius: 12px;
      object-fit: cover;
      flex-shrink: 0;
      background: rgba(255, 255, 255, 0.08);
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.48), 0 0 0 1px rgba(255, 255, 255, 0.14);
    }
    .pm-ts-meta { flex: 1; min-width: 0; }
    .pm-ts-title {
      font-size: 16px;
      font-weight: 800;
      color: #ffffff;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .pm-ts-artist {
      font-size: 13px;
      color: rgba(255, 255, 255, 0.66);
      margin-top: 2px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .pm-ts-head-btn {
      width: 36px;
      height: 36px;
      border-radius: 50%;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(255, 255, 255, 0.08);
      color: #ffffff;
      display: grid;
      place-items: center;
      cursor: pointer;
      flex-shrink: 0;
      transition: transform 0.15s ease, background 0.15s ease;
    }
    .pm-ts-head-btn:active { transform: scale(0.90); }
    .pm-ts-head-btn.liked { color: #ff4762; background: rgba(255, 46, 76, 0.18); border-color: rgba(255, 71, 98, 0.4); }

    .pm-ts-scroll {
      overflow-y: auto;
      -webkit-overflow-scrolling: touch;
      padding-top: 14px;
    }
    .pm-ts-cards {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 9px;
      margin-bottom: 14px;
    }
    .pm-ts-card {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 8px;
      padding: 14px 8px;
      border-radius: 16px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: rgba(255, 255, 255, 0.07);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14);
      color: #ffffff;
      font-size: 12px;
      font-weight: 600;
      line-height: 1.25;
      text-align: center;
      cursor: pointer;
      transition: transform 0.15s ease, background 0.15s ease;
    }
    .pm-ts-card:active { transform: scale(0.95); background: rgba(255, 255, 255, 0.14); }
    .pm-ts-list { display: flex; flex-direction: column; gap: 2px; }
    .pm-ts-row {
      width: 100%;
      display: flex;
      align-items: center;
      gap: 15px;
      padding: 13px 10px;
      border-radius: 14px;
      border: none;
      background: transparent;
      color: #ffffff;
      font-size: 15px;
      font-weight: 600;
      text-align: left;
      cursor: pointer;
      transition: background 0.15s ease, transform 0.15s ease;
    }
    .pm-ts-row:active { background: rgba(255, 255, 255, 0.10); transform: scale(0.985); }
    .pm-ts-row svg { flex-shrink: 0; opacity: 0.92; }

    .pm-ts-pl-item {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 9px 10px;
      border-radius: 14px;
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(255, 255, 255, 0.10);
      margin-bottom: 8px;
      cursor: pointer;
      color: #fff;
      width: 100%;
      text-align: left;
    }
    .pm-ts-pl-item:active { transform: scale(0.98); background: rgba(255, 255, 255, 0.12); }
    .pm-ts-pl-item img { width: 44px; height: 44px; border-radius: 9px; object-fit: cover; flex-shrink: 0; }
  `;
  document.head.appendChild(st);

  const esc = (s) => String(s || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  function getRealTok() {
    const tok = window.state?.accessToken;
    if (tok && tok !== 'cached_session') return tok;
    const saved = localStorage.getItem('pm_oauth_tok_v1');
    const exp = Number(localStorage.getItem('pm_oauth_exp_v1') || 0);
    if (saved && exp > Date.now() + 25000) return saved;
    return '';
  }

  function extractIdFromThumb(src) {
    if (!src) return '';
    try {
      const m1 = src.match(/[?&]id=([^&]+)/);
      if (m1) return decodeURIComponent(m1[1]);
      const m2 = src.match(/\/vi\/([^/]+)\//);
      if (m2) return m2[1];
    } catch {}
    return '';
  }

  function thumbFor(tr) {
    if (!tr) return '/icon-192.png';
    if (window.getProxyThumb) return window.getProxyThumb(tr);
    return tr.fallbackThumb || tr.thumb || (tr.id && !tr.id.startsWith('dom_') ? `/api/thumb?id=${encodeURIComponent(tr.id)}` : '/icon-192.png');
  }

  function buildDomFallback(container) {
    if (!container) return null;
    const title = (container.querySelector('.speed-dial-title, .track-name, .player-title')?.textContent || '').trim();
    if (!title || title === 'Wybierz utwór') return null;
    const artist = (container.querySelector('.track-artist, .player-artist')?.textContent || '').trim();
    const imgSrc = container.querySelector('img')?.getAttribute('src') || '';
    const vid = extractIdFromThumb(imgSrc);
    return {
      id: vid || ('dom_' + Date.now()),
      title,
      artist: artist || 'YouTube Music',
      thumb: vid ? `https://i.ytimg.com/vi/${vid}/maxresdefault.jpg` : imgSrc,
      fallbackThumb: vid ? `https://i.ytimg.com/vi/${vid}/hqdefault.jpg` : imgSrc
    };
  }

  const TRACK_SEL = '.speed-dial-tile, .home-mix-row, [data-qplay], .track-item, .local-tr-row, .a-song-row, .recap-list-row, .mobile-mini-player .m-player-info, #np-cover';

  function resolveTrackFromEl(el) {
    if (!el) return null;

    // A. Mini-player lub Now Playing okładka
    if (el.closest('.mobile-mini-player .m-player-info') || el.closest('#np-cover')) {
      const cur = window.state?.queue?.[window.state?.currentIndex];
      if (cur) return cur;
    }

    // B. Szybki wybór 3x3
    const sd = el.closest('.speed-dial-tile');
    if (sd) {
      const oc = sd.getAttribute('onclick') || '';
      const m = oc.match(/_playQuickPick\((\d+)\)/);
      if (m) {
        const idx = Number(m[1]);
        const qp = window.state?.quickPicks;
        if (qp?.length && qp[idx]) return qp[idx];
      }
      return buildDomFallback(sd);
    }

    // C. Składanki na bazie utworu
    const hm = el.closest('.home-mix-row');
    if (hm && hm.dataset.mixidx != null) {
      const arr = window.__getHomeMixTracks?.() || [];
      if (arr[Number(hm.dataset.mixidx)]) return arr[Number(hm.dataset.mixidx)];
      return buildDomFallback(hm);
    }

    // D. Kolejka i lista następnych utworów (#ql-sheet)
    const qp = el.closest('[data-qplay]');
    if (qp && qp.dataset.qplay != null) {
      const t = window.state?.queue?.[Number(qp.dataset.qplay)];
      if (t) return t;
      return buildDomFallback(qp);
    }

    // E. Pliki lokalne
    const lr = el.closest('.local-tr-row');
    if (lr && lr.dataset.lidx != null) {
      const arr = window.__getLocalTracks?.() || [];
      if (arr[Number(lr.dataset.lidx)]) return arr[Number(lr.dataset.lidx)];
      return buildDomFallback(lr);
    }

    // F. Panel wykonawcy
    const ar = el.closest('.a-song-row');
    if (ar && ar.dataset.i != null) {
      const arr = window.__currentArtistSongs || [];
      if (arr[Number(ar.dataset.i)]) return arr[Number(ar.dataset.i)];
      return buildDomFallback(ar);
    }

    // G. Podsumowanie Top 5
    const rl = el.closest('.recap-list-row');
    if (rl && rl.dataset.ridx != null) {
      const arr = window.__currentRecapTopTracks || [];
      if (arr[Number(rl.dataset.ridx)]) return arr[Number(rl.dataset.ridx)];
      return buildDomFallback(rl);
    }

    // H. Standardowe .track-item (Playlista, Wyszukiwanie, Kolejka AI)
    const ti = el.closest('.track-item');
    if (ti) {
      const oc = ti.getAttribute('onclick') || '';
      const m = oc.match(/(_playActivePlaylist|_playSearch|_playQueue)\((\d+)\)/);
      if (m) {
        const idx = Number(m[2]);
        if (m[1] === '_playActivePlaylist' && window.state?.activePlaylist?.tracks?.[idx]) return window.state.activePlaylist.tracks[idx];
        if (m[1] === '_playSearch' && window.state?.searchResults?.[idx]) return window.state.searchResults[idx];
        if (m[1] === '_playQueue' && window.state?.queue?.[idx]) return window.state.queue[idx];
      }
      return buildDomFallback(ti);
    }

    return null;
  }

  let activeTrack = null;
  let sheetMode = 'actions';

  function closeTrackSheet() {
    const bd = document.getElementById('pm-track-sheet-bd');
    const sh = document.getElementById('pm-track-sheet');
    if (!bd || !bd.classList.contains('open')) return;
    if (sh) sh.style.transform = '';
    bd.classList.remove('visible');
    setTimeout(() => { bd.classList.remove('open'); sheetMode = 'actions'; }, 260);
  }

  function ensureTrackSheet() {
    if (document.getElementById('pm-track-sheet-bd')) return;
    const bd = document.createElement('div');
    bd.id = 'pm-track-sheet-bd';
    bd.innerHTML = `<div id="pm-track-sheet" role="dialog" aria-modal="true"></div>`;
    document.body.appendChild(bd);

    bd.addEventListener('click', (e) => {
      if (e.target === bd) closeTrackSheet();
    });

    const sh = document.getElementById('pm-track-sheet');
    let sy = 0, cy = 0, dragging = false;
    sh.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return;
      const sc = sh.querySelector('.pm-ts-scroll');
      if (sc && sc.scrollTop > 4 && !e.target.closest('.pm-ts-grip, .pm-ts-head')) return;
      sy = cy = e.touches[0].clientY;
      dragging = true;
      sh.style.transition = 'none';
    }, { passive: true });
    sh.addEventListener('touchmove', (e) => {
      if (!dragging || e.touches.length !== 1) return;
      const dy = e.touches[0].clientY - sy;
      if (dy <= 0) { sh.style.transform = 'translate3d(0,0,0)'; return; }
      cy = e.touches[0].clientY;
      if (e.cancelable) e.preventDefault();
      sh.style.transform = `translate3d(0, ${dy}px, 0)`;
    }, { passive: false });
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      const dy = cy - sy;
      sh.style.transition = '';
      if (dy > 90) closeTrackSheet();
      else sh.style.transform = '';
    };
    sh.addEventListener('touchend', endDrag, { passive: true });
    sh.addEventListener('touchcancel', endDrag, { passive: true });
  }

  async function addTrackToPlaylist(pl, isCustom) {
    if (!activeTrack) return;
    const tr = activeTrack;
    const tok = getRealTok();
    const ytId = pl.yt_id || (pl.id && !pl.id.startsWith('local_') ? pl.id : '');

    if (tok && ytId && tr.id && !tr.id.startsWith('local_') && !tr.id.startsWith('dom_')) {
      fetch('https://www.googleapis.com/youtube/v3/playlistItems?part=snippet', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json' },
        body: JSON.stringify({ snippet: { playlistId: ytId, resourceId: { kind: 'youtube#video', videoId: tr.id } } })
      }).catch(() => {});
    }

    if (isCustom || (pl.id && pl.id.startsWith('local_'))) {
      const nextTracks = [...(pl.tracks || [])];
      if (!nextTracks.some(x => x.id === tr.id)) nextTracks.push(tr);
      await fetch('/api/playlists/custom', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: pl.id,
          title: pl.title,
          description: pl.description || '',
          privacy: pl.privacy || 'private',
          yt_id: pl.yt_id || '',
          tracks: nextTracks
        })
      }).catch(() => {});
      pl.tracks = nextTracks;
      pl.count = nextTracks.length;
      await window.__reloadCustomPlaylists?.();
    }

    if (window.state?.activePlaylist?.id === pl.id) {
      if (!window.state.activePlaylist.tracks.some(x => x.id === tr.id)) {
        window.state.activePlaylist.tracks.push(tr);
      }
      if (window.state.view === 'playlist') window.render?.();
    } else if (window.state?.view === 'library') {
      window.render?.();
    }
    window.showToast?.(`Dodano do playlisty „${pl.title}”`);
    closeTrackSheet();
  }

  function renderTrackSheet() {
    const sh = document.getElementById('pm-track-sheet');
    if (!sh || !activeTrack) return;
    const tr = activeTrack;
    const isLiked = Boolean((window.state?.likedTracks || []).some(t => t.id === tr.id));

    if (sheetMode === 'playlists') {
      const customs = window.__getCustomPlaylists?.() || [];
      const ytList = (window.state?.playlists || []).filter(p => p.id !== 'LM');
      const seenYt = new Set(customs.map(c => c.yt_id).filter(Boolean));
      const allPls = [
        ...customs.map(c => ({ pl: c, isCustom: true })),
        ...ytList.filter(p => !seenYt.has(p.id)).map(p => ({ pl: p, isCustom: false }))
      ];

      sh.innerHTML = `
        <div class="pm-ts-grip"></div>
        <div class="pm-ts-head">
          <img class="pm-ts-cover" src="${esc(thumbFor(tr))}" onerror="this.src='/icon-192.png'" alt="" />
          <div class="pm-ts-meta">
            <div class="pm-ts-title">Zapisz na playliście</div>
            <div class="pm-ts-artist">${esc(tr.title)} · ${esc(tr.artist)}</div>
          </div>
          <button class="pm-ts-head-btn" id="pm-ts-back" aria-label="Wróć">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M15.41 7.41L14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></svg>
          </button>
        </div>
        <div class="pm-ts-scroll">
          <button class="pm-ts-pl-item" id="pm-ts-new-pl" style="background:rgba(255,255,255,0.11)">
            <div style="width:44px;height:44px;border-radius:9px;background:rgba(255,255,255,0.14);display:grid;place-items:center;flex-shrink:0">
              <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>
            </div>
            <div>
              <div style="font-size:14.5px;font-weight:700">Nowa playlista</div>
              <div style="font-size:12px;color:rgba(255,255,255,0.62)">Utwórz nową listę utworów</div>
            </div>
          </button>
          ${allPls.map((item, i) => `
            <button class="pm-ts-pl-item pm-ts-pick-pl" data-pi="${i}">
              <img src="${esc(item.pl.thumb || item.pl.tracks?.[0]?.thumb || '/icon-192.png')}" onerror="this.src='/icon-192.png'" alt="" />
              <div style="min-width:0;flex:1">
                <div style="font-size:14.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(item.pl.title)}</div>
                <div style="font-size:12px;color:rgba(255,255,255,0.62)">${item.pl.count ?? item.pl.tracks?.length ?? 0} utworów</div>
              </div>
            </button>
          `).join('') || '<div style="padding:16px;text-align:center;font-size:13px;color:rgba(255,255,255,0.6)">Brak innych playlist. Utwórz nową powyżej.</div>'}
        </div>
      `;
      document.getElementById('pm-ts-back').onclick = () => { sheetMode = 'actions'; renderTrackSheet(); };
      document.getElementById('pm-ts-new-pl').onclick = () => { closeTrackSheet(); setTimeout(() => window.openPlaylistCreator?.(), 180); };
      sh.querySelectorAll('.pm-ts-pick-pl').forEach(b => {
        b.onclick = () => {
          const picked = allPls[Number(b.dataset.pi)];
          if (picked) addTrackToPlaylist(picked.pl, picked.isCustom);
        };
      });
      return;
    }

    sh.innerHTML = `
      <div class="pm-ts-grip"></div>
      <div class="pm-ts-head">
        <img class="pm-ts-cover" src="${esc(thumbFor(tr))}" onerror="this.src='/icon-192.png'" alt="" />
        <div class="pm-ts-meta">
          <div class="pm-ts-title">${esc(tr.title)}</div>
          <div class="pm-ts-artist">${esc(tr.artist)}</div>
        </div>
        <button class="pm-ts-head-btn ${isLiked ? 'liked' : ''}" id="pm-ts-like" aria-label="Polub">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="${isLiked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/></svg>
        </button>
        <button class="pm-ts-head-btn" id="pm-ts-close" aria-label="Zamknij">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
        </button>
      </div>

      <div class="pm-ts-scroll">
        <div class="pm-ts-cards">
          <button class="pm-ts-card" id="pm-ts-next">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M3 10h11v2H3v-2zm0-4h11v2H3V6zm0 8h7v2H3v-2zm13-1v8l6-4-6-4z"/></svg>
            <span>${window.__t?.('Odtwórz jako<br/>następny', 'Play<br/>next') || 'Odtwórz jako<br/>następny'}</span>
          </button>
          <button class="pm-ts-card" id="pm-ts-save-pl">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M14 10H3v2h11v-2zm0-4H3v2h11V6zm4 8v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zM3 16h7v-2H3v2z"/></svg>
            <span>${window.__t?.('Zapisz na<br/>playliście', 'Save to<br/>playlist') || 'Zapisz na<br/>playliście'}</span>
          </button>
          <button class="pm-ts-card" id="pm-ts-share">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>
            <span>${window.__t?.('Udostępnij', 'Share') || 'Udostępnij'}</span>
          </button>
        </div>

        <div class="pm-ts-list">
          <button class="pm-ts-row" id="pm-ts-radio">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49m11.31-2.82a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14"/></svg>
            <span>${window.__t?.('Zacznij odtwarzać składankę', 'Start radio mix') || 'Zacznij odtwarzać składankę'}</span>
          </button>
          <button class="pm-ts-row" id="pm-ts-queue">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M3 13h10v-2H3v2zm0 4h7v-2H3v2zm0-8h14V7H3v2zm17 5h-2v3h-3v2h3v3h2v-3h3v-2h-3v-3z"/></svg>
            <span>${window.__t?.('Dodaj do kolejki', 'Add to queue') || 'Dodaj do kolejki'}</span>
          </button>
          <button class="pm-ts-row" id="pm-ts-lib">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/></svg>
            <span>${window.__t?.('Zapisz w bibliotece', 'Save to library') || 'Zapisz w bibliotece'}</span>
          </button>
          <button class="pm-ts-row" id="pm-ts-artist">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
            <span>${window.__t?.('Pokaż wykonawcę', 'View artist') || 'Pokaż wykonawcę'}</span>
          </button>
          <button class="pm-ts-row" id="pm-ts-dislike" style="color:#fda4af">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/></svg>
            <span>${window.__t?.('Nie interesuje mnie to', 'Not interested') || 'Nie interesuje mnie to'}</span>
          </button>
        </div>
      </div>
    `;

    document.getElementById('pm-ts-close').onclick = closeTrackSheet;

    document.getElementById('pm-ts-like').onclick = () => {
      const list = window.state?.likedTracks || [];
      const idx = list.findIndex(x => x.id === tr.id);
      if (idx >= 0) {
        list.splice(idx, 1);
        window.showToast?.('Usunięto z Polubionej muzyki');
      } else {
        list.unshift(tr);
        window.sendEvent?.('like', tr);
        window.showToast?.('Dodano do Polubionej muzyki');
      }
      renderTrackSheet();
    };

    document.getElementById('pm-ts-next').onclick = () => {
      const q = window.state?.queue || (window.state.queue = []);
      const cur = Math.max(-1, Number(window.state.currentIndex ?? -1));
      const item = window.__tagQueueTrack ? window.__tagQueueTrack({ ...tr }, 'manual') : tr;
      q.splice(cur + 1, 0, item);
      window.__bumpQueueRevision?.();
      window.sendEvent?.('queue_add', item, { meta: { play_next: true } });
      window.showToast?.(`Następny utwór: ${tr.title}`);
      closeTrackSheet();
      if (window.state?.view === 'ai-queue') window.render?.();
      window.dispatchEvent(new Event('pm-queue-updated'));
      window.dispatchEvent(new CustomEvent('pm-np-sync'));
    };

    document.getElementById('pm-ts-save-pl').onclick = () => {
      sheetMode = 'playlists';
      renderTrackSheet();
    };

    document.getElementById('pm-ts-share').onclick = async () => {
      const url = tr.id && !tr.id.startsWith('local_') && !tr.id.startsWith('dom_')
        ? `https://music.youtube.com/watch?v=${tr.id}`
        : '';
      const txt = `${tr.title} — ${tr.artist}${url ? '\n' + url : ''}`;
      if (navigator.share) {
        try { await navigator.share({ title: tr.title, text: `${tr.title} — ${tr.artist}`, url: url || undefined }); closeTrackSheet(); return; } catch {}
      }
      try { await navigator.clipboard.writeText(txt); window.showToast?.('Skopiowano link do schowka'); } catch { window.showToast?.(tr.title); }
      closeTrackSheet();
    };

    document.getElementById('pm-ts-radio').onclick = async () => {
      closeTrackSheet();
      window.showToast?.(`Tworzę składankę na bazie „${tr.title}”...`);
      try {
        const r = await fetch('/api/recommend', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            current_id: tr.id || '',
            current_artist: tr.artist || '',
            recent_ids: [tr.id],
            discovery: window.state?.aiSettings?.discovery ?? 45,
            energy: window.state?.aiSettings?.energy ?? 65,
            bpm_match: window.state?.aiSettings?.bpmMatch ?? 80,
            limit: 12
          })
        });
        if (r.ok) {
          const d = await r.json();
          const seedItem = window.__tagQueueTrack ? window.__tagQueueTrack({ ...tr }, 'manual') : tr;
          const aiItems = (d.tracks || []).filter(x => x.id !== tr.id).map(x => window.__tagQueueTrack ? window.__tagQueueTrack({ ...x }, 'ai') : x);
          const list = [seedItem, ...aiItems];
          window.playTrackList?.(list, 0);
          return;
        }
      } catch {}
      window.playTrackList?.([tr], 0);
    };

    document.getElementById('pm-ts-queue').onclick = () => {
      window.addToQueue?.(tr);
      closeTrackSheet();
    };

    document.getElementById('pm-ts-lib').onclick = () => {
      const list = window.state?.likedTracks || [];
      if (!list.some(x => x.id === tr.id)) list.unshift(tr);
      window.sendEvent?.('save', tr);
      window.showToast?.(`Zapisano „${tr.title}” w Bibliotece`);
      closeTrackSheet();
    };

    document.getElementById('pm-ts-artist').onclick = () => {
      closeTrackSheet();
      if (tr.artist) window.openArtistPanel?.(tr.artist);
    };

    document.getElementById('pm-ts-dislike').onclick = () => {
      window.sendEvent?.('skip_dislike', tr);
      window.showToast?.(`Oznaczono „${tr.title}” jako nieinteresujące`);
      closeTrackSheet();
    };
  }

  function openTrackSheet(tr) {
    if (!tr) return;
    activeTrack = tr;
    sheetMode = 'actions';
    ensureTrackSheet();
    renderTrackSheet();
    const bd = document.getElementById('pm-track-sheet-bd');
    bd.classList.add('open');
    requestAnimationFrame(() => {
      requestAnimationFrame(() => bd.classList.add('visible'));
    });
  }

  // Niezawodne wykrywanie przytrzymania: touchstart + mouse pointerdown + contextmenu fallback
  let lpTimer = null;
  let lpTarget = null;
  let lpStartX = 0, lpStartY = 0;
  let suppressClickUntil = 0;
  let openedByCurrentHold = false;

  function cancelLongPress() {
    if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }
  }

  function startLongPress(targetEl, x, y) {
    if (!targetEl || targetEl.closest('button, .mini-btn, .q-reorder-btns, input, a')) return;
    const row = targetEl.closest(TRACK_SEL);
    if (!row) return;
    const tr = resolveTrackFromEl(row);
    if (!tr) return;

    lpTarget = row;
    lpStartX = x;
    lpStartY = y;
    openedByCurrentHold = false;
    cancelLongPress();
    lpTimer = setTimeout(() => {
      lpTimer = null;
      openedByCurrentHold = true;
      suppressClickUntil = Date.now() + 900;
      try { navigator.vibrate?.(18); } catch {}
      openTrackSheet(tr);
    }, 380);
  }

  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) { cancelLongPress(); return; }
    startLongPress(e.target, e.touches[0].clientX, e.touches[0].clientY);
  }, { passive: true, capture: true });

  document.addEventListener('touchmove', (e) => {
    if (!lpTimer || e.touches.length !== 1) return;
    if (Math.hypot(e.touches[0].clientX - lpStartX, e.touches[0].clientY - lpStartY) > 16) {
      cancelLongPress();
    }
  }, { passive: true, capture: true });

  document.addEventListener('touchend', () => cancelLongPress(), true);
  document.addEventListener('touchcancel', () => cancelLongPress(), true);

  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' || (e.button && e.button !== 0)) return;
    startLongPress(e.target, e.clientX, e.clientY);
  }, true);

  document.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch' || !lpTimer) return;
    if (Math.hypot(e.clientX - lpStartX, e.clientY - lpStartY) > 16) cancelLongPress();
  }, true);

  document.addEventListener('pointerup', (e) => { if (e.pointerType !== 'touch') cancelLongPress(); }, true);

  document.addEventListener('scroll', (e) => {
    if (!lpTimer || !lpTarget) return;
    if (e.target === document || (e.target instanceof Node && e.target.contains(lpTarget))) {
      cancelLongPress();
    }
  }, true);

  document.addEventListener('contextmenu', (e) => {
    const row = e.target.closest?.(TRACK_SEL);
    if (!row) return;
    e.preventDefault();
    e.stopPropagation();
    if (!openedByCurrentHold) {
      cancelLongPress();
      const tr = resolveTrackFromEl(row);
      if (tr) {
        openedByCurrentHold = true;
        suppressClickUntil = Date.now() + 900;
        openTrackSheet(tr);
      }
    }
  }, true);

  document.addEventListener('click', (e) => {
    if (Date.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    }
  }, true);
})();

window.addEventListener('pm-lang-changed', () => {
  document.getElementById('ai-prompt-box')?.remove();
  const sk = document.getElementById('np-smart-skips');
  if (sk) {
    const t = window.__t || ((a) => a);
    const b1 = sk.querySelector('[data-sk="skip_heard"]'), b2 = sk.querySelector('[data-sk="skip_mood"]'), b3 = sk.querySelector('[data-sk="skip_dislike"]');
    if (b1) b1.textContent = t('Już znam', 'Already know');
    if (b2) b2.textContent = t('Inny nastrój', 'Different mood');
    if (b3) b3.textContent = t('Nie lubię', 'Dislike');
  }
  if (typeof window.render === 'function') window.render();
});


// --- NATIVE_ANDROID_PLAYER_AND_YTM_HISTORY_V1 ---
(function () {
  if (window.__pulseNativeAudioV1) return;
  window.__pulseNativeAudioV1 = true;

  window.__pmNativeState = {
    active: false,
    playing: false,
    posSec: 0,
    durSec: 0,
    vid: '',
    fft16: new Array(16).fill(0),
    bass: 0,
    hasVis: false
  };
  window.__pmUsingNativePlayer = false;
  window.__pmTrackBeats = null;
  window.__pmTrackBeatsVid = '';
  let lastNativeCmdSeq = 0;

  window.__pmRealTimeSec = function () {
    if (window.__pmUsingNativePlayer && window.__pmNativeState.active) {
      const ns = window.__pmNativeState;
      const base = Number(ns.posSec || 0);
      if (ns.playing && ns.prepared && ns.syncedAtMs > 0) {
        return base + Math.min(0.65, Math.max(0, (performance.now() - ns.syncedAtMs) / 1000));
      }
      return base;
    }
    try {
      if (window.ytPlayer && typeof window.ytPlayer.getCurrentTime === 'function') {
        const st = window.ytPlayer.getPlayerState && window.ytPlayer.getPlayerState();
        const t = Number(window.ytPlayer.getCurrentTime() || 0);
        if (st === 1 || st === 2 || t > 0) return t;
      }
    } catch {}
    const a = document.querySelector('audio');
    return (a && a.src) ? Number(a.currentTime || 0) : Number(window.state?.lastTime || 0);
  };

  window.__pmRealDurSec = function () {
    if (window.__pmUsingNativePlayer && window.__pmNativeState.active) {
      return Number(window.__pmNativeState.durSec || 0);
    }
    try {
      if (window.ytPlayer && typeof window.ytPlayer.getDuration === 'function') {
        const d = Number(window.ytPlayer.getDuration() || 0);
        if (d > 0) return d;
      }
    } catch {}
    const a = document.querySelector('audio');
    return (a && a.src) ? Number(a.duration || 0) : 0;
  };

  window.seekToSec = function (sec) {
    const s = Math.max(0, Number(sec || 0));
    const prevPos = Number(window.__pmRealTimeSec?.() || lastPos || 0);
    const dur = Number(window.__pmRealDurSec?.() || 0);
    const curTr = window.state?.queue?.[window.state?.currentIndex];
    if (prevPos - s > 4.0 && curTr) {
      window.sendEvent?.('seek_back', curTr, { play_id: curTr.playId || '', position_sec: s, duration_sec: dur });
    }
    lastPos = s;
    if (window.__pmUsingNativePlayer) {
      window.__pmNativeState.posSec = s;
      fetch('/api/native-player/cmd', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cmd: 'seek', seek_ms: Math.round(s * 1000) })
      }).catch(() => {});
      return;
    }
    try { if (typeof ytReady !== 'undefined' && ytReady && ytPlayer?.seekTo) ytPlayer.seekTo(s, true); } catch {}
    const a = document.querySelector('audio');
    if (a && a.src) try { a.currentTime = s; } catch {}
  };

  async function loadBeatsForTrack(tr) {
    if (!tr || !tr.id) return;
    if (window.__pmTrackBeatsVid === tr.id && window.__pmTrackBeats) return;
    window.__pmTrackBeatsVid = tr.id;
    window.__pmTrackBeats = null;
    try {
      const q = new URLSearchParams({ id: tr.id, artist: tr.artist || '', title: tr.title || '', url: tr.audioUrl || '' });
      const r = await fetch('/api/track-beats?' + q.toString());
      if (r.ok) {
        const d = await r.json();
        if (window.__pmTrackBeatsVid === tr.id && d && (d.spec_b64 || d.beats)) {
          window.__pmTrackBeats = d;
          window.dispatchEvent(new CustomEvent('pm-beats-ready', { detail: d }));
        }
      }
    } catch {}
  }
  window.__loadBeatsForTrack = loadBeatsForTrack;

  const isAndroidApk = Boolean(window.PulseNative);

  const origPQI_N = window.playQueueIndex;
  window.playQueueIndex = function (idx) {
    const tr = window.state?.queue?.[idx];
    if (!tr) return origPQI_N.apply(this, arguments);

    loadBeatsForTrack(tr);

    if (isAndroidApk) {
      const prevOut = (window.state?.currentIndex >= 0) ? window.__reportPreviousOutcome?.() : null;
      const seq = ++lastNativeCmdSeq;
      const playUrl = tr.audioUrl
        ? ('http://127.0.0.1:8000' + tr.audioUrl)
        : ('http://127.0.0.1:8000/api/yt-audio?id=' + encodeURIComponent(tr.id));

      window.__pmUsingNativePlayer = true;
      window.__pmNativeState.active = true;
      window.__pmNativeState.prepared = false;
      window.__pmNativeState.playing = true;
      window.__pmNativeState.posSec = 0;
      window.__pmNativeState.syncedAtMs = performance.now();
      window.__pmNativeState.durSec = 0;
      window.__pmNativeState.vid = tr.id;

      // Zatrzymaj WebView IFrame/HTML5 audio, ale zamelduj analize/telemetrie
      try { if (window.ytPlayer?.pauseVideo) window.ytPlayer.pauseVideo(); } catch {}
      document.querySelectorAll('audio').forEach(a => { try { a.pause(); } catch {} });

      window.state.currentIndex = idx;
      window.state.isPlaying = true;
      if (typeof window.__tagQueueTrack === 'function') window.__tagQueueTrack(tr, tr.origin || 'playlist');
      tr._outcomeReported = false;
      if (!tr.playId || tr._playStartedOnce) tr.playId = 'p_' + Date.now();
      tr._playStartedOnce = true;
      window.sendEvent?.('play_start', tr, { play_id: tr.playId, position_sec: 0, duration_sec: 0 });

      ['p-cover', 'm-cover', 'np-cover'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.src = window.getProxyThumb ? window.getProxyThumb(tr) : (tr.thumb || '/icon-192.png');
      });
      ['p-title', 'm-title', 'np-title'].forEach(id => { const el = document.getElementById(id); if (el) el.textContent = tr.title || ''; });
      ['p-artist', 'm-artist', 'np-artist'].forEach(id => { const el = document.getElementById(id); if (el) el.textContent = tr.artist || ''; });

      if (typeof window.updatePlayIcons === 'function') window.updatePlayIcons();
      window.render?.();
      window.dispatchEvent(new CustomEvent('pm-np-sync'));

      fetch('/api/native-player/cmd', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cmd: 'play',
          vid: tr.id,
          url: playUrl,
          title: tr.title || 'NextMusic',
          artist: tr.artist || '',
          thumb: window.getProxyThumb ? window.getProxyThumb(tr) : (tr.thumb || ''),
          volume: tr.target_volume ? (tr.target_volume / 100.0) : 0.85
        })
      }).catch(() => {});

      if (window.__shouldRefreshTailForSkip?.(prevOut)) {
        window.fetchAiRecommendations?.({ replaceAiTail: true, skipTrigger: prevOut.eventType, rejectedId: prevOut.track?.id || '' });
      } else {
        const tailLeft = (window.state.queue?.length || 0) - 1 - idx;
        if (tailLeft <= 2) {
          window.fetchAiRecommendations?.({ replaceAiTail: false, skipTrigger: 'prefetch' });
        }
      }
      return;
    }

    window.__pmUsingNativePlayer = false;
    window.__pmNativeState.active = false;
    return origPQI_N.apply(this, arguments);
  };

  window.__onNativePlayerError = function () {
    const idx = window.state?.currentIndex;
    const tr = window.state?.queue?.[idx];
    if (!tr || !window.__pmUsingNativePlayer) return;
    window.__pmUsingNativePlayer = false;
    window.__pmNativeState.active = false;
    fetch('/api/native-player/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cmd: 'stop' }) }).catch(() => {});
    if (tr.audioUrl) {
      origPQI_N.call(window, idx);
    } else if (typeof ytReady !== 'undefined' && ytReady && ytPlayer) {
      ytPlayer.loadVideoById(tr.id);
    }
  };

  window.__onNativePlayerEnded = function () {
    if (!window.__pmUsingNativePlayer) return;
    const tr = window.state?.queue?.[window.state?.currentIndex];
    if (tr && !tr._outcomeReported) {
      tr._outcomeReported = true;
      window.sendEvent?.('complete', tr, { play_id: tr.playId || '', position_sec: window.__pmNativeState.durSec || 180, duration_sec: window.__pmNativeState.durSec || 180 });
    }
    window.nextTrack?.();
  };

  const origTogglePlayN = window.togglePlay;
  window.togglePlay = function () {
    if (window.__pmUsingNativePlayer) {
      const next = !window.__pmNativeState.playing;
      window.__pmNativeState.playing = next;
      window.state.isPlaying = next;
      if (typeof window.updatePlayIcons === 'function') window.updatePlayIcons();
      window.dispatchEvent(new CustomEvent('pm-np-sync'));
      fetch('/api/native-player/cmd', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cmd: next ? 'resume' : 'pause' })
      }).catch(() => {});
      return;
    }
    return origTogglePlayN.apply(this, arguments);
  };

  const origSeekPctN = window.seekToPct;
  window.seekToPct = function (pct) {
    if (window.__pmUsingNativePlayer) {
      const dur = Number(window.__pmNativeState.durSec || 0);
      if (dur > 0) window.seekToSec((pct / 100) * dur);
      return;
    }
    return origSeekPctN.apply(this, arguments);
  };

  // Synchronizacja postepu z natywnego MediaPlayer + Live Visualizer FFT + historia YT Music
  let lastYtmHistVid = '';
  setInterval(async () => {
    if (!window.__pmUsingNativePlayer) return;
    try {
      const r = await fetch('/api/native-player/state');
      if (!r.ok) return;
      const d = await r.json();
      if (!d.native_active) return;
      const ns = window.__pmNativeState;
      ns.prepared = Boolean(d.prepared);
      ns.playing = Boolean(d.playing);
      ns.posSec = (d.pos_ms || 0) / 1000.0;
      ns.syncedAtMs = performance.now();
      ns.durSec = (d.dur_ms || 0) / 1000.0;
      ns.hasVis = Boolean(d.has_vis);
      if (Array.isArray(d.fft16)) ns.fft16 = d.fft16;
      ns.bass = Number(d.bass || 0);

      if (window.state.isPlaying !== ns.playing) {
        window.state.isPlaying = ns.playing;
        if (typeof window.updatePlayIcons === 'function') window.updatePlayIcons();
      }
      if (!window.state.isSeeking && ns.durSec > 0) {
        const pct = (ns.posSec / ns.durSec) * 100;
        const mf = document.getElementById('m-progress-fill');
        if (mf) mf.style.width = pct + '%';
        ['time-curr', 'np-curr'].forEach(id => { const el = document.getElementById(id); if (el) el.textContent = formatTime(ns.posSec); });
        ['time-total', 'np-total'].forEach(id => { const el = document.getElementById(id); if (el) el.textContent = formatTime(ns.durSec); });
      }
      if (ns.playing && ns.posSec >= 10 && d.vid && d.vid !== lastYtmHistVid) {
        lastYtmHistVid = d.vid;
        const cookies = window.PulseNative?.getYtCookies?.() || '';
        if (cookies) {
          fetch('/api/ytm-history/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ video_id: d.vid, watch_sec: ns.posSec, cookies })
          }).catch(() => {});
        }
      }
    } catch {}
  }, 320);

  // Rowniez dla trybu IFrame zglaszaj do YT Music History po 10s
  setInterval(() => {
    if (window.__pmUsingNativePlayer) return;
    const tr = window.state?.queue?.[window.state?.currentIndex];
    const sec = window.__pmRealTimeSec();
    if (window.state?.isPlaying && tr?.id && !tr.id.startsWith('local_') && sec >= 10 && tr.id !== lastYtmHistVid) {
      lastYtmHistVid = tr.id;
      const cookies = window.PulseNative?.getYtCookies?.() || '';
      if (cookies) {
        fetch('/api/ytm-history/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ video_id: tr.id, watch_sec: sec, cookies })
        }).catch(() => {});
      }
    }
  }, 2000);

  // P1 #30: klient federated learning - co 6h push lokalnego b, co 6h pull+blend.
  (function () {
    const FED_KEY = 'pm_fed_last_v1';
    async function fedSync() {
      try {
        const last = Number(localStorage.getItem(FED_KEY) || 0);
        if (Date.now() - last < 6 * 3600 * 1000) return;
        const r = await fetch('/api/bandit-stats');
        if (!r.ok) return;
        const stats = await r.json();
        const nArms = Number(stats.bandit_arms || 0);
        if (nArms <= 0) return;
        const pulls = stats.bandit_pulls || [];
        const push = await fetch('/api/federated/push', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ n_arms: nArms, b: stats.bandit_b || [], pulls })
        });
        if (push.ok) {
          await fetch('/api/federated/blend', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
          localStorage.setItem(FED_KEY, String(Date.now()));
        }
      } catch {}
    }
    setTimeout(fedSync, 5000);
    setInterval(fedSync, 60 * 60 * 1000);
  })();

  window.__onYtMusicCookiesReady = function () {
    window.showToast?.(window.__t?.('Połączono historię YT Music!', 'YT Music history connected!') || 'Połączono historię YT Music!');
    window.dispatchEvent(new Event('pm-view-sync'));
  };
})();
