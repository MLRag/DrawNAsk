/* DrawNAsk — IndexedDB store shared by service worker, offscreen recorder and studio.
   Everything stays on this computer (extension origin). */
const DE_DB = 'draw-explain-v1';
const DE_STORES = { sessions: null, captures: 'sessionId', events: 'sessionId', takes: 'sessionId', chunks: 'takeId', docs: 'sessionId', counters: null };
let dbPromise = null;
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const r = indexedDB.open(DE_DB, 1);
    r.onupgradeneeded = () => {
      for (const [name, index] of Object.entries(DE_STORES)) {
        if (r.result.objectStoreNames.contains(name)) continue;
        const s = r.result.createObjectStore(name, { keyPath: 'id' });
        if (index) s.createIndex(index, index);
      }
    };
    r.onsuccess = () => { const db = r.result; db.onversionchange = () => { db.close(); dbPromise = null; }; db.onclose = () => { dbPromise = null; }; resolve(db); };
    r.onerror = () => { dbPromise = null; reject(r.error); };
  });
  return dbPromise;
}
function txDone(tx) { return new Promise((res, rej) => { tx.oncomplete = res; tx.onabort = tx.onerror = () => rej(tx.error || Error('IndexedDB transaction failed')); }); }
async function dbPut(store, value) { const db = await openDB(); const tx = db.transaction(store, 'readwrite'); tx.objectStore(store).put(value); await txDone(tx); return value; }
async function dbGet(store, id) { const db = await openDB(); return new Promise((res, rej) => { const r = db.transaction(store).objectStore(store).get(id); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function dbAll(store, indexValue) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const s = db.transaction(store).objectStore(store);
    const r = indexValue === undefined ? s.getAll() : s.index(DE_STORES[store]).getAll(indexValue);
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function dbDelete(store, id) { const db = await openDB(); const tx = db.transaction(store, 'readwrite'); tx.objectStore(store).delete(id); await txDone(tx); }
async function dbDeleteWhere(store, indexValue) {
  const db = await openDB(); const tx = db.transaction(store, 'readwrite');
  const r = tx.objectStore(store).index(DE_STORES[store]).openKeyCursor(IDBKeyRange.only(indexValue));
  r.onsuccess = () => { const c = r.result; if (c) { tx.objectStore(store).delete(c.primaryKey); c.continue(); } };
  await txDone(tx);
}
/* Readable drawing identifiers (Box-1, Circle-2 …), unique per session, allocated atomically. */
const KIND = { rect: 'Box', ellipse: 'Circle', arrow: 'Arrow', text: 'Text', pen: 'Pen' };
async function allocateLabel(sessionId, tool) {
  const kind = KIND[tool]; if (!kind) return null;
  const db = await openDB(); const tx = db.transaction('counters', 'readwrite'); const store = tx.objectStore('counters');
  const key = sessionId + ':' + kind; let label = null;
  const r = store.get(key);
  r.onsuccess = () => { const n = (r.result?.n || 0) + 1; store.put({ id: key, n }); label = kind + '-' + n; };
  await txDone(tx); return label;
}
/* Keep only the newest sessions so local storage does not grow forever. */
async function pruneSessions(keep = 5) {
  const sessions = (await dbAll('sessions')).sort((a, b) => b.start - a.start);
  for (const s of sessions.slice(keep)) {
    for (const t of await dbAll('takes', s.id)) await dbDeleteWhere('chunks', t.id);
    for (const st of ['captures', 'events', 'takes', 'docs']) await dbDeleteWhere(st, s.id);
    await dbDelete('sessions', s.id);
  }
}
async function takeAudio(take) {
  const chunks = (await dbAll('chunks', take.id)).sort((a, b) => a.seq - b.seq);
  return new Blob(chunks.map(c => c.blob), { type: take.mime || 'audio/webm' });
}
