/* DrawNAsk recorder (offscreen document, invisible).
   Owns the microphone recording (MediaRecorder → IndexedDB every second) and the ZIP export.
   Live transcription = Chrome's built-in speech recognition, running in ONE place: the small
   "Live transcript" window (listen.html) that opens when recording starts. It sends the text here.
   (Speech recognition does not work in this invisible offscreen document, which is why the old
   background fallback produced no transcript.) */
let R = null, state = { state: 'idle' }, listenerSeen = 0;

function publish(patch = {}) {
  state = { ...state, ...patch, updatedAt: Date.now() };
  chrome.runtime.sendMessage({ type: 'de-rec-state', rec: state }).catch(() => {});
}
async function saveTake(t) { t.updatedAt = Date.now(); await dbPut('takes', t); }
let saveTimer = 0; const saveSoon = t => { clearTimeout(saveTimer); saveTimer = setTimeout(() => saveTake(t).catch(() => {}), 300); };
const logEvent = (sessionId, type, data = {}) => dbPut('events', { id: crypto.randomUUID(), sessionId, at: Date.now(), type, ...data }).catch(() => {});
async function micPermission() { try { return (await navigator.permissions.query({ name: 'microphone' })).state; } catch { return 'prompt'; } }

/* ---------------- recording ---------------- */
async function start({ sessionId, lang }) {
  if (R && R.recorder.state !== 'inactive') return { ok: true, state: state.state };
  if ((await micPermission()) === 'denied') return { ok: false, error: 'Microphone is blocked for DrawNAsk. Allow it in chrome://settings/content/microphone.' };
  publish({ state: 'starting', sessionId, error: '' });
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }); }
  catch (e) {
    publish({ state: 'idle', error: '' });
    if (['NotAllowedError', 'SecurityError'].includes(e.name)) return { ok: false, needsPermission: true };
    return { ok: false, error: 'Microphone unavailable: ' + e.message };
  }
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(m => MediaRecorder.isTypeSupported(m)) || '';
  const recorder = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 32000 });
  const n = (await dbAll('takes', sessionId)).length + 1, now = Date.now();
  const take = { id: crypto.randomUUID(), sessionId, n, mime: recorder.mimeType, lang, startedAt: now, runs: [{ audioStart: 0, wallStart: now, wallEnd: null }], durationMs: 0, bytes: 0,
    live: { engine: 'cloud', hosts: ['window'], status: 'pending', errors: [], segments: [] } };
  R = { take, stream, recorder, seq: 0, elapsed: 0, runWall: now, lang, pendingWrites: [], stopped: null, listening: false };
  recorder.ondataavailable = e => { if (!e.data.size) return; const seq = R.seq++; take.bytes += e.data.size; R.pendingWrites.push(dbPut('chunks', { id: take.id + ':' + String(seq).padStart(6, '0'), takeId: take.id, seq, blob: e.data })); };
  R.stopped = new Promise(res => { recorder.onstop = res; });
  recorder.onerror = e => publish({ error: 'Audio recording error: ' + (e.error?.message || 'unknown') });
  stream.getAudioTracks()[0].onended = () => { if (R?.take === take && recorder.state !== 'inactive') { publish({ error: 'Microphone disconnected — recording stopped. Audio so far is saved.' }); stop(); } };
  recorder.start(1000);
  await saveTake(take);
  logEvent(sessionId, 'audio.start', { takeId: take.id, audioMs: 0 });
  publish({ state: 'recording', takeId: take.id, takeN: n, elapsedMs: 0, runStartedAt: now, preview: '', interim: '', lang, speechStatus: '' });
  startSpeech();
  return { ok: true, state: 'recording' };
}
function pause() {
  if (!R || R.recorder.state !== 'recording') return { ok: false, error: 'Not recording' };
  R.recorder.pause(); const now = Date.now(); R.elapsed += now - R.runWall; R.take.runs.at(-1).wallEnd = now;
  stopSpeech(); saveTake(R.take); logEvent(R.take.sessionId, 'audio.pause', { takeId: R.take.id, audioMs: R.elapsed });
  publish({ state: 'paused', elapsedMs: R.elapsed, runStartedAt: null, interim: '' }); return { ok: true, state: 'paused' };
}
function resume() {
  if (!R || R.recorder.state !== 'paused') return { ok: false, error: 'Not paused' };
  R.recorder.resume(); const now = Date.now(); R.runWall = now; R.take.runs.push({ audioStart: R.elapsed, wallStart: now, wallEnd: null });
  logEvent(R.take.sessionId, 'audio.resume', { takeId: R.take.id, audioMs: R.elapsed });
  publish({ state: 'recording', runStartedAt: now, elapsedMs: R.elapsed }); startSpeech(); return { ok: true, state: 'recording' };
}
async function stop() {
  if (!R || R.recorder.state === 'inactive') return { ok: true, state: 'idle' };
  const cur = R, take = cur.take, now = Date.now();
  if (cur.recorder.state === 'recording') { cur.elapsed += now - cur.runWall; take.runs.at(-1).wallEnd = now; }
  const speechDone = stopSpeech();
  publish({ state: 'finalizing', elapsedMs: cur.elapsed, runStartedAt: null });
  cur.recorder.stop(); await cur.stopped; cur.stream.getTracks().forEach(t => t.stop());
  await Promise.allSettled([...cur.pendingWrites, speechDone]);
  take.durationMs = Math.round(cur.elapsed);
  const live = take.live, real = live.errors.filter(e => !['no-speech', 'aborted'].includes(e.error));
  live.status = !live.segments.length ? 'failed' : real.length ? 'partial' : 'ok';
  await saveTake(take);
  logEvent(take.sessionId, 'audio.stop', { takeId: take.id, audioMs: take.durationMs, bytes: take.bytes });
  R = null;
  const msg = { ok: 'Transcript saved — edit it in the panel if needed.', partial: 'Transcript saved, but speech recognition was interrupted (' + [...new Set(real.map(e => e.error))].join(', ') + '). Check/edit it in the panel.', failed: 'NO TRANSCRIPT: Chrome speech recognition returned no text (' + ([...new Set(real.map(e => e.error))].join(', ') || 'no speech heard') + '). Audio is saved; you can type the explanation in the panel.', off: 'Recording saved (transcription off).' }[live.status];
  publish({ state: 'idle', takeId: take.id, elapsedMs: 0, interim: '', speechStatus: msg, lastTake: { id: take.id, n: take.n, status: live.status }, transcriptsRev: Date.now() });
  return { ok: true, state: 'idle', takeId: take.id, transcript: live.status };
}

/* ---------------- live speech (runs in the Live transcript window) ---------------- */
function addSegment(takeId, seg) {
  if (!R || R.take.id !== takeId || !seg?.text) return;
  const take = R.take; take.live.segments.push({ ...seg, host: 'window' });
  saveTake(take).catch(() => {}).finally(() => publish({ transcriptsRev: Date.now() })); // panel re-reads after the write lands
  publish({ preview: R.take.live.segments.map(s => s.text).join(' ').slice(-300), interim: '', speechStatus: 'Live transcript: on' });
}
function speechError(error, message) {
  if (!R) return; R.take.live.errors.push({ error, message: message || '', at: Date.now(), host: 'window' }); saveSoon(R.take);
  const human = { network: 'Speech service unreachable — check your internet connection; retrying…', 'not-allowed': 'Speech recognition not allowed — allow the microphone for DrawNAsk', 'audio-capture': 'Microphone problem', unsupported: 'This browser has no speech recognition' }[error] || ('Speech error: ' + error + ' — retrying…');
  publish({ speechStatus: human });
}
function startSpeech() { // ask the background to open the Live transcript window for this recording
  if (!R) return; R.listening = true; listenerSeen = Date.now();
  chrome.runtime.sendMessage({ type: 'de-open-listener', takeId: R.take.id, lang: R.lang }).catch(() => {});
  publish({ speechStatus: 'Live transcript: starting (small window)…' });
}
function stopSpeech() { // the window sends its last words, then "speech-stopped" (max 2 s)
  if (!R || !R.listening) return Promise.resolve(); const cur = R; cur.listening = false;
  return new Promise(res => { cur.listenerStopped = res; setTimeout(res, 2000); });
}
setInterval(() => { // window closed by mistake while recording -> open it again
  if (R && R.listening && R.recorder.state === 'recording' && Date.now() - listenerSeen > 5000) { publish({ speechStatus: 'Live transcript window was closed — reopening it' }); startSpeech(); }
}, 1000);

async function editSegment({ takeId, index, text, add }) {
  const take = R && R.take.id === takeId ? R.take : await dbGet('takes', takeId); if (!take) return { ok: false, error: 'Recording not found' };
  const segs = take.live.segments;
  if (add) segs.push({ text: '', edited: text, startWall: take.runs[0].wallStart, endWall: take.runs.at(-1).wallEnd ?? Date.now(), timing: 'manual', host: 'user' });
  else if (segs[index]) segs[index].edited = text.trim() === segs[index].text ? undefined : text;
  if (take.live.status === 'failed' && segs.some(s => (s.edited ?? s.text).trim())) take.live.status = 'typed';
  await saveTake(take); publish({ transcriptsRev: Date.now() }); return { ok: true };
}

/* ---------------- export ---------------- */
async function exportSession(sessionId) {
  const session = await dbGet('sessions', sessionId); if (!session) throw Error('Session not found');
  const [events, takes, captures] = await Promise.all([dbAll('events', sessionId), dbAll('takes', sessionId), dbAll('captures', sessionId)]);
  const warnings = [];
  if (R && R.take.sessionId === sessionId && R.recorder.state !== 'inactive') warnings.push('A recording is still in progress; it is not included until you stop it.');
  const done = takes.filter(t => !(R && R.take.id === t.id));
  const ctx = DEMap.buildContext({ session, events, takes: done, captures });
  const files = { audio: {} }; const ext = t => (t.mime || '').includes('mp4') ? 'm4a' : 'webm';
  for (const t of done) files.audio[t.id] = `audio/recording-${t.n}.${ext(t)}`;
  for (const r of ctx.recordings) if (!r.segments.length) warnings.push(`Recording ${r.take.n} has no transcript text.`);
  const question = (await chrome.runtime.sendMessage({ type: 'de-get-prefs' }).catch(() => ({})))?.question || '';
  const entries = [];
  entries.push({ name: 'README.txt', data: readme(ctx, files, warnings), compress: true });
  entries.push({ name: 'context.md', data: DEMap.contextMarkdown(ctx, files, question), compress: true });
  entries.push({ name: 'transcript.txt', data: DEMap.transcriptText(ctx, files), compress: true });
  const json = {
    format: 'draw-explain/1.0', exportedAt: new Date().toISOString(), clock: 'Unix epoch milliseconds (at, startWall...); audio positions in ms from start of each recording file',
    session: { id: session.id, start: session.start, end: session.end || null, extensionVersion: session.extensionVersion, userAgent: session.userAgent },
    question, warnings,
    pages: [...new Map(ctx.focus.map(f => [f.url, { url: f.url, title: f.title, firstSeen: f.at }])).values()],
    images: ctx.images,
    drawings: ctx.objects.map(({ points, ...o }) => ({ ...o, points })),
    recordings: ctx.recordings.map(r => ({ take: r.take.n, file: files.audio[r.take.id], mime: r.take.mime, lang: r.take.lang, startedAt: r.take.startedAt, durationMs: r.take.durationMs, bytes: r.take.bytes, runs: r.take.runs,
      live: { engine: r.take.live?.engine, host: r.take.live?.hosts, status: r.take.live?.status, errors: r.take.live?.errors },
      segments: r.segments.map(s => ({ text: s.text, originalText: s.originalText, edited: !!s.edited, startAudioMs: s.startAudioMs, endAudioMs: s.endAudioMs, startWall: s.startWall, endWall: s.endWall, timing: s.timing, source: s.source, references: s.references, page: s.page, pagesDuring: s.pagesDuring, images: s.images })) })),
    events: events.sort((a, b) => a.at - b.at).map(({ sessionId, ...e }) => e)
  };
  entries.push({ name: 'session.json', data: JSON.stringify(json, null, 1), compress: true });
  for (const im of ctx.images) { const c = captures.find(x => x.id === im.captureId); if (c?.blob) entries.push({ name: im.file, data: c.blob }); }
  for (const t of done) { // MediaRecorder WebM has no duration header; add it so players can show length and seek
    let blob = await takeAudio(t);
    if (/webm/.test(blob.type) && self.ysFixWebmDuration) { try { blob = await ysFixWebmDuration(blob, t.durationMs, { logger: false }); } catch {} }
    entries.push({ name: files.audio[t.id], data: blob });
  }
  const zip = await DEZip.makeZip(entries);
  const d = new Date(session.start), pad = n => String(n).padStart(2, '0');
  const filename = `draw-explain-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.zip`;
  const url = URL.createObjectURL(zip); setTimeout(() => URL.revokeObjectURL(url), 120000); // the download has started long before
  return { ok: true, url, filename, bytes: zip.size, warnings };
}
function readme(ctx, files, warnings) {
  return ['DrawNAsk session export', '',
    'Give an AI chatbot: context.md (best single file) plus the images it lists. Add the audio only if the chatbot accepts audio.', '',
    'context.md      AI-ready summary: pages, drawings, interleaved speech/drawing timeline',
    'transcript.txt  Timestamped transcript; each part names the drawing (Box-1 …), webpage and image',
    'session.json    Full structured data: drawing coordinates, events, timings, transcripts',
    'images/         Annotated page images (drawing IDs are printed in the images)',
    'audio/          Original recordings', '',
    ...(warnings.length ? ['WARNINGS:', ...warnings.map(w => '- ' + w), ''] : []),
    `Recordings: ${Object.keys(files.audio).length}  Images: ${ctx.images.length}  Drawings: ${ctx.objects.length}`].join('\n');
}

/* ---------------- message handling ---------------- */
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.target !== 'offscreen') return;
  (async () => {
    switch (msg.cmd) {
      case 'ping': return { ok: true };
      case 'busy': return { busy: !!(R && R.recorder.state !== 'inactive') };
      case 'rec':
        if (msg.command === 'start') return start(msg);
        if (msg.command === 'pause') return pause();
        if (msg.command === 'resume') return resume();
        if (msg.command === 'stop') return stop();
        return { ok: false, error: 'Unknown command' };
      case 'listener-alive': if (R && R.take.id === msg.takeId) listenerSeen = Date.now(); return { ok: true };
      case 'segment': addSegment(msg.takeId, msg.seg); return { ok: true };
      case 'interim': if (R && R.take.id === msg.takeId) publish({ interim: (msg.text || '').slice(-160) }); return { ok: true };
      case 'speech-error': if (R && R.take.id === msg.takeId) speechError(msg.error, msg.message); return { ok: true };
      case 'speech-stopped': if (R && R.take.id === msg.takeId) R.listenerStopped?.(); return { ok: true };
      case 'edit': return editSegment(msg);
      case 'export': return exportSession(msg.sessionId);
      default: return { ok: false, error: 'Unknown recorder command' };
    }
  })().then(reply, e => reply({ ok: false, error: e.message }));
  return true;
});
publish({ state: 'idle' });
