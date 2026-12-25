/* DrawNAsk → the "DrawNAsk session" JSON (schemas/draw-explain-session.json).
   Pure functions (no browser APIs) so they run in the panel and in Node tests.
   The extension fills everything it knows from the recording; Gemini only writes
   Drawings[].Meaning and the Answer block. */
(function (root) {
  const TOOL = { rect: 'Box', ellipse: 'Circle', arrow: 'Arrow', text: 'Text', pen: 'Pen' };
  const COLOR = { '#e53935': 'red', '#1e88e5': 'blue', '#43a047': 'green', '#fb8c00': 'orange', '#111111': 'black' };
  const boardNo = u => { const m = /\/whiteboard\.html\?board=(\d+)/.exec(u || ''); return m ? Number(m[1]) : null; };
  const round1 = x => Math.round(x * 10) / 10;

  /** Everything except Meaning and Answer, from DEMap.buildContext(...) output. */
  function buildRecord(ctx, { question = '', lang = '' } = {}) {
    const alive = ctx.objects.filter(o => !o.removedAt && o.label);
    // Pages = every web page / whiteboard with a drawing, in the order first drawn on (else the first page visited).
    const urls = [...new Set(alive.map(o => o.url))];
    if (!urls.length && ctx.focus[0]?.url) urls.push(ctx.focus[0].url);
    const Pages = urls.map((url, i) => {
      const wb = boardNo(url);
      const shots = ctx.images.filter(im => im.url === url);
      return {
        Page_Number: i + 1,
        Mode: wb ? 'Whiteboard' : 'Web page',
        Whiteboard_Number: wb,
        Page_Title: wb ? `Whiteboard ${wb}` : (alive.find(o => o.url === url)?.title || ctx.focus.find(f => f.url === url)?.title || ''),
        Page_URL: wb ? '' : url,
        Screenshot_Name: (shots.filter(im => im.objectIds.length).at(-1) || shots.at(-1))?.file || null,
      };
    });

    // Timeline across recordings: recording 2 starts where recording 1 ended.
    let offset = 0; const spoken = new Map(); const words = [];
    for (const r of ctx.recordings) {
      for (const s of r.segments) {
        words.push(s.text);
        for (const ref of s.references || []) {
          if (ref.confidence === 'possible' || spoken.has(ref.label)) continue;
          spoken.set(ref.label, { at: round1((offset + (s.startAudioMs || 0)) / 1000), text: s.text });
        }
      }
      offset += r.take.durationMs || 0;
    }
    return {
      Session: {
        Language: ctx.recordings[0]?.take.lang || lang || 'en-IN',
        Duration_Seconds: round1(offset / 1000),
      },
      Pages,
      User_Question: (question || '').trim(),
      Drawings: alive.map(o => ({
        ID: o.label,
        Page_Number: urls.indexOf(o.url) + 1,
        Tool: TOOL[o.tool] || o.label.split('-')[0],
        Color: COLOR[(o.color || '').toLowerCase()] || o.color || '',
        Spoken_At_Seconds: spoken.get(o.label)?.at ?? null,
        What_User_Said: spoken.get(o.label)?.text || '',
      })),
      Transcript: words.join(' ').trim(),
    };
  }

  /** The schema Gemini must follow: only Meaning per real drawing ID, plus the Answer block (taken from the full schema). */
  function geminiPartSchema(full, record) {
    const ids = record.Drawings.map(d => d.ID), item = full.properties.Drawings.items.properties;
    return {
      type: 'object',
      properties: {
        // One entry per drawing, in order: entry i must be ids[i]. No invented, missing or repeated IDs.
        Drawings: {
          type: 'array', minItems: ids.length, maxItems: ids.length,
          prefixItems: ids.map(id => ({ type: 'object', properties: { ID: { type: 'string', enum: [id] }, Meaning: item.Meaning }, required: ['ID', 'Meaning'], additionalProperties: false })),
        },
        Answer: full.properties.Answer,
      },
      required: ['Drawings', 'Answer'],
      additionalProperties: false,
    };
  }

  function geminiPrompt(record, contextMd) {
    return [
      'A user recorded a DrawNAsk session: they drew on a web page or whiteboard while talking.',
      'Here is what the extension already knows (JSON):',
      JSON.stringify(record, null, 2),
      '',
      'Full context with the timeline:',
      contextMd,
      '',
      'Write:',
      '1. Drawings: for EVERY drawing ID above, one "Meaning" sentence saying what the user marked and why (use what they said).',
      '2. Answer: "Summary" (what the user showed and asked), "Explanation" (refer to drawings by ID), "Next_Steps" (1-5 short actions).',
      'Each drawing has a Page_Number: if the session covers several pages or whiteboards, say which page each drawing is on and how they connect.',
      'Use only the drawing IDs listed. If there is no question, explain what the user seems to need.',
    ].join('\n');
  }

  /** Put Gemini's Meaning + Answer into the record. Returns { record, problems }. */
  function mergeRecord(record, part) {
    const problems = [];
    const byId = new Map(); for (const d of part?.Drawings || []) { if (byId.has(d.ID)) problems.push(`Gemini explained ${d.ID} twice`); byId.set(d.ID, d.Meaning); }
    const Drawings = record.Drawings.map(d => {
      if (!byId.has(d.ID)) { problems.push(`Gemini gave no Meaning for ${d.ID}`); return { ...d }; }
      return { ...d, Meaning: byId.get(d.ID) };
    });
    return { record: { Session: record.Session, Pages: record.Pages, User_Question: record.User_Question, Drawings, Transcript: record.Transcript, Answer: part?.Answer }, problems };
  }

  const api = { buildRecord, geminiPartSchema, geminiPrompt, mergeRecord, TOOL, COLOR };
  if (typeof module !== 'undefined') module.exports = api; else root.DERecord = api;
})(typeof self !== 'undefined' ? self : globalThis);
