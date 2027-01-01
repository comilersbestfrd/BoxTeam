/* =========================================================
   BOX DRAFT — Interactive Engine
   Pure Vanilla JS • Zero Dependencies • Unbiased Randomness
========================================================= */

(() => {
  'use strict';

  const STORAGE_KEY = 'boxdraft_state_v1';
  const DEMO_PLAYERS = [
    'Aarav', 'Rohan', 'Kabir', 'Vivaan', 'Zain',
    'Ishaan', 'Dev', 'Karan', 'Nikhil', 'Arjun'
  ];

  const AVATAR_PALETTE = [
    '#b8ff2e', '#ff4d6d', '#ffd166', '#4cc9f0', '#a78bfa',
    '#2dd4bf', '#fb923c', '#f472b6', '#84cc16', '#38bdf8'
  ];

  // ---------- Default State ----------
  const defaultState = () => ({
    step: 'lobby',           // lobby | roster | captains | coin | draft | summary
    draftMode: 'standard',   // standard (A-B-A-B) | snake (A-B-B-A)
    soundEnabled: true,
    box: {                   // Private room for Netlify/P2P live viewer sync
      code: null,            // e.g. 'K7M4P9'
      key: null,             // Secret Admin-generated viewer access key
      name: ''               // optional friendly name
    },
    players: [],             // Array of { id, name, color }
    teamNames: { A: 'TEAM VOLT', B: 'TEAM BLAZE' },
    captains: { A: null, B: null }, // player objects
    firstTurn: null,         // 'A' | 'B'
    coinRotation: 0,
    pool: [],                // remaining players
    teams: { A: [], B: [] }, // drafted players (excluding captain)
    pickIndex: 0,
    totalPicks: 0,
    matchToss: {             // independent Bat/Bowl toss (keeps lineup intact!)
      winner: null,          // 'A' | 'B' | null
      decision: null,        // 'BAT' | 'BOWL' | null
      rotation: 0
    }
  });

  let state = loadState();
  let isAnimating = false;
  let autoDraftActive = false;

  // ---------- Live Viewer / Broadcast Mode (PeerJS + Local SSE) ----------
  const urlParams = new URLSearchParams(window.location.search);
  const URL_BOX_CODE = (urlParams.get('box') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const URL_BOX_KEY = (urlParams.get('key') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const IS_VIEWER =
    /^\/(viewer|watch)\/?$/i.test(window.location.pathname) ||
    urlParams.get('mode') === 'viewer';
  let lastFxId = null;
  let broadcastTimer = null;
  let pendingFx = null;

  // PeerJS (WebRTC P2P — works directly on static Netlify with zero backend!)
  const PEER_PREFIX = 'boxteam-draft-';
  let hostPeer = null;
  let hostConnections = new Set();
  let viewerPeer = null;
  let viewerConn = null;
  let viewerReconnectTimer = null;

  function generateCode(len = 6) {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = '';
    for (let i = 0; i < len; i++) {
      out += chars[randomInt(chars.length)];
    }
    return out;
  }

  function generateBoxCode() {
    return generateCode(6);
  }

  function generateViewerKey() {
    return generateCode(10);
  }

  function getViewerShareUrl(code = state.box?.code, key = state.box?.key) {
    const base = window.location.origin + window.location.pathname.replace(/\/(viewer|watch)\/?$/i, '/');
    if (code && key) return `${base}?box=${encodeURIComponent(code)}&key=${encodeURIComponent(key)}&mode=viewer`;
    if (code) return `${base}?box=${encodeURIComponent(code)}&mode=viewer`;
    return `${base}viewer`;
  }

  function updateHostWatcherUI() {
    const count = hostConnections.size;
    if (els.hostWatcherCount) {
      els.hostWatcherCount.textContent = String(count);
      els.hostWatcherCount.classList.toggle('hidden', count === 0 && !state.box?.code);
    }
    if (els.modalWatchersCount) {
      els.modalWatchersCount.textContent = String(count);
    }
  }

  function setHostPeerStatus(text, cls = '') {
    if (!els.hostPeerStatus) return;
    els.hostPeerStatus.textContent = text;
    els.hostPeerStatus.className = 'box-conn-status' + (cls ? ` ${cls}` : '');
  }

  function destroyHostPeer() {
    hostConnections.forEach((c) => {
      try { c.close(); } catch (_) {}
    });
    hostConnections.clear();
    if (hostPeer) {
      try { hostPeer.destroy(); } catch (_) {}
      hostPeer = null;
    }
    updateHostWatcherUI();
  }

  function initHostPeer(code) {
    if (IS_VIEWER || !code) return;
    if (typeof window.Peer !== 'function') {
      // PeerJS CDN may still be loading (defer)
      setHostPeerStatus('● Loading live room engine...');
      setTimeout(() => {
        if (state.box?.code === code && !hostPeer) initHostPeer(code);
      }, 400);
      return;
    }

    destroyHostPeer();
    setHostPeerStatus('● Connecting live room...');
    const peerId = `${PEER_PREFIX}${code}`;
    try {
      hostPeer = new window.Peer(peerId);
    } catch (_) {
      setHostPeerStatus('● Live P2P unavailable in this browser', 'error');
      return;
    }

    hostPeer.on('open', () => {
      setHostPeerStatus('● Live room online — ready for viewers', 'online');
      updateHostWatcherUI();
    });

    hostPeer.on('connection', (conn) => {
      let authorized = false;
      const authTimeout = setTimeout(() => {
        if (!authorized) {
          try {
            conn.send({ error: 'ACCESS_DENIED', message: 'Valid viewer link required.' });
            conn.close();
          } catch (_) {}
        }
      }, 4500);

      conn.on('data', (msg) => {
        if (authorized) return;
        if (msg && msg.type === 'auth' && state.box?.key && msg.key === state.box.key) {
          authorized = true;
          clearTimeout(authTimeout);
          hostConnections.add(conn);
          updateHostWatcherUI();
          try {
            conn.send({ state, fx: null });
          } catch (_) {}
        } else {
          clearTimeout(authTimeout);
          try {
            conn.send({ error: 'ACCESS_DENIED', message: 'Invalid or expired viewer link.' });
            conn.close();
          } catch (_) {}
        }
      });

      conn.on('close', () => {
        clearTimeout(authTimeout);
        if (authorized) {
          hostConnections.delete(conn);
          updateHostWatcherUI();
        }
      });
      conn.on('error', () => {
        clearTimeout(authTimeout);
        if (authorized) {
          hostConnections.delete(conn);
          updateHostWatcherUI();
        }
      });
    });

    hostPeer.on('error', (err) => {
      if (err && err.type === 'unavailable-id') {
        setHostPeerStatus('● Box code already open in another tab', 'error');
      } else {
        setHostPeerStatus('● Reconnecting live room...', 'error');
      }
    });
  }

  function sendToPeerViewers(payload) {
    if (!hostConnections.size) return;
    hostConnections.forEach((conn) => {
      if (conn.open) {
        try {
          conn.send(payload);
        } catch (_) {}
      }
    });
  }

  function connectViewerPeer(code) {
    const badge = document.getElementById('viewerLiveBadge');
    const text = document.getElementById('viewerLiveText');
    if (badge) badge.classList.remove('hidden');

    const setConn = (ok, label) => {
      if (!badge || !text) return;
      badge.classList.toggle('connected', ok);
      text.textContent = label || (ok ? `LIVE • ${code}` : 'CONNECTING...');
    };

    if (!URL_BOX_KEY) {
      setConn(false, '🔒 KEY REQUIRED');
      showToast('Private box! Open the exact viewer link shared by the admin.');
      return;
    }

    if (typeof window.Peer !== 'function') {
      setConn(false, 'LOADING...');
      setTimeout(() => connectViewerPeer(code), 350);
      return;
    }

    clearTimeout(viewerReconnectTimer);
    if (viewerPeer) {
      try { viewerPeer.destroy(); } catch (_) {}
      viewerPeer = null;
    }

    let accessDenied = false;
    setConn(false, `VERIFYING ${code}...`);
    viewerPeer = new window.Peer();

    viewerPeer.on('open', () => {
      viewerConn = viewerPeer.connect(`${PEER_PREFIX}${code}`, { reliable: true });

      viewerConn.on('open', () => {
        try {
          viewerConn.send({ type: 'auth', key: URL_BOX_KEY });
        } catch (_) {}
      });

      viewerConn.on('data', (payload) => {
        if (payload && payload.error === 'ACCESS_DENIED') {
          accessDenied = true;
          clearTimeout(viewerReconnectTimer);
          setConn(false, '🔒 ACCESS DENIED');
          showToast(payload.message || 'Invalid or expired viewer link.');
          return;
        }
        setConn(true, `LIVE • ${code}`);
        if (payload?.fx?.id && lastFxId === null && !state.players?.length) {
          lastFxId = payload.fx.id;
        }
        applyViewerPayload(payload);
      });

      viewerConn.on('close', () => {
        if (accessDenied) return;
        setConn(false, 'RECONNECTING...');
        viewerReconnectTimer = setTimeout(() => connectViewerPeer(code), 2500);
      });

      viewerConn.on('error', () => {
        if (accessDenied) return;
        setConn(false, 'WAITING HOST...');
      });
    });

    viewerPeer.on('error', () => {
      if (accessDenied) return;
      setConn(false, 'WAITING HOST...');
      viewerReconnectTimer = setTimeout(() => connectViewerPeer(code), 3500);
    });
  }

  if (IS_VIEWER) {
    document.body.classList.add('viewer-mode');
    document.title = URL_BOX_CODE
      ? `BOX DRAFT — Live Box ${URL_BOX_CODE}`
      : 'BOX DRAFT — LIVE VIEWER';
  }

  function broadcastState(fx = null) {
    if (IS_VIEWER) return;
    if (fx) {
      pendingFx = {
        ...fx,
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
      };
    }
    clearTimeout(broadcastTimer);
    broadcastTimer = setTimeout(() => {
      const payload = { state, fx: pendingFx };
      pendingFx = null;

      // 1) Push live over PeerJS WebRTC (works on Netlify & across internet!)
      sendToPeerViewers(payload);

      // 2) Also push to local Python server if running locally
      if (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost' || window.location.protocol === 'http:') {
        fetch('/api/state', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }).catch(() => {});
      }
    }, fx ? 0 : 80);
  }

  function applyViewerPayload(payload) {
    if (!payload || !payload.state) return;
    const prevPoolLen = state.pool?.length || 0;
    const prevStep = state.step;
    state = {
      ...defaultState(),
      ...payload.state,
      teamNames: { ...defaultState().teamNames, ...(payload.state.teamNames || {}) },
      captains: { ...defaultState().captains, ...(payload.state.captains || {}) },
      teams: { A: payload.state.teams?.A || [], B: payload.state.teams?.B || [] },
      matchToss: { ...defaultState().matchToss, ...(payload.state.matchToss || {}) }
    };
    render();

    const fx = payload.fx;
    if (fx && fx.id && fx.id !== lastFxId) {
      lastFxId = fx.id;
      if (fx.type === 'match_toss_result' || fx.type === 'match_toss_decision') {
        const theme = fx.theme || 'gold';
        sfx.slam();
        sfx.reveal(theme === 'volt');
        triggerFlash(theme);
        triggerShockwave(theme);
        triggerShake();
        showHypeCallout(fx.text || 'MATCH TOSS!', theme);
        launchConfetti(80, theme === 'volt' ? ['#b8ff2e', '#ffffff', '#ffd166'] : ['#ff4d6d', '#ffffff', '#ffd166']);
      } else if (fx.type === 'captain_lock') {
        sfx.slam();
        sfx.lock();
        triggerFlash('gold');
        triggerShockwave('gold');
        triggerShake();
        showHypeCallout(fx.text || 'CAPTAINS LOCKED!', 'gold');
        launchConfetti(80, ['#b8ff2e', '#ff4d6d', '#ffd166', '#ffffff']);
        launchCannons(['#b8ff2e', '#ff4d6d', '#ffd166'], 32);
      } else if (fx.type === 'coin_result') {
        const theme = fx.theme || 'volt';
        sfx.slam();
        sfx.reveal(theme === 'volt');
        triggerFlash(theme);
        triggerShockwave(theme);
        triggerShake();
        showHypeCallout(fx.text || 'FIRST PICK!', theme);
        launchConfetti(90, theme === 'volt' ? ['#b8ff2e', '#ffffff', '#ffd166'] : ['#ff4d6d', '#ffffff', '#ffd166']);
        launchCannons(theme === 'volt' ? ['#b8ff2e', '#ffd166'] : ['#ff4d6d', '#ffd166'], 34);
      } else if (fx.type === 'pull_reveal') {
        const theme = fx.theme || 'volt';
        els.mysterySlot.classList.remove('rolling', 'revealed-volt', 'revealed-blaze');
        void els.mysterySlot.offsetWidth;
        els.mysterySlot.classList.add(theme === 'volt' ? 'revealed-volt' : 'revealed-blaze');
        els.mysteryAvatar.textContent = fx.initials || '?';
        els.mysteryName.textContent = fx.name || 'DRAFTED!';
        els.mysterySub.textContent = fx.sub || '';
        sfx.slam();
        sfx.reveal(theme === 'volt');
        triggerFlash(theme);
        triggerShockwave(theme);
        triggerShake();
        showHypeCallout(fx.text || 'DRAFTED!', theme);
        launchConfetti(50, theme === 'volt' ? ['#b8ff2e', '#ffffff'] : ['#ff4d6d', '#ffffff']);
        popElement(theme === 'volt' ? els.draftCountA : els.draftCountB);
      } else if (fx.type === 'draft_complete') {
        sfx.fanfare();
        triggerFlash('gold');
        triggerShockwave('gold');
        showHypeCallout('SQUADS LOCKED! GAME ON', 'gold');
        launchConfetti(140);
        launchCannons(['#b8ff2e', '#ff4d6d', '#ffd166', '#ffffff'], 60);
      }
    } else if (prevStep !== state.step || prevPoolLen !== (state.pool?.length || 0)) {
      if (state.step === 'draft' && state.teams.A.length + state.teams.B.length === 0) {
        els.mysteryAvatar.textContent = '?';
        els.mysteryName.textContent = 'WAITING FOR PULL';
        els.mysterySub.textContent = 'Watching host live...';
      }
    }
  }

  function connectViewerStream() {
    if (URL_BOX_CODE) {
      connectViewerPeer(URL_BOX_CODE);
      return;
    }

    const badge = document.getElementById('viewerLiveBadge');
    const text = document.getElementById('viewerLiveText');
    if (badge) badge.classList.remove('hidden');

    const setConn = (ok) => {
      if (!badge || !text) return;
      badge.classList.toggle('connected', ok);
      text.textContent = ok ? 'LIVE VIEWER' : 'RECONNECTING...';
    };

    // Initial hydration
    fetch('/api/state', { cache: 'no-store' })
      .then((r) => r.json())
      .then((data) => {
        if (data?.fx?.id) lastFxId = data.fx.id; // don't replay stale FX on initial load
        applyViewerPayload(data);
      })
      .catch(() => {});

    if (window.EventSource) {
      const es = new EventSource('/api/stream');
      es.onopen = () => setConn(true);
      es.onmessage = (evt) => {
        setConn(true);
        try {
          applyViewerPayload(JSON.parse(evt.data));
        } catch (_) {}
      };
      es.onerror = () => setConn(false);
    } else {
      setInterval(() => {
        fetch('/api/state', { cache: 'no-store' })
          .then((r) => r.json())
          .then((data) => {
            setConn(true);
            applyViewerPayload(data);
          })
          .catch(() => setConn(false));
      }, 1000);
    }
  }

  // ---------- Secure Unbiased Random Helpers ----------
  function randomInt(max) {
    if (max <= 0) return 0;
    if (window.crypto && window.crypto.getRandomValues) {
      const arr = new Uint32Array(1);
      window.crypto.getRandomValues(arr);
      return arr[0] % max;
    }
    return Math.floor(Math.random() * max);
  }

  function shuffle(array) {
    const copy = array.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function getInitials(name) {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function shortId() {
    return 'p_' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
  }

  // ---------- Persistence ----------
  function saveState(fx = null) {
    if (IS_VIEWER) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {
      // Ignore storage quota errors
    }
    broadcastState(fx);
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      return {
        ...defaultState(),
        ...parsed,
        teamNames: { ...defaultState().teamNames, ...(parsed.teamNames || {}) },
        captains: { ...defaultState().captains, ...(parsed.captains || {}) },
        teams: { A: parsed.teams?.A || [], B: parsed.teams?.B || [] },
        matchToss: { ...defaultState().matchToss, ...(parsed.matchToss || {}) },
        box: { ...defaultState().box, ...(parsed.box || {}) }
      };
    } catch (_) {
      return defaultState();
    }
  }

  // ---------- Web Audio SFX Engine ----------
  let audioCtx = null;

  function ensureAudio() {
    if (!state.soundEnabled) return null;
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) audioCtx = new Ctx();
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function playTone(freq, duration = 0.08, type = 'triangle', volume = 0.08, delay = 0) {
    const ctx = ensureAudio();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  const sfx = {
    add() {
      playTone(520, 0.06, 'sine', 0.06);
      playTone(760, 0.09, 'sine', 0.06, 0.04);
    },
    tick(pitch = 380) {
      playTone(pitch, 0.035, 'square', 0.035);
    },
    lock() {
      playTone(440, 0.12, 'triangle', 0.1);
      playTone(660, 0.14, 'triangle', 0.1, 0.07);
      playTone(880, 0.25, 'sine', 0.1, 0.14);
    },
    coinFlip() {
      playTone(1200, 0.08, 'sine', 0.09);
      playTone(1650, 0.1, 'sine', 0.07, 0.05);
      for (let i = 0; i < 6; i++) {
        playTone(900 + i * 95, 0.04, 'triangle', 0.03, 0.2 + i * 0.16);
      }
    },
    reveal(isVolt) {
      const base = isVolt ? 523.25 : 440;
      playTone(base, 0.12, 'triangle', 0.1);
      playTone(base * 1.25, 0.14, 'triangle', 0.1, 0.06);
      playTone(base * 1.5, 0.28, 'sine', 0.11, 0.12);
    },
    fanfare() {
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
        playTone(freq, 0.28, 'triangle', 0.09, i * 0.09);
      });
    },
    slam() {
      const ctx = ensureAudio();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(140, now);
      osc.frequency.exponentialRampToValueAtTime(38, now + 0.26);
      gain.gain.setValueAtTime(0.22, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.3);
    }
  };

  // ---------- Ambient Reactive Arena Canvas ----------
  const ambientCanvas = document.getElementById('ambientCanvas');
  const ambientCtx = ambientCanvas ? ambientCanvas.getContext('2d') : null;
  let arenaParticles = [];
  const pointer = { x: window.innerWidth / 2, y: window.innerHeight / 2, active: false };
  const prefersReducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function resizeAmbient() {
    if (!ambientCanvas) return;
    ambientCanvas.width = window.innerWidth;
    ambientCanvas.height = window.innerHeight;
  }

  function initArenaParticles() {
    const count = window.innerWidth < 700 ? 28 : 54;
    arenaParticles = Array.from({ length: count }, () => ({
      x: Math.random() * window.innerWidth,
      y: Math.random() * window.innerHeight,
      r: 1 + Math.random() * 2.2,
      vx: (Math.random() - 0.5) * 0.42,
      vy: -0.25 - Math.random() * 0.55,
      alpha: 0.22 + Math.random() * 0.48,
      hue: Math.random() < 0.45 ? '#b8ff2e' : (Math.random() < 0.8 ? '#ff4d6d' : '#ffd166')
    }));
  }

  function animateAmbient() {
    if (!ambientCtx || prefersReducedMotion) return;
    const w = ambientCanvas.width;
    const h = ambientCanvas.height;
    ambientCtx.clearRect(0, 0, w, h);

    for (const p of arenaParticles) {
      p.x += p.vx;
      p.y += p.vy;

      // Subtle mouse repulsion
      if (pointer.active) {
        const dx = p.x - pointer.x;
        const dy = p.y - pointer.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 130 && dist > 1) {
          const force = (130 - dist) / 130 * 0.65;
          p.x += (dx / dist) * force;
          p.y += (dy / dist) * force;
        }
      }

      if (p.y < -10) {
        p.y = h + 10;
        p.x = Math.random() * w;
      }
      if (p.x < -10) p.x = w + 10;
      if (p.x > w + 10) p.x = -10;

      ambientCtx.beginPath();
      ambientCtx.globalAlpha = p.alpha;
      ambientCtx.fillStyle = p.hue;
      ambientCtx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ambientCtx.fill();
    }

    ambientCtx.globalAlpha = 1;
    requestAnimationFrame(animateAmbient);
  }

  if (ambientCanvas) {
    resizeAmbient();
    initArenaParticles();
    window.addEventListener('resize', () => {
      resizeAmbient();
      initArenaParticles();
    });
    window.addEventListener('pointermove', (e) => {
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.active = true;
    }, { passive: true });
    animateAmbient();
  }

  // ---------- Impact FX Helpers (Flash / Shockwave / Shake / Callout / Mood) ----------
  const appShellEl = document.querySelector('.app-shell');
  const screenFlashEl = document.getElementById('screenFlash');
  const shockwaveLayerEl = document.getElementById('shockwaveLayer');
  const hypeCalloutEl = document.getElementById('hypeCallout');
  const draftProgressFillEl = document.getElementById('draftProgressFill');
  let hypeTimer = null;

  function setMood(mood) {
    document.body.dataset.mood = mood || 'neutral';
  }

  function triggerFlash(theme = 'volt') {
    if (!screenFlashEl) return;
    screenFlashEl.className = 'screen-flash';
    void screenFlashEl.offsetWidth;
    screenFlashEl.classList.add(`flash-${theme}`);
  }

  function triggerShockwave(theme = 'volt') {
    if (!shockwaveLayerEl || prefersReducedMotion) return;
    const ring = document.createElement('span');
    ring.className = `shockwave-ring ring-${theme}`;
    shockwaveLayerEl.appendChild(ring);
    setTimeout(() => ring.remove(), 760);
  }

  function triggerShake() {
    if (!appShellEl || prefersReducedMotion) return;
    appShellEl.classList.remove('shaking');
    void appShellEl.offsetWidth;
    appShellEl.classList.add('shaking');
    setTimeout(() => appShellEl.classList.remove('shaking'), 360);
  }

  function showHypeCallout(text, theme = 'volt') {
    if (!hypeCalloutEl) return;
    hypeCalloutEl.textContent = text;
    hypeCalloutEl.className = `hype-callout hype-${theme}`;
    void hypeCalloutEl.offsetWidth;
    hypeCalloutEl.classList.add('show');
    clearTimeout(hypeTimer);
    hypeTimer = setTimeout(() => {
      hypeCalloutEl.classList.remove('show');
    }, 1300);
  }

  function popElement(el) {
    if (!el) return;
    el.classList.remove('count-pop');
    void el.offsetWidth;
    el.classList.add('count-pop');
  }

  function launchCannons(palette = ['#b8ff2e', '#ff4d6d', '#ffd166', '#ffffff'], perSide = 55) {
    const h = window.innerHeight;
    const w = window.innerWidth;
    // Left cannon
    for (let i = 0; i < perSide; i++) {
      confettiPieces.push({
        x: 20 + Math.random() * 40,
        y: h - 30,
        vx: 5 + Math.random() * 14,
        vy: -13 - Math.random() * 13,
        size: 6 + Math.random() * 7,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 0.28,
        color: palette[randomInt(palette.length)],
        life: 1,
        decay: 0.006 + Math.random() * 0.006
      });
    }
    // Right cannon
    for (let i = 0; i < perSide; i++) {
      confettiPieces.push({
        x: w - 20 - Math.random() * 40,
        y: h - 30,
        vx: -(5 + Math.random() * 14),
        vy: -13 - Math.random() * 13,
        size: 6 + Math.random() * 7,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 0.28,
        color: palette[randomInt(palette.length)],
        life: 1,
        decay: 0.006 + Math.random() * 0.006
      });
    }
    if (!confettiRaf) animateConfetti();
  }

  // ---------- 3D Holographic Tilt Cards ----------
  function bindTiltCards() {
    if (prefersReducedMotion) return;
    document.querySelectorAll('.tilt-card').forEach((card) => {
      card.addEventListener('pointermove', (e) => {
        const rect = card.getBoundingClientRect();
        const px = (e.clientX - rect.left) / rect.width;
        const py = (e.clientY - rect.top) / rect.height;
        const rx = (0.5 - py) * 9;
        const ry = (px - 0.5) * 9;
        card.style.setProperty('--mx', `${px * 100}%`);
        card.style.setProperty('--my', `${py * 100}%`);
        card.style.setProperty('--rx', `${rx.toFixed(2)}deg`);
        card.style.setProperty('--ry', `${ry.toFixed(2)}deg`);
      });
      card.addEventListener('pointerleave', () => {
        card.style.setProperty('--rx', '0deg');
        card.style.setProperty('--ry', '0deg');
      });
    });
  }
  bindTiltCards();

  // ---------- Confetti Engine ----------
  const confettiCanvas = document.getElementById('confettiCanvas');
  const confettiCtx = confettiCanvas.getContext('2d');
  let confettiPieces = [];
  let confettiRaf = null;

  function resizeConfetti() {
    confettiCanvas.width = window.innerWidth;
    confettiCanvas.height = window.innerHeight;
  }
  window.addEventListener('resize', resizeConfetti);
  resizeConfetti();

  function launchConfetti(count = 90, palette = ['#b8ff2e', '#ff4d6d', '#ffd166', '#ffffff']) {
    for (let i = 0; i < count; i++) {
      confettiPieces.push({
        x: window.innerWidth * (0.2 + Math.random() * 0.6),
        y: window.innerHeight * 0.28 + Math.random() * 60,
        vx: (Math.random() - 0.5) * 14,
        vy: -Math.random() * 14 - 5,
        size: 6 + Math.random() * 7,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 0.24,
        color: palette[randomInt(palette.length)],
        life: 1,
        decay: 0.008 + Math.random() * 0.007
      });
    }
    if (!confettiRaf) animateConfetti();
  }

  function animateConfetti() {
    confettiCtx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height);
    confettiPieces = confettiPieces.filter((p) => p.life > 0);

    for (const p of confettiPieces) {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.34;
      p.vx *= 0.99;
      p.rot += p.vrot;
      p.life -= p.decay;

      confettiCtx.save();
      confettiCtx.globalAlpha = Math.max(0, p.life);
      confettiCtx.translate(p.x, p.y);
      confettiCtx.rotate(p.rot);
      confettiCtx.fillStyle = p.color;
      confettiCtx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size * 0.55);
      confettiCtx.restore();
    }

    if (confettiPieces.length > 0) {
      confettiRaf = requestAnimationFrame(animateConfetti);
    } else {
      confettiRaf = null;
      confettiCtx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height);
    }
  }

  // ---------- Toast ----------
  const toastEl = document.getElementById('toast');
  let toastTimer = null;

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
  }

  // ---------- DOM Cache ----------
  const els = {
    brandHomeBtn: document.getElementById('brandHomeBtn'),
    stepPills: Array.from(document.querySelectorAll('.step-pill')),
    views: {
      lobby: document.getElementById('view-lobby'),
      roster: document.getElementById('view-roster'),
      captains: document.getElementById('view-captains'),
      coin: document.getElementById('view-coin'),
      draft: document.getElementById('view-draft'),
      summary: document.getElementById('view-summary')
    },
    // Lobby & Box Share Modal
    createBoxForm: document.getElementById('createBoxForm'),
    boxNameInput: document.getElementById('boxNameInput'),
    resumeBoxBtn: document.getElementById('resumeBoxBtn'),
    resumeBoxCode: document.getElementById('resumeBoxCode'),
    joinBoxForm: document.getElementById('joinBoxForm'),
    joinBoxCodeInput: document.getElementById('joinBoxCodeInput'),
    joinBoxKeyInput: document.getElementById('joinBoxKeyInput'),
    activeBoxStrip: document.getElementById('activeBoxStrip'),
    activeBoxNameLabel: document.getElementById('activeBoxNameLabel'),
    activeBoxCodeLabel: document.getElementById('activeBoxCodeLabel'),
    openBoxShareBtn: document.getElementById('openBoxShareBtn'),
    switchBoxBtn: document.getElementById('switchBoxBtn'),
    hostWatcherCount: document.getElementById('hostWatcherCount'),
    boxShareModal: document.getElementById('boxShareModal'),
    closeBoxShareBtn: document.getElementById('closeBoxShareBtn'),
    modalBoxCode: document.getElementById('modalBoxCode'),
    modalBoxKey: document.getElementById('modalBoxKey'),
    regenViewerKeyBtn: document.getElementById('regenViewerKeyBtn'),
    hostPeerStatus: document.getElementById('hostPeerStatus'),
    modalViewerUrlInput: document.getElementById('modalViewerUrlInput'),
    modalCopyLinkBtn: document.getElementById('modalCopyLinkBtn'),
    modalWatchersCount: document.getElementById('modalWatchersCount'),
    modalNewBoxBtn: document.getElementById('modalNewBoxBtn'),
    modalStartDraftBtn: document.getElementById('modalStartDraftBtn'),
    soundToggleBtn: document.getElementById('soundToggleBtn'),
    soundOnIcon: document.getElementById('soundOnIcon'),
    soundOffIcon: document.getElementById('soundOffIcon'),
    resetAllBtn: document.getElementById('resetAllBtn'),

    // Roster
    addPlayerForm: document.getElementById('addPlayerForm'),
    playerInput: document.getElementById('playerInput'),
    playerCount: document.getElementById('playerCount'),
    rosterHint: document.getElementById('rosterHint'),
    loadSampleBtn: document.getElementById('loadSampleBtn'),
    bulkPasteBtn: document.getElementById('bulkPasteBtn'),
    clearPlayersBtn: document.getElementById('clearPlayersBtn'),
    playerGrid: document.getElementById('playerGrid'),
    modePills: Array.from(document.querySelectorAll('.mode-pill')),
    goToCaptainsBtn: document.getElementById('goToCaptainsBtn'),

    // Captains
    captainPoolTotal: document.getElementById('captainPoolTotal'),
    captainCardA: document.getElementById('captainCardA'),
    captainCardB: document.getElementById('captainCardB'),
    captainAvatarA: document.getElementById('captainAvatarA'),
    captainAvatarB: document.getElementById('captainAvatarB'),
    captainNameA: document.getElementById('captainNameA'),
    captainNameB: document.getElementById('captainNameB'),
    teamNameInputA: document.getElementById('teamNameInputA'),
    teamNameInputB: document.getElementById('teamNameInputB'),
    vsOrb: document.getElementById('vsOrb'),
    spinCaptainsBtn: document.getElementById('spinCaptainsBtn'),
    spinCaptainsLabel: document.getElementById('spinCaptainsLabel'),
    goToCoinBtn: document.getElementById('goToCoinBtn'),
    captainCandidateChips: document.getElementById('captainCandidateChips'),

    // Coin
    coinTeamALabel: document.getElementById('coinTeamALabel'),
    coinTeamBLabel: document.getElementById('coinTeamBLabel'),
    coinSideA: document.getElementById('coinSideA'),
    coinSideB: document.getElementById('coinSideB'),
    coinCaptainA: document.getElementById('coinCaptainA'),
    coinCaptainB: document.getElementById('coinCaptainB'),
    coinTeamNameA: document.getElementById('coinTeamNameA'),
    coinTeamNameB: document.getElementById('coinTeamNameB'),
    coinHeadInit: document.getElementById('coinHeadInit'),
    coinHeadSub: document.getElementById('coinHeadSub'),
    coinTailInit: document.getElementById('coinTailInit'),
    coinTailSub: document.getElementById('coinTailSub'),
    coinWrapper: document.getElementById('coinWrapper'),
    coinElement: document.getElementById('coinElement'),
    coinShadow: document.getElementById('coinShadow'),
    coinResultBanner: document.getElementById('coinResultBanner'),
    coinResultKicker: document.getElementById('coinResultKicker'),
    coinResultMain: document.getElementById('coinResultMain'),
    flipCoinBtn: document.getElementById('flipCoinBtn'),
    flipCoinLabel: document.getElementById('flipCoinLabel'),
    goToDraftBtn: document.getElementById('goToDraftBtn'),

    // Draft
    turnBanner: document.getElementById('turnBanner'),
    turnDot: document.getElementById('turnDot'),
    draftHeading: document.getElementById('draftHeading'),
    turnCaptainSub: document.getElementById('turnCaptainSub'),
    draftPickCounter: document.getElementById('draftPickCounter'),
    draftModeBadge: document.getElementById('draftModeBadge'),
    draftColA: document.getElementById('draftColA'),
    draftColB: document.getElementById('draftColB'),
    draftTeamNameA: document.getElementById('draftTeamNameA'),
    draftTeamNameB: document.getElementById('draftTeamNameB'),
    draftCapNameA: document.getElementById('draftCapNameA'),
    draftCapNameB: document.getElementById('draftCapNameB'),
    draftCountA: document.getElementById('draftCountA'),
    draftCountB: document.getElementById('draftCountB'),
    draftListA: document.getElementById('draftListA'),
    draftListB: document.getElementById('draftListB'),
    poolLeftCount: document.getElementById('poolLeftCount'),
    mysterySlot: document.getElementById('mysterySlot'),
    mysteryAvatar: document.getElementById('mysteryAvatar'),
    mysteryName: document.getElementById('mysteryName'),
    mysterySub: document.getElementById('mysterySub'),
    pullRandomBtn: document.getElementById('pullRandomBtn'),
    pullBtnLabel: document.getElementById('pullBtnLabel'),
    autoDraftBtn: document.getElementById('autoDraftBtn'),
    remainingPoolChips: document.getElementById('remainingPoolChips'),

    // Summary
    sumFirstA: document.getElementById('sumFirstA'),
    sumFirstB: document.getElementById('sumFirstB'),
    sumRoleA: document.getElementById('sumRoleA'),
    sumRoleB: document.getElementById('sumRoleB'),
    sumTeamNameA: document.getElementById('sumTeamNameA'),
    sumTeamNameB: document.getElementById('sumTeamNameB'),
    sumCountA: document.getElementById('sumCountA'),
    sumCountB: document.getElementById('sumCountB'),
    sumListA: document.getElementById('sumListA'),
    sumListB: document.getElementById('sumListB'),
    copyTeamsBtn: document.getElementById('copyTeamsBtn'),
    reDraftSameCaptainsBtn: document.getElementById('reDraftSameCaptainsBtn'),
    newCaptainsSamePlayersBtn: document.getElementById('newCaptainsSamePlayersBtn'),
    editRosterBtn: document.getElementById('editRosterBtn'),

    // Match Toss (Bat / Bowl)
    matchTossSideA: document.getElementById('matchTossSideA'),
    matchTossSideB: document.getElementById('matchTossSideB'),
    matchTossCapA: document.getElementById('matchTossCapA'),
    matchTossCapB: document.getElementById('matchTossCapB'),
    matchTossTeamA: document.getElementById('matchTossTeamA'),
    matchTossTeamB: document.getElementById('matchTossTeamB'),
    matchCoinWrapper: document.getElementById('matchCoinWrapper'),
    matchCoinElement: document.getElementById('matchCoinElement'),
    matchCoinShadow: document.getElementById('matchCoinShadow'),
    matchCoinHeadInit: document.getElementById('matchCoinHeadInit'),
    matchCoinHeadSub: document.getElementById('matchCoinHeadSub'),
    matchCoinTailInit: document.getElementById('matchCoinTailInit'),
    matchCoinTailSub: document.getElementById('matchCoinTailSub'),
    matchTossResult: document.getElementById('matchTossResult'),
    matchTossKicker: document.getElementById('matchTossKicker'),
    matchTossMain: document.getElementById('matchTossMain'),
    matchTossChoiceWrap: document.getElementById('matchTossChoiceWrap'),
    matchTossChoiceLabel: document.getElementById('matchTossChoiceLabel'),
    chooseBatBtn: document.getElementById('chooseBatBtn'),
    chooseBowlBtn: document.getElementById('chooseBowlBtn'),
    flipMatchTossBtn: document.getElementById('flipMatchTossBtn'),
    flipMatchTossLabel: document.getElementById('flipMatchTossLabel'),

    // Bulk modal
    bulkModal: document.getElementById('bulkModal'),
    bulkTextarea: document.getElementById('bulkTextarea'),
    closeBulkModalBtn: document.getElementById('closeBulkModalBtn'),
    cancelBulkBtn: document.getElementById('cancelBulkBtn'),
    confirmBulkBtn: document.getElementById('confirmBulkBtn')
  };

  // ---------- Helpers ----------
  function getCurrentTurnTeam() {
    const first = state.firstTurn || 'A';
    const second = first === 'A' ? 'B' : 'A';
    const i = state.pickIndex;
    if (state.draftMode === 'snake') {
      // 0: first, 1: second, 2: second, 3: first, 4: first, 5: second...
      const posInCycle = i % 4;
      return posInCycle === 0 || posInCycle === 3 ? first : second;
    }
    return i % 2 === 0 ? first : second;
  }

  function escapeHtml(str) {
    return str.replace(/[&<>"']/g, (m) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[m]));
  }

  // ---------- Navigation ----------
  const STEP_ORDER = ['roster', 'captains', 'coin', 'draft', 'summary'];

  function isStepUnlocked(step) {
    if (step === 'lobby') return true;
    if (step === 'roster') return IS_VIEWER || Boolean(state.box?.code) || state.players.length > 0;
    if (step === 'captains') return state.players.length >= 4;
    if (step === 'coin') return Boolean(state.captains.A && state.captains.B);
    if (step === 'draft') return Boolean(state.captains.A && state.captains.B && state.firstTurn);
    if (step === 'summary') {
      return Boolean(state.captains.A && state.captains.B && state.firstTurn && state.pool.length === 0 && state.totalPicks > 0);
    }
    return false;
  }

  function goToStep(step) {
    if (isAnimating) return;
    if (!isStepUnlocked(step)) {
      step = state.box?.code ? 'roster' : 'lobby';
    }
    state.step = step;
    saveState();
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ---------- Render Functions ----------
  function render() {
    // Sound icon
    els.soundOnIcon.classList.toggle('hidden', !state.soundEnabled);
    els.soundOffIcon.classList.toggle('hidden', state.soundEnabled);

    // Stepper
    const activeIdx = STEP_ORDER.indexOf(state.step);
    els.stepPills.forEach((pill) => {
      const s = pill.dataset.step;
      const idx = STEP_ORDER.indexOf(s);
      pill.classList.toggle('active', s === state.step);
      pill.classList.toggle('completed', idx < activeIdx && isStepUnlocked(s));
      pill.disabled = !isStepUnlocked(s);
    });

    // Active view
    Object.entries(els.views).forEach(([key, el]) => {
      if (el) el.classList.toggle('active', key === state.step);
    });

    // Active box strip & resume button
    const hasBox = Boolean(state.box?.code);
    if (els.activeBoxStrip) {
      els.activeBoxStrip.classList.toggle('hidden', IS_VIEWER || !hasBox);
      if (hasBox) {
        els.activeBoxNameLabel.textContent = state.box.name || 'BOX ROOM';
        els.activeBoxCodeLabel.textContent = state.box.code;
      }
    }
    if (els.resumeBoxBtn) {
      els.resumeBoxBtn.classList.toggle('hidden', !hasBox);
      if (hasBox && els.resumeBoxCode) els.resumeBoxCode.textContent = state.box.code;
    }
    if (els.modalBoxCode && hasBox) {
      els.modalBoxCode.textContent = state.box.code;
      if (els.modalBoxKey) els.modalBoxKey.textContent = state.box.key || '--------';
      els.modalViewerUrlInput.value = getViewerShareUrl(state.box.code, state.box.key);
    }
    updateHostWatcherUI();

    // Dynamic stadium mood
    if (state.step === 'draft' && state.pool.length > 0) {
      setMood(getCurrentTurnTeam() === 'A' ? 'volt' : 'blaze');
    } else if (state.step === 'coin' && state.firstTurn) {
      setMood(state.firstTurn === 'A' ? 'volt' : 'blaze');
    } else if (state.step === 'captains' || state.step === 'coin' || state.step === 'summary') {
      setMood('gold');
    } else {
      setMood('neutral');
    }

    renderRoster();
    renderCaptains();
    renderCoin();
    renderDraft();
    renderSummary();
  }

  function renderRoster() {
    const count = state.players.length;
    els.playerCount.textContent = count;
    els.clearPlayersBtn.classList.toggle('hidden', count === 0);
    els.goToCaptainsBtn.disabled = count < 4;

    if (count < 4) {
      els.rosterHint.textContent = `Add ${4 - count} more player${4 - count === 1 ? '' : 's'} to unlock captains`;
    } else if (count % 2 !== 0) {
      els.rosterHint.textContent = `Ready! (Odd count: one team will get +1 player)`;
    } else {
      els.rosterHint.textContent = `Perfect! ${count / 2} vs ${count / 2} balanced showdown`;
    }

    els.modePills.forEach((pill) => {
      pill.classList.toggle('active', pill.dataset.draftMode === state.draftMode);
    });

    if (count === 0) {
      els.playerGrid.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">⚡</div>
          <p class="empty-title">The box is empty</p>
          <p class="empty-sub">Add players one by one, paste a list, or hit <strong>+ Demo 10</strong> to feel the madness instantly.</p>
        </div>`;
      return;
    }

    els.playerGrid.innerHTML = state.players.map((p) => `
      <div class="player-chip" data-id="${p.id}">
        <span class="player-avatar" style="background:${p.color}">${escapeHtml(getInitials(p.name))}</span>
        <span class="player-chip-name" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</span>
        <button type="button" class="player-remove" data-remove-id="${p.id}" aria-label="Remove ${escapeHtml(p.name)}">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
        </button>
      </div>
    `).join('');
  }

  function renderCaptains() {
    els.captainPoolTotal.textContent = state.players.length;
    els.teamNameInputA.value = state.teamNames.A;
    els.teamNameInputB.value = state.teamNames.B;

    const hasCaps = Boolean(state.captains.A && state.captains.B);
    if (hasCaps) {
      els.captainAvatarA.textContent = getInitials(state.captains.A.name);
      els.captainNameA.textContent = state.captains.A.name;
      els.captainCardA.classList.add('locked');

      els.captainAvatarB.textContent = getInitials(state.captains.B.name);
      els.captainNameB.textContent = state.captains.B.name;
      els.captainCardB.classList.add('locked');

      els.spinCaptainsLabel.textContent = 'Re-Roll Captains';
      els.goToCoinBtn.classList.remove('hidden');
    } else {
      els.captainAvatarA.textContent = '?';
      els.captainNameA.textContent = 'Waiting...';
      els.captainCardA.classList.remove('locked');

      els.captainAvatarB.textContent = '?';
      els.captainNameB.textContent = 'Waiting...';
      els.captainCardB.classList.remove('locked');

      els.spinCaptainsLabel.textContent = 'Generate 2 Captains';
      els.goToCoinBtn.classList.add('hidden');
    }

    els.captainCandidateChips.innerHTML = state.players.map((p) => {
      let cls = 'mini-chip';
      if (state.captains.A?.id === p.id) cls += ' highlight-volt';
      if (state.captains.B?.id === p.id) cls += ' highlight-blaze';
      return `<span class="${cls}" data-chip-id="${p.id}">${escapeHtml(p.name)}</span>`;
    }).join('');
  }

  function renderCoin() {
    const capA = state.captains.A?.name || '—';
    const capB = state.captains.B?.name || '—';
    els.coinTeamALabel.textContent = state.teamNames.A;
    els.coinTeamBLabel.textContent = state.teamNames.B;
    els.coinCaptainA.textContent = capA;
    els.coinCaptainB.textContent = capB;
    els.coinTeamNameA.textContent = state.teamNames.A;
    els.coinTeamNameB.textContent = state.teamNames.B;

    els.coinHeadInit.textContent = state.captains.A ? getInitials(capA) : 'A';
    els.coinHeadSub.textContent = state.teamNames.A;
    els.coinTailInit.textContent = state.captains.B ? getInitials(capB) : 'B';
    els.coinTailSub.textContent = state.teamNames.B;

    els.coinElement.style.transform = `rotateY(${state.coinRotation}deg)`;

    els.coinSideA.classList.toggle('winner', state.firstTurn === 'A');
    els.coinSideB.classList.toggle('winner', state.firstTurn === 'B');

    if (state.firstTurn) {
      const isA = state.firstTurn === 'A';
      els.coinResultBanner.classList.remove('hidden', 'volt', 'blaze');
      els.coinResultBanner.classList.add(isA ? 'volt' : 'blaze');
      els.coinResultKicker.textContent = isA ? 'HEADS!' : 'TAILS!';
      els.coinResultMain.textContent = `${isA ? state.teamNames.A : state.teamNames.B} PICKS FIRST`;
      els.flipCoinLabel.textContent = 'Re-Flip Coin';
      els.goToDraftBtn.classList.remove('hidden');
    } else {
      els.coinResultBanner.classList.add('hidden');
      els.flipCoinLabel.textContent = 'Flip The Coin';
      els.goToDraftBtn.classList.add('hidden');
    }
  }

  function renderTeamList(listEl, captain, members) {
    const rows = [];
    if (captain) {
      rows.push(`
        <li class="roster-row is-captain">
          <span class="pick-idx">C</span>
          <span>${escapeHtml(captain.name)}</span>
          <span class="cap-crown">CAPTAIN</span>
        </li>
      `);
    }
    members.forEach((p, idx) => {
      rows.push(`
        <li class="roster-row">
          <span class="pick-idx">${String(idx + 1).padStart(2, '0')}</span>
          <span>${escapeHtml(p.name)}</span>
        </li>
      `);
    });
    listEl.innerHTML = rows.join('');
  }

  function renderDraft() {
    els.draftTeamNameA.textContent = state.teamNames.A;
    els.draftTeamNameB.textContent = state.teamNames.B;
    els.draftCapNameA.textContent = `C: ${state.captains.A?.name || '—'}`;
    els.draftCapNameB.textContent = `C: ${state.captains.B?.name || '—'}`;
    els.draftCountA.textContent = (state.captains.A ? 1 : 0) + state.teams.A.length;
    els.draftCountB.textContent = (state.captains.B ? 1 : 0) + state.teams.B.length;
    els.draftModeBadge.textContent = state.draftMode === 'snake' ? 'SNAKE' : 'ALT';

    renderTeamList(els.draftListA, state.captains.A, state.teams.A);
    renderTeamList(els.draftListB, state.captains.B, state.teams.B);

    const remaining = state.pool.length;
    els.poolLeftCount.textContent = remaining;
    els.draftPickCounter.textContent = `${Math.min(state.pickIndex + 1, Math.max(1, state.totalPicks))} / ${state.totalPicks}`;
    if (draftProgressFillEl) {
      const pct = state.totalPicks > 0 ? Math.min(100, (state.pickIndex / state.totalPicks) * 100) : 0;
      draftProgressFillEl.style.width = `${pct}%`;
    }

    const turnTeam = getCurrentTurnTeam();
    const isVolt = turnTeam === 'A';
    els.turnBanner.classList.toggle('turn-volt', isVolt);
    els.turnBanner.classList.toggle('turn-blaze', !isVolt);
    els.turnDot.classList.toggle('blaze', !isVolt);
    els.draftColA.classList.toggle('active-turn', isVolt && remaining > 0);
    els.draftColB.classList.toggle('active-turn', !isVolt && remaining > 0);

    if (remaining === 0 && state.totalPicks > 0) {
      els.draftHeading.textContent = 'DRAFT COMPLETE!';
      els.turnCaptainSub.textContent = 'All players have been assigned to squads.';
      els.pullRandomBtn.disabled = false;
      els.pullRandomBtn.classList.remove('btn-blaze');
      els.pullRandomBtn.classList.add('btn-volt');
      els.pullBtnLabel.textContent = 'View Final Squads';
      els.autoDraftBtn.classList.add('hidden');
    } else {
      els.draftHeading.textContent = isVolt ? state.teamNames.A : state.teamNames.B;
      const capName = isVolt ? state.captains.A?.name : state.captains.B?.name;
      els.turnCaptainSub.textContent = `${capName || 'Captain'}'s turn — random player drop!`;
      els.pullRandomBtn.classList.toggle('btn-volt', isVolt);
      els.pullRandomBtn.classList.toggle('btn-blaze', !isVolt);
      els.pullBtnLabel.textContent = remaining === 1 ? 'Assign Final Player' : 'Pull Random Player';
      els.autoDraftBtn.classList.toggle('hidden', remaining <= 1);
    }

    els.remainingPoolChips.innerHTML = remaining > 0
      ? state.pool.map((p) => `<span class="mini-chip">${escapeHtml(p.name)}</span>`).join('')
      : `<span class="hint-text">Everyone has been drafted! 🎉</span>`;
  }

  function getTeamMatchRole(teamKey) {
    const t = state.matchToss;
    if (!t || !t.winner || !t.decision) return null;
    if (t.winner === teamKey) return t.decision; // 'BAT' or 'BOWL'
    return t.decision === 'BAT' ? 'BOWL' : 'BAT';
  }

  function renderSummary() {
    els.sumTeamNameA.textContent = state.teamNames.A;
    els.sumTeamNameB.textContent = state.teamNames.B;
    els.sumFirstA.textContent = state.firstTurn === 'A' ? 'YES' : 'NO';
    els.sumFirstB.textContent = state.firstTurn === 'B' ? 'YES' : 'NO';
    els.sumCountA.textContent = (state.captains.A ? 1 : 0) + state.teams.A.length;
    els.sumCountB.textContent = (state.captains.B ? 1 : 0) + state.teams.B.length;

    renderTeamList(els.sumListA, state.captains.A, state.teams.A);
    renderTeamList(els.sumListB, state.captains.B, state.teams.B);

    // Role badges (Bat First / Bowl First)
    const roleA = getTeamMatchRole('A');
    const roleB = getTeamMatchRole('B');
    if (els.sumRoleA) {
      els.sumRoleA.classList.toggle('hidden', !roleA);
      els.sumRoleA.classList.toggle('role-bat', roleA === 'BAT');
      els.sumRoleA.classList.toggle('role-bowl', roleA === 'BOWL');
      els.sumRoleA.textContent = roleA === 'BAT' ? '🏏 BAT FIRST' : (roleA === 'BOWL' ? '🎯 BOWL FIRST' : '');
    }
    if (els.sumRoleB) {
      els.sumRoleB.classList.toggle('hidden', !roleB);
      els.sumRoleB.classList.toggle('role-bat', roleB === 'BAT');
      els.sumRoleB.classList.toggle('role-bowl', roleB === 'BOWL');
      els.sumRoleB.textContent = roleB === 'BAT' ? '🏏 BAT FIRST' : (roleB === 'BOWL' ? '🎯 BOWL FIRST' : '');
    }

    // Match Toss card
    const capA = state.captains.A?.name || '—';
    const capB = state.captains.B?.name || '—';
    if (!els.matchCoinElement) return;

    els.matchTossCapA.textContent = capA;
    els.matchTossCapB.textContent = capB;
    els.matchTossTeamA.textContent = state.teamNames.A;
    els.matchTossTeamB.textContent = state.teamNames.B;
    els.matchCoinHeadInit.textContent = state.captains.A ? getInitials(capA) : 'A';
    els.matchCoinHeadSub.textContent = state.teamNames.A;
    els.matchCoinTailInit.textContent = state.captains.B ? getInitials(capB) : 'B';
    els.matchCoinTailSub.textContent = state.teamNames.B;

    const mt = state.matchToss || { winner: null, decision: null, rotation: 0 };
    els.matchCoinElement.style.transform = `rotateY(${mt.rotation || 0}deg)`;
    els.matchTossSideA.classList.toggle('winner', mt.winner === 'A');
    els.matchTossSideB.classList.toggle('winner', mt.winner === 'B');

    if (mt.winner) {
      const isA = mt.winner === 'A';
      const winTeam = isA ? state.teamNames.A : state.teamNames.B;
      els.matchTossResult.classList.remove('hidden', 'volt', 'blaze');
      els.matchTossResult.classList.add(isA ? 'volt' : 'blaze');
      els.matchTossKicker.textContent = isA ? 'HEADS!' : 'TAILS!';
      els.matchTossMain.textContent = mt.decision
        ? `${winTeam} WON & CHOSE TO ${mt.decision} FIRST`
        : `${winTeam} WON THE TOSS!`;

      els.matchTossChoiceWrap.classList.remove('hidden');
      els.matchTossChoiceLabel.textContent = `${winTeam} captain — choose first innings:`;
      els.chooseBatBtn.classList.toggle('selected', mt.decision === 'BAT');
      els.chooseBowlBtn.classList.toggle('selected', mt.decision === 'BOWL');
      els.flipMatchTossLabel.textContent = 'Re-Flip Toss';
    } else {
      els.matchTossResult.classList.add('hidden');
      els.matchTossChoiceWrap.classList.add('hidden');
      els.flipMatchTossLabel.textContent = 'Flip Toss (Bat / Bowl)';
    }
  }

  // ---------- Roster Actions ----------
  function addPlayersFromRaw(rawText) {
    const names = rawText
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (!names.length) return 0;

    let added = 0;
    let duplicates = 0;
    const existingLower = new Set(state.players.map((p) => p.name.toLowerCase()));

    for (const name of names) {
      const clean = name.slice(0, 32);
      if (existingLower.has(clean.toLowerCase())) {
        duplicates++;
        continue;
      }
      state.players.push({
        id: shortId(),
        name: clean,
        color: AVATAR_PALETTE[state.players.length % AVATAR_PALETTE.length]
      });
      existingLower.add(clean.toLowerCase());
      added++;
    }

    if (added > 0) {
      // Invalidate downstream draft if roster changes
      state.captains = { A: null, B: null };
      state.firstTurn = null;
      state.pool = [];
      state.teams = { A: [], B: [] };
      state.pickIndex = 0;
      state.totalPicks = 0;
      sfx.add();
      saveState();
      render();
    }

    if (duplicates > 0 && added === 0) {
      showToast('That player is already in the box!');
    } else if (duplicates > 0) {
      showToast(`Added ${added} player${added === 1 ? '' : 's'} (${duplicates} duplicate${duplicates === 1 ? '' : 's'} skipped)`);
    } else if (added > 1) {
      showToast(`Added ${added} players to the box!`);
    }
    return added;
  }

  function removePlayer(id) {
    state.players = state.players.filter((p) => p.id !== id);
    state.captains = { A: null, B: null };
    state.firstTurn = null;
    state.pool = [];
    state.teams = { A: [], B: [] };
    state.pickIndex = 0;
    state.totalPicks = 0;
    saveState();
    render();
  }

  // ---------- Stage 2: Spin 2 Random Captains ----------
  function spinCaptains() {
    if (isAnimating || state.players.length < 4) return;
    isAnimating = true;

    els.spinCaptainsBtn.disabled = true;
    els.goToCoinBtn.classList.add('hidden');
    els.captainCardA.classList.remove('locked');
    els.captainCardB.classList.remove('locked');
    els.captainCardA.classList.add('spinning');
    els.captainCardB.classList.add('spinning');

    const picked = shuffle(state.players).slice(0, 2);
    const finalA = picked[0];
    const finalB = picked[1];

    const totalTicks = 22;
    let tick = 0;

    function stepSpin() {
      tick++;
      const preview = shuffle(state.players);
      els.captainAvatarA.textContent = getInitials(preview[0].name);
      els.captainNameA.textContent = preview[0].name;
      els.captainAvatarB.textContent = getInitials(preview[1].name);
      els.captainNameB.textContent = preview[1].name;

      sfx.tick(340 + tick * 18);

      // Highlight random chip
      const chipEls = els.captainCandidateChips.querySelectorAll('.mini-chip');
      chipEls.forEach((c) => c.classList.remove('highlight-volt', 'highlight-blaze'));
      const cA = els.captainCandidateChips.querySelector(`[data-chip-id="${preview[0].id}"]`);
      const cB = els.captainCandidateChips.querySelector(`[data-chip-id="${preview[1].id}"]`);
      if (cA) cA.classList.add('highlight-volt');
      if (cB) cB.classList.add('highlight-blaze');

      if (tick < totalTicks) {
        const delay = 55 + Math.pow(tick / totalTicks, 2.2) * 190;
        setTimeout(stepSpin, delay);
      } else {
        // Lock in winners
        state.captains = { A: finalA, B: finalB };
        state.firstTurn = null;
        state.teams = { A: [], B: [] };
        state.pool = shuffle(state.players.filter((p) => p.id !== finalA.id && p.id !== finalB.id));
        state.pickIndex = 0;
        state.totalPicks = state.pool.length;

        els.captainCardA.classList.remove('spinning');
        els.captainCardB.classList.remove('spinning');
        els.vsOrb.classList.remove('pop');
        void els.vsOrb.offsetWidth;
        els.vsOrb.classList.add('pop');
        els.spinCaptainsBtn.disabled = false;

        isAnimating = false;
        sfx.slam();
        sfx.lock();
        triggerFlash('gold');
        triggerShockwave('gold');
        triggerShake();
        showHypeCallout('CAPTAINS LOCKED!', 'gold');
        launchConfetti(80, ['#b8ff2e', '#ff4d6d', '#ffd166', '#ffffff']);
        launchCannons(['#b8ff2e', '#ff4d6d', '#ffd166'], 36);
        saveState({ type: 'captain_lock', text: 'CAPTAINS LOCKED!' });
        render();
        showToast(`${finalA.name} & ${finalB.name} are your captains!`);
      }
    }

    stepSpin();
  }

  // ---------- Stage 3: 3D Coin Flip ----------
  function flipCoin() {
    if (isAnimating || !state.captains.A || !state.captains.B) return;
    isAnimating = true;

    els.flipCoinBtn.disabled = true;
    els.goToDraftBtn.classList.add('hidden');
    els.coinResultBanner.classList.add('hidden');
    els.coinSideA.classList.remove('winner');
    els.coinSideB.classList.remove('winner');

    // Reset toss arc animation cleanly
    els.coinWrapper.classList.remove('bouncing');
    els.coinShadow.classList.remove('shrinking');
    void els.coinWrapper.offsetWidth;

    const winner = randomInt(2) === 0 ? 'A' : 'B'; // 0 = HEADS (A), 1 = TAILS (B)
    const targetMod = winner === 'A' ? 0 : 180;
    const currentMod = ((state.coinRotation % 360) + 360) % 360;
    const deltaMod = (targetMod - currentMod + 360) % 360;
    const extraSpins = (5 + randomInt(3)) * 360; // 5-7 full dramatic spins

    state.coinRotation += extraSpins + deltaMod;
    els.coinElement.style.transform = `rotateY(${state.coinRotation}deg)`;
    els.coinWrapper.classList.add('bouncing');
    els.coinShadow.classList.add('shrinking');

    sfx.coinFlip();

    setTimeout(() => {
      state.firstTurn = winner;
      // Prepare fresh draft pool whenever coin is flipped
      state.teams = { A: [], B: [] };
      state.pool = shuffle(
        state.players.filter((p) => p.id !== state.captains.A.id && p.id !== state.captains.B.id)
      );
      state.pickIndex = 0;
      state.totalPicks = state.pool.length;

      els.flipCoinBtn.disabled = false;
      isAnimating = false;
      const winTheme = winner === 'A' ? 'volt' : 'blaze';
      const winName = winner === 'A' ? state.teamNames.A : state.teamNames.B;
      sfx.slam();
      sfx.reveal(winner === 'A');
      triggerFlash(winTheme);
      triggerShockwave(winTheme);
      triggerShake();
      showHypeCallout(`${winner === 'A' ? 'HEADS' : 'TAILS'}! ${winName} FIRST`, winTheme);
      launchConfetti(90, winner === 'A' ? ['#b8ff2e', '#ffffff', '#ffd166'] : ['#ff4d6d', '#ffffff', '#ffd166']);
      launchCannons(winner === 'A' ? ['#b8ff2e', '#ffd166'] : ['#ff4d6d', '#ffd166'], 38);
      saveState({ type: 'coin_result', theme: winTheme, text: `${winner === 'A' ? 'HEADS' : 'TAILS'}! ${winName} FIRST` });
      render();
    }, 2420);
  }

  // ---------- Stage 4: Crazy Mystery Player Pull ----------
  function pullRandomPlayer(fastMode = false) {
    if (isAnimating) return;

    if (state.pool.length === 0) {
      goToStep('summary');
      return;
    }

    isAnimating = true;
    els.pullRandomBtn.disabled = true;
    els.autoDraftBtn.disabled = true;

    const targetTeam = getCurrentTurnTeam();
    const isVolt = targetTeam === 'A';
    const pickedIdx = randomInt(state.pool.length);
    const chosenPlayer = state.pool[pickedIdx];

    els.mysterySlot.classList.remove('revealed-volt', 'revealed-blaze');
    els.mysterySlot.classList.add('rolling');

    // If only 1 player remains, dramatic short reveal
    const totalTicks = state.pool.length === 1 ? 8 : (fastMode ? 7 : 18);
    let tick = 0;

    function stepPull() {
      tick++;
      const preview = state.pool[randomInt(state.pool.length)];
      els.mysteryAvatar.textContent = getInitials(preview.name);
      els.mysteryName.textContent = preview.name;
      els.mysterySub.textContent = isVolt
        ? `Pulling for ${state.teamNames.A}...`
        : `Pulling for ${state.teamNames.B}...`;

      sfx.tick(300 + tick * 24);

      if (tick < totalTicks) {
        const baseDelay = fastMode ? 28 : 42;
        const ramp = fastMode ? 60 : 185;
        const delay = baseDelay + Math.pow(tick / totalTicks, 2.2) * ramp;
        setTimeout(stepPull, delay);
      } else {
        // Assign chosen player to active team
        state.pool.splice(pickedIdx, 1);
        state.teams[targetTeam].push(chosenPlayer);
        state.pickIndex++;

        els.mysterySlot.classList.remove('rolling');
        void els.mysterySlot.offsetWidth;
        els.mysterySlot.classList.add(isVolt ? 'revealed-volt' : 'revealed-blaze');

        els.mysteryAvatar.textContent = getInitials(chosenPlayer.name);
        els.mysteryName.textContent = chosenPlayer.name;
        els.mysterySub.textContent = `DRAFTED TO ${isVolt ? state.teamNames.A : state.teamNames.B}!`;

        const pickTheme = isVolt ? 'volt' : 'blaze';
        sfx.slam();
        sfx.reveal(isVolt);
        triggerFlash(pickTheme);
        triggerShockwave(pickTheme);
        if (!fastMode) {
          triggerShake();
          showHypeCallout(`${isVolt ? '⚡' : '🔥'} ${chosenPlayer.name.toUpperCase()}`, pickTheme);
        }
        launchConfetti(fastMode ? 24 : 52, isVolt ? ['#b8ff2e', '#ffffff'] : ['#ff4d6d', '#ffffff']);

        isAnimating = false;
        els.pullRandomBtn.disabled = false;
        els.autoDraftBtn.disabled = false;
        saveState({
          type: 'pull_reveal',
          theme: pickTheme,
          name: chosenPlayer.name,
          initials: getInitials(chosenPlayer.name),
          sub: `DRAFTED TO ${isVolt ? state.teamNames.A : state.teamNames.B}!`,
          text: `${isVolt ? '⚡' : '🔥'} ${chosenPlayer.name.toUpperCase()}`
        });
        render();
        popElement(isVolt ? els.draftCountA : els.draftCountB);

        if (state.pool.length === 0) {
          autoDraftActive = false;
          setTimeout(() => {
            sfx.fanfare();
            triggerFlash('gold');
            triggerShockwave('gold');
            showHypeCallout('SQUADS LOCKED! GAME ON', 'gold');
            launchConfetti(140);
            launchCannons(['#b8ff2e', '#ff4d6d', '#ffd166', '#ffffff'], 65);
            state.step = 'summary';
            saveState({ type: 'draft_complete' });
            render();
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }, fastMode ? 450 : 950);
        } else if (autoDraftActive) {
          setTimeout(() => pullRandomPlayer(true), 420);
        }
      }
    }

    stepPull();
  }

  // ---------- Match Toss: Bat / Bowl (NEVER alters current lineup) ----------
  function flipMatchToss() {
    if (isAnimating || IS_VIEWER || !state.captains.A || !state.captains.B) return;
    isAnimating = true;

    if (!state.matchToss) state.matchToss = { winner: null, decision: null, rotation: 0 };

    els.flipMatchTossBtn.disabled = true;
    els.matchTossResult.classList.add('hidden');
    els.matchTossChoiceWrap.classList.add('hidden');
    els.matchTossSideA.classList.remove('winner');
    els.matchTossSideB.classList.remove('winner');

    els.matchCoinWrapper.classList.remove('bouncing');
    els.matchCoinShadow.classList.remove('shrinking');
    void els.matchCoinWrapper.offsetWidth;

    const winner = randomInt(2) === 0 ? 'A' : 'B';
    const targetMod = winner === 'A' ? 0 : 180;
    const currentMod = ((state.matchToss.rotation % 360) + 360) % 360;
    const deltaMod = (targetMod - currentMod + 360) % 360;
    const extraSpins = (5 + randomInt(3)) * 360;

    state.matchToss.rotation += extraSpins + deltaMod;
    els.matchCoinElement.style.transform = `rotateY(${state.matchToss.rotation}deg)`;
    els.matchCoinWrapper.classList.add('bouncing');
    els.matchCoinShadow.classList.add('shrinking');

    sfx.coinFlip();

    setTimeout(() => {
      state.matchToss.winner = winner;
      state.matchToss.decision = null; // let winner choose Bat or Bowl
      els.flipMatchTossBtn.disabled = false;
      isAnimating = false;

      const winTheme = winner === 'A' ? 'volt' : 'blaze';
      const winName = winner === 'A' ? state.teamNames.A : state.teamNames.B;
      sfx.slam();
      sfx.reveal(winner === 'A');
      triggerFlash(winTheme);
      triggerShockwave(winTheme);
      triggerShake();
      showHypeCallout(`${winName} WON TOSS!`, winTheme);
      launchConfetti(75, winner === 'A' ? ['#b8ff2e', '#ffffff', '#ffd166'] : ['#ff4d6d', '#ffffff', '#ffd166']);
      saveState({ type: 'match_toss_result', theme: winTheme, text: `${winName} WON TOSS!` });
      renderSummary();
    }, 2420);
  }

  function setMatchTossDecision(decision) {
    if (IS_VIEWER || !state.matchToss?.winner) return;
    state.matchToss.decision = decision; // 'BAT' | 'BOWL'
    const winner = state.matchToss.winner;
    const winTheme = winner === 'A' ? 'volt' : 'blaze';
    const winName = winner === 'A' ? state.teamNames.A : state.teamNames.B;
    sfx.lock();
    triggerFlash(winTheme);
    showHypeCallout(`${winName} CHOSE ${decision}!`, winTheme);
    launchConfetti(60, winner === 'A' ? ['#b8ff2e', '#ffffff', '#ffd166'] : ['#ff4d6d', '#ffffff', '#ffd166']);
    saveState({ type: 'match_toss_decision', theme: winTheme, text: `${winName} CHOSE ${decision}!` });
    renderSummary();
  }

  // ---------- Summary Copy ----------
  function copyLineups() {
    const roleA = getTeamMatchRole('A');
    const roleB = getTeamMatchRole('B');
    const tagA = roleA ? ` (${roleA === 'BAT' ? '🏏 BAT FIRST' : '🎯 BOWL FIRST'})` : (state.firstTurn === 'A' ? ' (1st Pick)' : '');
    const tagB = roleB ? ` (${roleB === 'BAT' ? '🏏 BAT FIRST' : '🎯 BOWL FIRST'})` : (state.firstTurn === 'B' ? ' (1st Pick)' : '');

    const lineA = [
      `🟢 ${state.teamNames.A}${tagA}`,
      `👑 ${state.captains.A?.name || '—'} (C)`,
      ...state.teams.A.map((p, i) => `${i + 1}. ${p.name}`)
    ].join('\n');

    const lineB = [
      `🔴 ${state.teamNames.B}${tagB}`,
      `👑 ${state.captains.B?.name || '—'} (C)`,
      ...state.teams.B.map((p, i) => `${i + 1}. ${p.name}`)
    ].join('\n');

    let tossLine = '';
    if (state.matchToss?.winner) {
      const wName = state.matchToss.winner === 'A' ? state.teamNames.A : state.teamNames.B;
      tossLine = state.matchToss.decision
        ? `\n\n🪙 Toss: ${wName} won & chose to ${state.matchToss.decision} FIRST`
        : `\n\n🪙 Toss: ${wName} won the toss`;
    }

    const text = `⚡ BOX DRAFT SQUADS ⚡\n\n${lineA}\n\nVS\n\n${lineB}${tossLine}`;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text)
        .then(() => showToast('Lineups copied! Paste into WhatsApp/Discord.'))
        .catch(() => fallbackCopy(text));
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    showToast('Lineups copied!');
  }

  // ---------- Event Listeners ----------
  els.brandHomeBtn.addEventListener('click', () => goToStep('roster'));

  els.stepPills.forEach((pill) => {
    pill.addEventListener('click', () => goToStep(pill.dataset.step));
  });

  els.soundToggleBtn.addEventListener('click', () => {
    state.soundEnabled = !state.soundEnabled;
    saveState();
    render();
    showToast(state.soundEnabled ? 'Sound effects ON' : 'Sound effects muted');
  });

  els.resetAllBtn.addEventListener('click', () => {
    if (isAnimating) return;
    if (state.players.length > 0 && !confirm('Reset all players and current draft?')) return;
    autoDraftActive = false;
    state = defaultState();
    saveState();
    render();
    showToast('Fresh arena ready!');
  });

  // Roster events
  els.addPlayerForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = els.playerInput.value.trim();
    if (!val) return;
    addPlayersFromRaw(val);
    els.playerInput.value = '';
    els.playerInput.focus();
  });

  els.playerGrid.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-remove-id]');
    if (btn) removePlayer(btn.dataset.removeId);
  });

  els.loadSampleBtn.addEventListener('click', () => {
    const added = addPlayersFromRaw(DEMO_PLAYERS.join(','));
    if (added === 0) showToast('Demo squad is already loaded!');
  });

  els.clearPlayersBtn.addEventListener('click', () => {
    if (!state.players.length) return;
    state.players = [];
    state.captains = { A: null, B: null };
    state.firstTurn = null;
    state.pool = [];
    state.teams = { A: [], B: [] };
    state.pickIndex = 0;
    state.totalPicks = 0;
    saveState();
    render();
  });

  els.modePills.forEach((pill) => {
    pill.addEventListener('click', () => {
      state.draftMode = pill.dataset.draftMode;
      saveState();
      render();
    });
  });

  els.goToCaptainsBtn.addEventListener('click', () => {
    if (state.players.length >= 4) goToStep('captains');
  });

  // Bulk modal
  const openBulkModal = () => {
    els.bulkModal.classList.remove('hidden');
    els.bulkTextarea.focus();
  };
  const closeBulkModal = () => {
    els.bulkModal.classList.add('hidden');
    els.bulkTextarea.value = '';
  };
  els.bulkPasteBtn.addEventListener('click', openBulkModal);
  els.closeBulkModalBtn.addEventListener('click', closeBulkModal);
  els.cancelBulkBtn.addEventListener('click', closeBulkModal);
  els.bulkModal.addEventListener('click', (e) => {
    if (e.target === els.bulkModal) closeBulkModal();
  });
  els.confirmBulkBtn.addEventListener('click', () => {
    addPlayersFromRaw(els.bulkTextarea.value);
    closeBulkModal();
  });

  // Captains events
  els.teamNameInputA.addEventListener('input', (e) => {
    state.teamNames.A = e.target.value.trim().toUpperCase() || 'TEAM VOLT';
    saveState();
  });
  els.teamNameInputB.addEventListener('input', (e) => {
    state.teamNames.B = e.target.value.trim().toUpperCase() || 'TEAM BLAZE';
    saveState();
  });
  els.spinCaptainsBtn.addEventListener('click', spinCaptains);
  els.goToCoinBtn.addEventListener('click', () => goToStep('coin'));

  // Coin events
  els.flipCoinBtn.addEventListener('click', flipCoin);
  els.goToDraftBtn.addEventListener('click', () => {
    // Reset mystery chamber text cleanly
    els.mysterySlot.classList.remove('rolling', 'revealed-volt', 'revealed-blaze');
    els.mysteryAvatar.textContent = '?';
    els.mysteryName.textContent = 'READY TO PULL';
    els.mysterySub.textContent = 'Press button or hit Spacebar';
    goToStep('draft');
  });

  // Draft events
  els.pullRandomBtn.addEventListener('click', () => {
    autoDraftActive = false;
    pullRandomPlayer(false);
  });

  els.autoDraftBtn.addEventListener('click', () => {
    if (isAnimating || state.pool.length === 0) return;
    autoDraftActive = true;
    pullRandomPlayer(true);
  });

  // Summary events
  els.copyTeamsBtn.addEventListener('click', copyLineups);
  els.flipMatchTossBtn?.addEventListener('click', flipMatchToss);
  els.chooseBatBtn?.addEventListener('click', () => setMatchTossDecision('BAT'));
  els.chooseBowlBtn?.addEventListener('click', () => setMatchTossDecision('BOWL'));
  els.reDraftSameCaptainsBtn.addEventListener('click', () => {
    state.firstTurn = null;
    state.matchToss = { winner: null, decision: null, rotation: 0 };
    state.teams = { A: [], B: [] };
    state.pool = shuffle(
      state.players.filter((p) => p.id !== state.captains.A?.id && p.id !== state.captains.B?.id)
    );
    state.pickIndex = 0;
    state.totalPicks = state.pool.length;
    goToStep('coin');
  });
  els.newCaptainsSamePlayersBtn.addEventListener('click', () => {
    state.captains = { A: null, B: null };
    state.firstTurn = null;
    state.matchToss = { winner: null, decision: null, rotation: 0 };
    state.teams = { A: [], B: [] };
    state.pool = [];
    state.pickIndex = 0;
    state.totalPicks = 0;
    goToStep('captains');
  });
  els.editRosterBtn.addEventListener('click', () => goToStep('roster'));

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (IS_VIEWER) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    if (e.code === 'Space') {
      if (state.step === 'captains' && !isAnimating) {
        e.preventDefault();
        spinCaptains();
      } else if (state.step === 'coin' && !isAnimating) {
        e.preventDefault();
        flipCoin();
      } else if (state.step === 'draft' && !isAnimating) {
        e.preventDefault();
        pullRandomPlayer(false);
      }
    }
  });

  // ---------- Box Lobby & Share Modal Actions ----------
  function ensureBoxKey() {
    if (state.box?.code && !state.box.key) {
      state.box.key = generateViewerKey();
      saveState();
    }
  }

  function openBoxShareModal() {
    if (IS_VIEWER) return;
    if (!state.box?.code) {
      goToStep('lobby');
      return;
    }
    ensureBoxKey();
    els.modalBoxCode.textContent = state.box.code;
    if (els.modalBoxKey) els.modalBoxKey.textContent = state.box.key;
    els.modalViewerUrlInput.value = getViewerShareUrl(state.box.code, state.box.key);
    updateHostWatcherUI();
    els.boxShareModal.classList.remove('hidden');
  }

  function closeBoxShareModal() {
    els.boxShareModal?.classList.add('hidden');
  }

  function createNewBox(nameRaw = '') {
    const code = generateBoxCode();
    const key = generateViewerKey();
    const name = nameRaw.trim() || `BOX ${code}`;
    autoDraftActive = false;
    state = {
      ...defaultState(),
      soundEnabled: state.soundEnabled,
      step: 'roster',
      box: { code, key, name }
    };
    saveState();
    render();
    initHostPeer(code);
    openBoxShareModal();
    sfx.lock();
    showToast(`Private Box ${code} created! Share the link with approved viewers.`);
  }

  els.regenViewerKeyBtn?.addEventListener('click', () => {
    if (IS_VIEWER || !state.box?.code) return;
    state.box.key = generateViewerKey();
    // Disconnect old viewers immediately
    hostConnections.forEach((conn) => {
      try {
        conn.send({ error: 'ACCESS_DENIED', message: 'Admin generated a new viewer link.' });
        conn.close();
      } catch (_) {}
    });
    hostConnections.clear();
    saveState();
    render();
    updateHostWatcherUI();
    showToast('New secret viewer link generated! Old links are revoked.');
  });

  els.createBoxForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    createNewBox(els.boxNameInput.value);
    els.boxNameInput.value = '';
  });

  els.resumeBoxBtn?.addEventListener('click', () => {
    if (state.box?.code) goToStep('roster');
  });

  els.joinBoxForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const raw = (els.joinBoxCodeInput.value || '').trim();
    let code = '';
    let key = (els.joinBoxKeyInput?.value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');

    // Allow pasting full viewer URL
    if (/^https?:\/\//i.test(raw) || raw.includes('box=')) {
      try {
        const u = new URL(raw.startsWith('http') ? raw : `${window.location.origin}/${raw.replace(/^\//, '')}`);
        code = (u.searchParams.get('box') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (!key) key = (u.searchParams.get('key') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
      } catch (_) {}
    } else {
      code = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
    }

    if (code.length < 4 || key.length < 4) {
      showToast('Paste the full Viewer Link or enter both Box Code & Access Key!');
      return;
    }
    window.location.href = getViewerShareUrl(code, key);
  });

  els.openBoxShareBtn?.addEventListener('click', openBoxShareModal);
  els.switchBoxBtn?.addEventListener('click', () => {
    if (!confirm('Create a new Box? Your current draft will be replaced.')) return;
    destroyHostPeer();
    state = { ...defaultState(), soundEnabled: state.soundEnabled, step: 'lobby' };
    saveState();
    render();
  });

  els.closeBoxShareBtn?.addEventListener('click', closeBoxShareModal);
  els.modalStartDraftBtn?.addEventListener('click', closeBoxShareModal);
  els.modalNewBoxBtn?.addEventListener('click', () => {
    closeBoxShareModal();
    goToStep('lobby');
  });
  els.boxShareModal?.addEventListener('click', (e) => {
    if (e.target === els.boxShareModal) closeBoxShareModal();
  });
  els.modalCopyLinkBtn?.addEventListener('click', () => {
    const url = els.modalViewerUrlInput.value;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url)
        .then(() => showToast('Viewer link copied! Send it to friends.'))
        .catch(() => fallbackCopy(url));
    } else {
      fallbackCopy(url);
    }
  });

  // Share Viewer Link button (Host mode)
  const copyViewerUrlBtn = document.getElementById('copyViewerUrlBtn');
  if (copyViewerUrlBtn) {
    copyViewerUrlBtn.addEventListener('click', () => {
      openBoxShareModal();
    });
  }

  // Initial render + live sync
  if (!IS_VIEWER && !state.box?.code && state.players.length === 0) {
    state.step = 'lobby';
  }
  if (!IS_VIEWER && state.box?.code) {
    ensureBoxKey();
    initHostPeer(state.box.code);
  }
  render();
  if (IS_VIEWER) {
    connectViewerStream();
  } else {
    broadcastState();
  }
})();
