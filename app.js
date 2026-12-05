(() => {
  'use strict';

  /* ================= Settings ================= */
  const DEFAULT_TITLE = "Priyasha's 28th";
  const TITLE_KEY = 'photobooth.title';
  const SHOTS = 4;
  const COUNT_FROM = 3;

  // Strip geometry (px). Photos are 4:3, each sitting in a white frame.
  const STRIP = { w: 720, pad: 36, gap: 26, frame: 12, photoW: 624, photoH: 468, footer: 250 };
  STRIP.h = STRIP.pad + SHOTS * (STRIP.photoH + STRIP.frame * 2) + (SHOTS - 1) * STRIP.gap + STRIP.footer;

  // Reel timing (ms)
  const SLIDE_MS = 2800;
  const FADE_MS = 700;

  const COLORS = {
    plum: '#3d2470',
    pink: '#ff8fbe',
    butter: '#ffd98a',
    mint: '#8fdcc8',
    lilac: '#b49af0',
    muted: '#6f5d92',
  };
  const CONFETTI = [COLORS.pink, COLORS.butter, COLORS.mint, COLORS.lilac, '#ffffff'];
  const FONT = '"Outfit", system-ui, -apple-system, "Segoe UI", sans-serif';
  const DISPLAY = '"Bricolage Grotesque", "Outfit", system-ui, sans-serif';

  /* ================= Helpers ================= */
  const $ = (s) => document.querySelector(s);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

  function formatDate(d) {
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  }
  function slug(s) {
    return (s || 'photobooth').toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'photobooth';
  }
  function stamp(d) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  function canShareFile(file) {
    try { return !!(navigator.canShare && navigator.share && navigator.canShare({ files: [file] })); }
    catch { return false; }
  }
  async function shareFile(file, title) {
    try { await navigator.share({ files: [file], title }); }
    catch (e) { if (e && e.name !== 'AbortError') toast('Sharing didn’t work — try Download instead.'); }
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function fitFont(ctx, text, weight, maxSize, maxWidth, family = FONT) {
    let size = maxSize;
    ctx.font = `${weight} ${size}px ${family}`;
    while (ctx.measureText(text).width > maxWidth && size > 10) {
      size -= 2;
      ctx.font = `${weight} ${size}px ${family}`;
    }
    return size;
  }

  let fontsReady = null;
  function ensureFonts() {
    if (!fontsReady) {
      fontsReady = (document.fonts && document.fonts.load)
        ? Promise.all(['400 40px Outfit', '500 40px Outfit', '600 40px Outfit', '700 40px Outfit', '800 40px "Bricolage Grotesque"'].map((f) => document.fonts.load(f))).catch(() => {})
        : Promise.resolve();
    }
    return fontsReady;
  }

  /* ================= Title ================= */
  const state = {
    title: localStorage.getItem(TITLE_KEY) || DEFAULT_TITLE,
    stream: null,
    facing: 'user',
    busy: false,
    strips: [], // { id, blob, url, created (ms), title }
  };

  function renderTitle() {
    $('#eventTitle').textContent = state.title;
    $('#eventDate').textContent = formatDate(new Date());
    document.title = `${state.title} · Photobooth`;
  }

  function setTitle(t) {
    state.title = (t || '').trim() || DEFAULT_TITLE;
    try { localStorage.setItem(TITLE_KEY, state.title); } catch {}
    renderTitle();
  }

  /* ================= Storage (IndexedDB, falls back to memory) ================= */
  const store = (() => {
    let dbp = null;
    function open() {
      if (dbp) return dbp;
      dbp = new Promise((resolve, reject) => {
        if (!('indexedDB' in window)) return reject(new Error('no idb'));
        const req = indexedDB.open('photobooth', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('strips', { keyPath: 'id', autoIncrement: true });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      return dbp;
    }
    async function run(mode, fn) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('strips', mode);
        const req = fn(tx.objectStore('strips'));
        tx.oncomplete = () => resolve(req && req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    }
    let memId = 1e9;
    return {
      all: () => run('readonly', (s) => s.getAll()).catch(() => []),
      add: (rec) => run('readwrite', (s) => s.add(rec)).catch(() => memId++),
      remove: (id) => run('readwrite', (s) => s.delete(id)).catch(() => {}),
      clear: () => run('readwrite', (s) => s.clear()).catch(() => {}),
    };
  })();

  /* ================= Camera ================= */
  const video = $('#video');
  const stage = $('#stage');

  function showStageMsg(text, showButton = true) {
    $('#stageMsgText').textContent = text;
    $('#enableCamBtn').hidden = !showButton;
    $('#stageMsg').hidden = false;
  }

  function stopCamera() {
    if (state.stream) state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
  }

  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showStageMsg(window.isSecureContext
        ? 'This browser can’t use the camera. Try Chrome, Safari or Firefox.'
        : 'The camera only works on a secure link (https://…). Open the hosted version of this page.', false);
      return false;
    }
    stopCamera();
    try {
      state.stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: state.facing, width: { ideal: 1280 }, height: { ideal: 960 } },
      });
    } catch (err) {
      const denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
      showStageMsg(denied
        ? 'Camera access was blocked. Allow it in your browser’s address bar / settings, then try again.'
        : 'Couldn’t find a camera. Check it’s connected and not used by another app.');
      return false;
    }
    video.srcObject = state.stream;
    video.classList.toggle('mirror', state.facing === 'user');
    try { await video.play(); } catch {}
    // wait for real dimensions
    for (let i = 0; i < 50 && !video.videoWidth; i++) await sleep(50);
    $('#stageMsg').hidden = true;
    requestWakeLock();
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      $('#flipBtn').hidden = devices.filter((d) => d.kind === 'videoinput').length < 2;
    } catch {}
    return true;
  }

  function cameraAlive() {
    return state.stream && state.stream.getVideoTracks().some((t) => t.readyState === 'live') && video.videoWidth > 0;
  }

  // Keep the screen awake while the booth is running (iPad / laptop booth)
  let wakeLock = null;
  async function requestWakeLock() {
    try {
      if ('wakeLock' in navigator && !wakeLock && document.visibilityState === 'visible') {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      }
    } catch {}
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      requestWakeLock();
      if (state.stream && !cameraAlive() && !state.busy) startCamera();
    }
  });

  /* ================= Capture ================= */
  function grabFrame() {
    const vw = video.videoWidth, vh = video.videoHeight;
    const target = STRIP.photoW / STRIP.photoH;
    let sw = vw, sh = vh;
    if (vw / vh > target) sw = vh * target; else sh = vw / target;
    const sx = (vw - sw) / 2, sy = (vh - sh) / 2;
    const c = document.createElement('canvas');
    c.width = STRIP.photoW;
    c.height = STRIP.photoH;
    const ctx = c.getContext('2d');
    if (state.facing === 'user') { ctx.translate(c.width, 0); ctx.scale(-1, 1); }
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, c.width, c.height);
    return c;
  }

  async function countdown(label) {
    const el = $('#countdown');
    const lab = $('#shotLabel');
    lab.textContent = label;
    lab.hidden = false;
    const num = $('#countNum');
    for (let n = COUNT_FROM; n >= 1; n--) {
      num.textContent = n;
      el.className = 'countdown';
      void el.offsetWidth;
      el.classList.add('pop', `c${Math.min(n, 3)}`);
      await sleep(1000);
    }
    el.className = 'countdown';
    num.textContent = '';
  }

  function flash() {
    const f = $('#flash');
    f.classList.remove('go');
    void f.offsetWidth;
    f.classList.add('go');
  }

  function setDots(n) {
    document.querySelectorAll('#dots span').forEach((d, i) => d.classList.toggle('on', i < n));
  }

  async function runSession() {
    if (state.busy) return;
    state.busy = true;
    const startBtn = $('#startBtn');
    startBtn.disabled = true;
    $('#flipBtn').disabled = true;
    try {
      if (!cameraAlive() && !(await startCamera())) return;
      ensureFonts();
      stage.classList.add('busy');
      setDots(0);
      startBtn.textContent = 'Get ready…';
      const shots = [];
      for (let i = 0; i < SHOTS; i++) {
        startBtn.textContent = `Photo ${i + 1} of ${SHOTS}`;
        await countdown(`Photo ${i + 1} of ${SHOTS}`);
        if (!cameraAlive()) throw new Error('camera');
        flash();
        shots.push(grabFrame());
        setDots(i + 1);
        await sleep(i < SHOTS - 1 ? 700 : 400);
      }
      startBtn.textContent = 'Printing…';
      $('#shotLabel').textContent = 'Printing your strip…';
      const created = new Date();
      const blob = await composeStrip(shots, state.title, created);
      const rec = { blob, created: created.getTime(), title: state.title };
      rec.id = await store.add({ blob, created: rec.created, title: rec.title });
      rec.url = URL.createObjectURL(blob);
      state.strips.push(rec);
      renderGallery();
      await burst();
      openStrip(rec);
    } catch (err) {
      console.error(err);
      toast('Something went wrong — please try again.');
      if (!cameraAlive()) showStageMsg('The camera stopped. Tap to turn it back on.');
    } finally {
      state.busy = false;
      stage.classList.remove('busy');
      $('#shotLabel').hidden = true;
      setDots(0);
      startBtn.disabled = false;
      $('#flipBtn').disabled = false;
      startBtn.textContent = 'Start';
    }
  }

  /* ================= Drawing helpers: confetti, stickers ================= */
  function seeded(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shapePath(ctx, kind, s) {
    ctx.beginPath();
    if (kind === 'dot') ctx.arc(0, 0, s * 0.6, 0, Math.PI * 2);
    else if (kind === 'bar') roundRectPath(ctx, -s, -s * 0.35, s * 2, s * 0.7, s * 0.3);
    else if (kind === 'star') {
      ctx.moveTo(0, -s);
      ctx.quadraticCurveTo(s * 0.12, -s * 0.12, s, 0);
      ctx.quadraticCurveTo(s * 0.12, s * 0.12, 0, s);
      ctx.quadraticCurveTo(-s * 0.12, s * 0.12, -s, 0);
      ctx.quadraticCurveTo(-s * 0.12, -s * 0.12, 0, -s);
      ctx.closePath();
    } else if (kind === 'heart') {
      ctx.moveTo(0, s * 0.9);
      ctx.bezierCurveTo(-s * 1.5, -s * 0.05, -s * 0.75, -s * 1.15, 0, -s * 0.4);
      ctx.bezierCurveTo(s * 0.75, -s * 1.15, s * 1.5, -s * 0.05, 0, s * 0.9);
      ctx.closePath();
    } else if (kind === 'ring') ctx.arc(0, 0, s * 0.6, 0, Math.PI * 2);
  }

  // A confetti piece (no outline) or, with outline=true, a sticker with a plum border.
  function drawPiece(ctx, kind, x, y, s, rot, color, alpha = 1, outline = false) {
    if (alpha <= 0) return;
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.translate(x, y);
    ctx.rotate(rot);
    shapePath(ctx, kind, s);
    if (kind === 'ring') {
      ctx.lineWidth = Math.max(2, s * 0.3);
      ctx.strokeStyle = color;
      ctx.stroke();
    } else {
      ctx.fillStyle = color;
      ctx.fill();
      if (outline) {
        ctx.lineWidth = Math.max(2, s * 0.12);
        ctx.lineJoin = 'round';
        ctx.strokeStyle = COLORS.plum;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  function pill(ctx, text, cx, cy, font, bg, fg, padX, height, border) {
    ctx.save();
    ctx.font = font;
    const tw = ctx.measureText(text).width;
    const pw = tw + padX * 2;
    roundRectPath(ctx, cx - pw / 2, cy - height / 2, pw, height, height / 2);
    ctx.fillStyle = bg;
    ctx.fill();
    if (border) { ctx.lineWidth = border; ctx.strokeStyle = COLORS.plum; ctx.stroke(); }
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cx, cy + height * 0.03);
    ctx.restore();
  }

  // Big title with a solid pink drop-shadow. Returns its width.
  function popTitle(ctx, text, cx, y, maxSize, maxWidth, shadow) {
    const size = fitFont(ctx, text, 800, maxSize, maxWidth, DISPLAY);
    ctx.textAlign = 'center';
    ctx.fillStyle = COLORS.pink;
    ctx.fillText(text, cx + size * shadow, y + size * shadow);
    ctx.fillStyle = COLORS.plum;
    ctx.fillText(text, cx, y);
    return ctx.measureText(text).width;
  }

  /* ================= Strip composition ================= */
  async function composeStrip(shots, title, date) {
    await ensureFonts();
    const { w, h, pad, gap, frame, photoW, photoH, footer } = STRIP;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');

    // Lilac background sprinkled with confetti
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#f3eafe');
    g.addColorStop(1, '#ddc9f7');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    const rnd = seeded(date.getTime() % 2147483647);
    const kinds = ['dot', 'bar', 'star', 'dot', 'ring'];
    for (let i = 0; i < 110; i++) {
      drawPiece(ctx, kinds[Math.floor(rnd() * kinds.length)], rnd() * w, rnd() * h,
        5 + rnd() * 7, rnd() * Math.PI * 2, CONFETTI[Math.floor(rnd() * CONFETTI.length)], 0.95);
    }

    // Photos in white frames
    const outerW = photoW + frame * 2, outerH = photoH + frame * 2;
    shots.forEach((shot, i) => {
      const y = pad + i * (outerH + gap);
      ctx.save();
      ctx.shadowColor = 'rgba(61,36,112,0.3)';
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 6;
      ctx.fillStyle = '#fff';
      roundRectPath(ctx, pad, y, outerW, outerH, 18);
      ctx.fill();
      ctx.restore();
      ctx.save();
      roundRectPath(ctx, pad + frame, y + frame, photoW, photoH, 10);
      ctx.clip();
      ctx.drawImage(shot, pad + frame, y + frame, photoW, photoH);
      ctx.restore();
    });

    // Stickers on the frame corners
    const step = outerH + gap;
    drawPiece(ctx, 'heart', pad + 14, pad + 14, 30, -0.3, COLORS.pink, 1, true);
    drawPiece(ctx, 'star', w - pad - 8, pad + step + 26, 28, 0.15, COLORS.butter, 1, true);
    drawPiece(ctx, 'star', pad + 4, pad + step * 2 + outerH * 0.62, 20, 0, COLORS.mint, 1, true);
    drawPiece(ctx, 'heart', w - pad - 16, pad + step * 3 + outerH - 12, 28, 0.35, COLORS.lilac, 1, true);

    // Footer: title + date pill
    const fy = h - footer;
    const cx = w / 2;
    ctx.textBaseline = 'alphabetic';
    const tw = popTitle(ctx, title, cx, fy + 122, 74, w - pad * 2 - 90, 0.06);
    drawPiece(ctx, 'star', cx - tw / 2 - 30, fy + 72, 16, 0, COLORS.butter, 1, true);
    drawPiece(ctx, 'star', cx + tw / 2 + 28, fy + 102, 11, 0, COLORS.pink, 1, true);
    pill(ctx, formatDate(date), cx, fy + 176, `600 24px ${FONT}`, COLORS.plum, '#fff', 22, 46, 0);

    return new Promise((resolve, reject) =>
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png'));
  }

  /* ================= Confetti burst (page) ================= */
  function burst() {
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return Promise.resolve();
    const c = $('#burst');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = window.innerWidth, H = window.innerHeight;
    c.width = W * dpr;
    c.height = H * dpr;
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const kinds = ['dot', 'bar', 'star', 'heart'];
    const parts = [];
    for (let i = 0; i < 170; i++) {
      const left = i % 2 === 0;
      parts.push({
        x: left ? -10 : W + 10, y: H * (0.55 + Math.random() * 0.3),
        vx: (left ? 1 : -1) * (4 + Math.random() * 10), vy: -(9 + Math.random() * 13),
        s: 5 + Math.random() * 7, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4,
        kind: kinds[i % 4], color: CONFETTI[i % CONFETTI.length],
      });
    }
    const t0 = performance.now();
    return new Promise((resolve) => {
      let resolved = false;
      const step = () => {
        const el = performance.now() - t0;
        ctx.clearRect(0, 0, W, H);
        const fade = el > 2000 ? Math.max(0, 1 - (el - 2000) / 900) : 1;
        for (const p of parts) {
          p.vy += 0.32; p.vx *= 0.985; p.x += p.vx; p.y += p.vy; p.r += p.vr;
          drawPiece(ctx, p.kind, p.x, p.y, p.s, p.r, p.color === '#ffffff' ? COLORS.lilac : p.color, fade);
        }
        if (!resolved && el > 850) { resolved = true; resolve(); }
        if (el < 2900) requestAnimationFrame(step);
        else ctx.clearRect(0, 0, W, H);
      };
      requestAnimationFrame(step);
    });
  }

  function spawnBgConfetti() {
    const host = $('#bgConfetti');
    const kinds = ['dot', 'bar', 'ring', 'star'];
    const n = window.innerWidth < 600 ? 16 : 28;
    for (let i = 0; i < n; i++) {
      const el = document.createElement('i');
      const k = kinds[i % kinds.length];
      const col = CONFETTI[i % CONFETTI.length];
      const s = 8 + Math.random() * 12;
      el.className = k;
      el.style.left = `${Math.random() * 100}%`;
      el.style.color = col;
      el.style.background = col;
      if (k === 'star') el.style.fontSize = `${s * 1.8}px`;
      else { el.style.width = `${k === 'bar' ? s * 0.55 : s}px`; el.style.height = `${k === 'bar' ? s * 1.5 : s}px`; }
      el.style.animationDuration = `${16 + Math.random() * 18}s`;
      el.style.animationDelay = `${-Math.random() * 34}s`;
      host.appendChild(el);
    }
  }

  /* ================= Gallery ================= */
  function renderGallery() {
    const grid = $('#grid');
    grid.textContent = '';
    const newestFirst = [...state.strips].sort((a, b) => b.created - a.created);
    for (const rec of newestFirst) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'thumb';
      btn.setAttribute('aria-label', `Open strip from ${new Date(rec.created).toLocaleTimeString()}`);
      const img = document.createElement('img');
      img.src = rec.url;
      img.alt = '';
      img.loading = 'lazy';
      img.width = STRIP.w;
      img.height = STRIP.h;
      btn.appendChild(img);
      btn.addEventListener('click', () => openStrip(rec));
      grid.appendChild(btn);
    }
    const n = state.strips.length;
    $('#count').textContent = n;
    $('#empty').hidden = n > 0;
    $('#reelBtn').disabled = n === 0;
    $('#exportBtn').disabled = n === 0;
    $('#clearBtn').hidden = n === 0;
  }

  function stripFilename(rec) {
    return `${slug(rec.title)}-${stamp(new Date(rec.created))}.png`;
  }

  let currentStrip = null;
  function openStrip(rec) {
    currentStrip = rec;
    $('#stripImg').src = rec.url;
    $('#stripCaption').textContent = `${rec.title} · ${new Date(rec.created).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    const file = new File([rec.blob], stripFilename(rec), { type: 'image/png' });
    $('#stripShare').hidden = !canShareFile(file);
    const dlg = $('#stripDlg');
    if (!dlg.open) dlg.showModal();
  }

  /* ================= Reel rendering (shared by live reel + exports) ================= */
  const imgCache = new Map();
  function loadImage(rec) {
    if (imgCache.has(rec.id)) return imgCache.get(rec.id);
    const p = new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = rec.url;
    });
    imgCache.set(rec.id, p);
    return p;
  }

  async function buildSlides() {
    await ensureFonts();
    const chrono = [...state.strips].sort((a, b) => a.created - b.created);
    const imgs = await Promise.all(chrono.map(loadImage));
    const first = chrono.length ? new Date(chrono[0].created) : new Date();
    const titleSlide = { type: 'title', title: chrono.length ? chrono[chrono.length - 1].title : state.title, date: formatDate(first), count: chrono.length };
    return [titleSlide, ...imgs.map((img) => ({ type: 'strip', img }))];
  }

  const REEL_PARTS = (() => {
    const rnd = seeded(28);
    const kinds = ['dot', 'bar', 'star', 'heart', 'ring'];
    return Array.from({ length: 46 }, (_, i) => ({
      x: rnd(), y: rnd(), s: 0.01 + rnd() * 0.016, speed: 0.00003 + rnd() * 0.00006,
      rot: rnd() * 6, spin: (rnd() - 0.5) * 0.002, phase: rnd() * 6,
      kind: kinds[i % kinds.length], color: CONFETTI[Math.floor(rnd() * CONFETTI.length)],
    }));
  })();

  function drawBackground(ctx, w, h, t = 0) {
    const g = ctx.createLinearGradient(0, 0, w * 0.4, h);
    g.addColorStop(0, '#f1e6fd');
    g.addColorStop(1, '#d5bff3');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    const u = Math.max(w, h);
    ctx.fillStyle = 'rgba(255,255,255,0.4)';
    ctx.beginPath(); ctx.arc(w * 0.1, h * 0.08, u * 0.25, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,143,190,0.16)';
    ctx.beginPath(); ctx.arc(w * 0.95, h * 0.92, u * 0.32, 0, Math.PI * 2); ctx.fill();
    const m = Math.min(w, h);
    for (const p of REEL_PARTS) {
      const y = ((p.y + t * p.speed) % 1.1) - 0.05;
      const x = p.x + Math.sin(t * 0.0008 + p.phase) * 0.015;
      drawPiece(ctx, p.kind, x * w, y * h, p.s * m * 1.6, p.rot + t * p.spin, p.color, 0.85);
    }
  }

  const backOut = (p) => { const c1 = 1.7, c3 = c1 + 1; return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2); };
  const clamp01 = (v) => Math.max(0, Math.min(1, v));

  // local = ms since this slide started (negative while it is fading in)
  function drawSlide(ctx, w, h, slide, alpha, local, index) {
    if (alpha <= 0) return;
    const u = Math.min(w, h);
    const enter = backOut(clamp01((local + FADE_MS) / (FADE_MS + 350)));
    ctx.save();
    ctx.globalAlpha = alpha;
    if (slide.type === 'title') {
      ctx.translate(w / 2, h / 2);
      ctx.scale(0.85 + 0.15 * enter, 0.85 + 0.15 * enter);
      ctx.translate(-w / 2, -h / 2);
      const cx = w / 2, cy = h / 2;
      ctx.save();
      ctx.translate(cx, cy - u * 0.2);
      ctx.rotate(-0.07);
      pill(ctx, '📸  THE PHOTOBOOTH REEL', 0, 0, `700 ${u * 0.032}px ${FONT}`, COLORS.butter, COLORS.plum, u * 0.03, u * 0.07, Math.max(2, u * 0.004));
      ctx.restore();
      ctx.textBaseline = 'middle';
      const tw = popTitle(ctx, slide.title, cx, cy - u * 0.03, u * 0.15, w * 0.8, 0.05);
      pill(ctx, slide.date, cx, cy + u * 0.11, `600 ${u * 0.036}px ${FONT}`, COLORS.plum, '#fff', u * 0.035, u * 0.075, 0);
      ctx.fillStyle = COLORS.muted;
      ctx.font = `500 ${u * 0.034}px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText(`${slide.count} photo strip${slide.count === 1 ? '' : 's'}`, cx, cy + u * 0.2);
      drawPiece(ctx, 'heart', cx - Math.min(tw, w * 0.8) / 2 - u * 0.04, cy - u * 0.1, u * 0.035, -0.3, COLORS.pink, 1, true);
      drawPiece(ctx, 'star', cx + Math.min(tw, w * 0.8) / 2 + u * 0.03, cy + u * 0.03, u * 0.03, 0.2, COLORS.mint, 1, true);
    } else {
      const img = slide.img;
      const tilt = (index % 2 ? 1 : -1) * 0.045;
      const zoom = 1 + 0.025 * clamp01(local / SLIDE_MS);
      const scale = Math.min((w * 0.84) / img.width, (h * 0.86) / img.height) * (0.8 + 0.2 * enter) * zoom;
      const dw = img.width * scale, dh = img.height * scale;
      ctx.translate(w / 2, h / 2);
      ctx.rotate(tilt * (2.4 - 1.4 * enter));
      const b = Math.max(2, u * 0.005);
      const off = u * 0.014;
      ctx.fillStyle = COLORS.plum;
      roundRectPath(ctx, -dw / 2 + off, -dh / 2 + off, dw, dh, u * 0.012);
      ctx.fill();
      ctx.save();
      roundRectPath(ctx, -dw / 2, -dh / 2, dw, dh, u * 0.012);
      ctx.clip();
      ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
      roundRectPath(ctx, -dw / 2, -dh / 2, dw, dh, u * 0.012);
      ctx.lineWidth = b;
      ctx.strokeStyle = COLORS.plum;
      ctx.stroke();
      // washi tape
      ctx.save();
      ctx.translate(0, -dh / 2);
      ctx.rotate(-0.08);
      ctx.fillStyle = index % 3 === 0 ? 'rgba(255,217,138,0.92)' : index % 3 === 1 ? 'rgba(255,143,190,0.92)' : 'rgba(143,220,200,0.92)';
      ctx.fillRect(-dw * 0.22, -u * 0.022, dw * 0.44, u * 0.044);
      ctx.restore();
    }
    ctx.restore();
  }

  const ease = (p) => p * p * (3 - 2 * p);

  // Draw the reel at time t (ms). loop=true wraps around; loop=false holds the last slide.
  function drawReelFrame(ctx, w, h, slides, t, loop) {
    const n = slides.length;
    let idx = Math.floor(t / SLIDE_MS);
    let local = t - idx * SLIDE_MS;
    if (loop) idx = ((idx % n) + n) % n;
    else if (idx >= n) { idx = n - 1; local = SLIDE_MS / 2; }
    const nextIdx = loop ? (idx + 1) % n : idx + 1;
    const canFade = n > 1 && (loop || nextIdx < n);
    const p = canFade && local > SLIDE_MS - FADE_MS ? ease((local - (SLIDE_MS - FADE_MS)) / FADE_MS) : 0;
    drawBackground(ctx, w, h, t);
    drawSlide(ctx, w, h, slides[idx], 1 - p, local, idx);
    if (p > 0) drawSlide(ctx, w, h, slides[nextIdx], p, local - SLIDE_MS, nextIdx);
  }

  /* ================= Live reel ================= */
  const reel = {
    el: $('#reel'),
    canvas: $('#reelCanvas'),
    slides: null,
    t0: 0,
    raf: 0,
    idleTimer: 0,
    open: false,
  };

  function sizeReelCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const r = reel.el.getBoundingClientRect();
    reel.canvas.width = Math.round(r.width * dpr);
    reel.canvas.height = Math.round(r.height * dpr);
    reel.dpr = dpr;
  }

  function reelLoop() {
    if (!reel.open) return;
    const ctx = reel.canvas.getContext('2d');
    ctx.setTransform(reel.dpr, 0, 0, reel.dpr, 0, 0);
    drawReelFrame(ctx, reel.canvas.width / reel.dpr, reel.canvas.height / reel.dpr, reel.slides, performance.now() - reel.t0, true);
    reel.raf = requestAnimationFrame(reelLoop);
  }

  function reelJump(delta) {
    const n = reel.slides.length;
    const t = performance.now() - reel.t0;
    const cur = Math.floor(t / SLIDE_MS);
    const target = (((cur + delta) % n) + n) % n;
    reel.t0 = performance.now() - target * SLIDE_MS;
    pokeIdle();
  }

  function pokeIdle() {
    reel.el.classList.remove('idle');
    clearTimeout(reel.idleTimer);
    reel.idleTimer = setTimeout(() => reel.el.classList.add('idle'), 2500);
  }

  async function openReel() {
    if (!state.strips.length) return;
    reel.slides = await buildSlides();
    reel.el.hidden = false;
    reel.open = true;
    const el = reel.el;
    try {
      if (el.requestFullscreen) await el.requestFullscreen();
      else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
    } catch {}
    await nextFrame();
    sizeReelCanvas();
    reel.t0 = performance.now();
    pokeIdle();
    reelLoop();
  }

  function closeReel() {
    if (!reel.open) return;
    reel.open = false;
    cancelAnimationFrame(reel.raf);
    clearTimeout(reel.idleTimer);
    reel.el.hidden = true;
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl) {
      if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    }
  }

  function onFullscreenChange() {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (!fsEl && reel.open) closeReel();
    else if (reel.open) requestAnimationFrame(sizeReelCanvas);
  }
  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('webkitfullscreenchange', onFullscreenChange);
  window.addEventListener('resize', () => { if (reel.open) sizeReelCanvas(); });

  /* ================= Export ================= */
  function pickVideoMime() {
    if (typeof MediaRecorder === 'undefined') return null;
    const candidates = [
      'video/mp4;codecs=avc1.42E01E',
      'video/mp4;codecs=avc1',
      'video/mp4',
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
    ];
    return candidates.find((m) => { try { return MediaRecorder.isTypeSupported(m); } catch { return false; } }) || null;
  }

  async function exportVideo(onProgress) {
    const mime = pickVideoMime();
    const W = 720, H = 1280;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    if (!mime || !c.captureStream) throw new Error('Video export isn’t supported in this browser. Try GIF instead.');
    const slides = await buildSlides();
    const ctx = c.getContext('2d');
    drawReelFrame(ctx, W, H, slides, 0, false);

    const stream = c.captureStream(30);
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6000000 });
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    const stopped = new Promise((r) => { rec.onstop = r; });
    rec.start(500);

    const total = slides.length * SLIDE_MS + 300;
    const t0 = performance.now();
    await new Promise((resolve) => {
      const tick = () => {
        const t = performance.now() - t0;
        drawReelFrame(ctx, W, H, slides, Math.min(t, total), false);
        onProgress(Math.min(1, t / total));
        if (t >= total) resolve();
        else setTimeout(tick, 1000 / 30);
      };
      tick();
    });
    rec.stop();
    await stopped;
    stream.getTracks().forEach((t) => t.stop());
    const type = mime.split(';')[0];
    return { blob: new Blob(chunks, { type }), ext: type === 'video/mp4' ? 'mp4' : 'webm' };
  }

  async function exportGif(onProgress) {
    const W = 360, H = 640;
    const slides = await buildSlides();
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    const gif = new GifEncoder(W, H);
    for (let i = 0; i < slides.length; i++) {
      drawReelFrame(ctx, W, H, slides, i * SLIDE_MS + 1200, false);
      gif.addFrame(ctx.getImageData(0, 0, W, H).data, i === 0 ? 220 : 260);
      onProgress((i + 1) / slides.length);
      await nextFrame();
    }
    return { blob: gif.finish(), ext: 'gif' };
  }

  let exportResult = null;
  let exporting = false;

  function resetExportDialog() {
    $('#exportChoose').hidden = false;
    $('#exportWork').hidden = true;
    $('#exportDone').hidden = true;
    $('#exportBar').style.width = '0%';
  }

  async function doExport(kind) {
    if (exporting) return;
    exporting = true;
    $('#exportChoose').hidden = true;
    $('#exportWork').hidden = false;
    $('#exportStatus').textContent = kind === 'video' ? 'Recording your reel…' : 'Making your GIF…';
    const bar = $('#exportBar');
    try {
      const res = kind === 'video'
        ? await exportVideo((p) => { bar.style.width = `${Math.round(p * 100)}%`; })
        : await exportGif((p) => { bar.style.width = `${Math.round(p * 100)}%`; });
      const title = state.strips.length ? state.strips[state.strips.length - 1].title : state.title;
      const name = `${slug(title)}-reel.${res.ext}`;
      exportResult = { blob: res.blob, name };
      const kb = res.blob.size / 1024;
      const mb = kb < 1024 ? `${Math.max(1, Math.round(kb))} KB` : `${(kb / 1024).toFixed(1)} MB`;
      $('#exportDoneText').textContent = `Your ${kind === 'video' ? 'video' : 'GIF'} is ready (${mb}).`;
      $('#exportShare').hidden = !canShareFile(new File([res.blob], name, { type: res.blob.type }));
      $('#exportWork').hidden = true;
      $('#exportDone').hidden = false;
    } catch (err) {
      console.error(err);
      toast(err && err.message ? err.message : 'Export failed.');
      resetExportDialog();
    } finally {
      exporting = false;
    }
  }

  /* ================= Wire up UI ================= */
  $('#startBtn').addEventListener('click', runSession);
  $('#enableCamBtn').addEventListener('click', startCamera);
  $('#flipBtn').addEventListener('click', async () => {
    if (state.busy) return;
    state.facing = state.facing === 'user' ? 'environment' : 'user';
    await startCamera();
  });

  // Title editing
  const settingsDlg = $('#settingsDlg');
  $('#editBtn').addEventListener('click', () => {
    $('#titleInput').value = state.title;
    settingsDlg.returnValue = '';
    settingsDlg.showModal();
    setTimeout(() => $('#titleInput').select(), 50);
  });
  $('#cancelTitleBtn').addEventListener('click', () => settingsDlg.close('cancel'));
  $('#resetTitleBtn').addEventListener('click', () => { $('#titleInput').value = DEFAULT_TITLE; $('#titleInput').focus(); });
  settingsDlg.addEventListener('close', () => {
    if (settingsDlg.returnValue === 'save') {
      setTitle($('#titleInput').value);
      toast('Title saved');
    }
  });

  // Strip dialog
  const stripDlg = $('#stripDlg');
  $('#stripClose').addEventListener('click', () => stripDlg.close());
  stripDlg.addEventListener('click', (e) => { if (e.target === stripDlg) stripDlg.close(); });
  $('#stripDownload').addEventListener('click', () => {
    if (currentStrip) downloadBlob(currentStrip.blob, stripFilename(currentStrip));
  });
  $('#stripShare').addEventListener('click', () => {
    if (!currentStrip) return;
    shareFile(new File([currentStrip.blob], stripFilename(currentStrip), { type: 'image/png' }), currentStrip.title);
  });
  $('#stripDelete').addEventListener('click', async () => {
    if (!currentStrip || !confirm('Delete this strip?')) return;
    const rec = currentStrip;
    await store.remove(rec.id);
    state.strips = state.strips.filter((s) => s !== rec);
    imgCache.delete(rec.id);
    URL.revokeObjectURL(rec.url);
    stripDlg.close();
    renderGallery();
  });

  // Gallery actions
  $('#reelBtn').addEventListener('click', openReel);
  $('#clearBtn').addEventListener('click', async () => {
    if (!confirm(`Delete all ${state.strips.length} strips from this device? Download any you want to keep first.`)) return;
    await store.clear();
    state.strips.forEach((s) => URL.revokeObjectURL(s.url));
    state.strips = [];
    imgCache.clear();
    renderGallery();
  });

  // Reel controls
  $('#reelClose').addEventListener('click', closeReel);
  $('#reelPrev').addEventListener('click', (e) => { e.stopPropagation(); reelJump(-1); });
  $('#reelNext').addEventListener('click', (e) => { e.stopPropagation(); reelJump(1); });
  reel.el.addEventListener('pointermove', pokeIdle);
  reel.el.addEventListener('click', (e) => {
    if (e.target !== reel.canvas) return;
    const x = e.clientX / window.innerWidth;
    if (x < 0.3) reelJump(-1);
    else if (x > 0.7) reelJump(1);
    else pokeIdle();
  });

  // Export dialog
  const exportDlg = $('#exportDlg');
  $('#exportBtn').addEventListener('click', () => { resetExportDialog(); exportDlg.showModal(); });
  $('#exportClose').addEventListener('click', () => { if (!exporting) exportDlg.close(); });
  exportDlg.addEventListener('cancel', (e) => { if (exporting) e.preventDefault(); });
  $('#exportVideoBtn').addEventListener('click', () => doExport('video'));
  $('#exportGifBtn').addEventListener('click', () => doExport('gif'));
  $('#exportDownload').addEventListener('click', () => { if (exportResult) downloadBlob(exportResult.blob, exportResult.name); });
  $('#exportShare').addEventListener('click', () => {
    if (exportResult) shareFile(new File([exportResult.blob], exportResult.name, { type: exportResult.blob.type }), 'Photobooth reel');
  });
  if (!pickVideoMime()) {
    $('#exportVideoBtn').disabled = true;
    $('#exportVideoBtn').querySelector('span').textContent = 'Not supported in this browser. Use GIF.';
  }

  // Keyboard: Space starts the booth; arrows / Esc control the reel
  document.addEventListener('keydown', (e) => {
    if (reel.open) {
      if (e.key === 'Escape') closeReel();
      else if (e.key === 'ArrowRight') reelJump(1);
      else if (e.key === 'ArrowLeft') reelJump(-1);
      return;
    }
    const anyDialog = document.querySelector('dialog[open]');
    if (e.code === 'Space' && !anyDialog && !state.busy && document.activeElement?.tagName !== 'INPUT') {
      e.preventDefault();
      runSession();
    }
  });

  /* ================= Boot ================= */
  async function init() {
    renderTitle();
    // Refresh the date at midnight-ish (long-running party tabs)
    setInterval(() => { $('#eventDate').textContent = formatDate(new Date()); }, 60000);

    const recs = await store.all();
    state.strips = recs.map((r) => ({ ...r, url: URL.createObjectURL(r.blob) }));
    renderGallery();
    ensureFonts();
    spawnBgConfetti();
    startCamera();
  }

  init();
})();
