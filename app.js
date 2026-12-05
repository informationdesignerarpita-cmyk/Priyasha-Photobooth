(() => {
  'use strict';

  /* ================= Settings ================= */
  // The title is always NAME + an editable occasion, e.g. "Priyasha's" + "Graduation".
  const NAME = "Priyasha's";
  const DEFAULT_OCCASION = '28th';
  const OCCASION_KEY = 'photobooth.occasion';
  const fullTitle = (occasion) => `${NAME} ${occasion}`;
  function loadOccasion() {
    try {
      const saved = localStorage.getItem(OCCASION_KEY);
      if (saved) return saved;
      const old = localStorage.getItem('photobooth.title'); // older versions stored the whole title
      if (old && old.startsWith(NAME + ' ')) return old.slice(NAME.length + 1);
    } catch {}
    return DEFAULT_OCCASION;
  }
  const SHOTS = 4;
  const COUNT_FROM = 3;

  // Strip geometry (px). Photos are 4:3, square corners, even margins.
  const STRIP = { w: 720, pad: 32, gap: 18, photoW: 656, photoH: 492, footer: 210 };
  STRIP.h = STRIP.pad + SHOTS * STRIP.photoH + (SHOTS - 1) * STRIP.gap + STRIP.footer;
  const STRIP_BG = '#ffffff'; // the strip's single plain colour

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
    occasion: loadOccasion(),
    get title() { return fullTitle(this.occasion); },
    stream: null,
    facing: 'user',
    busy: false,
    strips: [], // { id, blob, url, created (ms), title }
  };

  function renderTitle() {
    $('#eventTitle').textContent = state.title;
    $('#titlePrefix').textContent = NAME;
    $('#eventDate').textContent = formatDate(new Date());
    document.title = `${state.title} · Photobooth`;
  }

  function setOccasion(o) {
    state.occasion = (o || '').trim() || DEFAULT_OCCASION;
    try { localStorage.setItem(OCCASION_KEY, state.occasion); } catch {}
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
      put: (rec) => run('readwrite', (s) => s.put(rec)).catch(() => {}),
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
      const rec = { created: Date.now(), title: state.title, bg: defaultStripColor(), stickers: [] };
      rec.photos = await Promise.all(shots.map(canvasToJpeg));
      rec.blob = await renderStripBlob(rec, shots);
      rec.id = await store.add(persist(rec));
      rec.url = URL.createObjectURL(rec.blob);
      rec._imgs = shots;
      state.strips.push(rec);
      renderGallery();
      await burst();
      openEditor(rec);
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

  /* ================= Strip rendering ================= */
  // Plain strip colours guests can pick while decorating. The last one picked becomes the default.
  const STRIP_COLORS = [
    { name: 'White', value: '#ffffff' },
    { name: 'Cream', value: '#fbf5ea' },
    { name: 'Lilac', value: '#e6d9f7' },
    { name: 'Pink', value: '#fbdbe8' },
    { name: 'Butter', value: '#fff0c4' },
    { name: 'Mint', value: '#d6f2ea' },
    { name: 'Plum', value: '#3d2470' },
    { name: 'Black', value: '#151217' },
  ];
  const COLOR_KEY = 'photobooth.stripColor';
  function defaultStripColor() {
    try { return localStorage.getItem(COLOR_KEY) || STRIP_BG; } catch { return STRIP_BG; }
  }
  function isDark(hex) {
    const n = parseInt(hex.slice(1), 16);
    return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) < 140;
  }

  const EMOJI_FONT = '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
  const WORD_COLORS = [COLORS.pink, COLORS.butter, COLORS.mint, COLORS.lilac];

  // Half-width / half-height of a sticker before rotation (strip px)
  function stickerBox(ctx, s) {
    if (s.type === 'word') {
      ctx.font = `800 ${s.size * 0.48}px ${DISPLAY}`;
      return { hw: ctx.measureText(s.value).width / 2 + s.size * 0.38, hh: s.size / 2 };
    }
    return { hw: s.size * 0.55, hh: s.size * 0.55 };
  }

  function drawSticker(ctx, s) {
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(s.rot || 0);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (s.type === 'word') {
      const { hw, hh } = stickerBox(ctx, s);
      roundRectPath(ctx, -hw, -hh, hw * 2, hh * 2, hh);
      ctx.fillStyle = s.color || COLORS.pink;
      ctx.fill();
      ctx.lineWidth = Math.max(2, s.size * 0.06);
      ctx.strokeStyle = COLORS.plum;
      ctx.stroke();
      ctx.fillStyle = COLORS.plum;
      ctx.font = `800 ${s.size * 0.48}px ${DISPLAY}`;
      ctx.fillText(s.value, 0, s.size * 0.03);
    } else {
      ctx.font = `${s.size}px ${EMOJI_FONT}`;
      ctx.fillText(s.value, 0, s.size * 0.06);
    }
    ctx.restore();
  }

  // Draws the whole strip: plain colour, photos, title + date, stickers.
  function drawStrip(ctx, rec, imgs) {
    const { w, h, pad, gap, photoW, photoH, footer } = STRIP;
    const bg = rec.bg || STRIP_BG;
    const dark = isDark(bg);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    imgs.forEach((img, i) => ctx.drawImage(img, pad, pad + i * (photoH + gap), photoW, photoH));

    const fy = h - footer;
    const cx = w / 2;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = dark ? '#ffffff' : COLORS.plum;
    fitFont(ctx, rec.title, 800, 58, w - pad * 2 - 40, DISPLAY);
    ctx.fillText(rec.title, cx, fy + 102);
    ctx.fillStyle = dark ? 'rgba(255,255,255,0.72)' : COLORS.muted;
    ctx.font = `500 20px ${FONT}`;
    if ('letterSpacing' in ctx) ctx.letterSpacing = '4px';
    ctx.fillText(formatDate(new Date(rec.created)).toUpperCase(), cx, fy + 150);
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';

    (rec.stickers || []).forEach((s) => drawSticker(ctx, s));
  }

  async function renderStripBlob(rec, imgs) {
    await ensureFonts();
    const c = document.createElement('canvas');
    c.width = STRIP.w;
    c.height = STRIP.h;
    drawStrip(c.getContext('2d'), rec, imgs);
    return new Promise((resolve, reject) =>
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png'));
  }

  const canvasToJpeg = (c) => new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('jpeg failed'))), 'image/jpeg', 0.92));

  function loadBlobImage(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
      img.src = url;
    });
  }

  // What gets saved in IndexedDB (no object URLs or decoded images)
  function persist(rec) {
    const o = { blob: rec.blob, created: rec.created, title: rec.title, photos: rec.photos, bg: rec.bg, stickers: rec.stickers };
    if (rec.id !== undefined) o.id = rec.id;
    return o;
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
      btn.addEventListener('click', () => openEditor(rec));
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
      roundRectPath(ctx, -dw / 2 + off, -dh / 2 + off, dw, dh, 0);
      ctx.fill();
      ctx.save();
      roundRectPath(ctx, -dw / 2, -dh / 2, dw, dh, 0);
      ctx.clip();
      ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
      roundRectPath(ctx, -dw / 2, -dh / 2, dw, dh, 0);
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
    $('#titleInput').value = state.occasion;
    settingsDlg.returnValue = '';
    settingsDlg.showModal();
    setTimeout(() => $('#titleInput').select(), 50);
  });
  $('#cancelTitleBtn').addEventListener('click', () => settingsDlg.close('cancel'));
  $('#resetTitleBtn').addEventListener('click', () => { $('#titleInput').value = DEFAULT_OCCASION; $('#titleInput').focus(); });
  settingsDlg.addEventListener('close', () => {
    if (settingsDlg.returnValue === 'save') {
      setOccasion($('#titleInput').value);
      toast('Title saved');
    }
  });

  /* ================= Decorate (sticker editor) ================= */
  const EMOJI_STICKERS = ['🎂', '🎉', '🥳', '🎈', '👑', '💖', '💜', '✨', '⭐', '🌸', '🦋', '🎀',
    '🥂', '🍾', '😎', '💋', '🌈', '🍰', '📸', '🫶', '🔥', '🍓', '🪩', '🤍'];
  const WORD_STICKERS = ['yay!', 'xoxo', 'besties', 'cheers!', 'omg', 'love u', 'iconic', 'party!'];

  const editorDlg = $('#editorDlg');
  const edCanvas = $('#editCanvas');
  const ed = { rec: null, imgs: null, flat: null, sel: -1, drag: null, dirty: false, raf: 0, saving: Promise.resolve() };
  let saveTimer = 0;

  async function openEditor(rec) {
    ed.rec = rec;
    ed.sel = -1;
    ed.drag = null;
    ed.dirty = false;
    if (!rec.stickers) rec.stickers = [];
    if (!rec.bg) rec.bg = STRIP_BG;
    ed.imgs = null;
    ed.flat = null;
    if (Array.isArray(rec.photos) && rec.photos.length === SHOTS) {
      try { ed.imgs = rec._imgs || (rec._imgs = await Promise.all(rec.photos.map(loadBlobImage))); } catch { ed.imgs = null; }
    }
    if (ed.imgs) { edCanvas.width = STRIP.w; edCanvas.height = STRIP.h; }
    else { ed.flat = await loadBlobImage(rec.blob); edCanvas.width = ed.flat.width; edCanvas.height = ed.flat.height; }
    editorDlg.classList.toggle('readonly', !ed.imgs);
    await ensureFonts();
    renderSwatches();
    updateSelUI();
    $('#editorShare').hidden = !canShareFile(new File([rec.blob], stripFilename(rec), { type: 'image/png' }));
    if (!editorDlg.open) editorDlg.showModal();
    $('#editorDone').focus();
    requestAnimationFrame(redraw);
  }

  function pxPerCss() {
    const r = edCanvas.getBoundingClientRect();
    return r.width ? edCanvas.width / r.width : 1;
  }

  function handles(s) {
    const { hw, hh } = stickerBox(edCanvas.getContext('2d'), s);
    const m = 8 * pxPerCss();
    const c = Math.cos(s.rot), sn = Math.sin(s.rot);
    const at = (lx, ly) => ({ x: s.x + lx * c - ly * sn, y: s.y + lx * sn + ly * c });
    return { hw, hh, m, rotate: at(hw + m, hh + m), del: at(-hw - m, -hh - m) };
  }

  // Selection box + handles are drawn on the editor canvas only, never into the saved strip.
  function drawSelection(ctx, s) {
    const k = pxPerCss();
    const { hw, hh, m } = handles(s);
    const r = 13 * k;
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(s.rot);
    ctx.setLineDash([6 * k, 5 * k]);
    ctx.lineWidth = 2 * k;
    ctx.strokeStyle = COLORS.plum;
    ctx.strokeRect(-hw - m, -hh - m, (hw + m) * 2, (hh + m) * 2);
    ctx.setLineDash([]);
    const knob = (x, y, fill, glyph) => {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = COLORS.plum;
      ctx.font = `700 ${r * 1.3}px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(glyph, x, y + r * 0.06);
    };
    knob(hw + m, hh + m, '#ffffff', '↻');
    knob(-hw - m, -hh - m, COLORS.pink, '×');
    ctx.restore();
  }

  function redraw() {
    ed.raf = 0;
    const ctx = edCanvas.getContext('2d');
    if (ed.flat) { ctx.drawImage(ed.flat, 0, 0); return; }
    if (!ed.imgs) return;
    drawStrip(ctx, ed.rec, ed.imgs);
    if (ed.sel >= 0) drawSelection(ctx, ed.rec.stickers[ed.sel]);
  }
  const scheduleRedraw = () => { if (!ed.raf) ed.raf = requestAnimationFrame(redraw); };

  function changed() {
    ed.dirty = true;
    scheduleRedraw();
    updateSelUI();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function trySave() {
      if (ed.drag) { saveTimer = setTimeout(trySave, 400); return; }
      commitEdits();
    }, 600);
  }

  // Re-render the clean strip (no handles) and save it to the gallery.
  function commitEdits() {
    const rec = ed.rec, imgs = ed.imgs;
    ed.saving = ed.saving.then(async () => {
      if (!rec || !imgs || !ed.dirty || ed.rec !== rec) return;
      ed.dirty = false;
      rec.blob = await renderStripBlob(rec, imgs);
      URL.revokeObjectURL(rec.url);
      rec.url = URL.createObjectURL(rec.blob);
      imgCache.delete(rec.id);
      await store.put(persist(rec));
      renderGallery();
    }).catch((e) => console.error(e));
    return ed.saving.then(() => rec);
  }

  function updateSelUI() {
    $('#removeStickerBtn').disabled = ed.sel < 0;
    $('#clearStickersBtn').disabled = !ed.rec || !ed.rec.stickers.length;
  }

  function addSticker(s) {
    if (!ed.imgs) return;
    const st = ed.rec.stickers;
    const slot = st.length % SHOTS;
    s.x = STRIP.w / 2 + (Math.random() - 0.5) * STRIP.photoW * 0.5;
    s.y = STRIP.pad + slot * (STRIP.photoH + STRIP.gap) + STRIP.photoH * (0.3 + Math.random() * 0.4);
    s.rot = (Math.random() - 0.5) * 0.4;
    st.push(s);
    ed.sel = st.length - 1;
    changed();
  }

  function removeSelected() {
    if (ed.sel < 0) return;
    ed.rec.stickers.splice(ed.sel, 1);
    ed.sel = -1;
    changed();
  }

  function renderSwatches() {
    const host = $('#swatches');
    host.textContent = '';
    for (const c of STRIP_COLORS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch';
      b.style.background = c.value;
      b.title = c.name;
      b.setAttribute('aria-label', `${c.name} strip`);
      b.setAttribute('aria-pressed', String(ed.rec.bg === c.value));
      b.addEventListener('click', () => {
        ed.rec.bg = c.value;
        try { localStorage.setItem(COLOR_KEY, c.value); } catch {}
        renderSwatches();
        changed();
      });
      host.appendChild(b);
    }
  }

  function buildStickerTray() {
    const grid = $('#stickerGrid');
    EMOJI_STICKERS.forEach((em) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sticker-btn';
      b.textContent = em;
      b.setAttribute('aria-label', `Add ${em} sticker`);
      b.addEventListener('click', () => addSticker({ type: 'emoji', value: em, size: 130 }));
      grid.appendChild(b);
    });
    const words = $('#wordGrid');
    WORD_STICKERS.forEach((w, i) => {
      const color = WORD_COLORS[i % WORD_COLORS.length];
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'word-btn';
      b.textContent = w;
      b.style.background = color;
      b.setAttribute('aria-label', `Add "${w}" sticker`);
      b.addEventListener('click', () => addSticker({ type: 'word', value: w, size: 84, color }));
      words.appendChild(b);
    });
  }

  function toStrip(e) {
    const r = edCanvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) * edCanvas.width / r.width, y: (e.clientY - r.top) * edCanvas.height / r.height };
  }

  function hitSticker(s, p) {
    const { hw, hh } = stickerBox(edCanvas.getContext('2d'), s);
    const dx = p.x - s.x, dy = p.y - s.y;
    const c = Math.cos(-s.rot), sn = Math.sin(-s.rot);
    return Math.abs(dx * c - dy * sn) <= hw && Math.abs(dx * sn + dy * c) <= hh;
  }

  edCanvas.addEventListener('pointerdown', (e) => {
    if (!ed.imgs) return;
    e.preventDefault();
    const p = toStrip(e);
    const st = ed.rec.stickers;
    const reach = 22 * pxPerCss();
    if (ed.sel >= 0) {
      const s = st[ed.sel];
      const hd = handles(s);
      if (Math.hypot(p.x - hd.del.x, p.y - hd.del.y) <= reach) { removeSelected(); return; }
      if (Math.hypot(p.x - hd.rotate.x, p.y - hd.rotate.y) <= reach) {
        ed.drag = {
          mode: 'transform', size: s.size, rot: s.rot,
          dist: Math.max(1, Math.hypot(p.x - s.x, p.y - s.y)),
          angle: Math.atan2(p.y - s.y, p.x - s.x),
        };
        edCanvas.setPointerCapture(e.pointerId);
        return;
      }
    }
    for (let i = st.length - 1; i >= 0; i--) {
      if (hitSticker(st[i], p)) {
        const [s] = st.splice(i, 1);
        st.push(s); // bring to front
        ed.sel = st.length - 1;
        ed.drag = { mode: 'move', dx: p.x - s.x, dy: p.y - s.y };
        edCanvas.setPointerCapture(e.pointerId);
        if (i !== st.length - 1) changed(); else { updateSelUI(); scheduleRedraw(); }
        return;
      }
    }
    ed.sel = -1;
    updateSelUI();
    scheduleRedraw();
  });

  edCanvas.addEventListener('pointermove', (e) => {
    if (!ed.drag || ed.sel < 0) return;
    const p = toStrip(e);
    const s = ed.rec.stickers[ed.sel];
    if (ed.drag.mode === 'move') {
      s.x = Math.max(0, Math.min(STRIP.w, p.x - ed.drag.dx));
      s.y = Math.max(0, Math.min(STRIP.h, p.y - ed.drag.dy));
    } else {
      const d = Math.hypot(p.x - s.x, p.y - s.y);
      s.size = Math.max(36, Math.min(640, ed.drag.size * d / ed.drag.dist));
      s.rot = ed.drag.rot + Math.atan2(p.y - s.y, p.x - s.x) - ed.drag.angle;
    }
    changed();
  });
  const endDrag = () => { ed.drag = null; };
  edCanvas.addEventListener('pointerup', endDrag);
  edCanvas.addEventListener('pointercancel', endDrag);

  $('#removeStickerBtn').addEventListener('click', removeSelected);
  $('#clearStickersBtn').addEventListener('click', () => {
    if (!ed.rec.stickers.length || !confirm('Remove all stickers from this strip?')) return;
    ed.rec.stickers = [];
    ed.sel = -1;
    changed();
  });

  $('#editorClose').addEventListener('click', () => editorDlg.close());
  $('#editorDone').addEventListener('click', () => editorDlg.close());
  editorDlg.addEventListener('close', () => {
    ed.sel = -1;
    clearTimeout(saveTimer);
    commitEdits();
  });

  // Download / share the finished strip image only.
  async function finishedStrip() {
    ed.sel = -1;
    scheduleRedraw();
    clearTimeout(saveTimer);
    return commitEdits();
  }
  $('#editorDownload').addEventListener('click', async () => {
    const rec = await finishedStrip();
    if (rec) downloadBlob(rec.blob, stripFilename(rec));
  });
  $('#editorShare').addEventListener('click', async () => {
    const rec = await finishedStrip();
    if (rec) shareFile(new File([rec.blob], stripFilename(rec), { type: 'image/png' }), rec.title);
  });
  $('#editorDelete').addEventListener('click', async () => {
    const rec = ed.rec;
    if (!rec || !confirm('Delete this strip?')) return;
    ed.dirty = false;
    ed.rec = null;
    editorDlg.close();
    await ed.saving;
    await store.remove(rec.id);
    state.strips = state.strips.filter((s) => s !== rec);
    imgCache.delete(rec.id);
    URL.revokeObjectURL(rec.url);
    renderGallery();
  });

  buildStickerTray();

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
    if (editorDlg.open && (e.key === 'Delete' || e.key === 'Backspace') && ed.sel >= 0) {
      e.preventDefault();
      removeSelected();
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
