/* DrawNAsk page overlay (content script, injected only while a session is active).
   A transparent canvas above the page; in Browse mode it ignores the mouse so the page works normally. */
(() => {
  const HOST = 'draw-explain-overlay-host';
  if (window.__deOverlay?.alive()) { window.__deOverlay.show(); return; }
  document.getElementById(HOST)?.remove(); // left over from a reloaded extension version

  const send = m => chrome.runtime.sendMessage(m);
  const IS_BOARD = location.protocol === 'chrome-extension:' && location.pathname.endsWith('/whiteboard.html');
  const uuid = () => crypto.randomUUID();
  let S = null, mounted = false, closeFn = null, showFn = null;
  window.__deOverlay = { alive: () => { try { return mounted && !!chrome.runtime?.id; } catch { return false; } }, show: () => showFn?.() };

  chrome.runtime.onMessage.addListener(function bootstrap(m, _, reply) {
    if (m.type === 'de-ping') { reply({ ok: mounted }); return; }
  });
  (async () => {
    try { S = await send({ type: 'de-init', url: location.href, title: document.title }); } catch { return; }
    if (S?.active && !mounted && !document.getElementById(HOST)) mount();
  })();

  function mount() {
    mounted = true;
    const host = document.createElement('div'); host.id = HOST;
    host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important;display:block!important';
    document.documentElement.append(host);
    const root = host.attachShadow({ mode: 'closed' });
    const TOOLS = [['pen', 'Pen', '✎'], ['rect', 'Box', '▭'], ['ellipse', 'Circle', '◯'], ['arrow', 'Arrow', '➜'], ['text', 'Text', 'T'], ['pointer', 'Point (link speech to a drawing by hovering/clicking it)', '☝'], ['eraser', 'Eraser (click a drawing to remove it)', '⌫']];
    const COLORS = ['#e53935', '#1e88e5', '#43a047', '#fb8c00', '#111111'];
    root.innerHTML = `<style>
      *{box-sizing:border-box} canvas{position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;touch-action:auto}
      canvas.draw{pointer-events:auto;touch-action:none;cursor:crosshair} canvas.pointer{cursor:pointer} canvas.eraser{cursor:not-allowed}
      #bar{position:fixed;top:10px;right:10px;width:min(560px,calc(100vw - 20px));background:#fff;color:#17212b;border:1px solid #9aa7b4;border-radius:10px;box-shadow:0 4px 18px #0005;font:13px/1.3 system-ui,sans-serif;pointer-events:auto;padding:6px;user-select:none}
      .row{display:flex;gap:4px;align-items:center;flex-wrap:wrap;margin:2px 0}
      button,select,input{font:inherit;color:#17212b} button{padding:4px 7px;border:1px solid #b9c3cc;background:#fff;border-radius:6px;cursor:pointer;min-width:28px}
      button:hover{background:#eef4f8} button[aria-pressed=true]{background:#17674f;color:#fff;border-color:#17674f} button:disabled{opacity:.45;cursor:default}
      #rec{background:#c62828;color:#fff;border-color:#c62828;font-weight:600} #rec.on{background:#fff;color:#c62828}
      #grip{cursor:move;padding:0 4px;color:#7b8794} #clock{font-variant-numeric:tabular-nums;font-weight:600;color:#c62828;min-width:44px}
      .sw{width:18px;height:18px;border-radius:50%;padding:0;min-width:0;border:2px solid #fff;outline:1px solid #b9c3cc} .sw[aria-pressed=true]{outline:2px solid #17212b}
      #live{font-size:12px;color:#185b4c;max-height:54px;overflow:auto;white-space:pre-wrap;margin-top:3px} #live:empty{display:none} #live i{color:#7b8794}
      #msg{font-size:12px;color:#42536a;margin-top:2px} #msg.err{color:#b71c1c}
      .sep{width:1px;height:20px;background:#d5dde4;margin:0 2px} [hidden]{display:none!important}
      #textInput{position:fixed;pointer-events:auto;font:20px system-ui;padding:2px 4px;border:2px dashed #1e88e5;background:#fffd;min-width:120px}
      #laser{position:fixed;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;background:#e53935aa;box-shadow:0 0 10px #e53935;pointer-events:none}
    </style>
    <canvas></canvas><div id="laser" hidden></div><input id="textInput" hidden placeholder="Type, then Enter">
    <div id="bar" role="toolbar" aria-label="DrawNAsk">
      <div class="row"><span id="grip" title="Drag to move">⋮⋮</span><b>DrawNAsk</b>
        <button id="rec" title="Start recording your voice and drawing">● Draw &amp; Record</button><span id="clock"></span>
        <button id="pause" disabled>Pause</button><button id="stop" disabled>Stop</button><span class="sep"></span>
        <button id="browse" aria-pressed="true" title="Use the page normally (Esc)">Browse</button><button id="draw" aria-pressed="false" title="Draw on the page (Alt+Shift+D)">Draw</button>
        <span style="flex:1"></span><button id="collapse" title="Collapse">–</button></div>
      <div id="more">
        <div class="row" id="tools">${TOOLS.map(([t, n, i]) => `<button data-tool="${t}" title="${n}" aria-pressed="false">${i}</button>`).join('')}<span class="sep"></span>
          ${COLORS.map(c => `<button class="sw" data-color="${c}" style="background:${c}" title="Colour" aria-pressed="false"></button>`).join('')}<input id="color" type="color" title="Custom colour" style="width:26px;height:22px;padding:0;border:0">
          <select id="width" title="Line width"><option value="2">thin</option><option value="4" selected>medium</option><option value="8">thick</option></select><span class="sep"></span>
          <button id="undo" title="Undo">↶</button><button id="redo" title="Redo">↷</button><button id="clear" title="Remove all drawings on this page">Clear</button></div>
        <div class="row"><button id="visible" title="Save an image of the visible area">Save visible</button><button id="full" title="Save an image of the whole page">Save full page</button>
          <button id="zip" title="Download everything as one ZIP">⬇ ZIP</button><button id="panel" title="Open transcript and export panel">Panel</button><button id="agent" title="Let the agent answer (stops the recording first)" style="background:#17674f;color:#fff;border-color:#17674f">✨ Ask</button><button id="board" title="Switch to the whiteboard (recording continues)">▢ Whiteboard</button><button id="browse-pages" title="Back to the web pages (recording continues)">🌐 Browse pages</button><button id="newboard" title="Start another blank whiteboard">+ New board</button><span style="flex:1"></span>
          <button id="hide" title="Hide toolbar on this page (click the extension icon to show again)">Hide</button><button id="end" title="Finish and remove the toolbar from all pages">End session</button></div>
      </div>
      <div id="live" aria-live="polite"></div><div id="msg" role="status"></div>
    </div>`;
    const $ = q => root.querySelector(q), c = $('canvas'), ctx = c.getContext('2d'), bar = $('#bar'), ti = $('#textInput');
    let docId = S.docId || uuid(), pageUrl = location.href, objects = (S.objects || []).map(o => ({ ...o })), undoStack = [], redoStack = [];
    let drawing = false, tool = S.tool || 'pen', color = S.color || COLORS[0], current = null, frame = 0, busy = false, prepared = null, autoTimer = 0, hiddenFixed = [];
    let rec = { state: 'idle' }, clockTimer = 0, msgTimer = 0;
    const info = () => ({ docId, url: pageUrl, title: document.title });
    const msg = (t, err = false, ms = 0) => { $('#msg').textContent = t; $('#msg').classList.toggle('err', err); clearTimeout(msgTimer); if (ms) msgTimer = setTimeout(() => { $('#msg').textContent = ''; }, ms); };
    const log = (type, data = {}) => send({ type: 'de-event', sessionId: S.sessionId, event: { ...info(), type, ...data } }).catch(() => {});
    const persist = () => send({ type: 'de-doc', sessionId: S.sessionId, ...info(), objects }).catch(() => {});

    /* ---------- geometry ---------- */
    const bboxOf = o => { if (o.tool === 'text') { const [x, y] = o.points[0]; return { x, y: y - 22, w: Math.max(20, (o.text || '').length * 11), h: 28 }; }
      const xs = o.points.map(p => p[0]), ys = o.points.map(p => p[1]); const x = Math.min(...xs), y = Math.min(...ys); return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }; };
    const distSeg = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy; const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0; return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); };
    function onStroke(o, p, tol) { // distance-to-shape test, used by the eraser
      const b = o.bbox, [x, y] = p;
      if (o.tool === 'text') return x >= b.x - tol && x <= b.x + b.w + tol && y >= b.y - tol && y <= b.y + b.h + tol;
      if (o.tool === 'rect') { const inX = x >= b.x - tol && x <= b.x + b.w + tol, inY = y >= b.y - tol && y <= b.y + b.h + tol; return inX && inY && (Math.abs(x - b.x) < tol || Math.abs(x - b.x - b.w) < tol || Math.abs(y - b.y) < tol || Math.abs(y - b.y - b.h) < tol); }
      if (o.tool === 'ellipse') { const rx = b.w / 2 || 1, ry = b.h / 2 || 1, d = Math.hypot((x - b.x - rx) / rx, (y - b.y - ry) / ry); return Math.abs(d - 1) * Math.min(rx, ry) < tol; }
      for (let i = 1; i < o.points.length; i++) if (distSeg(p, o.points[i - 1], o.points[i]) < tol) return true;
      return o.points.length === 1 && Math.hypot(x - o.points[0][0], y - o.points[0][1]) < tol;
    }
    const inside = (o, [x, y], pad = 10) => { const b = o.bbox; return x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad; };
    function hitObjects(p) { // smallest shape first: when shapes nest, the inner one is what the user points at
      return objects.filter(o => o.tool === 'arrow' || o.tool === 'pen' ? onStroke(o, p, 14) : inside(o, p)).sort((a, b) => a.bbox.w * a.bbox.h - b.bbox.w * b.bbox.h);
    }
    function describeElementAt(cx, cy) { // what the drawing marks on the page — never reads values typed into fields
      if (IS_BOARD) return null;
      if (cx < 0 || cy < 0 || cx > innerWidth || cy > innerHeight) return null;
      const el0 = document.elementsFromPoint(cx, cy).find(e => e !== host && !host.contains(e)); if (!el0) return null;
      const el = el0.closest('a,button,input,select,textarea,label,[role],h1,h2,h3,h4,h5,h6,img,svg,video,li,td,th,p') || el0;
      const t = (s, n = 80) => (s || '').replace(/\s+/g, ' ').trim().slice(0, n) || undefined;
      const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).filter(Boolean).map(x => '.' + x).join('') : '';
      return { tag: el.tagName.toLowerCase(), id: el.id || undefined, selector: el.tagName.toLowerCase() + (el.id ? '#' + el.id : cls), role: el.getAttribute('role') || undefined, name: el.getAttribute('name') || undefined,
        label: t(el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('alt') || el.getAttribute('placeholder')), type: el.getAttribute('type') || undefined,
        text: ['input', 'textarea', 'select'].includes(el.tagName.toLowerCase()) ? undefined : t(el.innerText), href: el.href ? String(el.href).slice(0, 300) : undefined };
    }

    /* All visible page text inside a drawing, line by line. Never reads values typed into fields. */
    function textInside(o) {
      if (IS_BOARD || o.tool === 'text') return '';
      const MAX = 1500, b = o.bbox;
      let area = { l: b.x, t: b.y, r: b.x + b.w, b: b.y + b.h };
      if (o.tool === 'arrow') { // an arrow marks what its tip points at
        const [x, y] = o.points.at(-1); let el = document.elementsFromPoint(x - scrollX, y - scrollY).find(e => e !== host);
        while (el && el !== document.body && (el.innerText || '').trim().length < 25 && el.parentElement) el = el.parentElement;
        return el && el !== document.body && el !== document.documentElement ? (el.innerText || '').replace(/\s*\n\s*/g, '\n').trim().slice(0, 400) : '';
      }
      if (o.tool === 'pen' && b.h < 16) area.t -= 24; // an underline marks the words above it
      const inArea = r => { const x = (r.left + r.right) / 2 + scrollX, y = (r.top + r.bottom) / 2 + scrollY; return r.width > 0 && x >= area.l && x <= area.r && y >= area.t && y <= area.b; };
      const range = document.createRange(), pieces = [], replaced = new Set();
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let count = 0;
      for (let node = walker.nextNode(); node && ++count < 30000; node = walker.nextNode()) {
        if (!node.data.trim()) continue;
        range.selectNodeContents(node); const rects = [...range.getClientRects()]; if (!rects.some(inArea)) continue;
        const el = node.parentElement; if (el.closest('script,style,noscript,textarea,select,option') || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
        let text = node.data, rect = rects.find(inArea);
        // Shops often show "$12" + small "99" and keep the real "$12.99" next to it for screen readers: use that one.
        const fake = el.closest('[aria-hidden="true"]'), real = fake && [...fake.parentElement.children].find(x => x !== fake && x.getAttribute('aria-hidden') !== 'true' && /\d/.test(x.textContent) && x.getBoundingClientRect().width <= 2);
        if (real) { if (replaced.has(real)) continue; replaced.add(real); text = real.textContent; }
        else if (el.getBoundingClientRect().width <= 2) continue; // screen-reader-only text
        else if (!rects.every(inArea)) { // partly inside: keep only the words inside
          text = ''; for (const m of node.data.matchAll(/\S+/g)) { range.setStart(node, m.index); range.setEnd(node, m.index + m[0].length); if (inArea(range.getBoundingClientRect())) text += ' ' + m[0]; }
        }
        text = text.replace(/\s+/g, ' ').trim(); if (!text) continue;
        const struck = el.closest('s,strike,del,[data-a-strike="true"]') || getComputedStyle(el).textDecorationLine.includes('line-through') || getComputedStyle(el.parentElement || el).textDecorationLine.includes('line-through');
        if (struck) text = `[struck out: ${text}]`;
        pieces.push({ text, rect, size: parseFloat(getComputedStyle(el).fontSize) });
      }
      let out = '', last = null;
      for (const p of pieces) {
        if (last) {
          const sameLine = p.rect.top < last.rect.bottom - 2 && p.rect.bottom > last.rect.top + 2 && p.rect.left >= last.rect.left;
          const cents = sameLine && /\d$/.test(last.text) && /^\d\d$/.test(p.text) && p.size < last.size * .8; // 12 + small 99 = 12.99
          out += cents ? '.' : !sameLine ? '\n' : p.rect.left - last.rect.right > 1 ? ' ' : '';
        }
        out += p.text; last = p; if (out.length > MAX) return out.slice(0, MAX) + '…';
      }
      return out;
    }

    /* ---------- rendering ---------- */
    function paint(o, highlight) {
      const [x, y] = o.points[0], [u, v] = o.points.at(-1);
      ctx.save(); ctx.strokeStyle = ctx.fillStyle = o.color; ctx.lineWidth = o.width || 4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.beginPath();
      if (highlight) { ctx.shadowColor = '#ffeb3b'; ctx.shadowBlur = 12; }
      if (o.tool === 'rect') ctx.strokeRect(x, y, u - x, v - y);
      else if (o.tool === 'ellipse') { ctx.ellipse((x + u) / 2, (y + v) / 2, Math.abs(u - x) / 2, Math.abs(v - y) / 2, 0, 0, Math.PI * 2); ctx.stroke(); }
      else if (o.tool === 'arrow') { const a = Math.atan2(v - y, u - x), h = 12 + (o.width || 4) * 2; ctx.moveTo(x, y); ctx.lineTo(u, v); ctx.moveTo(u - h * Math.cos(a - .45), v - h * Math.sin(a - .45)); ctx.lineTo(u, v); ctx.lineTo(u - h * Math.cos(a + .45), v - h * Math.sin(a + .45)); ctx.stroke(); }
      else if (o.tool === 'text') { ctx.font = 'bold 20px system-ui,sans-serif'; ctx.lineWidth = 4; ctx.strokeStyle = '#fff'; ctx.strokeText(o.text, x, y); ctx.fillText(o.text, x, y); }
      else { ctx.moveTo(x, y); if (o.points.length === 1) ctx.lineTo(x + .1, y); for (const p of o.points.slice(1)) ctx.lineTo(p[0], p[1]); ctx.stroke(); }
      ctx.restore();
      if (o.label) { // the readable ID is drawn on the page so it appears in saved images
        const b = o.bbox || bboxOf(o); ctx.save(); ctx.font = 'bold 12px system-ui,sans-serif';
        const w = ctx.measureText(o.label).width + 10, lx = Math.max(scrollX + 2, b.x), ly = Math.max(scrollY + 2, b.y - 19);
        ctx.fillStyle = o.color; ctx.fillRect(lx, ly, w, 17); ctx.fillStyle = '#fff'; ctx.fillText(o.label, lx + 5, ly + 13); ctx.restore();
      }
    }
    let highlighted = new Set();
    /* The agent's answer, drawn back on top of the user's own drawings (see draw_answer in tools.js). */
    let marks = new Map(), marksAt = 0;
    function paintMark(o, m) {
      const t = Math.max(0, Math.min(1, (performance.now() - marksAt) / 900)), ease = 1 - (1 - t) ** 3, win = m.verdict === 'winner', col = win ? '#0b7a4b' : '#46566a', b = o.bbox, pad = 9;
      const x = b.x - pad, y = b.y - pad, w = b.w + 2 * pad, h = b.h + 2 * pad;
      if (win) { ctx.save(); ctx.strokeStyle = col; ctx.lineWidth = 6; ctx.shadowColor = '#19c37d'; ctx.shadowBlur = 18; const len = 2 * (w + h); ctx.setLineDash([len * ease, len]); ctx.strokeRect(x, y, w, h); ctx.restore(); }
      ctx.save(); ctx.globalAlpha = ease; ctx.font = `bold ${win ? 17 : 13}px system-ui,sans-serif`; const text = (win ? '★ ' : '') + m.text, tw = ctx.measureText(text).width + 20, th = win ? 32 : 24;
      const bx = Math.max(scrollX + 4, Math.min(b.x + b.w / 2 - tw / 2, scrollX + innerWidth - tw - 4)), by = y + h + 6 + (1 - ease) * 14;
      ctx.fillStyle = col; ctx.beginPath(); ctx.roundRect(bx, by, tw, th, 8); ctx.fill(); ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.fillText(text, bx + 10, by + th / 2 + 1); ctx.restore();
      if (t < 1) schedule();
    }
    function render() {
      ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0); ctx.clearRect(0, 0, innerWidth, innerHeight); ctx.translate(-scrollX, -scrollY);
      const vx = scrollX, vy = scrollY, vw = innerWidth, vh = innerHeight;
      for (const o of objects) if (marks.has(o.label)) paintMark(o, marks.get(o.label)); // below the drawings, so their IDs stay readable
      for (const o of objects) { const b = o.bbox; if (b.x > vx + vw + 40 || b.x + b.w < vx - 40 || b.y > vy + vh + 40 || b.y + b.h < vy - 40) continue; paint(o, highlighted.has(o.id)); }
      if (current && current.tool !== 'eraser') paint(current);
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; render(); }); };
    function resize() { c.width = Math.round(innerWidth * devicePixelRatio); c.height = Math.round(innerHeight * devicePixelRatio); render(); }
    resize(); addEventListener('resize', resize); addEventListener('scroll', schedule, { passive: true, capture: true });

    /* ---------- modes and tools ---------- */
    function setMode(on) {
      finishText(); drawing = on; c.className = on ? 'draw ' + (tool === 'pointer' ? 'pointer' : tool === 'eraser' ? 'eraser' : '') : '';
      $('#browse').setAttribute('aria-pressed', String(!on)); $('#draw').setAttribute('aria-pressed', String(on));
      $('#laser').hidden = true; msg(on ? 'Draw mode — Esc or Browse to use the page.' : 'Browse mode — the page works normally.', false, 3000);
    }
    function setTool(t) { tool = t; root.querySelectorAll('[data-tool]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tool === t))); send({ type: 'de-pref', prefs: { tool: t } }).catch(() => {}); setMode(true); }
    function setColor(col) { color = col; $('#color').value = col; root.querySelectorAll('[data-color]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.color === col))); send({ type: 'de-pref', prefs: { color: col } }).catch(() => {}); }
    root.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => setTool(b.dataset.tool));
    root.querySelectorAll('[data-color]').forEach(b => b.onclick = () => setColor(b.dataset.color));
    $('#color').oninput = () => setColor($('#color').value);
    $('#browse').onclick = () => setMode(false); $('#draw').onclick = () => setMode(true);
    setTool(tool); setColor(color); setMode(false);
    const onKey = e => { if (e.key === 'Escape' && drawing && $('#textInput').hidden) { setMode(false); } };
    addEventListener('keydown', onKey, true);

    const pt = e => [Math.round(e.clientX + scrollX), Math.round(e.clientY + scrollY)];
    async function commit(o) {
      o.bbox = bboxOf(o);
      const b = o.bbox, cx = (o.tool === 'arrow' ? o.points.at(-1)[0] : b.x + b.w / 2) - scrollX, cy = (o.tool === 'arrow' ? o.points.at(-1)[1] : b.y + b.h / 2) - scrollY;
      o.target = describeElementAt(cx, cy);
      o.pageText = textInside(o);
      objects.push(o); undoStack.push({ type: 'add', objs: [o] }); redoStack = []; schedule();
      try { const r = await send({ type: 'de-label', sessionId: S.sessionId, tool: o.tool }); o.label = r?.label || null; } catch {}
      if (!o.label) msg('Could not assign a drawing ID — is the session still active?', true);
      schedule(); persist();
      log('drawing.add', { startAt: o.createdAt, object: { id: o.id, label: o.label, tool: o.tool, color: o.color, width: o.width, text: o.text, bbox: o.bbox, points: o.points, target: o.target, pageText: o.pageText, scroll: [scrollX, scrollY], viewport: [innerWidth, innerHeight] } });
      queueAuto();
    }
    function removeObjs(objs, reason, record = true) {
      if (!objs.length) return; const ids = new Set(objs.map(o => o.id)); objects = objects.filter(o => !ids.has(o.id));
      if (record) { undoStack.push({ type: 'remove', objs, reason }); redoStack = []; }
      log('drawing.remove', { ids: [...ids], labels: objs.map(o => o.label), reason }); persist(); schedule(); queueAuto();
    }
    function restoreObjs(objs, reason) { objects.push(...objs); log('drawing.restore', { ids: objs.map(o => o.id), labels: objs.map(o => o.label), reason }); persist(); schedule(); queueAuto(); }
    $('#undo').onclick = () => { const op = undoStack.pop(); if (!op) return; redoStack.push(op); op.type === 'add' ? removeObjs(op.objs, 'undo', false) : restoreObjs(op.objs, 'undo'); };
    $('#redo').onclick = () => { const op = redoStack.pop(); if (!op) return; undoStack.push(op); op.type === 'add' ? restoreObjs(op.objs, 'redo') : removeObjs(op.objs, op.reason === 'clear' ? 'clear' : 'erase', false); };
    $('#clear').onclick = () => removeObjs([...objects], 'clear');

    let erased = [];
    c.addEventListener('pointerdown', e => {
      if (!drawing || e.button !== 0 || prepared) return; e.preventDefault(); const p = pt(e);
      if (tool === 'text') { openText(e.clientX, e.clientY, p); return; }
      if (tool === 'pointer') { const hit = hitObjects(p)[0]; if (hit) { log('drawing.select', { id: hit.id, label: hit.label }); highlighted = new Set([hit.id]); schedule(); setTimeout(() => { highlighted.delete(hit.id); schedule(); }, 1200); msg('Selected ' + hit.label, false, 2000); } return; }
      c.setPointerCapture(e.pointerId);
      if (tool === 'eraser') { erased = []; current = { tool: 'eraser' }; eraseAt(p); return; }
      current = { id: uuid(), tool, color, width: Number($('#width').value), points: [p], createdAt: Date.now() }; schedule();
    });
    function eraseAt(p) { const hit = objects.filter(o => onStroke(o, p, 12)); if (hit.length) { erased.push(...hit); const ids = new Set(hit.map(o => o.id)); objects = objects.filter(o => !ids.has(o.id)); schedule(); } }
    c.addEventListener('pointermove', e => {
      if (drawing && tool === 'pointer') { const l = $('#laser'); l.hidden = false; l.style.left = e.clientX + 'px'; l.style.top = e.clientY + 'px'; }
      if (!current) return; const p = pt(e);
      if (current.tool === 'eraser') return eraseAt(p);
      if (current.tool === 'pen') { const l = current.points.at(-1); if (Math.hypot(p[0] - l[0], p[1] - l[1]) >= 2) current.points.push(p); } else current.points[1] = p;
      schedule();
    });
    const endStroke = e => {
      if (!current) return; const o = current; current = null;
      if (o.tool === 'eraser') { if (erased.length) { const objs = erased; erased = []; objects.push(...objs); removeObjs(objs, 'erase'); } return; }
      if (e?.type === 'pointerup') { const p = pt(e); if (o.tool === 'pen') o.points.push(p); else o.points[1] = p; }
      if (o.tool !== 'pen' && o.points.length < 2) o.points[1] = o.points[0];
      const b = bboxOf(o); if (o.tool !== 'pen' && b.w < 4 && b.h < 4) { schedule(); return; } // ignore accidental clicks
      commit(o);
    };
    c.addEventListener('pointerup', endStroke); c.addEventListener('pointercancel', endStroke);
    c.addEventListener('pointerleave', () => { $('#laser').hidden = true; });

    /* text tool: type directly where you clicked */
    let textAt = null;
    function openText(cx, cy, p) { textAt = p; ti.hidden = false; ti.value = ''; ti.style.left = cx + 'px'; ti.style.top = (cy - 18) + 'px'; ti.style.color = color; ti.focus(); }
    function finishText(cancel) { if (ti.hidden) return; const text = ti.value.trim(); ti.hidden = true; if (!cancel && text && textAt) commit({ id: uuid(), tool: 'text', color, width: 4, text, points: [textAt], createdAt: Date.now() }); textAt = null; }
    ti.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') finishText(); if (e.key === 'Escape') finishText(true); });
    ti.addEventListener('blur', () => finishText());

    /* pointing: hovering over a drawing (in Browse or Draw mode) is logged so speech like "this" can be linked */
    let hover = { ids: '', since: 0, labels: [] }, lastMove = 0, moveTimer = 0, lastXY = null;
    const onMove = e => { // throttled, but the final position is always evaluated (trailing call)
      lastXY = [e.clientX + scrollX, e.clientY + scrollY]; if (!objects.length && !hover.ids) return;
      const wait = 60 - (Date.now() - lastMove); clearTimeout(moveTimer);
      if (wait > 0) { moveTimer = setTimeout(() => hoverAt(lastXY), wait); return; }
      hoverAt(lastXY);
    };
    const hoverAt = p => {
      const now = Date.now(); lastMove = now;
      const hits = hitObjects(p).slice(0, 1), key = hits.map(o => o.id).join(',');
      if (key === hover.ids) return;
      if (hover.ids && now - hover.since >= 350) log('pointer.dwell', { ids: hover.ids.split(','), labels: hover.labels, startAt: hover.since, mode: drawing ? tool : 'browse' });
      hover = { ids: key, since: now, labels: hits.map(o => o.label) };
    };
    addEventListener('pointermove', onMove, { passive: true, capture: true });

    /* ---------- toolbar drag / collapse / hide ---------- */
    if (S.toolbarPos) { bar.style.left = Math.min(S.toolbarPos.x, innerWidth - 80) + 'px'; bar.style.top = Math.min(S.toolbarPos.y, innerHeight - 40) + 'px'; bar.style.right = 'auto'; }
    $('#grip').addEventListener('pointerdown', e => {
      const r = bar.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top; $('#grip').setPointerCapture(e.pointerId);
      const mv = ev => { bar.style.left = Math.max(0, Math.min(innerWidth - 60, ev.clientX - dx)) + 'px'; bar.style.top = Math.max(0, Math.min(innerHeight - 30, ev.clientY - dy)) + 'px'; bar.style.right = 'auto'; };
      const up = () => { $('#grip').removeEventListener('pointermove', mv); const r2 = bar.getBoundingClientRect(); send({ type: 'de-pref', prefs: { toolbarPos: { x: r2.left, y: r2.top } } }).catch(() => {}); };
      $('#grip').addEventListener('pointermove', mv); $('#grip').addEventListener('pointerup', up, { once: true });
    });
    $('#collapse').onclick = () => { const h = $('#more').hidden = !$('#more').hidden; $('#collapse').textContent = h ? '+' : '–'; };
    $('#hide').onclick = () => { setMode(false); host.style.setProperty('display', 'none', 'important'); };
    showFn = () => host.style.setProperty('display', 'block', 'important');

    /* ---------- capture ---------- */
    const frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const dims = () => { const d = document.scrollingElement || document.documentElement; return { ok: true, x: scrollX, y: scrollY, w: innerWidth, h: innerHeight, height: Math.max(d.scrollHeight, innerHeight), dpr: devicePixelRatio }; };
    const jump = (x, y) => window.scrollTo({ left: x, top: y, behavior: 'instant' });
    function hideFixed() { // fixed/sticky headers would repeat in every tile of a full-page image
      const all = document.body ? document.body.querySelectorAll('*') : []; let n = 0;
      for (const el of all) { if (++n > 8000) break; const p = getComputedStyle(el).position; if (p === 'fixed' || p === 'sticky') { hiddenFixed.push([el, el.style.getPropertyValue('visibility'), el.style.getPropertyPriority('visibility')]); el.style.setProperty('visibility', 'hidden', 'important'); } }
    }
    function restoreFixed() { for (const [el, v, p] of hiddenFixed) v ? el.style.setProperty('visibility', v, p) : el.style.removeProperty('visibility'); hiddenFixed = []; }
    async function restoreView() { if (!prepared) return; const old = prepared; prepared = null; restoreFixed(); jump(old.x, old.y); bar.style.visibility = 'visible'; render(); }
    function visibleObjects(full) {
      const vx = scrollX, vy = scrollY, vw = innerWidth, vh = innerHeight;
      return objects.filter(o => full || !(o.bbox.x > vx + vw || o.bbox.x + o.bbox.w < vx || o.bbox.y > vy + vh || o.bbox.y + o.bbox.h < vy)).map(o => ({ id: o.id, label: o.label, bbox: o.bbox }));
    }
    let autoKeys = new Set();
    function queueAuto() {
      clearTimeout(autoTimer);
      autoTimer = setTimeout(() => {
        const key = Math.round(scrollX) + ':' + Math.round(scrollY);
        if (busy || document.hidden || location.href !== pageUrl) return;
        if (!visibleObjects(false).length && !autoKeys.has(key)) return;
        autoKeys.add(key); save(false, true);
      }, 900);
    }
    async function save(full, auto = false) {
      if (busy) return; busy = true; clearTimeout(autoTimer); finishText();
      $('#visible').disabled = $('#full').disabled = true;
      try {
        if (!auto) msg(full ? 'Capturing the whole page — keep this tab in front…' : 'Capturing…');
        const r = await send({ type: 'de-capture', sessionId: S.sessionId, ...info(), full, auto, objects: visibleObjects(full) });
        if (!r?.ok) throw Error(r?.error || 'Capture failed');
        if (!auto) msg(r.partial ? `Saved ${r.count} image(s); covered ${r.covered}/${r.total}px (page too long).` : `Saved ${r.count} image(s).`, false, 4000);
      } catch (e) { msg((auto ? 'Auto-save skipped: ' : '') + e.message, !auto, auto ? 4000 : 0); }
      finally { await restoreView(); busy = false; $('#visible').disabled = $('#full').disabled = false; }
    }
    $('#visible').onclick = () => save(false); $('#full').onclick = () => save(true);

    /* ---------- recording controls ---------- */
    const fmt = ms => { const t = Math.floor(ms / 1000); return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); };
    function tick() { const ms = (rec.elapsedMs || 0) + (rec.state === 'recording' && rec.runStartedAt ? Date.now() - rec.runStartedAt : 0); $('#clock').textContent = ['recording', 'paused'].includes(rec.state) ? (rec.state === 'paused' ? 'Ⅱ ' : '● ') + fmt(ms) : ''; }
    function showRec(r) {
      rec = r || { state: 'idle' }; const st = rec.state, active = st === 'recording' || st === 'paused';
      $('#rec').disabled = st !== 'idle'; $('#rec').classList.toggle('on', active);
      $('#rec').textContent = st === 'starting' ? 'Starting mic…' : st === 'finalizing' ? 'Saving…' : active ? '● Recording' : '● Draw & Record';
      $('#pause').disabled = !active; $('#pause').textContent = st === 'paused' ? 'Resume' : 'Pause'; $('#stop').disabled = !active;
      clearInterval(clockTimer); if (st === 'recording') clockTimer = setInterval(tick, 500); tick();
      const live = $('#live'); live.textContent = '';
      const status = rec.speechStatus || '', text = active ? (rec.preview || '').slice(-220) : '';
      if (status) { const i = document.createElement('i'); i.textContent = status + (text || rec.interim ? '\n' : ''); live.append(i); }
      if (text || rec.interim) live.append(document.createTextNode(text + (rec.interim ? ' ' + rec.interim : '')));
      if (rec.error) msg(rec.error, true);
    }
    const saveDrawn = async () => { finishText(); clearTimeout(autoTimer); if (visibleObjects(false).length) await save(false, true); };
    async function recCmd(command) {
      try {
        if (command === 'start') setMode(true);
        if (command === 'stop') await saveDrawn();
        const r = await send({ type: 'de-rec', command });
        if (!r?.ok) throw Error(r?.error || 'Recorder did not respond');
        if (command === 'stop') msg('Recording saved. Record again, keep drawing, or download the ZIP.', false, 5000);
      } catch (e) { msg(e.message, true); }
    }
    $('#rec').onclick = () => recCmd('start');
    $('#pause').onclick = () => recCmd(rec.state === 'paused' ? 'resume' : 'pause');
    $('#stop').onclick = () => recCmd('stop');
    $('#zip').onclick = async () => { $('#zip').disabled = true; msg('Preparing ZIP…'); try { const r = await send({ type: 'de-export' }); if (!r?.ok) throw Error(r?.error); msg('Downloaded ' + r.filename + (r.warnings?.length ? ' — ' + r.warnings.join(' ') : ''), !!r.warnings?.length, 8000); } catch (e) { msg('Export failed: ' + e.message, true); } finally { $('#zip').disabled = false; } };
    $('#panel').onclick = () => send({ type: 'de-panel' }).catch(e => msg(e.message, true));
    $('#agent').onclick = async () => { if (['recording', 'paused'].includes(rec.state)) await recCmd('stop'); else await saveDrawn(); send({ type: 'de-open-agent' }).catch(e => msg(e.message, true)); };
    $('#board').onclick = () => send({ type: 'de-whiteboard' }).catch(e => msg(e.message, true));
    $('#newboard').onclick = () => send({ type: 'de-whiteboard', fresh: true }).catch(e => msg(e.message, true));
    $('#browse-pages').onclick = () => send({ type: 'de-browse' }).catch(e => msg(e.message, true));
    $('#board').hidden = IS_BOARD; $('#browse-pages').hidden = $('#newboard').hidden = !IS_BOARD;
    $('#end').onclick = async () => { if (rec.state === 'recording' || rec.state === 'paused') msg('Stopping the recording and ending…'); try { await send({ type: 'de-end' }); } catch {} close(); };

    /* ---------- state + messages ---------- */
    chrome.storage.session.get(['rec']).then(x => showRec(x.rec)).catch(() => {});
    const onStore = (ch, area) => {
      if (area !== 'session') return;
      if (ch.rec) showRec(ch.rec.newValue);
      if (ch.de && (!ch.de.newValue?.active || ch.de.newValue.id !== S.sessionId)) close();
    };
    chrome.storage.onChanged.addListener(onStore);
    async function urlChanged() {
      if (location.href === pageUrl) return;
      finishText(); clearTimeout(autoTimer); await restoreView();
      pageUrl = location.href; undoStack = []; redoStack = []; autoKeys = new Set();
      const r = await send({ type: 'de-init', url: pageUrl, title: document.title }).catch(() => null);
      docId = r?.docId || uuid(); objects = (r?.objects || []).map(o => ({ ...o })); render();
    }
    const onMessage = (m, _, reply) => {
      if (m.type === 'de-close') { if (m.sessionId === S.sessionId) close(); reply({ ok: true }); return; }
      if (m.type === 'de-show') { showFn(); reply({ ok: true }); return; }
      if (m.type === 'de-url') { urlChanged(); reply({ ok: true }); return; }
      if (m.type === 'de-agent-mark') { // answers which drawings are really on this page
        const here = m.marks.filter(k => objects.some(o => o.label === k.drawing_id)); showFn(); $('#more').hidden = true; $('#collapse').textContent = '+'; // a small toolbar keeps the answer visible
        for (const k of here) marks.set(k.drawing_id, k); marksAt = performance.now(); schedule(); reply({ ok: true, drawn: here.map(k => k.drawing_id) }); return;
      }
      if (m.type === 'de-agent-show') { // bring the marked drawing into view and play the drawing animation again
        const o = objects.find(o => o.label === m.label); if (o) window.scrollTo({ top: o.bbox.y - innerHeight / 3, left: Math.max(0, o.bbox.x + o.bbox.w - innerWidth + 20), behavior: 'smooth' });
        marksAt = performance.now() + 350; setTimeout(schedule, 360); reply({ ok: !!o }); return;
      }
      if (m.type === 'de-toggle-draw') { showFn(); setMode(!drawing); reply({ ok: true }); return; }
      if (!['de-prepare', 'de-scroll', 'de-restore'].includes(m.type)) return;
      if (m.type === 'de-restore') { restoreView().then(() => reply({ ok: true })); return true; }
      if (m.docId !== docId || pageUrl !== location.href) { reply({ ok: false, error: 'Page changed' }); return; }
      (async () => {
        if (m.type === 'de-prepare') { if (prepared) throw Error('Capture already running'); prepared = dims(); bar.style.visibility = 'hidden'; ti.hidden = true; $('#laser').hidden = true; await frames(); return prepared; }
        if (!prepared) throw Error('Capture not prepared');
        if (!m.first && !hiddenFixed.length) hideFixed();
        jump(0, m.y); await frames(); await new Promise(r => setTimeout(r, 150)); render(); await frames(); return dims();
      })().then(reply, e => reply({ ok: false, error: e.message }));
      return true;
    };
    chrome.runtime.onMessage.addListener(onMessage);
    const onPageHide = () => { if (hover.ids && Date.now() - hover.since >= 350) log('pointer.dwell', { ids: hover.ids.split(','), labels: hover.labels, startAt: hover.since, mode: 'browse' }); };
    addEventListener('pagehide', onPageHide);

    function close() {
      if (!mounted) return; mounted = false; clearTimeout(autoTimer); clearInterval(clockTimer); if (frame) cancelAnimationFrame(frame);
      if (prepared) { restoreFixed(); jump(prepared.x, prepared.y); prepared = null; }
      removeEventListener('resize', resize); removeEventListener('scroll', schedule, true); removeEventListener('keydown', onKey, true); removeEventListener('pointermove', onMove, true); removeEventListener('pagehide', onPageHide); clearTimeout(moveTimer);
      chrome.storage.onChanged.removeListener(onStore); chrome.runtime.onMessage.removeListener(onMessage); host.remove();
    }
    closeFn = close;
    if (IS_BOARD) { setMode(true); $('#hide').hidden = true; }
    if (S.objects?.length) msg(`Restored ${S.objects.length} drawing(s) on this page.`, false, 3000);
  }
})();
