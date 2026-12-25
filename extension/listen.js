/* Live transcript window: the one place where speech recognition runs.
   Opened automatically when recording starts, closed when it stops. Chrome's speech recognition
   (Web Speech API) needs a real, visible extension page with microphone permission: this window is that page.
   Recognised text is sent to the recorder (offscreen.js), which saves it with the recording. */
const q = new URLSearchParams(location.search), takeId = q.get('take'), lang = q.get('lang') || 'en-IN';
const send = m => chrome.runtime.sendMessage({ target: 'offscreen', takeId, ...m }).catch(() => {});
const $ = id => document.getElementById(id);
let speech = null;

function start() {
  speech = new LiveSpeech({
    lang,
    onSegment: seg => { $('text').textContent += ($('text').textContent ? ' ' : '') + seg.text; send({ cmd: 'segment', seg }); },
    onInterim: text => { $('interim').textContent = text ? ' ' + text : ''; send({ cmd: 'interim', text }); },
    onStatus: s => { $('status').textContent = s === 'listening' ? `Listening (${lang}) — speak now` : s === 'blocked' ? 'Microphone not allowed for speech recognition.' : ''; },
    onError: (error, message) => { $('status').innerHTML = `<span class="warn">Speech: ${error}${error === 'network' ? ' (check internet; retrying)' : ''}</span>`; send({ cmd: 'speech-error', error, message }); },
  });
  if (!speech.start()) $('status').innerHTML = '<span class="warn">This browser has no speech recognition.</span>';
}
async function finish() {
  if (!speech) return; const s = speech; speech = null;
  await s.stop(); await send({ cmd: 'speech-stopped' }); window.close();
}
// Stop when the recording stops or pauses.
chrome.storage.onChanged.addListener((ch, area) => {
  const rec = area === 'session' && ch.rec?.newValue;
  if (rec && (rec.state !== 'recording' || rec.takeId !== takeId)) finish();
});
setInterval(() => { if (speech) send({ cmd: 'listener-alive' }); }, 1000);
start();
