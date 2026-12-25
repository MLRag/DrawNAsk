/* DrawNAsk service worker: session lifecycle, overlay injection, captures, routing.
   Recording + transcription live in the offscreen document (offscreen.js), so they survive
   page navigation, tab switches and closing the side panel. */
importScripts('db.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const isWeb = tab => /^https?:\/\//.test(tab?.url || '');
const isBoard = tab => (tab?.url || '').startsWith(chrome.runtime.getURL('whiteboard.html'));
async function openWhiteboard(windowId) {
  const n = ((await chrome.storage.session.get('boards')).boards || 0) + 1; await chrome.storage.session.set({ boards: n });
  return chrome.tabs.create({ url: chrome.runtime.getURL('whiteboard.html') + '?board=' + n, ...(windowId ? { windowId } : {}) });
}
const getState = async () => (await chrome.storage.session.get('de')).de || null;
const setState = de => chrome.storage.session.set({ de });
const allowContentScriptsToReadState = () => chrome.storage.session.setAccessLevel?.({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' }).catch(() => {});
allowContentScriptsToReadState();
chrome.runtime.onInstalled.addListener(allowContentScriptsToReadState);
chrome.runtime.onStartup.addListener(allowContentScriptsToReadState);

/* ---------- offscreen recorder document ---------- */
let offscreenCreating = null;
async function ensureOffscreen() {
  const url = chrome.runtime.getURL('offscreen.html');
  const existing = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] });
  if (existing.length) return;
  if (!offscreenCreating) offscreenCreating = chrome.offscreen.createDocument({
    url: 'offscreen.html', reasons: ['USER_MEDIA', 'WORKERS', 'BLOBS'],
    justification: 'Record microphone audio and run speech recognition while the user draws on web pages.'
  }).finally(() => { offscreenCreating = null; });
  await offscreenCreating;
  for (let i = 0; i < 50; i++) { try { if ((await toOffscreen({ cmd: 'ping' }))?.ok) return; } catch {} await sleep(100); }
  throw Error('Recorder did not start');
}
async function toOffscreen(msg) { return chrome.runtime.sendMessage({ target: 'offscreen', ...msg }); }
async function closeOffscreen() { try { await chrome.offscreen.closeDocument(); } catch {} }

/* ---------- session ---------- */
async function startSession(tab) {
  let de = await getState();
  if (de?.active) {
    if (de.windowId !== tab.windowId) { de = { ...de, windowId: tab.windowId }; await setState(de); }
    return de;
  }
  de = { active: true, id: crypto.randomUUID(), start: Date.now(), windowId: tab.windowId };
  await dbPut('sessions', { id: de.id, start: de.start, userAgent: navigator.userAgent, extensionVersion: chrome.runtime.getManifest().version });
  await chrome.storage.session.set({ de, rec: { state: 'idle', sessionId: de.id } });
  pruneSessions(5).catch(() => {});
  await chrome.action.setBadgeText({ text: 'ON' });
  await chrome.action.setBadgeBackgroundColor({ color: '#17674f' });
  return de;
}
async function endSession() {
  const de = await getState(); if (!de?.active) return { ok: true };
  try { await ensureOffscreen(); await toOffscreen({ cmd: 'rec', command: 'stop', sessionId: de.id, waitFinal: true }); } catch {}
  await setState({ ...de, active: false, endedAt: Date.now() });
  await dbPut('sessions', { ...(await dbGet('sessions', de.id)), end: Date.now() });
  await chrome.action.setBadgeText({ text: '' });
  const tabs = await chrome.tabs.query({});
  await Promise.allSettled(tabs.map(t => chrome.tabs.sendMessage(t.id, { type: 'de-close', sessionId: de.id })));
  // Keep the offscreen document only while a transcription job is still running.
  const busy = await toOffscreen({ cmd: 'busy' }).catch(() => null);
  if (!busy?.busy) closeOffscreen();
  return { ok: true };
}
async function logEvent(e) { const de = await getState(); if (!de?.active) return; await dbPut('events', { id: crypto.randomUUID(), sessionId: de.id, at: Date.now(), ...e }); }

async function inject(tab) {
  if (!isWeb(tab)) return false;
  try { const r = await chrome.tabs.sendMessage(tab.id, { type: 'de-ping' }); if (r?.ok) return true; } catch {}
  try { await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['overlay.js'] }); return true; }
  catch (e) { console.warn('Cannot draw on this page:', e.message); return false; }
}
async function focusPage(tab, reason) {
  const de = await getState(); if (!de?.active || tab.windowId !== de.windowId || !tab.active) return;
  if (!isWeb(tab) && !isBoard(tab)) return;
  await logEvent({ type: 'page.focus', reason, tabId: tab.id, url: tab.url, title: tab.title || '', board: isBoard(tab) || undefined });
  await chrome.storage.session.set({ lastWebTab: tab.id, [isBoard(tab) ? 'lastBoardTab' : 'lastPageTab']: tab.id });
  if (isWeb(tab)) await inject(tab);
}

chrome.action.onClicked.addListener(async tab => {
  if (isBoard(tab)) { try { await chrome.tabs.sendMessage(tab.id, { type: 'de-show' }); } catch {} return; }
  if (!isWeb(tab)) { const p = chrome.sidePanel?.open ? chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {}) : null; await openWhiteboard(tab.windowId); await p; return; }
  const panel = chrome.sidePanel?.open ? chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {}) : null; // needs the click gesture: call before awaits
  const before = await getState();
  await startSession(tab);
  if (before?.active) { try { await chrome.tabs.sendMessage(tab.id, { type: 'de-show' }); } catch {} }
  await focusPage(tab, 'action');
  await panel;
});
chrome.tabs.onActivated.addListener(async ({ tabId }) => { try { await focusPage(await chrome.tabs.get(tabId), 'tab-activated'); } catch {} });
chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (info.status === 'complete') await focusPage(tab, 'page-loaded');
  else if (info.url && tab.status === 'complete') { // SPA navigation (history API) — no reload
    await focusPage(tab, 'url-changed');
    try { await chrome.tabs.sendMessage(tabId, { type: 'de-url', url: info.url }); } catch {}
  }
});
chrome.commands.onCommand.addListener(async (command, tab) => {
  tab = tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab) return;
  if (command === 'toggle-draw') { try { await chrome.tabs.sendMessage(tab.id, { type: 'de-toggle-draw' }); } catch {} }
  if (command === 'toggle-record') {
    const { rec } = await chrome.storage.session.get('rec');
    await recCommand(rec?.state === 'recording' || rec?.state === 'paused' ? 'stop' : 'start', tab);
  }
});

/* ---------- recording control ---------- */
async function recCommand(command, tab) {
  const de = await getState(); if (!de?.active) return { ok: false, error: 'No active session. Click the DrawNAsk icon.' };
  await ensureOffscreen();
  const { lang = 'en-IN' } = await chrome.storage.local.get(['lang']);
  const r = await toOffscreen({ cmd: 'rec', command, sessionId: de.id, lang });
  if (r?.needsPermission) {
    const back = tab?.id || (await chrome.storage.session.get('lastWebTab')).lastWebTab || '';
    await chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') + '?return=' + back, active: true });
    return { ok: false, error: 'Allow the microphone in the tab that just opened (one time only).' };
  }
  return r || { ok: false, error: 'Recorder unavailable' };
}

/* ---------- page capture ---------- */
let captureBusy = false, lastShot = 0;
async function shot(tab) {
  const wait = 600 - (Date.now() - lastShot); if (wait > 0) await sleep(wait); // Chrome allows ~2 captures/second
  const [active] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
  if (active?.id !== tab.id) throw Error('Keep the page visible while capturing.');
  lastShot = Date.now();
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  return (await fetch(dataUrl)).blob();
}
async function capture(de, tab, msg) {
  if (captureBusy) throw Error('Capture already running.');
  captureBusy = true; let prepared = false; const saved = [];
  const base = { sessionId: de.id, docId: msg.docId, url: msg.url, title: msg.title, capturedAt: Date.now(), objects: msg.objects || [], auto: !!msg.auto };
  try {
    const v = await chrome.tabs.sendMessage(tab.id, { type: 'de-prepare', docId: msg.docId, full: !!msg.full });
    if (!v?.ok) throw Error(v?.error || 'Page unavailable'); prepared = true;
    if (!msg.full) {
      const blob = await shot(tab);
      const id = msg.auto ? `${de.id}:${msg.docId}:${Math.round(v.x)}:${Math.round(v.y)}:auto` : crypto.randomUUID();
      const rec = { ...base, id, kind: 'viewport', blob, viewport: { x: v.x, y: v.y, w: v.w, h: v.h, pageHeight: v.height } };
      await dbPut('captures', rec); saved.push(id);
      return { count: 1 };
    }
    const maxTiles = 40, end = Math.min(v.height, v.h * maxTiles);
    let y = 0, part = 0, canvas = null, ctx = null, partStart = 0, partEnd = 0, scale = 1, width = 0, tiles = 0;
    const flush = async () => {
      if (!canvas || partEnd <= partStart) return;
      const h = Math.max(1, Math.round((partEnd - partStart) * scale));
      const out = new OffscreenCanvas(width, h); out.getContext('2d').drawImage(canvas, 0, 0, width, h, 0, 0, width, h);
      const id = crypto.randomUUID(); part++;
      await dbPut('captures', { ...base, id, kind: 'full', part, blob: await out.convertToBlob({ type: 'image/png' }), viewport: { x: 0, y: partStart, w: v.w, h: partEnd - partStart, pageHeight: v.height }, truncated: v.height > end });
      saved.push(id); canvas = null;
    };
    while (y < end && tiles < maxTiles) {
      const pos = await chrome.tabs.sendMessage(tab.id, { type: 'de-scroll', docId: msg.docId, y, first: tiles === 0 });
      if (!pos?.ok || pos.w !== v.w || pos.h !== v.h) throw Error('Page layout changed during capture; try visible capture.');
      if (pos.y > y + 1 || pos.y + pos.h <= y) throw Error('Page did not scroll as expected (it may use an inner scroll area).');
      const im = await createImageBitmap(await shot(tab));
      try {
        if (!canvas) {
          scale = Math.min(im.width / v.w, 2, 2400 / v.w); width = Math.max(1, Math.round(v.w * scale)); partStart = y; partEnd = y;
          canvas = new OffscreenCanvas(width, Math.min(16000, Math.floor(30_000_000 / width))); ctx = canvas.getContext('2d');
        }
        const limit = partStart + Math.floor(canvas.height / scale), next = Math.min(end, pos.y + pos.h, limit);
        const sy = (y - pos.y) * im.height / pos.h, sh = (next - y) * im.height / pos.h;
        const dy = Math.round((y - partStart) * scale), dh = Math.round((next - partStart) * scale) - dy;
        ctx.drawImage(im, 0, sy, im.width, sh, 0, dy, width, dh);
        partEnd = next; y = next; if (y >= end || y >= limit) await flush();
      } finally { im.close(); }
      tiles++;
    }
    await flush();
    return { count: saved.length, partial: y < v.height, covered: Math.round(y), total: Math.round(v.height) };
  } catch (e) { throw Error((saved.length ? `${saved.length} image(s) saved. ` : '') + e.message); }
  finally {
    if (prepared) { try { await chrome.tabs.sendMessage(tab.id, { type: 'de-restore', docId: msg.docId }); } catch {} }
    captureBusy = false;
    if (saved.length) chrome.storage.session.set({ capturesRev: Date.now() });
  }
}

/* ---------- export ---------- */
async function exportZip(sessionId) {
  const de = await getState(); sessionId = sessionId || de?.id;
  if (!sessionId) return { ok: false, error: 'No session to export.' };
  await ensureOffscreen();
  const r = await toOffscreen({ cmd: 'export', sessionId });
  if (!r?.ok) return r || { ok: false, error: 'Export failed' };
  try {
    const id = await chrome.downloads.download({ url: r.url, filename: 'DrawNAsk/' + r.filename, saveAs: false, conflictAction: 'uniquify' });
    return { ok: true, downloadId: id, filename: r.filename, warnings: r.warnings };
  } catch (e) { return { ok: false, error: 'Download failed: ' + e.message }; }
}

/* ---------- message router ---------- */
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.target === 'offscreen' || !msg?.type) return;
  (async () => {
    const de = await getState(), tab = sender.tab;
    switch (msg.type) {
      case 'de-init': {
        if (!de?.active || !tab || tab.windowId !== de.windowId) return { active: false };
        const doc = await dbGet('docs', de.id + '|' + msg.url);
        const { toolbarPos, tool, color } = await chrome.storage.local.get(['toolbarPos', 'tool', 'color']);
        return { active: true, sessionId: de.id, start: de.start, objects: doc?.objects || [], docId: doc?.docId, toolbarPos, tool, color };
      }
      case 'de-event': if (de?.active && msg.sessionId === de.id) await logEvent({ ...msg.event, tabId: tab?.id }); return { ok: true };
      case 'de-label': if (!de?.active || msg.sessionId !== de.id) return { ok: false }; return { ok: true, label: await allocateLabel(de.id, msg.tool) };
      case 'de-doc': if (!de?.active || msg.sessionId !== de.id) return { ok: false };
        await dbPut('docs', { id: de.id + '|' + msg.url, sessionId: de.id, docId: msg.docId, url: msg.url, title: msg.title, objects: msg.objects, updatedAt: Date.now() }); return { ok: true };
      case 'de-capture': if (!de?.active || !tab) return { ok: false, error: 'Session ended' }; return { ok: true, ...(await capture(de, tab, msg)) };
      case 'de-rec': return recCommand(msg.command, tab);
      case 'de-panel': {
        const windowId = tab?.windowId ?? de?.windowId;
        try { await chrome.sidePanel.open({ windowId }); return { ok: true }; }
        catch { // Chrome only opens the side panel from the extension icon gesture; use a small window instead of leaving the page
          const w = await chrome.windows.get(windowId).catch(() => null);
          const url = chrome.runtime.getURL('studio.html');
          for (const opts of [{ width: 460, height: Math.min(820, w?.height || 820), left: w ? Math.max(0, w.left + w.width - 470) : undefined, top: w?.top }, {}]) {
            try { await chrome.windows.create({ url, type: 'popup', ...opts }); return { ok: true, popup: true }; } catch {}
          }
          await chrome.tabs.create({ url }); return { ok: true, tab: true };
        }
      }
      case 'de-open-listener': { // small "Live transcript" window where speech recognition runs (see listen.js)
        const { listenWindow } = await chrome.storage.session.get('listenWindow');
        if (listenWindow) await chrome.windows.remove(listenWindow).catch(() => {});
        const w = await chrome.windows.get(de?.windowId).catch(() => null);
        const url = chrome.runtime.getURL(`listen.html?take=${encodeURIComponent(msg.takeId)}&lang=${encodeURIComponent(msg.lang || 'en-IN')}`);
        let win = null;
        for (const pos of [w ? { left: Math.max(0, w.left + w.width - 380), top: Math.max(0, w.top + w.height - 330) } : {}, {}]) { // bottom-right corner if possible
          try { win = await chrome.windows.create({ url, type: 'popup', focused: false, width: 360, height: 300, ...pos }); break; } catch {}
        }
        if (!win) return { ok: false, error: 'Could not open the Live transcript window' };
        await chrome.storage.session.set({ listenWindow: win.id }); return { ok: true };
      }
      case 'de-ask-gemini': await chrome.tabs.create({ url: chrome.runtime.getURL('gemini.html' + (msg.sessionId ? '?session=' + encodeURIComponent(msg.sessionId) : '')) }); return { ok: true };
      case 'de-open-agent': await chrome.tabs.create({ url: chrome.runtime.getURL('ask.html?session=' + encodeURIComponent(msg.sessionId || de?.id || '')) }); return { ok: true };
      case 'de-export': return exportZip(msg.sessionId);
      case 'de-end': return endSession();
      case 'de-pref': await chrome.storage.local.set(msg.prefs || {}); return { ok: true };
      case 'de-mic-granted': {
        const back = Number(msg.returnTab);
        if (sender.tab?.id) chrome.tabs.remove(sender.tab.id).catch(() => {});
        let t = null; if (back) { try { t = await chrome.tabs.update(back, { active: true }); } catch {} }
        return recCommand('start', t);
      }
      case 'de-whiteboard': { // go back to the last board if it is still open, otherwise start a new one
        const { lastBoardTab } = await chrome.storage.session.get('lastBoardTab');
        if (!msg.fresh && lastBoardTab) { try { const t = await chrome.tabs.get(lastBoardTab); if (isBoard(t)) { await chrome.tabs.update(t.id, { active: true }); return { ok: true }; } } catch {} }
        await openWhiteboard(tab?.windowId ?? de?.windowId); return { ok: true };
      }
      case 'de-browse': { // back to the web page you were on before the whiteboard
        const { lastPageTab } = await chrome.storage.session.get('lastPageTab');
        if (lastPageTab) { try { const t = await chrome.tabs.get(lastPageTab); if (isWeb(t)) { await chrome.tabs.update(t.id, { active: true }); return { ok: true }; } } catch {} }
        const [any] = (await chrome.tabs.query({ windowId: tab?.windowId ?? de?.windowId })).filter(isWeb).slice(-1);
        if (any) { await chrome.tabs.update(any.id, { active: true }); return { ok: true }; }
        await chrome.tabs.create({ windowId: tab?.windowId }); return { ok: true, opened: true }; // new tab page: type any address
      }
      case 'de-board-ready': { // whiteboard page loaded: make sure a session exists and the board is the current page
        if (!tab) return { ok: false, error: 'Open the whiteboard in a tab' };
        await startSession(tab); const t = await chrome.tabs.get(tab.id);
        await focusPage({ ...t, title: msg.title || t.title }, 'whiteboard'); return { ok: true };
      }
      case 'de-rec-state': await chrome.storage.session.set({ rec: msg.rec }); return { ok: true };
      case 'de-get-prefs': return chrome.storage.local.get(['question']);
      case 'de-session': return { de, rec: (await chrome.storage.session.get('rec')).rec };
      case 'de-return': { const { lastWebTab } = await chrome.storage.session.get('lastWebTab'); if (lastWebTab) await chrome.tabs.update(lastWebTab, { active: true }).catch(() => {}); return { ok: true }; }
      default: return { ok: false, error: 'Unknown request' };
    }
  })().then(reply, e => reply({ ok: false, error: e.message }));
  return true;
});
