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
  function toast(msg, ms = 2600) {
    const t = $('#toast');
    // Modal dialogs sit above everything else, so show the toast inside the open one
    const host = document.querySelector('dialog[open]') || document.body;
    if (t.parentNode !== host) host.appendChild(t);
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms);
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
        ? Promise.all(['400 40px Outfit', '500 40px Outfit', '600 40px Outfit', '700 40px Outfit', '800 40px "Bricolage Grotesque"', 'italic 400 40px "Instrument Serif"'].map((f) => document.fonts.load(f))).catch(() => {})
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
    strips: [], // { id, blob, thumb, thumbUrl, photos, created, title, bg, edge, stickers }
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
    let warned = false;
    const failed = (fallback) => (err) => {
      console.error(err);
      if (!warned) {
        warned = true;
        toast('Couldn’t save on this device. Download any strips you want to keep!', 7000);
      }
      return typeof fallback === 'function' ? fallback() : fallback;
    };
    return {
      all: () => run('readonly', (s) => s.getAll()).catch(failed([])),
      add: (rec) => run('readwrite', (s) => s.add(rec)).catch(failed(() => memId++)),
      put: (rec) => run('readwrite', (s) => s.put(rec)).catch(failed(undefined)),
      remove: (id) => run('readwrite', (s) => s.delete(id)).catch(failed(undefined)),
      clear: () => run('readwrite', (s) => s.clear()).catch(failed(undefined)),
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

  /* ================= Sounds (made with Web Audio: no files to load) ================= */
  const SOUND_KEY = 'photobooth.sound';
  const sfx = (() => {
    let ac = null;
    let noiseBuf = null;
    let motor = null;
    let on = true;
    try { on = localStorage.getItem(SOUND_KEY) !== 'off'; } catch {}
    function audio() {
      if (!on) return null;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      if (!ac) ac = new AC();
      if (ac.state === 'suspended') ac.resume().catch(() => {});
      return ac;
    }
    function noise(a) {
      if (!noiseBuf) {
        noiseBuf = a.createBuffer(1, Math.floor(a.sampleRate * 0.6), a.sampleRate);
        const d = noiseBuf.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      }
      const src = a.createBufferSource();
      src.buffer = noiseBuf;
      return src;
    }
    function envelope(a, t, peak, attack, decay) {
      const g = a.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(peak, t + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
      g.connect(a.destination);
      return g;
    }
    function click(a, t, freq, peak, decay) {
      const n = noise(a);
      const f = a.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = freq;
      f.Q.value = 0.9;
      n.connect(f);
      f.connect(envelope(a, t, peak, 0.002, decay));
      n.start(t);
      n.stop(t + decay + 0.05);
    }
    function tone(a, t, freq, peak, dur, type = 'sine') {
      const o = a.createOscillator();
      o.type = type;
      o.frequency.setValueAtTime(freq, t);
      o.connect(envelope(a, t, peak, 0.006, dur));
      o.start(t);
      o.stop(t + dur + 0.05);
    }
    return {
      get on() { return on; },
      set on(v) {
        on = v;
        try { localStorage.setItem(SOUND_KEY, v ? 'on' : 'off'); } catch {}
        if (!v) this.stopPrint();
      },
      unlock() { audio(); },
      tick(n) {
        const a = audio(); if (!a) return;
        tone(a, a.currentTime, n === 1 ? 1175 : 880, 0.12, 0.13);
      },
      // Two-part mechanical shutter: blades open (sharp click), then close (lower clack)
      shutter() {
        const a = audio(); if (!a) return;
        const t = a.currentTime;
        click(a, t, 3600, 0.55, 0.03);
        tone(a, t, 190, 0.22, 0.045, 'triangle');
        click(a, t + 0.07, 1700, 0.45, 0.06);
        tone(a, t + 0.07, 105, 0.2, 0.07, 'triangle');
      },
      // Printer motor: whirrs in steps that match the strip sliding out
      print(ms, steps) {
        const a = audio(); if (!a) return;
        this.stopPrint();
        const t = a.currentTime, dur = ms / 1000, seg = dur / steps;
        const o = a.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = 72;
        const lp = a.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 520;
        const n = noise(a);
        n.loop = true;
        const bp = a.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 1100;
        const g = a.createGain();
        g.gain.value = 0;
        o.connect(lp); lp.connect(g);
        n.connect(bp); bp.connect(g);
        g.connect(a.destination);
        for (let k = 0; k < steps; k++) {
          const s0 = t + k * seg;
          g.gain.setTargetAtTime(0.07, s0, 0.012);
          o.frequency.setTargetAtTime(66 + (k % 3) * 6, s0, 0.02);
          g.gain.setTargetAtTime(0.0, s0 + seg * 0.6, 0.02);
        }
        o.start(t); n.start(t);
        o.stop(t + dur + 0.3); n.stop(t + dur + 0.3);
        motor = { g, a };
      },
      stopPrint() {
        if (!motor) return;
        const { g, a } = motor;
        g.gain.cancelScheduledValues(a.currentTime);
        g.gain.setTargetAtTime(0, a.currentTime, 0.02);
        motor = null;
      },
      ding() {
        const a = audio(); if (!a) return;
        const t = a.currentTime;
        tone(a, t, 1047, 0.11, 0.5);
        tone(a, t + 0.11, 1319, 0.11, 0.7);
      },
    };
  })();

  function renderSoundBtn() {
    const b = $('#soundBtn');
    b.setAttribute('aria-pressed', String(sfx.on));
    b.innerHTML = sfx.on ? '<span aria-hidden="true">🔊</span> Sound on' : '<span aria-hidden="true">🔇</span> Sound off';
  }
  $('#soundBtn').addEventListener('click', () => {
    sfx.on = !sfx.on;
    renderSoundBtn();
    if (sfx.on) sfx.shutter();
  });
  renderSoundBtn();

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
      sfx.tick(n);
      await sleep(1000);
    }
    el.className = 'countdown';
    num.textContent = '';
  }

  function flash() {
    sfx.shutter();
    const sh = $('#shutter');
    sh.classList.remove('go');
    void sh.offsetWidth;
    sh.classList.add('go');
    const f = $('#flash');
    f.classList.remove('go');
    void f.offsetWidth;
    f.classList.add('go');
  }

  function setDots(n) {
    document.querySelectorAll('#dots span').forEach((d, i) => d.classList.toggle('on', i < n));
  }

  /* ================= Print-out: the strip slides out of a little camera ================= */
  $('#camName').textContent = NAME.replace(/'s$/i, '').toUpperCase();
  async function printOut(rec) {
    const el = $('#printer');
    // With "reduce motion" on, the camera still appears but the strip simply fades in.
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const img = $('#printImg');
    const cam = el.querySelector('.cam');
    const msg = $('#printMsg');
    const url = URL.createObjectURL(rec.blob);
    img.src = url;
    try { await img.decode(); } catch {}
    let skip;
    const skipped = new Promise((r) => { skip = r; });
    el.addEventListener('click', skip);
    msg.textContent = 'Printing your strip…';
    el.classList.remove('done');
    el.hidden = false;
    await nextFrame();
    cam.classList.add('snap');
    if (!calm) el.classList.add('flash');
    await Promise.race([sleep(500), skipped]);
    el.classList.remove('flash');
    if (calm) {
      const fade = img.animate([{ transform: 'none', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 900, fill: 'forwards' });
      await Promise.race([sleep(1600), skipped]);
      sfx.ding();
      msg.textContent = 'Ta‑da! ✨';
      await Promise.race([sleep(1000), skipped]);
      el.removeEventListener('click', skip);
      el.hidden = true;
      cam.classList.remove('snap');
      fade.cancel();
      img.removeAttribute('src');
      URL.revokeObjectURL(url);
      return;
    }

    // Stepped, like a real printer: move, pause, move, pause…
    const DUR = 2800, STEPS = 8;
    const pos = (k) => `translateY(${-100 + (100 * k) / STEPS}%)`;
    const frames = [{ transform: pos(0), offset: 0, easing: 'ease-in-out' }];
    for (let k = 1; k <= STEPS; k++) {
      frames.push({ transform: pos(k), offset: (k - 1 + 0.6) / STEPS, easing: 'ease-in-out' });
      frames.push({ transform: pos(k), offset: k / STEPS, easing: 'ease-in-out' });
    }
    cam.classList.add('printing');
    sfx.print(DUR, STEPS);
    const anim = img.animate(frames, { duration: DUR, fill: 'forwards' });
    img.classList.add('developing');
    await Promise.race([anim.finished, skipped]);
    anim.finish();
    sfx.stopPrint();
    cam.classList.remove('printing', 'snap');
    sfx.ding();
    msg.textContent = 'Ta‑da! ✨';
    el.classList.add('done');
    await Promise.race([sleep(900), skipped]);

    el.removeEventListener('click', skip);
    el.hidden = true;
    el.classList.remove('done');
    img.classList.remove('developing');
    anim.cancel();
    img.removeAttribute('src');
    URL.revokeObjectURL(url);
  }

  async function runSession() {
    if (state.busy) return;
    state.busy = true;
    sfx.unlock(); // browsers only allow sound after a tap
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
      const rec = { created: Date.now(), title: state.title, bg: defaultStripColor(), frame: defaultFrame(), edge: defaultEdge(), stickers: [] };
      rec.photos = await Promise.all(shots.map(canvasToJpeg));
      const out = await renderStrip(rec, shots);
      rec.blob = out.blob;
      setThumb(rec, out.thumb);
      rec.id = await store.add(persist(rec));
      rec._imgs = shots;
      state.strips.push(rec);
      renderGallery();
      await printOut(rec);
      burst();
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
  // Word stickers are plain serif text in one of these colours.
  const SERIF = '"Instrument Serif", "Cormorant Garamond", Georgia, "Times New Roman", serif';
  const WORD_COLORS = [
    { name: 'White', value: '#ffffff' },
    { name: 'Plum', value: '#3d2470' },
    { name: 'Black', value: '#151217' },
    { name: 'Pink', value: '#ff5fa2' },
    { name: 'Lilac', value: '#9b7be6' },
    { name: 'Red', value: '#e0344f' },
    { name: 'Gold', value: '#d99a1e' },
    { name: 'Mint', value: '#3fb79a' },
  ];
  const WORD_COLOR_KEY = 'photobooth.wordColor';
  function defaultWordColor() {
    try {
      const c = localStorage.getItem(WORD_COLOR_KEY);
      if (WORD_COLORS.some((w) => w.value === c)) return c;
    } catch {}
    return '#3d2470';
  }
  const wordFont = (s) => `italic 400 ${Math.round(s.size * 0.7)}px ${SERIF}`;

  // Half-width / half-height of a sticker before rotation (strip px)
  function stickerBox(ctx, s) {
    if (s.type === 'word') {
      ctx.font = wordFont(s);
      return { hw: ctx.measureText(s.value).width / 2 + s.size * 0.12, hh: s.size * 0.45 };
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
      ctx.fillStyle = s.color || COLORS.plum;
      ctx.font = wordFont(s);
      ctx.fillText(s.value, 0, s.size * 0.04);
    } else {
      ctx.font = `${s.size}px ${EMOJI_FONT}`;
      ctx.fillText(s.value, 0, s.size * 0.06);
    }
    ctx.restore();
  }

  // Edges: a decorative frame style (in a colour) plus an optional row of tiny emojis.
  // Everything stays inside the 32px margin so the photos are never covered.
  const EDGE_STYLES = [
    { id: 'none', name: 'None' },
    { id: 'solid', name: 'Solid' },
    { id: 'lace', name: 'Lace' },
    { id: 'glitter', name: 'Glitter' },
    { id: 'flowers', name: 'Flowers' },
    { id: 'pearls', name: 'Pearls' },
    { id: 'polka', name: 'Polka' },
    { id: 'ricrac', name: 'Ric-rac' },
    { id: 'stitch', name: 'Stitch' },
    { id: 'candy', name: 'Candy' },
    { id: 'checker', name: 'Checker' },
  ];
  const EDGE_COLORS = [
    { name: 'Pink', value: '#ff8fbe' },
    { name: 'Lilac', value: '#b49af0' },
    { name: 'Plum', value: '#3d2470' },
    { name: 'Mint', value: '#8fdcc8' },
    { name: 'Butter', value: '#ffd98a' },
    { name: 'Gold', value: '#e0aa3e' },
    { name: 'Silver', value: '#b8bccc' },
    { name: 'Black', value: '#151217' },
    { name: 'White', value: '#ffffff' },
  ];
  const EDGE_DEFAULT_COLOR = '#ff8fbe';
  const EDGE_EMOJIS = [[], ['💖'], ['✨'], ['🌸'], ['⭐'], ['🎀'], ['🦋'], ['🍓'], ['💜', '✨'], ['🎂', '🎈']];
  const EDGE_KEY = 'photobooth.edge';

  // Older strips stored { color, emoji }: a colour on its own meant a solid band.
  function normalizeEdge(e) {
    e = e && typeof e === 'object' ? e : {};
    const ids = EDGE_STYLES.map((s) => s.id);
    const style = ids.includes(e.style) ? e.style : (e.color ? 'solid' : 'none');
    return { style, color: e.color || null, emoji: Array.isArray(e.emoji) ? e.emoji : [] };
  }
  function defaultEdge() {
    try { return normalizeEdge(JSON.parse(localStorage.getItem(EDGE_KEY) || 'null')); } catch {}
    return normalizeEdge(null);
  }

  // Colour helpers for shading
  function mix(hex, other, t) {
    const a = parseInt(hex.slice(1), 16), b = parseInt(other.slice(1), 16);
    const ch = (s) => Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t);
    return '#' + ((1 << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).slice(1);
  }
  const isWhite = (hex) => /^#fff(fff)?$/i.test(hex);
  // A partner colour for two-tone styles (white, unless the edge itself is white)
  const partner = (color) => (isWhite(color) ? COLORS.lilac : '#ffffff');

  function seeded(seed) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Calls fn(x, y, i) at evenly spaced points on a rectangle inset by `off`, corners included.
  function aroundEdge(w, h, off, step, fn) {
    const nx = Math.max(1, Math.round((w - off * 2) / step));
    const ny = Math.max(1, Math.round((h - off * 2) / step));
    const sx = (w - off * 2) / nx, sy = (h - off * 2) / ny;
    let k = 0;
    for (let i = 0; i <= nx; i++) fn(off + i * sx, off, k++);
    for (let i = 1; i < ny; i++) fn(w - off, off + i * sy, k++);
    for (let i = nx; i >= 0; i--) fn(off + i * sx, h - off, k++);
    for (let i = ny - 1; i >= 1; i--) fn(off, off + i * sy, k++);
  }

  function clipBand(ctx, w, h, t) {
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.rect(t, t, w - t * 2, h - t * 2);
    ctx.clip('evenodd');
  }
  const dot = (ctx, x, y, r) => { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); };
  function sparkle(ctx, x, y, r) {
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.quadraticCurveTo(x, y, x, y + r);
    ctx.quadraticCurveTo(x, y, x - r, y);
    ctx.quadraticCurveTo(x, y, x, y - r);
    ctx.fill();
  }

  const EDGE_DRAW = {
    solid(ctx, w, h, c) {
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, w, 10); ctx.fillRect(0, h - 10, w, 10);
      ctx.fillRect(0, 0, 10, h); ctx.fillRect(w - 10, 0, 10, h);
    },
    lace(ctx, w, h, c, bg) {
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, w, 7); ctx.fillRect(0, h - 7, w, 7);
      ctx.fillRect(0, 0, 7, h); ctx.fillRect(w - 7, 0, 7, h);
      aroundEdge(w, h, 7, 16, (x, y) => dot(ctx, x, y, 8.5)); // scallops
      aroundEdge(w, h, 22, 16, (x, y) => dot(ctx, x, y, 1.7)); // picot dots
      ctx.fillStyle = bg;
      aroundEdge(w, h, 9, 16, (x, y) => dot(ctx, x, y, 2.6)); // eyelet holes
      aroundEdge(w, h, 3.5, 8, (x, y) => dot(ctx, x, y, 1.1));
    },
    glitter(ctx, w, h, c) {
      const rnd = seeded(28);
      const per = 2 * (w + h);
      const tones = [c, c, mix(c, '#ffffff', 0.45), mix(c, '#000000', 0.18), '#ffffff'];
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, w, 4); ctx.fillRect(0, h - 4, w, 4);
      ctx.fillRect(0, 0, 4, h); ctx.fillRect(w - 4, 0, 4, h);
      const at = (s, d) => (s < w ? [s, d] : s < w + h ? [w - d, s - w] : s < 2 * w + h ? [2 * w + h - s, h - d] : [d, per - s]);
      const n = Math.round(per * 0.34);
      for (let i = 0; i < n; i++) {
        const [x, y] = at(rnd() * per, 2 + 24 * Math.pow(rnd(), 1.7));
        ctx.fillStyle = tones[(rnd() * tones.length) | 0];
        dot(ctx, x, y, 0.7 + rnd() * 1.9);
      }
      for (let i = 0; i < per / 90; i++) {
        const [x, y] = at(rnd() * per, 6 + rnd() * 16);
        ctx.fillStyle = rnd() < 0.5 ? '#ffffff' : mix(c, '#ffffff', 0.3);
        sparkle(ctx, x, y, 4 + rnd() * 5);
      }
    },
    flowers(ctx, w, h, c) {
      const centre = c.toLowerCase() === COLORS.butter ? '#ffffff' : COLORS.butter;
      aroundEdge(w, h, 16, 38, (x, y, i) => {
        const rot = i * 0.7;
        ctx.fillStyle = c;
        for (let p = 0; p < 5; p++) {
          const a = rot + (p * Math.PI * 2) / 5;
          dot(ctx, x + Math.cos(a) * 5.6, y + Math.sin(a) * 5.6, 5);
        }
        ctx.fillStyle = centre;
        dot(ctx, x, y, 3.4);
      });
      ctx.fillStyle = mix(c, '#ffffff', 0.35);
      aroundEdge(w, h, 16, 19, (x, y, i) => { if (i % 2) dot(ctx, x, y, 2.2); });
    },
    pearls(ctx, w, h, c) {
      aroundEdge(w, h, 15, 18, (x, y) => {
        const g = ctx.createRadialGradient(x - 2.5, y - 2.5, 0.5, x, y, 8);
        g.addColorStop(0, '#ffffff');
        g.addColorStop(0.45, mix(c, '#ffffff', 0.3));
        g.addColorStop(1, mix(c, '#000000', 0.22));
        ctx.fillStyle = g;
        dot(ctx, x, y, 7.5);
      });
    },
    polka(ctx, w, h, c) {
      const t = 24;
      ctx.save();
      clipBand(ctx, w, h, t);
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = partner(c);
      for (let y = 6, r = 0; y < h; y += 12, r++) {
        for (let x = (r % 2) ? 12 : 6; x < w; x += 12) {
          if (x < t || x > w - t || y < t || y > h - t) dot(ctx, x, y, 2.8);
        }
      }
      ctx.restore();
    },
    ricrac(ctx, w, h, c) {
      ctx.strokeStyle = c;
      ctx.lineWidth = 5;
      ctx.lineJoin = 'round';
      const off = 15, amp = 6, len = 22;
      const wave = (along, n, pt) => {
        ctx.beginPath();
        for (let s = 0; s <= n; s += 2) {
          const d = off + amp * Math.sin((s / len) * Math.PI * 2);
          const [x, y] = pt(s, d);
          s ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
        }
        ctx.stroke();
      };
      wave(0, w, (s, d) => [s, d]);
      wave(0, w, (s, d) => [s, h - d]);
      wave(0, h, (s, d) => [d, s]);
      wave(0, h, (s, d) => [w - d, s]);
    },
    stitch(ctx, w, h, c) {
      ctx.strokeStyle = c;
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.setLineDash([11, 9]);
      ctx.strokeRect(15, 15, w - 30, h - 30);
      ctx.setLineDash([]);
      ctx.lineWidth = 2;
      ctx.strokeRect(4, 4, w - 8, h - 8);
    },
    candy(ctx, w, h, c) {
      ctx.save();
      clipBand(ctx, w, h, 20);
      ctx.fillStyle = partner(c);
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = c;
      ctx.lineWidth = 9;
      for (let k = -h; k < w + h; k += 20) {
        ctx.beginPath(); ctx.moveTo(k, 0); ctx.lineTo(k + h, h); ctx.stroke();
      }
      ctx.restore();
    },
    checker(ctx, w, h, c) {
      const t = 20, s = 10;
      ctx.fillStyle = partner(c);
      ctx.save();
      clipBand(ctx, w, h, t);
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
      ctx.fillStyle = c;
      for (let y = 0; y < h; y += s) {
        for (let x = 0; x < w; x += s) {
          if (((x + y) / s) % 2 === 0 && (x < t || x >= w - t || y < t || y >= h - t)) ctx.fillRect(x, y, s, s);
        }
      }
    },
  };

  function drawEdges(ctx, edge, bg, w = STRIP.w, h = STRIP.h) {
    const e = normalizeEdge(edge);
    const draw = EDGE_DRAW[e.style];
    if (draw) {
      ctx.save();
      draw(ctx, w, h, e.color || EDGE_DEFAULT_COLOR, bg || STRIP_BG);
      ctx.restore();
    }
    const em = e.emoji;
    if (!em.length) return;
    ctx.save();
    ctx.font = `18px ${EMOJI_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    aroundEdge(w, h, e.style === 'solid' ? 21 : 16, 34, (x, y, k) => ctx.fillText(em[k % em.length], x, y + 1));
    ctx.restore();
  }

  // Frames: how the four photos sit on the strip.
  const FRAMES = [
    { id: 'classic', name: 'Classic' },
    { id: 'polaroid', name: 'Polaroid' },
    { id: 'film', name: 'Film strip' },
  ];
  const FRAME_KEY = 'photobooth.frame';
  function defaultFrame() {
    try {
      const f = localStorage.getItem(FRAME_KEY);
      if (FRAMES.some((x) => x.id === f)) return f;
    } catch {}
    return 'classic';
  }
  // Film is always dark: white gives black film, other light colours a dark tint of themselves.
  const FILM_BLACK = '#121014';
  // Film layout: 5 frames shaped exactly like the photos (4:3), the last one is the title card.
  const FILM = { x: 80, w: 560, h: 420, top: 34, bar: 24 };
  const filmY = (i) => FILM.top + i * (FILM.h + FILM.bar);
  const filmCard = (rec) => (isDark(rec.bg || STRIP_BG) ? '#ffffff' : (rec.bg || STRIP_BG));
  function stripBase(rec) {
    const bg = rec.bg || STRIP_BG;
    if (rec.frame !== 'film' || isDark(bg)) return bg;
    return /^#fff(fff)?$/i.test(bg) ? FILM_BLACK : mix(bg, FILM_BLACK, 0.84);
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
  // Draws img to fill the box, cropping the overflow (like CSS object-fit: cover).
  function drawCover(ctx, img, x, y, w, h) {
    const iw = img.width, ih = img.height;
    const k = Math.max(w / iw, h / ih);
    const sw = w / k, sh = h / k;
    ctx.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, x, y, w, h);
  }

  function drawPhotos(ctx, rec, imgs) {
    const { w, h, pad, gap, photoW, photoH } = STRIP;
    const slotY = (i) => pad + i * (photoH + gap);
    if (rec.frame === 'polaroid') {
      const cw = 612, ch = 486, m = 20, chin = 70;
      imgs.forEach((img, i) => {
        ctx.save();
        ctx.translate(w / 2, slotY(i) + photoH / 2);
        ctx.rotate([-0.018, 0.014, -0.01, 0.017][i % 4]);
        ctx.shadowColor = 'rgba(30, 18, 60, 0.28)';
        ctx.shadowBlur = 16;
        ctx.shadowOffsetY = 6;
        ctx.fillStyle = '#fffdf8';
        ctx.fillRect(-cw / 2, -ch / 2, cw, ch);
        ctx.shadowColor = 'transparent';
        drawCover(ctx, img, -cw / 2 + m, -ch / 2 + m, cw - m * 2, ch - m - chin);
        ctx.fillStyle = 'rgba(0,0,0,0.06)';
        ctx.fillRect(-cw / 2 + m, -ch / 2 + m, cw - m * 2, 2);
        ctx.font = `26px ${EMOJI_FONT}`;
        ctx.fillStyle = '#c9b6f0';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText('♡', cw / 2 - m - 4, ch / 2 - chin / 2);
        ctx.restore();
      });
      return;
    }
    if (rec.frame === 'film') {
      // Classic film: wide black rails with big square sprocket holes, thick bars between frames.
      const holeW = 44, holeH = 40, pitch = 62, holeX = 16;
      const top = (h - Math.floor((h - holeH) / pitch) * pitch - holeH) / 2;
      ctx.fillStyle = '#ffffff';
      for (let y = top; y + holeH <= h; y += pitch) {
        roundRectPath(ctx, holeX, y, holeW, holeH, 4); ctx.fill();
        roundRectPath(ctx, w - holeX - holeW, y, holeW, holeH, 4); ctx.fill();
      }
      imgs.forEach((img, i) => drawCover(ctx, img, FILM.x, filmY(i), FILM.w, FILM.h));
      ctx.fillStyle = filmCard(rec);
      ctx.fillRect(FILM.x, filmY(imgs.length), FILM.w, FILM.h);
      return;
    }
    imgs.forEach((img, i) => ctx.drawImage(img, pad, slotY(i), photoW, photoH));
  }

  // Draws the whole strip: plain colour, photos, title + date, edges, stickers.
  function drawStrip(ctx, rec, imgs) {
    const { w, h, pad, gap, photoW, photoH, footer } = STRIP;
    const bg = stripBase(rec);
    const dark = isDark(bg);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    drawPhotos(ctx, rec, imgs);

    // Title + date: in the footer, or centred in the film's title frame
    const film = rec.frame === 'film';
    const ty = film ? filmY(SHOTS) + FILM.h / 2 + 8 : h - footer + 102;
    const tDark = film ? isDark(filmCard(rec)) : dark;
    const cx = w / 2;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = tDark ? '#ffffff' : COLORS.plum;
    fitFont(ctx, rec.title, 800, 58, film ? FILM.w - 60 : w - pad * 2 - 40, DISPLAY);
    ctx.fillText(rec.title, cx, ty);
    ctx.fillStyle = tDark ? 'rgba(255,255,255,0.72)' : COLORS.muted;
    ctx.font = `500 20px ${FONT}`;
    if ('letterSpacing' in ctx) ctx.letterSpacing = '4px';
    ctx.fillText(formatDate(new Date(rec.created)).toUpperCase(), cx, ty + 48);
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';

    drawEdges(ctx, rec.edge, bg);
    (rec.stickers || []).forEach((s) => drawSticker(ctx, s));
  }

  // Small JPEG thumbnails keep the wall light on memory (full strips are ~6 MB each once decoded).
  const THUMB_W = 300;
  const THUMB_H = Math.round(THUMB_W * STRIP.h / STRIP.w);

  function stripCanvas(rec, imgs) {
    const c = document.createElement('canvas');
    c.width = STRIP.w;
    c.height = STRIP.h;
    drawStrip(c.getContext('2d'), rec, imgs);
    return c;
  }
  function thumbCanvas(src) {
    const t = document.createElement('canvas');
    t.width = THUMB_W;
    t.height = THUMB_H;
    const ctx = t.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, THUMB_W, THUMB_H);
    return t;
  }
  const toBlobAsync = (c, type, q) => new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), type, q));
  function toBlobSync(c, type, q) {
    const data = c.toDataURL(type, q);
    const bin = atob(data.slice(data.indexOf(',') + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type });
  }

  // Full strip PNG + thumbnail
  async function renderStrip(rec, imgs) {
    await ensureFonts();
    const c = stripCanvas(rec, imgs);
    const [blob, thumb] = await Promise.all([toBlobAsync(c, 'image/png'), toBlobAsync(thumbCanvas(c), 'image/jpeg', 0.85)]);
    return { blob, thumb };
  }
  // Same, but synchronous, so Share/Download still count as part of the tap (iPhone needs that)
  function renderStripSync(rec, imgs) {
    const c = stripCanvas(rec, imgs);
    return { blob: toBlobSync(c, 'image/png'), thumb: toBlobSync(thumbCanvas(c), 'image/jpeg', 0.85) };
  }

  const canvasToJpeg = (c) => toBlobAsync(c, 'image/jpeg', 0.92);

  function loadBlobImage(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
      img.src = url;
    });
  }
  async function thumbFromBlob(blob) {
    return toBlobAsync(thumbCanvas(await loadBlobImage(blob)), 'image/jpeg', 0.85);
  }
  function setThumb(rec, thumb) {
    if (rec.thumbUrl) URL.revokeObjectURL(rec.thumbUrl);
    rec.thumb = thumb;
    rec.thumbUrl = URL.createObjectURL(thumb);
  }

  // What gets saved in IndexedDB (no object URLs, decoded images or edit counters)
  function persist(rec) {
    const o = {
      blob: rec.blob, thumb: rec.thumb, created: rec.created, title: rec.title,
      photos: rec.photos, bg: rec.bg, frame: rec.frame, edge: rec.edge, stickers: rec.stickers,
    };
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
      if (rec.thumbUrl) img.src = rec.thumbUrl;
      img.alt = '';
      img.width = THUMB_W;
      img.height = THUMB_H;
      btn.appendChild(img);
      btn.addEventListener('click', () => openEditor(rec));
      grid.appendChild(btn);
    }
    const n = state.strips.length;
    $('#count').textContent = n;
    $('#empty').hidden = n > 0;
    $('#reelBtn').disabled = n === 0;
    $('#exportBtn').disabled = n === 0;
    $('#arrangeBtn').disabled = n === 0;
    $('#clearBtn').hidden = n === 0;
  }

  function stripFilename(rec) {
    return `${slug(rec.title)}-${stamp(new Date(rec.created))}.png`;
  }

  /* ================= Reel rendering (shared by live reel + exports) ================= */
  // Strip images load lazily: only the slide on screen and the next one are kept in memory.
  async function buildSlides() {
    const chrono = [...state.strips].sort((a, b) => a.created - b.created);
    const first = chrono.length ? new Date(chrono[0].created) : new Date();
    const slides = [
      { type: 'title', title: chrono.length ? chrono[chrono.length - 1].title : state.title, date: formatDate(first), count: chrono.length },
      ...chrono.map((rec) => ({ type: 'strip', rec, img: null, loading: null })),
    ];
    slides.load = (i) => {
      const s = slides[i];
      if (!s || s.type !== 'strip') return Promise.resolve();
      if (!s.loading) {
        const p = loadBlobImage(s.rec.blob).then((img) => { if (s.loading === p) s.img = img; }).catch(() => {});
        s.loading = p;
      }
      return s.loading;
    };
    slides.focus = (i) => {
      const n = slides.length;
      const a = ((i % n) + n) % n, b = (a + 1) % n;
      slides.load(a);
      slides.load(b);
      for (let k = 0; k < n; k++) {
        const s = slides[k];
        if (k !== a && k !== b && s.loading) { s.loading = null; s.img = null; }
      }
    };
    await ensureFonts();
    await slides.load(1);
    return slides;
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
    if (alpha <= 0 || (slide.type === 'strip' && !slide.img)) return;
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
    if (slides.focus) slides.focus(idx);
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
    if (!reel.open || !reel.slides) return;
    const ctx = reel.canvas.getContext('2d');
    ctx.setTransform(reel.dpr, 0, 0, reel.dpr, 0, 0);
    drawReelFrame(ctx, reel.canvas.width / reel.dpr, reel.canvas.height / reel.dpr, reel.slides, performance.now() - reel.t0, true);
    reel.raf = requestAnimationFrame(reelLoop);
  }

  function reelJump(delta) {
    if (!reel.slides) return;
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
    if (!state.strips.length || reel.open) return;
    const el = reel.el;
    el.hidden = false;
    reel.open = true;
    try {
      if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
      else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
    } catch {}
    const slides = await buildSlides();
    if (!reel.open) return;
    reel.slides = slides;
    await nextFrame();
    sizeReelCanvas();
    reel.t0 = performance.now();
    pokeIdle();
    reelLoop();
  }

  function closeReel() {
    if (!reel.open) return;
    reel.open = false;
    reel.slides = null;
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
      await slides.load(i);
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
  const ed = { rec: null, flat: null, sel: -1, drag: null, raf: 0 };
  let saveTimer = 0;

  // Each strip counts its edits (_ver) and which edit was last saved (_savedVer),
  // so a slow save can never overwrite a newer one and switching strips never drops changes.
  const isDirty = (rec) => !!rec && (rec._ver || 0) !== (rec._savedVer || 0);

  function applyRender(rec, out, ver) {
    if (rec._deleted || ver <= (rec._savedVer || 0)) return false;
    rec._savedVer = ver;
    rec.blob = out.blob;
    setThumb(rec, out.thumb);
    store.put(persist(rec));
    renderGallery();
    return true;
  }

  function commitEdits(rec) {
    const imgs = rec && rec._imgs;
    if (!imgs || !isDirty(rec)) return Promise.resolve(rec);
    const ver = rec._ver;
    return renderStrip(rec, imgs)
      .then((out) => { applyRender(rec, out, ver); })
      .catch((e) => console.error(e))
      .then(() => rec);
  }

  async function openEditor(rec) {
    ed.rec = rec;
    ed.sel = -1;
    ed.drag = null;
    ed.flat = null;
    if (!rec.stickers) rec.stickers = [];
    if (!rec.bg) rec.bg = STRIP_BG;
    if (!rec.frame) rec.frame = 'classic';
    rec.edge = normalizeEdge(rec.edge);
    if (!rec._imgs && Array.isArray(rec.photos) && rec.photos.length === SHOTS) {
      try { rec._imgs = await Promise.all(rec.photos.map(loadBlobImage)); } catch { rec._imgs = null; }
    }
    if (ed.rec !== rec) return;
    if (rec._imgs) { edCanvas.width = STRIP.w; edCanvas.height = STRIP.h; }
    else { ed.flat = await loadBlobImage(rec.blob); edCanvas.width = ed.flat.width; edCanvas.height = ed.flat.height; }
    editorDlg.classList.toggle('readonly', !rec._imgs);
    await ensureFonts();
    renderSwatches();
    renderFrames();
    renderEdgeOptions();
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
    const rec = ed.rec;
    if (!rec || !rec._imgs) return;
    drawStrip(ctx, rec, rec._imgs);
    if (ed.sel >= 0) drawSelection(ctx, rec.stickers[ed.sel]);
  }
  const scheduleRedraw = () => { if (!ed.raf) ed.raf = requestAnimationFrame(redraw); };

  function changed() {
    const rec = ed.rec;
    if (!rec) return;
    rec._ver = (rec._ver || 0) + 1;
    scheduleRedraw();
    updateSelUI();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function trySave() {
      if (ed.drag) { saveTimer = setTimeout(trySave, 400); return; }
      commitEdits(rec);
    }, 600);
  }

  function updateSelUI() {
    $('#removeStickerBtn').disabled = ed.sel < 0;
    $('#clearStickersBtn').disabled = !ed.rec || !ed.rec.stickers.length;
    renderWordColors();
  }

  // Text colour: recolours the selected word, and becomes the colour for new words.
  function renderWordColors() {
    const host = $('#wordColors');
    if (!host) return;
    const s = ed.rec && ed.sel >= 0 ? ed.rec.stickers[ed.sel] : null;
    const current = s && s.type === 'word' ? s.color : defaultWordColor();
    host.textContent = '';
    for (const c of WORD_COLORS) {
      host.appendChild(swatchButton(`${c.name} text`, c.value, current === c.value, () => {
        try { localStorage.setItem(WORD_COLOR_KEY, c.value); } catch {}
        const sel = ed.rec && ed.sel >= 0 ? ed.rec.stickers[ed.sel] : null;
        if (sel && sel.type === 'word') { sel.color = c.value; changed(); }
        else renderWordColors();
      }));
    }
  }

  function addSticker(s) {
    if (!ed.rec || !ed.rec._imgs) return;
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

  function swatchButton(label, value, pressed, onPick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = value ? 'swatch' : 'swatch none';
    if (value) b.style.background = value;
    b.title = label;
    b.setAttribute('aria-label', label);
    b.setAttribute('aria-pressed', String(pressed));
    b.addEventListener('click', onPick);
    return b;
  }

  function renderSwatches() {
    const host = $('#swatches');
    host.textContent = '';
    for (const c of STRIP_COLORS) {
      host.appendChild(swatchButton(`${c.name} strip`, c.value, ed.rec.bg === c.value, () => {
        ed.rec.bg = c.value;
        try { localStorage.setItem(COLOR_KEY, c.value); } catch {}
        renderSwatches();
        renderFrames();
        renderEdgeOptions();
        changed();
      }));
    }
  }

  function setEdge(edge) {
    ed.rec.edge = edge;
    try { localStorage.setItem(EDGE_KEY, JSON.stringify(edge)); } catch {}
    renderEdgeOptions();
    changed();
  }

  // Frame buttons preview the top of this very strip in each frame.
  function renderFrames() {
    const host = $('#frameStyles');
    host.textContent = '';
    for (const f of FRAMES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'style-btn';
      if (ed.rec._imgs) {
        const c = document.createElement('canvas');
        const W = 96, H = 64, k = 2;
        c.width = W * k; c.height = H * k;
        const x = c.getContext('2d');
        x.scale((W * k) / STRIP.w, (W * k) / STRIP.w);
        drawStrip(x, { ...ed.rec, frame: f.id, stickers: [] }, ed.rec._imgs);
        c.setAttribute('aria-hidden', 'true');
        b.appendChild(c);
      }
      const label = document.createElement('span');
      label.textContent = f.name;
      b.appendChild(label);
      b.setAttribute('aria-label', `${f.name} frame`);
      b.setAttribute('aria-pressed', String(ed.rec.frame === f.id));
      b.addEventListener('click', () => {
        ed.rec.frame = f.id;
        try { localStorage.setItem(FRAME_KEY, f.id); } catch {}
        renderFrames();
        renderEdgeOptions();
        changed();
      });
      host.appendChild(b);
    }
  }

  // Each style button shows a little preview of the corner of the strip.
  function edgePreview(style, color, bg) {
    const c = document.createElement('canvas');
    const W = 96, H = 64, k = 2;
    c.width = W * k; c.height = H * k;
    const x = c.getContext('2d');
    x.scale(k, k);
    x.fillStyle = bg;
    x.fillRect(0, 0, W, H);
    x.fillStyle = 'rgba(180,154,240,0.35)';
    x.fillRect(32, 32, W, H);
    drawEdges(x, { style, color }, bg, W * 2, H * 2);
    c.setAttribute('aria-hidden', 'true');
    return c;
  }

  function renderEdgeOptions() {
    const edge = ed.rec.edge;
    const styles = $('#edgeStyles');
    styles.textContent = '';
    for (const st of EDGE_STYLES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'style-btn';
      if (st.id !== 'none') b.appendChild(edgePreview(st.id, edge.color || EDGE_DEFAULT_COLOR, stripBase(ed.rec)));
      else { const n = document.createElement('i'); n.textContent = '∅'; n.setAttribute('aria-hidden', 'true'); b.appendChild(n); }
      const label = document.createElement('span');
      label.textContent = st.name;
      b.appendChild(label);
      b.setAttribute('aria-label', `${st.name} edge`);
      b.setAttribute('aria-pressed', String(edge.style === st.id));
      b.addEventListener('click', () => setEdge({ ...ed.rec.edge, style: st.id, color: ed.rec.edge.color || EDGE_DEFAULT_COLOR }));
      styles.appendChild(b);
    }
    const colors = $('#edgeColors');
    colors.textContent = '';
    const current = edge.color || EDGE_DEFAULT_COLOR;
    for (const c of EDGE_COLORS) {
      colors.appendChild(swatchButton(`${c.name} edge`, c.value, current === c.value,
        // Picking a colour with no style chosen turns on a solid edge so the change shows
        () => setEdge({ ...ed.rec.edge, color: c.value, style: ed.rec.edge.style === 'none' ? 'solid' : ed.rec.edge.style })));
    }
    const emojis = $('#edgeEmojis');
    emojis.textContent = '';
    const currentEm = (edge.emoji || []).join('');
    for (const pattern of EDGE_EMOJIS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = pattern.length ? 'edge-btn' : 'edge-btn none';
      b.textContent = pattern.length ? pattern.join('') : 'None';
      b.setAttribute('aria-label', pattern.length ? `${pattern.join(' ')} edge` : 'No emoji edge');
      b.setAttribute('aria-pressed', String(pattern.join('') === currentEm));
      b.addEventListener('click', () => setEdge({ ...ed.rec.edge, emoji: pattern }));
      emojis.appendChild(b);
    }
  }

  // "Your own text": typed words become serif word stickers.
  function addCustomText() {
    const input = $('#customText');
    const value = input.value.replace(/\s+/g, ' ').trim().slice(0, 24);
    if (!value) { input.focus(); return; }
    // Start at the usual size, shrinking long text so it fits across a photo
    const probe = document.createElement('canvas').getContext('2d');
    probe.font = wordFont({ size: 130 });
    const size = Math.max(56, Math.min(130, Math.floor((130 * 480) / probe.measureText(value).width)));
    addSticker({ type: 'word', value, size, color: defaultWordColor() });
    input.value = '';
  }
  $('#customTextForm').addEventListener('submit', (e) => { e.preventDefault(); addCustomText(); });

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
    WORD_STICKERS.forEach((w) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'word-btn';
      b.textContent = w;
      b.setAttribute('aria-label', `Add "${w}" sticker`);
      b.addEventListener('click', () => addSticker({ type: 'word', value: w, size: 130, color: defaultWordColor() }));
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
    if (!ed.rec || !ed.rec._imgs) return;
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
    const rec = ed.rec;
    ed.sel = -1;
    clearTimeout(saveTimer);
    if (!rec) return;
    // Save, then free this strip's decoded photos unless it was reopened meanwhile
    commitEdits(rec).then(() => {
      if (!(editorDlg.open && ed.rec === rec)) rec._imgs = null;
    });
  });

  // Make sure the strip image is up to date, synchronously, so Share/Download stay inside the tap.
  function finishNow() {
    const rec = ed.rec;
    if (!rec) return null;
    ed.sel = -1;
    scheduleRedraw();
    clearTimeout(saveTimer);
    if (isDirty(rec) && rec._imgs) applyRender(rec, renderStripSync(rec, rec._imgs), rec._ver);
    return rec;
  }
  $('#editorDownload').addEventListener('click', () => {
    const rec = finishNow();
    if (rec) downloadBlob(rec.blob, stripFilename(rec));
  });
  $('#editorShare').addEventListener('click', () => {
    const rec = finishNow();
    if (rec) shareFile(new File([rec.blob], stripFilename(rec), { type: 'image/png' }), rec.title);
  });
  $('#editorDelete').addEventListener('click', async () => {
    const rec = ed.rec;
    if (!rec || !confirm('Delete this strip?')) return;
    rec._deleted = true;
    ed.rec = null;
    editorDlg.close();
    rec._imgs = null;
    await store.remove(rec.id);
    state.strips = state.strips.filter((s) => s !== rec);
    if (rec.thumbUrl) URL.revokeObjectURL(rec.thumbUrl);
    renderGallery();
  });

  buildStickerTray();

  /* ================= Arrange: put several strips together and save them as one picture ================= */
  const ARR_SW = 432;
  const ARR_SH = Math.round((ARR_SW * STRIP.h) / STRIP.w);
  const ARR_MAX = 12;
  const deg = (d) => (d * Math.PI) / 180;
  const ARR_LAYOUTS = [
    { id: 'fan', name: 'Fan' },
    { id: 'spread', name: 'Spread' },
    { id: 'stack', name: 'Stack' },
    { id: 'scatter', name: 'Scatter' },
    { id: 'cascade', name: 'Cascade' },
  ];
  const ARR_BGS = [
    { name: 'Lilac', value: '#e4d6f6' },
    { name: 'Confetti', value: 'confetti' },
    { name: 'White', value: '#ffffff' },
    { name: 'Pink', value: '#fbdbe8' },
    { name: 'Butter', value: '#fff0c4' },
    { name: 'Plum', value: '#3d2470' },
    { name: 'Black', value: '#151217' },
    { name: 'See-through', value: 'none' },
  ];
  const arrangeDlg = $('#arrangeDlg');
  const arrCanvas = $('#arrangeCanvas');
  const arr = { picks: [], layout: 'fan', bg: '#e4d6f6', title: true, seed: 1, items: [], imgs: new Map(), W: 0, H: 0, drag: null, raf: 0 };

  // Where each strip's centre goes (x, y) and its tilt, before fitting to the picture.
  function arrangePlacements(layout, n, seed) {
    const rnd = seeded(seed * 7919 + n);
    const out = [];
    for (let i = 0; i < n; i++) {
      const mid = i - (n - 1) / 2;
      if (layout === 'spread') out.push({ x: i * (ARR_SW + 56), y: 0, rot: 0 });
      else if (layout === 'fan') {
        const total = Math.min(14 * (n - 1), 84);
        const a = n > 1 ? deg(-total / 2 + (i * total) / (n - 1)) : 0;
        const r = ARR_SH * 0.42;
        out.push({ x: Math.sin(a) * r, y: -Math.cos(a) * r, rot: a });
      } else if (layout === 'stack') out.push({ x: mid * 34, y: mid * 24, rot: deg((rnd() - 0.5) * 12) });
      else if (layout === 'scatter') {
        const rows = n > 4 ? 2 : 1;
        const cols = Math.ceil(n / rows);
        const col = i % cols, row = Math.floor(i / cols);
        out.push({
          x: col * ARR_SW * 0.8 + (rnd() - 0.5) * 90,
          y: row * ARR_SH * 0.62 + (col % 2 ? 80 : 0) + (rnd() - 0.5) * 70,
          rot: deg((rnd() - 0.5) * 32),
        });
      } else out.push({ x: i * ARR_SW * 0.45, y: i * ARR_SH * 0.07, rot: deg(-3) }); // cascade
    }
    return out;
  }

  // Bounding box of rotated strips
  function arrangeBounds(items) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const it of items) {
      const c = Math.abs(Math.cos(it.rot)), s = Math.abs(Math.sin(it.rot));
      const hw = (ARR_SW * c + ARR_SH * s) / 2, hh = (ARR_SW * s + ARR_SH * c) / 2;
      x0 = Math.min(x0, it.x - hw); x1 = Math.max(x1, it.x + hw);
      y0 = Math.min(y0, it.y - hh); y1 = Math.max(y1, it.y + hh);
    }
    return { x0, y0, x1, y1 };
  }

  function applyLayout() {
    const pl = arrangePlacements(arr.layout, arr.picks.length, arr.seed);
    arr.items = arr.picks.map((rec, i) => ({ rec, ...pl[i] }));
    if (!arr.items.length) { arr.W = 1200; arr.H = 800; return drawArrangePreview(); }
    const b = arrangeBounds(arr.items);
    const pad = 110;
    const titleH = arr.title ? 170 : 0;
    arr.W = Math.round(b.x1 - b.x0 + pad * 2);
    arr.H = Math.round(b.y1 - b.y0 + pad * 2 + titleH);
    // keep the picture from getting extremely thin
    if (arr.W < arr.H * 0.75) arr.W = Math.round(arr.H * 0.75);
    const offX = (arr.W - (b.x1 - b.x0)) / 2 - b.x0;
    const offY = pad - b.y0;
    for (const it of arr.items) { it.x += offX; it.y += offY; }
    drawArrangePreview();
  }

  function arrangeTitleText() {
    return (arr.picks[0] && arr.picks[0].title) || state.title;
  }

  function drawArrangement(ctx, k, forExport) {
    const { W, H } = arr;
    ctx.save();
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (arr.bg === 'none') {
      if (!forExport) { // checkerboard so "see-through" is visible while arranging
        for (let y = 0; y < H; y += 40) for (let x = 0; x < W; x += 40) {
          ctx.fillStyle = ((x + y) / 40) % 2 ? '#eeeaf4' : '#ffffff';
          ctx.fillRect(x, y, 40, 40);
        }
      }
    } else if (arr.bg === 'confetti') {
      ctx.fillStyle = '#ece2fa';
      ctx.fillRect(0, 0, W, H);
      const rnd = seeded(5);
      const kinds = ['dot', 'bar', 'star', 'heart', 'ring', 'dot'];
      for (let i = 0, n = Math.round((W * H) / 7000); i < n; i++) {
        drawPiece(ctx, kinds[(rnd() * kinds.length) | 0], rnd() * W, rnd() * H, 6 + rnd() * 10, rnd() * Math.PI,
          CONFETTI[(rnd() * 4) | 0], 0.75);
      }
    } else {
      ctx.fillStyle = arr.bg;
      ctx.fillRect(0, 0, W, H);
    }
    for (const it of arr.items) {
      const img = arr.imgs.get(it.rec);
      ctx.save();
      ctx.translate(it.x, it.y);
      ctx.rotate(it.rot);
      ctx.shadowColor = 'rgba(30, 18, 60, 0.32)';
      ctx.shadowBlur = 34;
      ctx.shadowOffsetY = 14;
      if (img) ctx.drawImage(img, -ARR_SW / 2, -ARR_SH / 2, ARR_SW, ARR_SH);
      else { ctx.fillStyle = '#ffffff'; ctx.fillRect(-ARR_SW / 2, -ARR_SH / 2, ARR_SW, ARR_SH); }
      ctx.restore();
    }
    if (arr.title && arr.items.length) {
      const dark = arr.bg !== 'none' && arr.bg !== 'confetti' && isDark(arr.bg);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = dark ? '#ffffff' : COLORS.plum;
      fitFont(ctx, arrangeTitleText(), 800, 84, W - 120, DISPLAY);
      ctx.fillText(arrangeTitleText(), W / 2, H - 92);
    }
    ctx.restore();
  }

  // The preview is drawn smaller; the saved picture is drawn full size.
  function drawArrangePreview() {
    cancelAnimationFrame(arr.raf);
    arr.raf = 0;
    const k = Math.min(1, 1500 / Math.max(arr.W, arr.H));
    const w = Math.round(arr.W * k), h = Math.round(arr.H * k);
    if (arrCanvas.width !== w || arrCanvas.height !== h) { arrCanvas.width = w; arrCanvas.height = h; }
    arr.pk = k;
    drawArrangement(arrCanvas.getContext('2d'), k, false);
    fitArrangeCanvas();
  }
  // Show the whole picture inside the preview area, whatever its shape
  function fitArrangeCanvas() {
    const st = arrCanvas.parentElement;
    const aw = st.clientWidth - 20, ah = st.clientHeight - 20;
    if (aw <= 0 || ah <= 0 || !arr.W) return;
    const k = Math.min(aw / arr.W, ah / arr.H);
    arrCanvas.style.width = `${Math.floor(arr.W * k)}px`;
    arrCanvas.style.height = `${Math.floor(arr.H * k)}px`;
  }
  window.addEventListener('resize', () => { if (arrangeDlg.open) fitArrangeCanvas(); });
  const scheduleArrange = () => { if (!arr.raf) arr.raf = requestAnimationFrame(drawArrangePreview); };

  function exportArrangement() {
    const k = Math.min(1, 4200 / Math.max(arr.W, arr.H));
    const c = document.createElement('canvas');
    c.width = Math.round(arr.W * k);
    c.height = Math.round(arr.H * k);
    drawArrangement(c.getContext('2d'), k, true);
    const blob = toBlobSync(c, 'image/png');
    c.width = c.height = 0;
    return blob;
  }
  function arrangeFilename() {
    return `${slug(arrangeTitleText())}-together-${stamp(new Date())}.png`;
  }

  async function loadArrangeImages() {
    const wanted = new Set(arr.picks);
    for (const rec of [...arr.imgs.keys()]) if (!wanted.has(rec)) arr.imgs.delete(rec);
    await Promise.all(arr.picks.map(async (rec) => {
      if (arr.imgs.has(rec)) return;
      try {
        const img = await loadBlobImage(rec.blob);
        if (arr.picks.includes(rec)) arr.imgs.set(rec, img);
      } catch {}
    }));
    scheduleArrange();
  }

  function renderArrangeTools() {
    // Strips to include, newest first; a number shows the order they're laid out in
    const pick = $('#arrangePick');
    pick.textContent = '';
    const newestFirst = [...state.strips].sort((a, b) => b.created - a.created);
    for (const rec of newestFirst) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pick-btn';
      const idx = arr.picks.indexOf(rec);
      b.setAttribute('aria-pressed', String(idx >= 0));
      b.setAttribute('aria-label', `Strip from ${new Date(rec.created).toLocaleTimeString()}`);
      const img = document.createElement('img');
      if (rec.thumbUrl) img.src = rec.thumbUrl;
      img.alt = '';
      b.appendChild(img);
      if (idx >= 0) { const n = document.createElement('b'); n.textContent = idx + 1; b.appendChild(n); }
      b.addEventListener('click', () => {
        const at = arr.picks.indexOf(rec);
        if (at >= 0) arr.picks.splice(at, 1);
        else if (arr.picks.length >= ARR_MAX) { toast(`Up to ${ARR_MAX} strips at a time`); return; }
        else arr.picks.push(rec);
        renderArrangeTools();
        applyLayout();
        loadArrangeImages();
      });
      pick.appendChild(b);
    }
    $('#arrangeCount').textContent = arr.picks.length ? `${arr.picks.length} picked` : 'none picked';

    const lay = $('#arrangeLayouts');
    lay.textContent = '';
    for (const L of ARR_LAYOUTS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'style-btn';
      b.appendChild(layoutIcon(L.id));
      const label = document.createElement('span');
      label.textContent = L.name;
      b.appendChild(label);
      b.setAttribute('aria-label', `${L.name} layout`);
      b.setAttribute('aria-pressed', String(arr.layout === L.id));
      b.addEventListener('click', () => {
        if (arr.layout === L.id) arr.seed++; // tap again for a new variation
        arr.layout = L.id;
        renderArrangeTools();
        applyLayout();
      });
      lay.appendChild(b);
    }

    const bgs = $('#arrangeBg');
    bgs.textContent = '';
    for (const c of ARR_BGS) {
      const b = swatchButton(`${c.name} background`, c.value.startsWith('#') ? c.value : null, arr.bg === c.value, () => {
        arr.bg = c.value;
        renderArrangeTools();
        drawArrangePreview();
      });
      b.classList.remove('none');
      if (c.value === 'confetti') b.style.background = 'radial-gradient(circle at 30% 35%, #ff8fbe 0 3px, transparent 4px), radial-gradient(circle at 70% 60%, #8fdcc8 0 3px, transparent 4px), radial-gradient(circle at 45% 75%, #ffd98a 0 3px, transparent 4px), #ece2fa';
      if (c.value === 'none') b.style.background = 'repeating-conic-gradient(#ddd6e8 0 25%, #fff 0 50%) 0 0 / 12px 12px';
      bgs.appendChild(b);
    }
    $('#arrangeTitle').checked = arr.title;
    $('#arrangeDownload').disabled = !arr.picks.length;
  }

  // Small diagram of each layout for its button
  function layoutIcon(id) {
    const c = document.createElement('canvas');
    const W = 96, H = 64, k = 2;
    c.width = W * k; c.height = H * k;
    const x = c.getContext('2d');
    x.scale(k, k);
    x.fillStyle = '#f3ecfd';
    x.fillRect(0, 0, W, H);
    const items = arrangePlacements(id, 3, 1).map((p) => ({ ...p }));
    const b = arrangeBounds(items);
    const s = Math.min((W - 14) / (b.x1 - b.x0), (H - 10) / (b.y1 - b.y0));
    const cols = [COLORS.pink, COLORS.lilac, COLORS.mint];
    items.forEach((it, i) => {
      x.save();
      x.translate(W / 2 + (it.x - (b.x0 + b.x1) / 2) * s, H / 2 + (it.y - (b.y0 + b.y1) / 2) * s);
      x.rotate(it.rot);
      x.fillStyle = '#ffffff';
      x.strokeStyle = COLORS.plum;
      x.lineWidth = 1.5;
      x.fillRect(-ARR_SW * s / 2, -ARR_SH * s / 2, ARR_SW * s, ARR_SH * s);
      x.strokeRect(-ARR_SW * s / 2, -ARR_SH * s / 2, ARR_SW * s, ARR_SH * s);
      x.fillStyle = cols[i];
      for (let j = 0; j < 4; j++) x.fillRect(-ARR_SW * s / 2 + 2, -ARR_SH * s / 2 + 2 + j * (ARR_SH * s - 8) / 4.4, ARR_SW * s - 4, (ARR_SH * s - 8) / 5);
      x.restore();
    });
    c.setAttribute('aria-hidden', 'true');
    return c;
  }

  function openArrange() {
    if (!state.strips.length) return;
    const newestFirst = [...state.strips].sort((a, b) => b.created - a.created);
    arr.picks = arr.picks.filter((r) => state.strips.includes(r));
    if (!arr.picks.length) arr.picks = newestFirst.slice(0, 3);
    renderArrangeTools();
    applyLayout();
    $('#arrangeShare').hidden = !canShareFile(new File([new Blob(['x'], { type: 'image/png' })], 'x.png', { type: 'image/png' }));
    if (!arrangeDlg.open) arrangeDlg.showModal();
    requestAnimationFrame(fitArrangeCanvas);
    ensureFonts().then(scheduleArrange);
    loadArrangeImages();
  }

  // Drag a strip to move it; it comes to the front.
  function arrangePoint(e) {
    const r = arrCanvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * arr.W, y: ((e.clientY - r.top) / r.height) * arr.H };
  }
  arrCanvas.addEventListener('pointerdown', (e) => {
    const p = arrangePoint(e);
    for (let i = arr.items.length - 1; i >= 0; i--) {
      const it = arr.items[i];
      const dx = p.x - it.x, dy = p.y - it.y;
      const c = Math.cos(-it.rot), s = Math.sin(-it.rot);
      if (Math.abs(dx * c - dy * s) <= ARR_SW / 2 && Math.abs(dx * s + dy * c) <= ARR_SH / 2) {
        arr.items.splice(i, 1);
        arr.items.push(it);
        arr.drag = { it, ox: p.x - it.x, oy: p.y - it.y, id: e.pointerId };
        arrCanvas.setPointerCapture(e.pointerId);
        arrCanvas.classList.add('dragging');
        scheduleArrange();
        e.preventDefault();
        return;
      }
    }
  });
  arrCanvas.addEventListener('pointermove', (e) => {
    const d = arr.drag;
    if (!d || d.id !== e.pointerId) return;
    const p = arrangePoint(e);
    d.it.x = Math.max(0, Math.min(arr.W, p.x - d.ox));
    d.it.y = Math.max(0, Math.min(arr.H, p.y - d.oy));
    scheduleArrange();
  });
  const endArrangeDrag = () => { arr.drag = null; arrCanvas.classList.remove('dragging'); };
  arrCanvas.addEventListener('pointerup', endArrangeDrag);
  arrCanvas.addEventListener('pointercancel', endArrangeDrag);

  $('#arrangeBtn').addEventListener('click', openArrange);
  $('#arrangeTitle').addEventListener('change', (e) => { arr.title = e.target.checked; applyLayout(); });
  $('#arrangeShuffle').addEventListener('click', () => { arr.seed++; applyLayout(); });
  $('#arrangeDone').addEventListener('click', () => arrangeDlg.close());
  $('#arrangeClose').addEventListener('click', () => arrangeDlg.close());
  $('#arrangeDownload').addEventListener('click', () => {
    if (!arr.picks.length) return;
    downloadBlob(exportArrangement(), arrangeFilename());
  });
  $('#arrangeShare').addEventListener('click', () => {
    if (!arr.picks.length) return;
    shareFile(new File([exportArrangement()], arrangeFilename(), { type: 'image/png' }), arrangeTitleText());
  });
  arrangeDlg.addEventListener('close', () => {
    arr.imgs.clear(); // free the full-size strips
    arr.drag = null;
  });

  // Gallery actions
  $('#reelBtn').addEventListener('click', openReel);
  $('#clearBtn').addEventListener('click', async () => {
    if (!confirm(`Delete all ${state.strips.length} strips from this device? Download any you want to keep first.`)) return;
    await store.clear();
    state.strips.forEach((s) => { s._deleted = true; if (s.thumbUrl) URL.revokeObjectURL(s.thumbUrl); });
    state.strips = [];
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
    const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || '');
    if (editorDlg.open && !typing && (e.key === 'Delete' || e.key === 'Backspace') && ed.sel >= 0) {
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
    state.strips = recs.map((r) => ({ ...r, thumbUrl: r.thumb ? URL.createObjectURL(r.thumb) : null }));
    renderGallery();
    // Strips saved by older versions have no thumbnail yet: make them one at a time
    (async () => {
      for (const r of state.strips) {
        if (r.thumb || r._deleted) continue;
        try { setThumb(r, await thumbFromBlob(r.blob)); store.put(persist(r)); renderGallery(); } catch {}
      }
    })();
    ensureFonts();
    spawnBgConfetti();
    startCamera();
  }

  // Works offline after the first visit (needs https or localhost)
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }
  // Ask the browser not to clear saved strips when space runs low
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  init();
})();
