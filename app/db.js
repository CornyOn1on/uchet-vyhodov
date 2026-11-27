// db.js — хранилище на телефоне (IndexedDB). Всё работает офлайн.
const DB = (() => {
  const DB_NAME = "uchet_vyhodov";
  const DB_VERSION = 2;

  let _db = null;

  function open() {
    return new Promise((resolve, reject) => {
      if (_db) return resolve(_db);
      const req = indexedDB.open(DB_NAME, DB_VERSION);

      req.onupgradeneeded = (e) => {
        const db = e.target.result;

        if (!db.objectStoreNames.contains("workers")) {
          db.createObjectStore("workers", { keyPath: "id", autoIncrement: true });
        }
        if (!db.objectStoreNames.contains("objects")) {
          db.createObjectStore("objects", { keyPath: "id", autoIncrement: true });
        }
        if (!db.objectStoreNames.contains("days")) {
          // days: { date: "YYYY-MM-DD", assignments: { workerId: objectId } , comment: "" }
          db.createObjectStore("days", { keyPath: "date" });
        }
        if (!db.objectStoreNames.contains("meta")) {
          db.createObjectStore("meta", { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains("sync_queue_c")) {
          db.createObjectStore("sync_queue_c", { keyPath: "id", autoIncrement: true });
        }
      };

      req.onsuccess = () => { _db = req.result; resolve(_db); };
      req.onerror = () => reject(req.error);
    });
  }

  function tx(store, mode, fn) {
    return open().then((db) => new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      const s = t.objectStore(store);
      let result;
      try { result = fn(s); } catch (err) { reject(err); return; }
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error);
    }));
  }

  const reqAsPromise = (req) => new Promise((res, rej) => {
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });

  // ---- Workers ----
  async function listWorkers() {
    const db = await open();
    const store = db.transaction("workers", "readonly").objectStore("workers");
    const all = await reqAsPromise(store.getAll());
    return all.sort((a, b) => (a.name || "").localeCompare(b.name || "", "ru"));
  }
  async function addWorker(name) {
    const db = await open();
    const store = db.transaction("workers", "readwrite").objectStore("workers");
    return reqAsPromise(store.add({ name: name.trim(), active: true }));
  }
  async function updateWorker(id, patch) {
    const db = await open();
    const store = db.transaction("workers", "readwrite").objectStore("workers");
    const cur = await reqAsPromise(store.get(id));
    const next = Object.assign({}, cur, patch);
    await reqAsPromise(store.put(next));
    return next;
  }
  async function deleteWorker(id) {
    const db = await open();
    const store = db.transaction("workers", "readwrite").objectStore("workers");
    return reqAsPromise(store.delete(id));
  }

  // ---- Objects ----
  async function listObjects() {
    const db = await open();
    const store = db.transaction("objects", "readonly").objectStore("objects");
    const all = await reqAsPromise(store.getAll());
    return all.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.name || "").localeCompare(b.name || "", "ru"));
  }
  async function addObject(name) {
    const db = await open();
    const store = db.transaction("objects", "readwrite").objectStore("objects");
    const all = await reqAsPromise(store.getAll());
    return reqAsPromise(store.add({ name: name.trim(), order: all.length, active: true }));
  }
  async function updateObject(id, patch) {
    const db = await open();
    const store = db.transaction("objects", "readwrite").objectStore("objects");
    const cur = await reqAsPromise(store.get(id));
    const next = Object.assign({}, cur, patch);
    await reqAsPromise(store.put(next));
    return next;
  }
  async function deleteObject(id) {
    const db = await open();
    const store = db.transaction("objects", "readwrite").objectStore("objects");
    return reqAsPromise(store.delete(id));
  }

  // ---- Days ----
  async function getDay(date) {
    const db = await open();
    const store = db.transaction("days", "readonly").objectStore("days");
    const d = await reqAsPromise(store.get(date));
    return d || { date, assignments: {}, comment: "" };
  }
  async function saveDay(day) {
    const db = await open();
    const store = db.transaction("days", "readwrite").objectStore("days");
    await reqAsPromise(store.put(day));
    return day;
  }
  async function listDays() {
    const db = await open();
    const store = db.transaction("days", "readonly").objectStore("days");
    const all = await reqAsPromise(store.getAll());
    return all.sort((a, b) => b.date.localeCompare(a.date));
  }

  async function clearAll() {
    const db = await open();
    await new Promise((res, rej) => {
      const t = db.transaction(["workers", "objects", "days"], "readwrite");
      t.objectStore("workers").clear();
      t.objectStore("objects").clear();
      t.objectStore("days").clear();
      t.oncomplete = res; t.onerror = () => rej(t.error);
    });
  }

  return {
    open,
    listWorkers, addWorker, updateWorker, deleteWorker,
    listObjects, addObject, updateObject, deleteObject,
    getDay, saveDay, listDays, clearAll,
  };
})();
