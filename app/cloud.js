// cloud.js — облачный слой над Supabase с офлайн-очередью.
// Повторяет интерфейс DB (db.js), поэтому остальной код не меняется.
//
// Как работает:
//  - Чтение: сначала локальный кэш (быстро, офлайн), затем тихая догрузка из облака.
//  - Запись: сразу в локальный кэш + в очередь; очередь отправляется в Supabase,
//    когда есть сеть. Если сети нет — данные не теряются, уедут потом.
//
// Требуется активная сессия пользователя (вход по email через Supabase Auth).

const Cloud = (() => {
  const LOCAL_DB = "uchet_vyhodov";       // те же хранилища, что у DB
  const LOCAL_VER = 2;                    // v2: добавлено хранилище очереди синхронизации
  const QUEUE_STORE = "sync_queue_c";     // отдельное хранилище под очередь

  let cfg = window.APP_CONFIG || {};
  let base = cfg.SUPABASE_URL || "";   // https://xxx.supabase.co
  let key = cfg.SUPABASE_ANON_KEY || ""; // anon key
  let accessToken = ""; // текущий JWT пользователя
  let userId = "";

  let _db = null;

  function isConfigured() {
    return !!(cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY);
  }

  // ---------- локальное хранилище ----------
  function openLocal() {
    return new Promise((resolve, reject) => {
      if (_db) return resolve(_db);
      const req = indexedDB.open(LOCAL_DB, LOCAL_VER);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains("workers")) db.createObjectStore("workers", { keyPath: "id" });
        if (!db.objectStoreNames.contains("objects")) db.createObjectStore("objects", { keyPath: "id" });
        if (!db.objectStoreNames.contains("days")) db.createObjectStore("days", { keyPath: "date" });
        if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
        if (!db.objectStoreNames.contains(QUEUE_STORE)) db.createObjectStore(QUEUE_STORE, { keyPath: "id", autoIncrement: true });
      };
      req.onsuccess = () => { _db = req.result; resolve(_db); };
      req.onerror = () => reject(req.error);
    });
  }

  const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

  async function localAll(store) {
    const db = await openLocal();
    return reqP(db.transaction(store, "readonly").objectStore(store).getAll());
  }
  async function localGet(store, key) {
    const db = await openLocal();
    return reqP(db.transaction(store, "readonly").objectStore(store).get(key));
  }
  async function localPut(store, value) {
    const db = await openLocal();
    return reqP(db.transaction(store, "readwrite").objectStore(store).put(value));
  }
  async function localDelete(store, key) {
    const db = await openLocal();
    return reqP(db.transaction(store, "readwrite").objectStore(store).delete(key));
  }
  async function localClear(store) {
    const db = await openLocal();
    return reqP(db.transaction(store, "readwrite").objectStore(store).clear());
  }

  async function queueOp(op) {
    const db = await openLocal();
    const store = db.transaction(QUEUE_STORE, "readwrite").objectStore(QUEUE_STORE);
    await reqP(store.add({ ...op, at: Date.now() }));
  }

  // ---------- REST к Supabase (PostgREST) ----------
  function api(path, opts = {}) {
    const url = `${base}/rest/v1/${path}`;
    const headers = {
      "apikey": key,
      "Authorization": `Bearer ${accessToken || key}`,
      "Content-Type": "application/json",
      ...(opts.headers || {}),
    };
    return fetch(url, { ...opts, headers });
  }

  async function flushQueue() {
    if (!navigator.onLine || !accessToken) return { sent: 0, left: -1 };
    const ops = await localAll(QUEUE_STORE);
    if (!ops.length) return { sent: 0, left: 0 };
    ops.sort((a, b) => a.id - b.id);
    let sent = 0;
    for (const op of ops) {
      try {
        const res = await api(op.path, op.init);
        // Успех или «уже существует» — операция обработана, убираем из очереди.
        if (res.ok || res.status === 409) {
          await localDelete(QUEUE_STORE, op.id);
          sent++;
        } else if (res.status === 401) {
          break; // сессия истекла — оставляем очередь, попробуем позже
        } else {
          // 4xx (кроме 401): саму операцию не повторяем (например, неверные данные),
          // но НЕ молчим — помечаем и оставляем, чтобы не потерять молча.
          const body = await res.text().catch(() => "");
          op.lastError = res.status + " " + body.slice(0, 120);
          await localPut(QUEUE_STORE, op);
          break;
        }
      } catch (e) {
        break; // нет сети — прекращаем, операция остаётся в очереди
      }
    }
    const left = (await localAll(QUEUE_STORE)).length;
    return { sent, left };
  }

  // ---------- синхронизация из облака в кэш ----------
  async function pullAll() {
    if (!navigator.onLine || !accessToken) return;
    try {
      await flushQueue();
      // Если остались несент операции — НЕ затираем локальные данные,
      // иначе неотправленные правки пропадут.
      const left = (await localAll(QUEUE_STORE)).length;
      if (left > 0) return;
      const [w, o, d] = await Promise.all([
        api("workers?select=*").then((r) => r.ok ? r.json() : null),
        api("objects?select=*&order=order.asc").then((r) => r.ok ? r.json() : null),
        api("days?select=*").then((r) => r.ok ? r.json() : null),
      ]);
      if (!w || !o || !d) return; // частичный сбой — не трогаем кэш
      await localClear("workers");
      await localClear("objects");
      await localClear("days");
      for (const x of w) await localPut("workers", x);
      for (const x of o) await localPut("objects", x);
      for (const x of d) await localPut("days", mapDayFromCloud(x));
    } catch (e) { /* тихо: остаёмся на кэше */ }
  }

  function mapDayFromCloud(x) {
    return {
      date: x.date,
      assignments: x.assignments || {},
      absent: x.absent || {},
      workerComments: x.worker_comments || {},
      comment: x.comment || "",
    };
  }
  function mapDayToCloud(day) {
    return {
      date: day.date,
      assignments: day.assignments || {},
      absent: day.absent || {},
      worker_comments: day.workerComments || {},
      comment: day.comment || "",
      updated_at: new Date().toISOString(),
    };
  }

  // ---------- публичный интерфейс (совместим с DB) ----------
  function uuid() {
    if (crypto && crypto.randomUUID) return crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
    });
  }

  async function listWorkers() {
    const all = await localAll("workers");
    return all.filter((x) => x.id != null)
      .sort((a, b) => (a.name || "").localeCompare(b.name || "", "ru"));
  }
  async function addWorker(name) {
    const id = uuid();
    await localPut("workers", { id, name: name.trim(), active: true });
    await queueOp({ path: "workers", init: { method: "POST", body: JSON.stringify({ id, name: name.trim(), active: true }) } });
    sync();
    return id;
  }
  async function updateWorker(id, patch) {
    const cur = await localGet("workers", id) || { id };
    const next = Object.assign({}, cur, patch);
    await localPut("workers", next);
    await queueOp({ path: `workers?id=eq.${id}`, init: { method: "PATCH", body: JSON.stringify(patch) } });
    sync();
    return next;
  }
  async function deleteWorker(id) {
    await localDelete("workers", id);
    await queueOp({ path: `workers?id=eq.${id}`, init: { method: "DELETE" } });
    sync();
  }

  async function listObjects() {
    const all = await localAll("objects");
    return all.filter((x) => x.id != null)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.name || "").localeCompare(b.name || "", "ru"));
  }
  async function addObject(name) {
    const all = await localAll("objects");
    const order = all.length;
    const id = uuid();
    await localPut("objects", { id, name: name.trim(), order, active: true });
    await queueOp({ path: "objects", init: { method: "POST", body: JSON.stringify({ id, name: name.trim(), order, active: true }) } });
    sync();
    return id;
  }
  async function updateObject(id, patch) {
    const cur = await localGet("objects", id) || { id };
    const next = Object.assign({}, cur, patch);
    await localPut("objects", next);
    await queueOp({ path: `objects?id=eq.${id}`, init: { method: "PATCH", body: JSON.stringify(patch) } });
    sync();
    return next;
  }
  async function deleteObject(id) {
    await localDelete("objects", id);
    await queueOp({ path: `objects?id=eq.${id}`, init: { method: "DELETE" } });
    sync();
  }

  async function getDay(date) {
    const d = await localGet("days", date);
    return d || { date, assignments: {}, absent: {}, workerComments: {}, comment: "" };
  }

  // Сохранить весь день (используется при импорте). Для обычных правок — applyMark.
  async function saveDay(day) {
    await localPut("days", day);
    await queueOp({
      path: "days",
      init: {
        method: "POST",
        headers: { "Prefer": "resolution=merge-duplicates" },
        body: JSON.stringify(mapDayToCloud(day)),
      },
    });
    sync();
    return day;
  }

  // Точечная правка одной отметки — не затирает правки других пользователей.
  // field: "a" = assignments, "b" = absent, "c" = workerComments.
  // value: строка/true; null — удалить отметку.
  async function applyMark(date, field, key, value) {
    const d = await getDay(date);
    const mapKey = field === "a" ? "assignments" : field === "b" ? "absent" : "workerComments";
    if (!d[mapKey]) d[mapKey] = {};
    if (value === null || value === undefined) delete d[mapKey][key];
    else d[mapKey][key] = value;
    await localPut("days", d);
    await queueOp({
      path: "rpc/apply_day_patch",
      init: {
        method: "POST",
        body: JSON.stringify({ a: date, f: field, k: String(key), v: value === undefined ? null : value }),
      },
    });
    sync();
    return d;
  }

  // Общий комментарий к дню — прямой точечный апдейт поля comment.
  async function saveComment(date, text) {
    const d = await getDay(date);
    d.comment = text || "";
    await localPut("days", d);
    await queueOp({
      path: "days",
      init: {
        method: "POST",
        headers: { "Prefer": "resolution=merge-duplicates" },
        body: JSON.stringify({ date, comment: text || "" }),
      },
    });
    sync();
    return d;
  }

  async function listDays() {
    const all = await localAll("days");
    return all.sort((a, b) => b.date.localeCompare(a.date));
  }

  async function clearAll() {
    await localClear("workers");
    await localClear("objects");
    await localClear("days");
  }

  let syncTimer = null;
  function sync() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(async () => {
      try { await flushQueue(); } catch (e) {}
    }, 400);
  }

  // ---------- авторизация ----------
  function setSession(session) {
    accessToken = session && session.access_token ? session.access_token : "";
    userId = session && session.user ? session.user.id : "";
  }
  function getUserId() { return userId; }

  async function logout() {
    try {
      await api("rpc/noop", {}).catch(() => {});
    } catch (e) {}
    accessToken = ""; userId = "";
    // чистим локальный кэш, чтобы данные не остались при смене пользователя
    await localClear("workers"); await localClear("objects");
    await localClear("days"); await localClear(QUEUE_STORE);
  }

  return {
    isConfigured, openLocal,
    listWorkers, addWorker, updateWorker, deleteWorker,
    listObjects, addObject, updateObject, deleteObject,
    getDay, saveDay, listDays, clearAll, applyMark, saveComment,
    pullAll, flushQueue, setSession, getUserId, logout,
    _localAll: localAll,
  };
})();

// Активный слой хранения: облако, если настроено, иначе — локальный DB.
const Store = (Cloud && Cloud.isConfigured && Cloud.isConfigured())
  ? Cloud
  : (typeof DB !== "undefined" ? DB : Cloud);
