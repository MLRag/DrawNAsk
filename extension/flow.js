/* The animated picture of the agent loop: You, Gemini, the tools, and the history that grows.
   Flow.play(event) shows one event from the run. Live runs and Replay use the same function. */
const Flow = (() => {
  const ICONS = { read_my_drawings: '👁', read_cart: '🛒', find_offers: '🏬', compare_prices: '⚖️', calculate: '🧮', draw_answer: '✍️', send_telegram: '✈️' };
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const wait = ms => new Promise(r => setTimeout(r, ms));
  let box, speed = 1, generation = 0;
  const q = s => box.querySelector(s), chip = name => [...box.querySelectorAll('.chip')].find(c => c.dataset.tool === name);
  const short = (s, n) => (s = String(s ?? '').replace(/\s+/g, ' ')).length > n ? s.slice(0, n - 1) + '…' : s;
  const say = (title, text = '') => { q('.caption').replaceChildren(Object.assign(document.createElement('b'), { textContent: title }), text); };
  const only = (...els) => { box.querySelectorAll('.on').forEach(e => e.classList.remove('on')); els.forEach(e => e?.classList.add('on')); };

  /** Draw an empty stage. `tools` is a list of { name, mcp }. */
  function reset(el, tools) {
    box = el; generation++;
    box.innerHTML = `<svg aria-hidden="true"></svg><div class="fl"><div class="node" id="nYou"><span class="ico">🧑</span>You<small></small></div><div class="node" id="nLlm"><span class="ico">🧠</span>Gemini<small>decides</small></div>
      <div class="chips"></div><div class="memory"><span class="muted"><b>History</b>: everything so far. All of it is sent to Gemini in every round.</span><div class="blocks"></div></div></div><div class="caption" aria-live="polite"></div>`;
    q('.chips').append(...tools.map(t => { const c = document.createElement('div'); c.className = 'chip' + (t.mcp ? ' web' : ''); c.dataset.tool = t.name; c.textContent = `${ICONS[t.name] || '🌐'} ${t.name}`; if (t.mcp) c.title = 'Web tool, through MCP'; return c; }));
    lines();
  }
  const centre = el => { const a = el.getBoundingClientRect(), b = box.getBoundingClientRect(); return [a.left - b.left + a.width / 2, a.top - b.top + a.height / 2]; };
  function lines() {
    if (!box?.offsetWidth || !q('#nYou')) return;
    const [y, l, m] = ['#nYou', '#nLlm', '.memory'].map(s => centre(q(s)));
    const d = [[y, l], [l, [l[0], m[1]]], ...[...box.querySelectorAll('.chip')].map(c => [l, centre(c)])];
    q('svg').innerHTML = d.map(([a, b]) => `<path d="M${a} C${(a[0] + b[0]) / 2},${a[1]} ${(a[0] + b[0]) / 2},${b[1]} ${b}"/>`).join('');
  }
  addEventListener('resize', lines);

  /** Send a small labelled packet from one part of the stage to another. */
  async function fly(from, to, text, kind = '') {
    if (!from || !to || document.hidden || calm.matches || !box.offsetWidth) return;
    const p = document.createElement('div'); p.className = 'packet ' + kind; p.textContent = short(text, 40); box.append(p);
    const at = el => { const [x, y] = centre(el); return `translate(${Math.max(4, Math.min(x - p.offsetWidth / 2, box.clientWidth - p.offsetWidth - 4))}px,${y - p.offsetHeight / 2}px)`; };
    const ms = 750 / speed; p.animate([{ transform: at(from), opacity: .3 }, { opacity: 1, offset: .15 }, { opacity: 1, offset: .85 }, { transform: at(to), opacity: .3 }], { duration: ms, easing: 'ease-in-out', fill: 'both' });
    await wait(ms); p.remove(); // a timer, not animation.finished: that never comes when the tab is in the background
  }
  const block = (text, kind) => { const b = document.createElement('span'); b.className = 'block ' + kind; b.textContent = short(text, 34); q('.blocks').append(b); lines(); };

  /** dwell: extra reading time after each event, used by Replay. */
  async function play(e, { dwell = 0, rate = 1, goal = '' } = {}) {
    speed = rate; const mine = generation, you = q('#nYou'), llm = q('#nLlm'), memory = q('.memory'), stale = () => mine !== generation;
    const small = t => { q('#nLlm small').textContent = t; };
    if (e.type === 'query') {
      if (!q('.blocks').children.length) { only(you); say('You ask', goal); await fly(you, memory, 'your goal'); if (stale()) return; block('your goal', 'goal'); }
      only(memory); say(`Round ${e.n}: the whole history goes to Gemini`, `${e.sent.length} message${e.sent.length > 1 ? 's' : ''}, because Gemini remembers nothing between rounds.`);
      await fly(memory, llm, 'full history'); if (stale()) return; only(llm); small('thinking…');
    } else if (e.type === 'wait') say(e.reason, `Waiting ${e.seconds} seconds, then asking again.`);
    else if (e.type === 'note') say('One moment', e.text);
    else if (e.type === 'reply') small('decided');
    else if (e.type === 'call') {
      const c = chip(e.name); only(llm); say(`Round ${e.n}: Gemini asks for ${e.name}`, e.args.why || '');
      await fly(llm, c, e.name); if (stale()) return; c?.classList.remove('ok', 'err'); only(c); block(e.name, '');
    } else if (e.type === 'progress') say('Checking shops', e.text);
    else if (e.type === 'approval') { only(e.auto ? chip('send_telegram') : you); e.auto ? say('Sending automatically', 'You switched this on in Settings.') : say('Waiting for your OK', 'Nothing is sent until you approve it.'); }
    else if (e.type === 'tool') {
      const c = chip(e.name); only(c); c?.classList.add(e.ok ? 'ok' : 'err'); say(e.ok ? `${e.name} is done` : `${e.name} returned an error`, e.ok ? 'The result goes into the history.' : short(e.error, 200));
      await fly(c, memory, e.ok ? 'result' : 'error message', e.ok ? 'good' : 'bad'); if (stale()) return; block((e.ok ? '✓ ' : '✗ ') + 'result of ' + e.name, e.ok ? 'res' : 'bad');
    } else if (e.type === 'final') {
      only(llm); small('finished'); say(`Done after ${e.n} rounds`, 'Gemini has everything it needs and answers.'); await fly(llm, you, 'answer', 'good'); if (stale()) return; only(); you.classList.add('done');
    }
    if (dwell && e.type !== 'reply') await wait((e.type === 'progress' ? dwell / 3 : dwell) / speed);
  }
  const fail = text => { only(); say('The run stopped', text); };
  return { reset, play, fail, lines, ICONS };
})();
