/* Chrome live speech recognition (Web Speech API), used by the Live transcript window (listen.js).
   Kept deliberately simple — continuous + interim results on Chrome's own microphone input — and it
   never gives up while recording: it restarts after every end/no-speech/network hiccup. */
(function (root) {
  const SR = root.SpeechRecognition || root.webkitSpeechRecognition;
  class LiveSpeech {
    constructor({ lang, onSegment, onInterim, onStatus, onError }) {
      Object.assign(this, { lang, onSegment, onInterim: onInterim || (() => {}), onStatus: onStatus || (() => {}), onError: onError || (() => {}) });
      this.active = false; this.r = null; this.failures = 0; this.timer = 0; this.interim = ''; this.interimStart = 0; this.blocked = false;
    }
    static supported() { return !!SR; }
    start() { if (!SR) { this.onError('unsupported'); return false; } this.active = true; this.failures = 0; this.blocked = false; this._run(); return true; }
    _run() {
      clearTimeout(this.timer); if (!this.active) return;
      const r = new SR(); this.r = r; r.lang = this.lang; r.continuous = true; r.interimResults = true; r.maxAlternatives = 1;
      const seen = new Map();
      r.onstart = () => this.onStatus('listening');
      r.onresult = e => {
        if (this.r !== r) return; this.failures = 0; let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const res = e.results[i], text = res[0].transcript.trim();
          if (!seen.has(i)) seen.set(i, Date.now());
          if (!res.isFinal) { interim += (interim ? ' ' : '') + text; continue; }
          if (text) this.onSegment({ text, startWall: seen.get(i) - 600, endWall: Date.now(), confidence: res[0].confidence || null, timing: 'approximate' });
          seen.delete(i);
        }
        this.interim = interim; if (interim && !this.interimStart) this.interimStart = Date.now() - 600; if (!interim) this.interimStart = 0;
        this.onInterim(interim);
      };
      r.onerror = e => {
        if (this.r !== r) return;
        if (e.error === 'aborted' || e.error === 'no-speech') return; // normal: just restart
        this.failures++; this.onError(e.error, e.message || '');
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') this.blocked = this.failures >= 3;
      };
      r.onend = () => {
        if (this.r !== r) return; this.flushInterim();
        if (!this.active || this.blocked) { this.onStatus(this.blocked ? 'blocked' : 'stopped'); this._resolve?.(); return; }
        this.timer = setTimeout(() => this._run(), this.failures ? Math.min(3000, 300 * this.failures) : 50);
      };
      try { r.start(); } catch (e) { this.onError('start', e.message); this.timer = setTimeout(() => this._run(), 1000); }
    }
    flushInterim() { // words still "in progress" when recognition ends are kept, not lost
      const text = this.interim.trim(); this.interim = '';
      if (text) this.onSegment({ text, startWall: this.interimStart || Date.now() - 1500, endWall: Date.now(), confidence: null, timing: 'approximate', provisional: true });
      this.interimStart = 0; this.onInterim('');
    }
    stop() { // resolves once the final words are delivered (max 1.5 s)
      this.active = false; clearTimeout(this.timer); const r = this.r;
      return new Promise(res => { this._resolve = res; if (!r) return res(); try { r.stop(); } catch { res(); } setTimeout(() => { if (this.r === r) { this.flushInterim(); this.r = null; } res(); }, 1500); });
    }
  }
  root.LiveSpeech = LiveSpeech;
})(self);
