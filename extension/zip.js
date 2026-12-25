/* Minimal ZIP writer (no dependencies). Text/JSON are deflated with the browser's CompressionStream;
   PNG/WebM are already compressed and are stored. */
(function (root) {
  const TABLE = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  function crc32(bytes) { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
  async function deflate(bytes) {
    if (typeof CompressionStream === 'undefined') return null;
    const s = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(s).arrayBuffer());
  }
  function dosTime(d) { return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() }; }
  async function makeZip(entries) {
    const enc = new TextEncoder(), parts = [], central = []; let offset = 0; const { time, date } = dosTime(new Date());
    for (const { name, data, compress } of entries) {
      const raw = data instanceof Uint8Array ? data : typeof data === 'string' ? enc.encode(data) : new Uint8Array(await data.arrayBuffer());
      const crc = crc32(raw); let body = raw, method = 0;
      if (compress && raw.length > 256) { const d = await deflate(raw); if (d && d.length < raw.length) { body = d; method = 8; } }
      const n = enc.encode(name), h = new Uint8Array(30 + n.length), v = new DataView(h.buffer);
      v.setUint32(0, 0x04034b50, true); v.setUint16(4, 20, true); v.setUint16(6, 0x0800, true); v.setUint16(8, method, true); v.setUint16(10, time, true); v.setUint16(12, date, true);
      v.setUint32(14, crc, true); v.setUint32(18, body.length, true); v.setUint32(22, raw.length, true); v.setUint16(26, n.length, true); h.set(n, 30);
      const c = new Uint8Array(46 + n.length), w = new DataView(c.buffer);
      w.setUint32(0, 0x02014b50, true); w.setUint16(4, 20, true); w.setUint16(6, 20, true); w.setUint16(8, 0x0800, true); w.setUint16(10, method, true); w.setUint16(12, time, true); w.setUint16(14, date, true);
      w.setUint32(16, crc, true); w.setUint32(20, body.length, true); w.setUint32(24, raw.length, true); w.setUint16(28, n.length, true); w.setUint32(42, offset, true); c.set(n, 46);
      parts.push(h, body); central.push(c); offset += h.length + body.length;
    }
    const size = central.reduce((a, c) => a + c.length, 0), end = new Uint8Array(22), e = new DataView(end.buffer);
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true); e.setUint32(12, size, true); e.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end], { type: 'application/zip' });
  }
  const api = { makeZip, crc32 }; if (typeof module !== 'undefined') module.exports = api; else root.DEZip = api;
})(typeof self !== 'undefined' ? self : this);
