/* DrawNAsk — drawing ↔ speech mapping (pure functions, no browser APIs; unit-testable in Node).
   Principles: original words are never altered; every link carries its evidence and a confidence
   level (confirmed / likely / possible); "most recent drawing" alone is never treated as confirmed. */
(function (root) {
  const NUM = { one: 1, won: 1, first: 1, two: 2, to: 2, too: 2, second: 2, three: 3, third: 3, four: 4, for: 4, fourth: 4, five: 5, fifth: 5,
    six: 6, sixth: 6, seven: 7, seventh: 7, eight: 8, ate: 8, eighth: 8, nine: 9, ninth: 9, ten: 10, tenth: 10, eleven: 11, twelve: 12,
    thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20 };
  const KINDS = { box: 'Box', boxes: 'Box', rectangle: 'Box', square: 'Box', circle: 'Circle', ellipse: 'Circle', oval: 'Circle', arrow: 'Arrow',
    text: 'Text', label: 'Text', note: 'Text', pen: 'Pen', line: 'Pen', scribble: 'Pen', drawing: 'Pen', mark: 'Pen' };
  const DEICTIC = /\b(this|that|these|those|here|there|it)\b/i;

  /* Explicit spoken references: "box one", "Box 1", "box-2", "circle number three", "arrow #4". */
  function spokenLabels(text) {
    const out = [], re = /\b(box(?:es)?|rectangle|square|circle|ellipse|oval|arrow|text|label|note|pen|line|scribble|drawing|mark)\s*(?:number\s+|no\.?\s*|#\s*|-\s*)?(\d{1,3}|[a-z]+)\b/gi;
    for (const m of String(text || '').matchAll(re)) {
      const kind = KINDS[m[1].toLowerCase()], token = m[2].toLowerCase();
      const n = /^\d+$/.test(token) ? Number(token) : NUM[token];
      if (kind && n) out.push({ label: kind + '-' + n, spoken: m[0] });
    }
    return out;
  }

  /* Audio clock (position in a recording file) ↔ wall clock, honouring pauses. */
  function audioToWall(take, ms) {
    if (!Number.isFinite(ms)) return null;
    const runs = take.runs || []; let best = null;
    for (const r of runs) {
      const len = (r.wallEnd ?? r.wallStart) - r.wallStart;
      if (ms >= r.audioStart && ms <= r.audioStart + len + 250) return r.wallStart + (ms - r.audioStart);
      if (ms > r.audioStart) best = r;
    }
    return best ? (best.wallEnd ?? best.wallStart) : (runs[0]?.wallStart ?? null);
  }
  function wallToAudio(take, at) {
    for (const r of take.runs || []) if (at >= r.wallStart && at <= (r.wallEnd ?? Infinity)) return r.audioStart + (at - r.wallStart);
    return null; // happened while paused or outside this recording
  }

  /* Rebuild drawing objects and their lifecycle from the event log. */
  function buildObjects(events) {
    const objs = new Map();
    for (const e of [...events].sort((a, b) => a.at - b.at)) {
      if (e.type === 'drawing.add' && e.object?.label) {
        const o = e.object;
        objs.set(o.id, { id: o.id, label: o.label, tool: o.tool, color: o.color, text: o.text || null, bbox: o.bbox, points: o.points, target: o.target || null, pageText: o.pageText || '',
          docId: e.docId, url: e.url, title: e.title, createdAt: e.startAt ?? e.at, completedAt: e.at, history: [{ at: e.at, action: 'created' }], removedAt: null, pointed: [], selected: [] });
      } else if (e.type === 'drawing.remove' || e.type === 'drawing.restore') {
        for (const id of e.ids || []) { const o = objs.get(id); if (!o) continue;
          o.history.push({ at: e.at, action: e.type === 'drawing.remove' ? 'removed' : 'restored', reason: e.reason });
          o.removedAt = e.type === 'drawing.remove' ? e.at : null; }
      } else if (e.type === 'pointer.dwell') {
        for (const id of e.ids || []) objs.get(id)?.pointed.push({ start: e.startAt, end: e.at });
      } else if (e.type === 'drawing.select') {
        objs.get(e.id)?.selected.push(e.at);
      }
    }
    return [...objs.values()];
  }
  const aliveAt = (o, t) => o.createdAt <= t + 2000 && !o.history.some((h, i) => h.action === 'removed' && h.at < t && !o.history.slice(i + 1).some(x => x.action === 'restored' && x.at <= t));
  const overlaps = (a0, a1, b0, b1) => a0 <= b1 && b0 <= a1;

  function pageAt(focusEvents, t) { let p = null; for (const e of focusEvents) { if (e.at <= t) p = e; else break; } return p; }

  /* Link one transcript segment (wall-clock window s..e) to drawings, with evidence. */
  function linkSegment(seg, s, e, objects, focus) {
    const refs = new Map();
    const add = (o, confidence, evidence) => {
      const rank = { confirmed: 3, likely: 2, possible: 1 };
      const cur = refs.get(o.label);
      if (!cur) refs.set(o.label, { label: o.label, id: o.id, confidence, evidence: [evidence] });
      else { if (rank[confidence] > rank[cur.confidence]) cur.confidence = confidence; if (!cur.evidence.includes(evidence)) cur.evidence.push(evidence); }
    };
    for (const sp of spokenLabels(seg.text)) {
      const o = objects.find(x => x.label === sp.label && x.createdAt <= e + 3000);
      if (o) add(o, 'confirmed', `spoken "${sp.spoken}"`);
    }
    const page = pageAt(focus, s), pagesDuring = focus.filter(f => f.at > s && f.at <= e);
    const urls = new Set([page?.url, ...pagesDuring.map(f => f.url)].filter(Boolean));
    const local = objects.filter(o => urls.has(o.url) && aliveAt(o, s));
    for (const o of local) {
      if (overlaps(o.createdAt, o.completedAt, s - 1500, e + 500)) add(o, 'likely', 'drawn while speaking');
      if (o.pointed.some(p => overlaps(p.start, p.end, s - 500, e + 500))) add(o, 'likely', 'pointer held over it while speaking');
      if (o.selected.some(t => t >= s - 1500 && t <= e + 500)) add(o, 'likely', 'selected while speaking');
    }
    if (DEICTIC.test(seg.text)) {
      for (const o of local) if (!refs.has(o.label) && (overlaps(o.createdAt, o.completedAt, s - 4000, e + 1000) || o.pointed.some(p => overlaps(p.start, p.end, s - 3000, e + 1000))))
        add(o, 'possible', 'said "this/that/here" shortly after drawing or pointing');
    }
    if (!refs.size) {
      const recent = local.filter(o => o.completedAt <= s && o.completedAt >= s - 10000).sort((a, b) => b.completedAt - a.completedAt)[0];
      if (recent) add(recent, 'possible', `most recent drawing (${Math.round((s - recent.completedAt) / 1000)} s before speech) — uncertain`);
    }
    let list = [...refs.values()].sort((a, b) => ({ confirmed: 3, likely: 2, possible: 1 }[b.confidence] - { confirmed: 3, likely: 2, possible: 1 }[a.confidence]));
    if (list.some(r => r.confidence === 'confirmed')) list = list.filter(r => r.confidence !== 'possible');
    // The webpage shown is where the referenced drawing lives; without references, where the user was.
    const refUrls = [...new Set(list.filter(r => r.confidence !== 'possible').map(r => objects.find(o => o.id === r.id)?.url).filter(Boolean))];
    const refPage = refUrls.length === 1 ? objects.find(o => o.url === refUrls[0]) : null;
    const shown = refPage ? { url: refPage.url, title: refPage.title || focus.find(f => f.url === refPage.url)?.title } : page ? { url: page.url, title: page.title } : null;
    return { references: list, page: shown, pagesDuring: pagesDuring.filter(f => f.url !== shown?.url).map(f => ({ url: f.url, title: f.title, at: f.at })) };
  }

  function takeSegments(take) {
    const segs = (take.live?.segments || []).filter(x => (x.edited ?? x.text ?? '').trim());
    return { source: 'live', segments: segs.map(x => {
      const startAudio = x.startAudioMs ?? wallToAudio(take, x.startWall), endAudio = x.endAudioMs ?? wallToAudio(take, x.endWall);
      // the user's correction is what goes into the context; the recognised words are kept alongside
      return { ...x, text: x.edited ?? x.text, originalText: x.text, edited: x.edited != null, startAudioMs: startAudio, endAudioMs: endAudio, startWall: x.startWall ?? audioToWall(take, startAudio), endWall: x.endWall ?? audioToWall(take, endAudio) };
    }).sort((a, b) => (a.startWall ?? 0) - (b.startWall ?? 0)) };
  }

  function buildContext({ session, events, takes, captures }) {
    const objects = buildObjects(events);
    const focus = events.filter(e => e.type === 'page.focus').sort((a, b) => a.at - b.at);
    const images = captures.filter(c => !(c.auto && !(c.objects || []).length)).sort((a, b) => a.capturedAt - b.capturedAt || (a.part || 0) - (b.part || 0))
      .map((c, i) => ({ file: `images/page-${i + 1}.png`, captureId: c.id, url: c.url, title: c.title, kind: c.kind, part: c.part || null, capturedAt: c.capturedAt, auto: c.auto, viewport: c.viewport, objectIds: (c.objects || []).map(o => o.id), truncated: !!c.truncated }));
    for (const o of objects) o.images = images.filter(im => im.objectIds.includes(o.id)).map(im => im.file);
    const imageForUrl = (url, t) => { const c = images.filter(im => im.url === url); return (c.find(im => im.capturedAt >= t) || c.at(-1))?.file || null; };
    const recordings = [...takes].sort((a, b) => a.n - b.n).map(take => {
      const { source, segments } = takeSegments(take);
      const linked = segments.map(seg => {
        const s = seg.startWall ?? seg.endWall, e = seg.endWall ?? s;
        const l = s == null ? { references: [], page: null, pagesDuring: [] } : linkSegment(seg, s, e, objects, focus);
        const imgs = [...new Set(l.references.flatMap(r => objects.find(o => o.id === r.id)?.images.slice(-1) || []))];
        if (!imgs.length && l.page) { const f = imageForUrl(l.page.url, s); if (f) imgs.push(f); }
        return { ...seg, ...l, images: imgs };
      });
      return { take, source, segments: linked };
    });
    return { objects, focus, images, recordings, session };
  }

  const mmss = ms => { if (!Number.isFinite(ms)) return '??:??'; const t = Math.max(0, Math.round(ms / 1000)); return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); };
  const isBoard = u => /\/whiteboard\.html\?board=\d+/.test(u || '');
  const refText = r => `${r.label} (${r.confidence} — ${r.evidence.join('; ')})`;
  const short = u => { if (/\/whiteboard\.html\?board=(\d+)/.test(u || '')) return 'whiteboard ' + u.match(/board=(\d+)/)[1]; try { const x = new URL(u); return x.host + x.pathname.replace(/\/$/, ''); } catch { return u; } };

  function engineName(t) {
    return { ondevice: 'Chrome live speech recognition (on-device)', cloud: 'Chrome live speech recognition (Google speech service)', off: 'none (transcription off)' }[t.live?.engine] || 'Chrome live speech recognition';
  }
  function statusLine(t) {
    const errs = [...new Set((t.live?.errors || []).map(x => x.error).filter(e => !['no-speech', 'aborted'].includes(e)))].join(', ');
    const edited = (t.live?.segments || []).some(s => s.edited != null) ? ' Includes the user\'s corrections (marked "edited").' : '';
    if (t.live?.status === 'ok') return 'Live transcript complete.' + edited;
    if (t.live?.status === 'typed') return 'Speech recognition failed; text typed by the user.' + edited;
    if (t.live?.status === 'off') return 'Transcription was turned off.' + edited;
    return (t.live?.segments?.length ? 'Live transcript may be INCOMPLETE' : 'TRANSCRIPTION FAILED — no text was recognised') + (errs ? ` (speech errors: ${errs})` : '') + '. The original audio is included.' + edited;
  }

  /* transcript.txt — readable on its own, by humans and AI. */
  function transcriptText(ctx, files) {
    const L = ['DRAW & EXPLAIN — TRANSCRIPT', `Session started: ${new Date(ctx.session.start).toLocaleString()}`,
      'Times are positions in each recording\'s audio file. Reference confidence: confirmed = you named it (e.g. "box one"); likely = drawn or pointed at while speaking; possible = uncertain guess. Words are as recognised unless marked "edited" (then the user\'s correction is shown and the recognised words kept in brackets).', ''];
    for (const r of ctx.recordings) {
      const t = r.take, file = files.audio[t.id];
      L.push('='.repeat(64), `RECORDING ${t.n} — ${file} — length ${mmss(t.durationMs)}`, `Transcription: ${engineName(t)}`, `Status: ${statusLine(t)}`, '='.repeat(64), '');
      let lastRun = 0;
      for (const s of r.segments) {
        const runIdx = (t.runs || []).findIndex(run => s.startAudioMs >= run.audioStart && s.startAudioMs <= run.audioStart + ((run.wallEnd ?? run.wallStart) - run.wallStart) + 250);
        if (runIdx > lastRun) { L.push(`— paused, then resumed at ${mmss(t.runs[runIdx].audioStart)} —`, ''); lastRun = runIdx; }
        L.push(`[${mmss(s.startAudioMs)}–${mmss(s.endAudioMs)}]${s.timing === 'approximate' ? ' (approx.)' : ''}`);
        L.push(s.references.length ? 'Reference: ' + s.references.map(refText).join('; ') : 'Reference: none identified');
        if (s.page) L.push(isBoard(s.page.url) ? `Whiteboard: ${s.page.title || short(s.page.url)}` : `Webpage: ${s.page.title ? s.page.title + ' — ' : ''}${s.page.url}`);
        for (const p of s.pagesDuring) L.push(`  (navigated to: ${p.url})`);
        if (s.images.length) L.push('Image: ' + s.images.join(', '));
        L.push('Explanation: ' + s.text + (s.edited ? '  (edited by user' + (s.originalText ? '; recognised: "' + s.originalText + '"' : '') + ')' : ''), '');
      }
      if (!r.segments.length) L.push('[No transcript text for this recording. Listen to ' + file + '.]', '');
      L.push('Full text: ' + (r.segments.map(s => s.text).join(' ') || '(none)'), '');
    }
    if (!ctx.recordings.length) L.push('No audio was recorded in this session.', '');
    L.push('DRAWING INDEX');
    for (const o of ctx.objects) L.push(`${o.label} | ${o.tool}${o.text ? ' "' + o.text + '"' : ''} | ${isBoard(o.url) ? short(o.url) : o.url} | ${o.images.join(', ') || 'not in a saved image'}${o.target ? ' | on: ' + describeTarget(o.target) : ''}${o.removedAt ? ' | later erased' : ''}`);
    if (!ctx.objects.length) L.push('No drawings.');
    return L.join('\n');
  }
  function describeTarget(t) {
    if (!t) return ''; const bits = [t.tag];
    if (t.role) bits.push(`role=${t.role}`); if (t.name) bits.push(`name="${t.name}"`); if (t.label) bits.push(`"${t.label}"`);
    else if (t.text) bits.push(`"${t.text}"`); return bits.join(' ');
  }

  /* context.md — compact, AI-ready summary with an interleaved speech/drawing timeline. */
  function contextMarkdown(ctx, files, question) {
    const L = ['# DrawNAsk — context for AI', '', 'The user explained something by drawing on web pages while speaking. Drawings carry readable IDs (Box-1, Arrow-2 …) that also appear in the images. Speech is linked to drawings with a confidence level: **confirmed** (the user named the drawing), **likely** (drawn/pointed at while speaking), **possible** (uncertain). Treat "possible" links as hints only.', ''];
    if (question?.trim()) L.push('## Question', question.trim(), '');
    L.push('## Pages and whiteboards', ...[...new Map(ctx.focus.map(f => [f.url, f])).values()].map(f => isBoard(f.url) ? `- ${short(f.url)} (blank whiteboard drawn by the user)` : `- ${f.title || '(untitled)'} — ${f.url}`), '');
    L.push('## Drawings');
    for (const o of ctx.objects) L.push(`- **${o.label}** (${o.tool}${o.text ? `: "${o.text}"` : ''}) on ${short(o.url)}${o.target ? ` — marks ${describeTarget(o.target)}` : ''}${o.images.length ? ` — ${o.images.at(-1)}` : ''}${o.removedAt ? ' — *erased later (user changed their mind)*' : ''}`);
    if (!ctx.objects.length) L.push('- none');
    L.push('');
    for (const r of ctx.recordings) {
      const t = r.take; L.push(`## Recording ${t.n} (${files.audio[t.id]}, ${mmss(t.durationMs)})`, `_${engineName(t)}. ${statusLine(t)}_`, '');
      const items = r.segments.map(s => ({ at: s.startWall ?? 0, line: `- [${mmss(s.startAudioMs)}] ${s.references.length ? '→ ' + s.references.map(x => `${x.label} (${x.confidence})`).join(', ') + ' — ' : ''}"${s.text}"` }));
      for (const o of ctx.objects) { const a = wallToAudio(t, o.createdAt); if (a != null) items.push({ at: o.createdAt, line: `- [${mmss(a)}] ✎ drew ${o.label} on ${short(o.url)}` });
        for (const h of o.history) if (h.action !== 'created') { const b = wallToAudio(t, h.at); if (b != null) items.push({ at: h.at, line: `- [${mmss(b)}] ✎ ${h.action} ${o.label} (${h.reason || ''})` }); } }
      for (const f of ctx.focus) { const a = wallToAudio(t, f.at); if (a != null) items.push({ at: f.at - 1, line: `- [${mmss(a)}] ⇢ on page ${short(f.url)}` }); }
      L.push(...items.sort((a, b) => a.at - b.at).map(x => x.line), '');
    }
    L.push('## Files', '- transcript.txt — timestamped transcript with references', '- session.json — full structured data (events, coordinates, timings)', ...ctx.images.map(i => `- ${i.file} — ${i.kind === 'full' ? 'full page' + (i.part ? ' part ' + i.part : '') : 'visible area'} of ${short(i.url)}`), ...Object.values(files.audio).map(a => `- ${a} — original audio`));
    return L.join('\n');
  }

  const api = { spokenLabels, audioToWall, wallToAudio, buildObjects, linkSegment, buildContext, transcriptText, contextMarkdown, describeTarget, mmss };
  if (typeof module !== 'undefined') module.exports = api; else root.DEMap = api;
})(typeof self !== 'undefined' ? self : this);
