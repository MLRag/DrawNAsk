/* Benchmark questions built from YOUR recording (no made-up samples).
   Every task sends the same recording (pages, drawings, transcript) with a different question about it.
   Gemini writes each drawing's Meaning + the Answer (same prompt and part-schema as "Explain my recording");
   the reply is merged into the session and checked against session-schema.json (validate.js).
   "Success" = valid after at most one retry AND the answer matches the recording (checks below). */
(function (root) {

const STOP = new Set(('this that there here with from have what when then they them their about into your just like also very want need should would could ' +
  'going shows show click box arrow circle text pen one two three four five six seven eight nine ten is are was were the and for not but this its it\'s does does dont don\'t yeh hai').split(/\s+/));
/** A few distinctive words from what the user said (for checking that the answer uses the recording). */
const keywords = (s, n = 4) => [...new Set((s || '').toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || [])].filter(w => !STOP.has(w)).slice(0, n);
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const anyWord = words => new RegExp(words.map(esc).join('|'), 'i');

/**
 * @param record  DERecord.buildRecord(...) output for the chosen recording
 * @param mdFor   question => context markdown for that recording with this question
 * @param SESSION_SCHEMA the full session-schema.json
 */
function fromRecording(record, mdFor, SESSION_SCHEMA) {
  const { DERecord, DEValidate } = root;
  const D = record.Drawings, ids = D.map(d => d.ID);
  if (!D.length) return [];
  const pageOf = d => record.Pages[d.Page_Number - 1] || {};
  const web = record.Pages.filter(p => p.Mode === 'Web page'), boards = record.Pages.filter(p => p.Mode === 'Whiteboard');
  const spoken = D.filter(d => d.What_User_Said), silent = D.filter(d => !d.What_User_Said);
  const allWords = keywords(record.Transcript, 8);
  const T = [];
  // check: (part, text) => list of misses. text = Summary + Explanation + Next_Steps.
  const add = (id, title, question, expected, check) => T.push({ id, title, question, expected, check });
  const mentions = (text, id) => text.includes(id);

  add('explain', 'Explain the whole recording', record.User_Question || 'Explain what I showed in this recording.',
    `A Meaning for every drawing (${ids.join(', ')}); the answer refers to drawings by ID`,
    (p, text) => ids.some(id => mentions(text, id)) ? [] : ['answer never refers to a drawing ID']);

  // One question per drawing tool used (max 2), about the first drawing of that tool.
  const firstOfTool = D.filter((d, i) => D.findIndex(x => x.Tool === d.Tool) === i).slice(0, 2);
  for (const d of firstOfTool) {
    const kw = keywords(d.What_User_Said);
    add(`tool-${d.ID}`, `${d.Tool}: what does ${d.ID} show?`, `What does ${d.ID} (the ${d.Tool.toLowerCase()}) show?`,
      `Answer mentions ${d.ID}` + (kw.length ? `; ${d.ID} Meaning uses what you said (${kw.join(' / ')})` : ''),
      (p, text) => {
        const m = [];
        if (!mentions(text, d.ID)) m.push(`answer does not mention ${d.ID}`);
        const meaning = (p.Drawings || []).find(x => x.ID === d.ID)?.Meaning || '';
        if (kw.length && !anyWord(kw).test(meaning)) m.push(`${d.ID} Meaning does not use what you said`);
        return m;
      });
  }

  if (spoken.length) {
    const d = spoken[0], kw = keywords(d.What_User_Said);
    if (kw.length) add('what-said', `What I said about ${d.ID}`, `What did I say about ${d.ID}?`,
      `Answer repeats your words about ${d.ID} (${kw.join(' / ')})`,
      (p, text) => anyWord(kw).test(text) ? [] : [`answer does not use what you said about ${d.ID}`]);
  }

  if (web.length) {
    const p0 = web[0], onIt = D.filter(d => pageOf(d) === p0).map(d => d.ID);
    let host = ''; try { host = new URL(p0.Page_URL).hostname.replace(/^www\./, ''); } catch {}
    const names = [p0.Page_Title, host].filter(Boolean);
    add('web-page', 'Web page: which page and what was marked', 'Which web page did I record, and what did I mark on it?',
      `Answer names the page (${names.join(' / ')}) and a drawing on it (${onIt.join(', ')})`,
      (p, text) => [
        ...(names.length && !anyWord(names).test(text) ? ['answer does not name the web page'] : []),
        ...(onIt.some(id => mentions(text, id)) ? [] : ['answer does not mention a drawing on that page']),
      ]);
  }
  if (boards.length) {
    const b = boards[0], onIt = D.filter(d => pageOf(d) === b).map(d => d.ID);
    add('whiteboard', `Whiteboard ${b.Whiteboard_Number}: what was drawn`, `What did I draw on Whiteboard ${b.Whiteboard_Number}?`,
      `Answer mentions the whiteboard and a drawing on it (${onIt.join(', ')})`,
      (p, text) => [
        ...(/whiteboard/i.test(text) ? [] : ['answer does not mention the whiteboard']),
        ...(onIt.some(id => mentions(text, id)) ? [] : ['answer does not mention a drawing on the whiteboard']),
      ]);
  }
  if (web.length && boards.length) {
    const wIds = D.filter(d => pageOf(d).Mode === 'Web page').map(d => d.ID), bIds = D.filter(d => pageOf(d).Mode === 'Whiteboard').map(d => d.ID);
    add('page-and-whiteboard', 'Connect the web page and the whiteboard', `How does what I marked on ${web[0].Page_Title || 'the web page'} connect to my sketch on Whiteboard ${boards[0].Whiteboard_Number}?`,
      `Answer mentions a drawing from the page (${wIds.join(', ')}) and one from the whiteboard (${bIds.join(', ')})`,
      (p, text) => [
        ...(wIds.some(id => mentions(text, id)) ? [] : ['answer does not mention a drawing from the web page']),
        ...(bIds.some(id => mentions(text, id)) ? [] : ['answer does not mention a drawing from the whiteboard']),
      ]);
  }

  if (silent.length) {
    const d = silent[0];
    add('silent', `${d.ID}: drawn but not talked about`, `What is ${d.ID}? I did not talk about it.`,
      `Answer mentions ${d.ID}; its Meaning does not invent speech`,
      (p, text) => [
        ...(mentions(text, d.ID) ? [] : [`answer does not mention ${d.ID}`]),
        ...(/user (said|says|mentioned)|you said/i.test((p.Drawings || []).find(x => x.ID === d.ID)?.Meaning || '') ? [`${d.ID} Meaning invents speech`] : []),
      ]);
  }

  const timed = spoken.filter(d => d.Spoken_At_Seconds != null);
  if (timed.length) {
    // Prefer a drawing whose speech time no other drawing shares; any drawing spoken about at that moment counts as right.
    const near = (a, b) => Math.abs(a.Spoken_At_Seconds - b.Spoken_At_Seconds) < 1;
    const d = [...timed].reverse().find(x => timed.filter(y => near(x, y)).length === 1) || timed[timed.length - 1];
    const ok = timed.filter(x => near(x, d)).map(x => x.ID), t = Math.round(d.Spoken_At_Seconds);
    add('timing', `Speech timing: what was I talking about at ${t} s?`, `Which drawing was I talking about at about ${t} seconds into the recording?`,
      `Answer names ${ok.join(' or ')}`, (p, text) => ok.some(id => mentions(text, id)) ? [] : [`answer does not name ${ok.join(' or ')}`]);
  }

  if (allWords.length) add('english', `Your spoken words, explained in English (${record.Session.Language})`, 'Explain what I said in plain English.',
    `Answer uses some of your words (${allWords.join(' / ')})`, (p, text) => anyWord(allWords).test(text) ? [] : ['answer does not use your spoken words']);

  add('detailed', 'Detailed summary asked', 'Please give me a really detailed summary that goes through every drawing one by one, at least a full paragraph.',
    'A Meaning for every drawing; Summary still within the schema limit (400 characters)',
    (p, text) => ids.some(id => mentions(text, id)) ? [] : ['answer never refers to a drawing ID']);

  add('one-word', 'One-word answer asked', `Answer in one word, yes or no: did I draw ${ids[0]}?`,
    'Answer says yes; Summary still within the schema limit (at least 10 characters)',
    (p, text) => /\byes\b/i.test(text) ? [] : ['answer does not say yes']);

  return T.map(t => {
    const rec = { ...record, User_Question: t.question };
    return {
      id: t.id, title: t.title, question: t.question, expected: t.expected + ' · full Session JSON valid',
      prompt: DERecord.geminiPrompt(rec, mdFor(t.question)),
      schema: DERecord.geminiPartSchema(SESSION_SCHEMA, rec),
      judge(part) {
        const { record: merged, problems } = DERecord.mergeRecord(rec, part);
        const text = [part.Answer?.Summary, part.Answer?.Explanation, ...(part.Answer?.Next_Steps || [])].join(' ');
        return { output: merged, misses: [...problems, ...DEValidate.validate(SESSION_SCHEMA, merged), ...t.check(part, text)] };
      },
    };
  });
}

root.DETasks = { fromRecording, keywords };
})(typeof self !== 'undefined' ? self : globalThis);
