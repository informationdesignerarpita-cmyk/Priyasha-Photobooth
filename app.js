(() => {
  'use strict';

  /* ================= Settings ================= */
  const DEFAULT_TITLE = "Priyasha's 28th";
  const TITLE_KEY = 'photobooth.title';
  const SHOTS = 4;
  const COUNT_FROM = 3;

  // Strip geometry (px). Photos are 4:3.
  const STRIP = { w: 720, pad: 36, gap: 22, photoW: 648, photoH: 486, footer: 230 };
  STRIP.h = STRIP.pad + SHOTS * STRIP.photoH + (SHOTS - 1) * STRIP.gap + STRIP.footer;

  // Reel timing (ms)
  const SLIDE_MS = 2800;
  const FADE_MS = 700;

  const COLORS = {
    stripBg: '#f8f3fe',
    plum: '#4a2f7f',
    muted: '#8a78a8',
    accent: '#b398e3',
  };
  const FONT = '"Outfit", system-ui, -apple-system, "Segoe UI", sans-serif';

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

  function fitFont(ctx, text, weight, maxSize, maxWidth) {
    let size = maxSize;
    ctx.font = `${weight} ${size}px ${FONT}`;
    while (ctx.measureText(text).width > maxWidth && size > 10) {
      size -= 2;
      ctx.font = `${weight} ${size}px ${FONT}`;
    }
    return size;
  }

  let fontsReady = null;
  function ensureFonts() {
    if (!fontsReady) {
      fontsReady = (document.fonts && document.fonts.load)
        ? Promise.all(['400', '500', '600'].map((w) => document.fonts.load(`${w} 40px Outfit`))).catch(() => {})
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
    for (let n = COUNT_FROM; n >= 1; n--) {
      el.textContent = n;
      el.classList.remove('pop');
      void el.offsetWidth;
      el.classList.add('pop');
      await sleep(1000);
    }
    el.classList.remove('pop');
    el.textContent = '';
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

  /* ================= Strip composition ================= */
  async function composeStrip(shots, title, date) {
    await ensureFonts();
    const { w, h, pad, gap, photoW, photoH, footer } = STRIP;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');

    ctx.fillStyle = COLORS.stripBg;
    ctx.fillRect(0, 0, w, h);

    shots.forEach((shot, i) => {
      const y = pad + i * (photoH + gap);
      ctx.save();
      roundRectPath(ctx, pad, y, photoW, photoH, 14);
      ctx.clip();
      ctx.drawImage(shot, pad, y, photoW, photoH);
      ctx.restore();
    });

    // Footer
    const fy = h - footer;
    const cx = w / 2;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';

    ctx.fillStyle = COLORS.accent;
    ctx.font = `400 22px ${FONT}`;
    ctx.fillText('✦   ✦   ✦', cx, fy + 62);

    ctx.fillStyle = COLORS.plum;
    fitFont(ctx, title, 600, 60, w - pad * 2 - 20);
    ctx.fillText(title, cx, fy + 138);

    ctx.fillStyle = COLORS.muted;
    ctx.font = `400 26px ${FONT}`;
    ctx.fillText(formatDate(date), cx, fy + 182);

    return new Promise((resolve, reject) =>
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png'));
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

  function drawBackground(ctx, w, h) {
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#f2eafc');
    g.addColorStop(1, '#d9c7f2');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    const u = Math.max(w, h);
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.beginPath(); ctx.arc(w * 0.12, h * 0.1, u * 0.28, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.beginPath(); ctx.arc(w * 0.92, h * 0.9, u * 0.34, 0, Math.PI * 2); ctx.fill();
  }

  function drawSlide(ctx, w, h, slide, alpha, progress) {
    if (alpha <= 0) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    const u = Math.min(w, h);
    if (slide.type === 'title') {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = COLORS.accent;
      ctx.font = `400 ${u * 0.045}px ${FONT}`;
      ctx.fillText('✦   ✦   ✦', w / 2, h / 2 - u * 0.17);
      ctx.fillStyle = COLORS.plum;
      fitFont(ctx, slide.title, 600, u * 0.12, w * 0.86);
      ctx.fillText(slide.title, w / 2, h / 2 - u * 0.04);
      ctx.fillStyle = COLORS.muted;
      ctx.font = `400 ${u * 0.05}px ${FONT}`;
      ctx.fillText(slide.date, w / 2, h / 2 + u * 0.07);
      ctx.font = `500 ${u * 0.038}px ${FONT}`;
      ctx.fillStyle = COLORS.accent;
      ctx.fillText(`${slide.count} photo strip${slide.count === 1 ? '' : 's'}`, w / 2, h / 2 + u * 0.15);
    } else {
      const img = slide.img;
      const scale = Math.min((w * 0.86) / img.width, (h * 0.88) / img.height) * (1 + 0.035 * progress);
      const dw = img.width * scale, dh = img.height * scale;
      const x = (w - dw) / 2, y = (h - dh) / 2;
      ctx.shadowColor = 'rgba(74,47,127,0.32)';
      ctx.shadowBlur = u * 0.05;
      ctx.shadowOffsetY = u * 0.015;
      ctx.fillStyle = COLORS.stripBg;
      ctx.fillRect(x, y, dw, dh);
      ctx.shadowColor = 'transparent';
      ctx.drawImage(img, x, y, dw, dh);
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
    else if (idx >= n) { idx = n - 1; local = 0; }
    const nextIdx = loop ? (idx + 1) % n : idx + 1;
    const canFade = n > 1 && (loop || nextIdx < n);
    const p = canFade && local > SLIDE_MS - FADE_MS ? ease((local - (SLIDE_MS - FADE_MS)) / FADE_MS) : 0;
    drawBackground(ctx, w, h);
    drawSlide(ctx, w, h, slides[idx], 1 - p, local / SLIDE_MS);
    if (p > 0) drawSlide(ctx, w, h, slides[nextIdx], p, 0);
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
      drawBackground(ctx, W, H);
      drawSlide(ctx, W, H, slides[i], 1, 0);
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
    startCamera();
  }

  init();
})();
