/* DrawNAsk panel: controls, transcripts, recovery and export. Works as a side panel or a tab;
   closing it never loses anything (data lives in IndexedDB, recording runs in the offscreen document). */
const $ = id => document.getElementById(id);
let de = null, rec = { state: 'idle' }, viewSession = null, clockTimer = 0, urls = [];
const status = t => { $('status').textContent = t; };
const fmt = ms => { const t = Math.floor((ms || 0) / 1000); return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); };
$('ver').textContent = 'v' + chrome.runtime.getManifest().version;

async function loadPrefs() {
  const p = await chrome.storage.local.get(['lang', 'question']);
  $('lang').value = p.lang || 'en-IN'; $('question').value = p.question || '';
}
$('lang').onchange = () => chrome.storage.local.set({ lang: $('lang').value });
$('question').oninput = () => chrome.storage.local.set({ question: $('question').value });

async function checkMic() {
  let st = 'prompt'; try { st = (await navigator.permissions.query({ name: 'microphone' })).state; } catch {}
  $('micBtn').hidden = st === 'granted'; $('micInfo').textContent = st === 'granted' ? '' : st === 'denied' ? 'Microphone is blocked: allow it in chrome://settings/content/microphone.' : 'The first recording asks for the microphone once.';
}
$('micBtn').onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') });

/* ---------- recording state ---------- */
function showRec(r) {
  rec = r || { state: 'idle' }; const st = rec.state, active = st === 'recording' || st === 'paused';
  const sessionActive = !!de?.active;
  $('rec').disabled = st !== 'idle' || !sessionActive; $('pause').disabled = !active; $('stop').disabled = !active; $('pause').textContent = st === 'paused' ? 'Resume' : 'Pause';
  $('state').textContent = !sessionActive ? 'No active session — click the extension icon on a web page.' : { idle: 'Ready', starting: 'Starting microphone…', recording: 'Recording ' + (rec.takeN ? '#' + rec.takeN : ''), paused: 'Paused', finalizing: 'Saving…' }[st] || st;
  clearInterval(clockTimer);
  const tick = () => { $('clock').textContent = active ? fmt((rec.elapsedMs || 0) + (st === 'recording' && rec.runStartedAt ? Date.now() - rec.runStartedAt : 0)) : ''; };
  tick(); if (st === 'recording') clockTimer = setInterval(tick, 500);
  const live = $('live'); live.textContent = '';
  if (rec.speechStatus || rec.error) { const i = document.createElement('i'); i.textContent = [rec.error, rec.speechStatus].filter(Boolean).join(' — ') + '\n'; live.append(i); }
  if (active) live.append(document.createTextNode((rec.preview || '') + (rec.interim ? ' ' + rec.interim : '')));
}
const cmd = async command => { try { const r = await chrome.runtime.sendMessage({ type: 'de-rec', command }); if (!r?.ok) status(r?.error || 'Recorder did not respond'); } catch (e) { status(e.message); } };
$('board').onclick = () => chrome.runtime.sendMessage({ type: 'de-whiteboard' }).catch(e => status(e.message));
$('rec').onclick = () => cmd('start'); $('pause').onclick = () => cmd(rec.state === 'paused' ? 'resume' : 'pause'); $('stop').onclick = () => cmd('stop');

/* ---------- session data ---------- */
async function sessions() {
  const list = (await dbAll('sessions')).sort((a, b) => b.start - a.start);
  const sel = $('sessionPick'), cur = viewSession; sel.textContent = '';
  for (const s of list) { const o = document.createElement('option'); o.value = s.id; o.textContent = new Date(s.start).toLocaleString() + (de?.active && s.id === de.id ? ' (current)' : ''); sel.append(o); }
  viewSession = cur && list.some(s => s.id === cur) ? cur : (de?.id || list[0]?.id || null); if (viewSession) sel.value = viewSession;
}
$('sessionPick').onchange = () => { viewSession = $('sessionPick').value; refresh(); };

let refreshing = null, again = false;
async function refresh() {
  if (refreshing) { again = true; return refreshing; }
  refreshing = (async () => {
    await sessions(); if (!viewSession) return;
    const [takes, captures, events, session] = await Promise.all([dbAll('takes', viewSession), dbAll('captures', viewSession), dbAll('events', viewSession), dbGet('sessions', viewSession)]);
    $('sessionInfo').textContent = session ? `Session ${new Date(session.start).toLocaleTimeString()} · ${new Set(events.filter(e => e.type === 'page.focus').map(e => e.url)).size} page(s) · ${events.filter(e => e.type === 'drawing.add').length} drawing(s)` : '';
    const editing = $('takes').contains(document.activeElement) || [...document.querySelectorAll('#takes audio')].some(a => !a.paused);
    if (!editing) renderTakes(takes.sort((a, b) => a.n - b.n));
    const sig = captures.map(c => c.id + c.capturedAt).join();
    if (sig !== renderShots.sig) { renderShots.sig = sig; renderShots(captures); }
    const done = takes.filter(t => t.durationMs > 0);
    const ctx = DEMap.buildContext({ session, events, takes: done, captures });
    const files = { audio: Object.fromEntries(done.map(t => [t.id, `audio/recording-${t.n}.webm`])) };
    $('preview').textContent = DEMap.transcriptText(ctx, files);
  })().finally(() => { refreshing = null; if (again) { again = false; refresh(); } });
  return refreshing;
}
function badge(text, cls) { const b = document.createElement('span'); b.className = 'badge ' + (cls || ''); b.textContent = text; return b; }
const send = m => chrome.runtime.sendMessage(m).catch(e => ({ ok: false, error: e.message }));
async function saveEdit(take, index, text, add) {
  if (rec.takeId === take.id && ['recording', 'paused', 'finalizing'].includes(rec.state)) return send({ target: 'offscreen', cmd: 'edit', takeId: take.id, index, text, add });
  const f = await dbGet('takes', take.id); const segs = f.live.segments; // finished recording: edit the stored copy directly
  if (add) segs.push({ text: '', edited: text, startWall: f.runs[0].wallStart, endWall: f.runs.at(-1).wallEnd ?? f.startedAt + f.durationMs, timing: 'manual', host: 'user' });
  else if (segs[index]) segs[index].edited = text.trim() === segs[index].text ? undefined : text;
  if (f.live.status === 'failed' && segs.some(x => (x.edited ?? x.text).trim())) f.live.status = 'typed';
  await dbPut('takes', f);
}
function renderTakes(takes) {
  const box = $('takes'); box.textContent = ''; if (!takes.length) { box.textContent = 'No recordings yet.'; return; }
  box.classList.remove('muted');
  for (const t of takes.slice().reverse()) {
    const d = document.createElement('div'); d.className = 'take';
    const head = document.createElement('div'); head.className = 'row'; const title = document.createElement('b'); title.textContent = `Recording ${t.n}`; head.append(title, document.createTextNode(' ' + fmt(t.durationMs || (rec.takeId === t.id ? (rec.elapsedMs || 0) + (rec.runStartedAt ? Date.now() - rec.runStartedAt : 0) : 0)) + ' '));
    const live = t.live || {}, recording = rec.takeId === t.id && ['recording', 'paused', 'finalizing'].includes(rec.state);
    head.append(recording ? badge('recording', 'run') : badge('transcript: ' + live.status, ['ok', 'typed'].includes(live.status) ? 'ok' : live.status === 'off' ? '' : 'bad'));
    d.append(head);
    const errs = [...new Set((live.errors || []).map(e => e.error).filter(e => !['no-speech', 'aborted'].includes(e)))];
    if (errs.length) { const p = document.createElement('div'); p.className = 'muted warn'; p.textContent = 'Speech errors: ' + errs.join(', '); d.append(p); }
    const segs = live.segments || [];
    segs.forEach((sg, i) => {
      const row = document.createElement('div'); row.className = 'seg';
      const ts = document.createElement('span'); const a = DEMap.wallToAudio(t, sg.startWall); ts.textContent = sg.timing === 'manual' ? 'note' : fmt(a ?? 0);
      const inp = document.createElement('input'); inp.value = sg.edited ?? sg.text; inp.title = sg.edited != null ? 'Edited. Recognised: ' + sg.text : 'Click to correct'; inp.classList.toggle('edited', sg.edited != null);
      inp.onchange = async () => { await saveEdit(t, i, inp.value); inp.classList.toggle('edited', inp.value.trim() !== sg.text); status('Correction saved — it goes into the exported context.'); };
      inp.onkeydown = e => { if (e.key === 'Enter') inp.blur(); };
      row.append(ts, inp); d.append(row);
    });
    if (recording && rec.interim) { const p = document.createElement('div'); p.className = 'interim'; p.textContent = rec.interim + ' …'; d.append(p); }
    if (!segs.length && !recording) { const p = document.createElement('div'); p.className = 'muted'; p.textContent = 'No text was recognised for this recording.'; d.append(p); }
    const row = document.createElement('div'); row.className = 'row';
    const add = document.createElement('button'); add.textContent = '+ Add text'; add.title = 'Type an explanation for this recording (e.g. if speech recognition missed something)';
    add.onclick = async () => { const text = prompt('Text to add to Recording ' + t.n); if (text?.trim()) { await saveEdit(t, -1, text.trim(), true); refresh(); } };
    row.append(add);
    if (t.durationMs) {
      const play = document.createElement('button'); play.textContent = '▶ Audio';
      play.onclick = async () => { const el = document.createElement('audio'); el.controls = true; const u = URL.createObjectURL(await takeAudio(t)); urls.push(u); el.src = u; play.replaceWith(el); el.play().catch(() => {}); };
      row.append(play);
    }
    d.append(row); box.append(d);
  }
}
function renderShots(captures) {
  const box = $('shots'); box.textContent = '';
  const list = captures.filter(c => !(c.auto && !(c.objects || []).length)).sort((a, b) => a.capturedAt - b.capturedAt || (a.part || 0) - (b.part || 0));
  if (!list.length) { box.textContent = 'No images yet.'; box.classList.add('muted'); return; } box.classList.remove('muted');
  list.forEach((c, i) => {
    const f = document.createElement('figure'), img = document.createElement('img'), cap = document.createElement('figcaption');
    const u = URL.createObjectURL(c.blob); urls.push(u); img.src = u; img.title = c.url;
    cap.textContent = `page-${i + 1} · ${c.kind === 'full' ? 'full' + (c.part ? ' ' + c.part : '') : 'visible'} · ${(c.objects || []).map(o => o.label).filter(Boolean).join(', ') || 'no drawings'} · ${new URL(c.url).host}`;
    f.append(img, cap); box.append(f);
  });
}

/* ---------- export / end ---------- */
$('zip').onclick = async () => {
  $('zip').disabled = true; status('Preparing ZIP…');
  try { const r = await chrome.runtime.sendMessage({ type: 'de-export', sessionId: viewSession }); if (!r?.ok) throw Error(r?.error || 'Export failed'); status('Downloaded ' + r.filename + (r.warnings?.length ? '. Warning: ' + r.warnings.join(' ') : '. Check chrome://downloads.')); }
  catch (e) { status('Export failed: ' + e.message); } finally { $('zip').disabled = false; }
};
async function buildSessionData() {
  if (!viewSession) return null;
  const [takes, captures, events, session] = await Promise.all([dbAll('takes', viewSession), dbAll('captures', viewSession), dbAll('events', viewSession), dbGet('sessions', viewSession)]);
  const done = takes.filter(t => t.durationMs > 0), ctx = DEMap.buildContext({ session, events, takes: done, captures });
  const md = DEMap.contextMarkdown(ctx, { audio: Object.fromEntries(done.map(t => [t.id, `audio/recording-${t.n}.webm`])) }, $('question').value);
  return { ctx, md, question: $('question').value, lang: $('lang').value };
}
async function buildContextMd() { return (await buildSessionData())?.md || ''; }
$('gAsk').onclick = () => chrome.runtime.sendMessage({ type: 'de-ask-gemini', sessionId: viewSession });
$('agent').onclick = () => chrome.runtime.sendMessage({ type: 'de-open-agent', sessionId: viewSession });
$('copy').onclick = async () => {
  const md = await buildContextMd();
  try { await navigator.clipboard.writeText(md); status('AI context copied. Paste it into any chatbot and attach the images from the ZIP.'); } catch (e) { status('Copy failed (click inside the panel first): ' + e.message); }
};
$('end').onclick = async () => {
  if (!de?.active) { status('No active session.'); return; }
  if (!confirm('End the session? Toolbars are removed from all pages. Your recordings and images stay available here for download.')) return;
  await chrome.runtime.sendMessage({ type: 'de-end' }); status('Session ended. You can still download the ZIP.');
};

chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== 'session') return;
  if (ch.de) { de = ch.de.newValue; if (de?.active) viewSession = de.id; showRec(rec); refresh(); }
  if (ch.rec) { const old = rec; showRec(ch.rec.newValue); if (old.state !== rec.state || old.transcriptsRev !== rec.transcriptsRev || old.speechStatus !== rec.speechStatus || old.preview !== rec.preview || old.interim !== rec.interim) refresh(); }
  if (ch.capturesRev) refresh();
});
(async () => {
  const s = await chrome.storage.session.get(['de', 'rec']); de = s.de || null; viewSession = de?.id || null;
  await loadPrefs(); showRec(s.rec); checkMic(); refresh();
  setInterval(() => { if (rec.state === 'recording' || document.visibilityState === 'visible') refresh(); }, 5000);
})();
