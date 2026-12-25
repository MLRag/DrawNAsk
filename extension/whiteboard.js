/* Blank whiteboard: an extension page that runs the same overlay (tools, IDs, recording, capture, export). */
const n = Number(new URLSearchParams(location.search).get('board')) || 1;
document.title = 'Whiteboard ' + n;
document.getElementById('hint').textContent = `Whiteboard ${n} — draw and talk. “🌐 Browse pages” on the toolbar takes you back to your web pages.`;
document.getElementById('more').onclick = () => { const b = document.getElementById('board'); b.style.minHeight = (b.offsetHeight + innerHeight * 2) + 'px'; };
(async () => {
  const r = await chrome.runtime.sendMessage({ type: 'de-board-ready', title: document.title }).catch(e => ({ ok: false, error: e.message }));
  if (!r?.ok) { document.getElementById('hint').textContent = 'Could not start: ' + (r?.error || 'unknown error'); return; }
  const s = document.createElement('script'); s.src = 'overlay.js'; document.body.append(s);
})();
