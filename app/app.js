// app.js — интерфейс ежедневника учёта выходов.
const RESORT_ID = "resort"; // виртуальный объект "Отдых"
const RESORT_NAME = "Отдых";

const state = {
  view: "day",            // day | object | settings | history | workers | worker
  date: todayISO(),
  workers: [],
  objects: [],
  day: null,              // { date, assignments, comment }
  currentObjectId: null,
  historyCache: null,
  openCommentFor: null,   // id рабочего, у которого раскрыт комментарий
  returnTo: null,         // куда возвращаться с экрана дня: "day" | "history"
  calendar: null,         // { y, m } открытый месяц календаря
  currentWorkerId: null,  // открытая карточка рабочего
  editing: null,          // { kind: "worker"|"object", id } — редактируемое имя в настройках
};

const $app = document.getElementById("app");

function todayISO() {
  const d = new Date();
  const off = d.getTimezoneOffset();
  const local = new Date(d.getTime() - off * 60000);
  return local.toISOString().slice(0, 10);
}

function fmtDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  const wd = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"][dt.getDay()];
  return `${d}.${String(m).padStart(2, "0")}.${y} (${wd})`;
}

function shiftDate(iso, days) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d + days);
  const off = dt.getTimezoneOffset();
  const local = new Date(dt.getTime() - off * 60000);
  return local.toISOString().slice(0, 10);
}

function objById(id) {
  if (id === undefined || id === null) return null;
  if (id === RESORT_ID) return { id: RESORT_ID, name: RESORT_NAME };
  return state.objects.find((o) => String(o.id) === String(id)) || null;
}

// ---------- загрузка ----------
async function loadAll() {
  state.workers = await Store.listWorkers();
  state.objects = await Store.listObjects();
  state.day = ensureDayShape(await Store.getDay(state.date));
}

// ---------- нормализация дня (на случай старых записей) ----------
function ensureDayShape(day) {
  if (!day.assignments) day.assignments = {};
  if (!day.absent) day.absent = {};           // workerId -> true (красная отметка «не был»)
  if (!day.workerComments) day.workerComments = {}; // workerId -> текст
  if (day.comment === undefined) day.comment = "";
  return day;
}

// ---------- сохранение назначений ----------
// В облачном режиме сохраняем точечно (applyMark), чтобы два пользователя
// не затирали правки друг друга. В локальном — просто saveDay.
async function persistMark(field, workerId, value) {
  if (Store.applyMark) {
    await Store.applyMark(state.day.date, field, workerId, value === undefined ? null : value);
  } else {
    await Store.saveDay(state.day);
  }
}

async function setAssignment(workerId, objectId) {
  const a = state.day.assignments;
  if (objectId === null || a[workerId] === objectId) {
    delete a[workerId];               // повторный тап = снять отметку
  } else {
    a[workerId] = objectId;           // один рабочий = один объект в день
  }
  const removedAbsent = !!state.day.absent[workerId];
  if (a[workerId] !== undefined) delete state.day.absent[workerId];
  await persistMark("a", workerId, a[workerId]);
  if (removedAbsent) await persistMark("b", workerId, null);
}

// Красная отметка «не был». Взаимоисключающе с назначением на объект.
async function toggleAbsent(workerId) {
  const abs = state.day.absent;
  const removedAssign = state.day.assignments[workerId] !== undefined;
  if (abs[workerId]) {
    delete abs[workerId];
  } else {
    abs[workerId] = true;
    delete state.day.assignments[workerId]; // снять объект, если был
  }
  await persistMark("b", workerId, abs[workerId] ? true : null);
  if (removedAssign) await persistMark("a", workerId, null);
}

async function setWorkerComment(workerId, text) {
  const c = state.day.workerComments;
  const v = (text || "").trim();
  if (v) c[workerId] = v; else delete c[workerId];
  await persistMark("c", workerId, v || null);
}

async function setComment(text) {
  state.day.comment = text;
  if (Store.saveComment) await Store.saveComment(state.day.date, text);
  else await Store.saveDay(state.day);
}

// ---------- отрисовка ----------
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v !== null && v !== undefined) el.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}

function render() {
  $app.replaceChildren();
  if (state.view === "day") renderDay();
  else if (state.view === "object") renderObject();
  else if (state.view === "settings") renderSettings();
  else if (state.view === "history") renderHistory();
  else if (state.view === "workers") renderWorkers();
  else if (state.view === "worker") renderWorker();
}

// ---------- Главный экран дня ----------
function renderDay() {
  const day = state.day;
  const assignments = day.assignments;
  const fromHistory = state.returnTo === "history";

  // Шапка с датой
  const header = h("header", { class: "topbar" },
    h("button", {
      class: "icon-btn",
      "aria-label": fromHistory ? "Назад к истории" : "Предыдущий день",
      onclick: async () => {
        if (fromHistory) { state.returnTo = null; state.view = "history"; render(); }
        else { state.date = shiftDate(state.date, -1); await refreshDay(); }
      },
    }, "◀"),
    h("div", { class: "date-wrap", onclick: () => openCalendar(state.date) },
      h("div", { class: "date-main" }, fmtDate(state.date)),
      state.date === todayISO()
        ? h("div", { class: "date-badge" }, "сегодня")
        : (fromHistory ? h("div", { class: "date-badge back" }, "← из истории") : null)
    ),
    h("button", {
      class: "icon-btn",
      "aria-label": "Следующий день",
      onclick: async () => { state.returnTo = null; state.date = shiftDate(state.date, 1); await refreshDay(); },
    }, "▶"),
    h("button", {
      class: "icon-btn cal-btn",
      "aria-label": "Календарь",
      onclick: () => openCalendar(state.date),
    }, navIcon("calendar"))
  );

  // Сводка
  const assigned = Object.keys(assignments).length;
  const resting = state.workers.filter((w) => assignments[w.id] === RESORT_ID).length;
  const working = assigned - resting;
  const absentCount = Object.keys(day.absent).length;
  const unmarked = state.workers.filter((w) => w.active !== false).length - assigned - absentCount;

  const summary = h("div", { class: "summary" },
    chip("Работают", working, "work"),
    chip("Отдыхают", resting, "rest"),
    chip("Не были", absentCount, "absent"),
    chip("Не отмечены", unmarked, "none")
  );

  const list = h("div", { class: "cards" });

  // Блок объектов
  const sectionObj = h("div", { class: "section-title" }, "Объекты");
  for (const o of state.objects) {
    if (o.active === false) continue;
    const cnt = state.workers.filter((w) => assignments[w.id] === o.id).length;
    list.append(objectCard(o.name, cnt, () => openObject(o.id)));
  }
  if (state.objects.length === 0) {
    list.append(h("div", { class: "empty" }, "Объектов пока нет. Добавьте в настройках."));
  }

  // Блок "Отдых" — отдельно
  const sectionRest = h("div", { class: "section-title" }, "Отдых");
  const restCard = objectCard(RESORT_NAME, resting, () => openObject(RESORT_ID));
  restCard.classList.add("card-rest");
  const restWrap = h("div", { class: "cards" }, restCard);

  // Блок "Не были" — красным
  const absentWorkers = state.workers.filter((w) => day.absent[w.id]);
  const sectionAbsent = h("div", { class: "section-title" }, "Не были");
  const absentBox = h("div", { class: "absent-box" });
  if (absentWorkers.length === 0) {
    absentBox.append(h("div", { class: "absent-empty" }, "Отметок «не был» нет"));
  } else {
    for (const w of absentWorkers) {
      absentBox.append(h("span", { class: "absent-tag" }, w.name));
    }
  }

  // Блок "Комментарии по рабочим"
  const workerComments = Object.entries(day.workerComments || {});
  const sectionWC = h("div", { class: "section-title" }, "Комментарии по рабочим");
  const wcBox = h("div", { class: "wc-box" });
  if (workerComments.length === 0) {
    wcBox.append(h("div", { class: "absent-empty" }, "Комментариев к рабочим нет"));
  } else {
    for (const [wid, text] of workerComments) {
      const w = state.workers.find((x) => String(x.id) === String(wid));
      wcBox.append(h("div", { class: "wc-row" },
        h("span", { class: "wc-name" }, w ? w.name : "—"),
        h("span", { class: "wc-text" }, text)
      ));
    }
  }

  // Комментарий к дню
  const commentLabel = h("div", { class: "section-title" }, "Комментарий к дню");
  const ta = h("textarea", {
    class: "comment",
    placeholder: "",
    rows: "4",
  });
  ta.value = day.comment || "";
  ta.addEventListener("change", () => setComment(ta.value));
  ta.addEventListener("blur", () => setComment(ta.value));

  $app.append(
    header, summary, sectionObj, list, sectionRest, restWrap,
    sectionAbsent, absentBox, sectionWC, wcBox, commentLabel, ta, bottomNav("day")
  );
}

// ---------- Нижняя навигация ----------
function bottomNav(active) {
  const items = [
    { key: "day", label: "День", icon: "calendar", on: () => { state.returnTo = null; state.date = todayISO(); state.view = "day"; refreshDay(); } },
    { key: "history", label: "История", icon: "clock", on: () => { state.returnTo = null; state.view = "history"; render(); } },
    { key: "workers", label: "Рабочие", icon: "users", on: () => { state.view = "workers"; render(); } },
    { key: "settings", label: "Настройки", icon: "gear", on: () => { state.view = "settings"; render(); } },
  ];
  return h("nav", { class: "bottomnav" },
    ...items.map((it) => h("button", {
      class: `nav-btn ${active === it.key ? "active" : ""}`,
      onclick: it.on,
    }, navIcon(it.icon), it.label))
  );
}

function chip(label, value, kind) {
  return h("div", { class: `chip chip-${kind}` },
    h("span", { class: "chip-val" }, value),
    h("span", { class: "chip-label" }, label)
  );
}

function objectCard(name, count, onclick) {
  return h("button", { class: "card", onclick },
    h("span", { class: "card-name" }, name),
    h("span", { class: "card-count" }, count)
  );
}

function openObject(id) {
  state.currentObjectId = id;
  state.view = "object";
  render();
}

async function refreshDay() {
  state.day = ensureDayShape(await Store.getDay(state.date));
  state.openCommentFor = null;
  render();
}

// ---------- Календарь ----------
function parseISO(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return { y, m: m - 1, d };
}

function openCalendar(iso) {
  const { y, m } = parseISO(iso || state.date);
  state.calendar = { y, m };
  renderCalendar();
}

function closeCalendar() {
  const modal = document.querySelector(".cal-overlay");
  if (modal) modal.remove();
}

async function renderCalendar() {
  closeCalendar();
  const { y, m } = state.calendar;
  const monthNames = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
    "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
  const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

  const first = new Date(y, m, 1);
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  // день недели первого числа (0=вс → сделаем 0=пн)
  let startWd = first.getDay() - 1;
  if (startWd < 0) startWd = 6;

  // дни, где есть записи (для подсветки) — из истории
  let daysWithData = new Set();
  try {
    const all = await Store.listDays();
    daysWithData = new Set(all.filter((d) => {
      const a = Object.keys(d.assignments || {}).length;
      const ab = Object.keys(d.absent || {}).length;
      const c = (d.comment || "").trim().length;
      const wc = Object.keys(d.workerComments || {}).length;
      return a > 0 || ab > 0 || c > 0 || wc > 0;
    }).map((d) => d.date));
  } catch {}

  const grid = h("div", { class: "cal-grid" });
  for (const wd of weekdays) grid.append(h("div", { class: "cal-wd" }, wd));
  for (let i = 0; i < startWd; i++) grid.append(h("div", { class: "cal-empty" }));

  const todayStr = todayISO();
  for (let day = 1; day <= daysInMonth; day++) {
    const iso = `${y}-${String(m + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const cls = ["cal-day"];
    if (iso === todayStr) cls.push("today");
    if (iso === state.date) cls.push("selected");
    if (daysWithData.has(iso)) cls.push("has-data");
    const cell = h("button", { class: cls.join(" "), onclick: async () => {
      closeCalendar();
      if (state.view === "history") { state.returnTo = "history"; }
      state.date = iso;
      state.view = "day";
      await refreshDay();
    } }, String(day));
    grid.append(cell);
  }

  const overlay = h("div", { class: "cal-overlay", onclick: (e) => { if (e.target.classList.contains("cal-overlay")) closeCalendar(); } });
  const sheet = h("div", { class: "cal-sheet" },
    h("div", { class: "cal-head" },
      h("button", { class: "cal-nav", onclick: () => { state.calendar = shiftMonth(state.calendar, -1); renderCalendar(); } }, "◀"),
      h("div", { class: "cal-title" }, `${monthNames[m]} ${y}`),
      h("button", { class: "cal-nav", onclick: () => { state.calendar = shiftMonth(state.calendar, 1); renderCalendar(); } }, "▶")
    ),
    grid,
    h("div", { class: "cal-actions" },
      h("button", { class: "cal-today", onclick: async () => {
        closeCalendar();
        state.returnTo = null;
        state.date = todayISO();
        state.view = "day";
        await refreshDay();
      } }, "Сегодня"),
      h("button", { class: "cal-close", onclick: closeCalendar }, "Закрыть")
    )
  );
  overlay.append(sheet);
  document.body.append(overlay);
}

function shiftMonth(cal, delta) {
  let { y, m } = cal;
  m += delta;
  if (m < 0) { m = 11; y -= 1; }
  if (m > 11) { m = 0; y += 1; }
  return { y, m };
}

// ---------- Экран объекта ----------
function renderObject() {
  const id = state.currentObjectId;
  const obj = objById(id);
  const assignments = state.day.assignments;
  const onThis = state.workers.filter((w) => assignments[w.id] === id);
  const elsewhere = state.workers.filter((w) => assignments[w.id] && assignments[w.id] !== id);

  const header = h("header", { class: "topbar" },
    h("button", { class: "icon-btn", onclick: () => { state.view = "day"; render(); } }, "◀"),
    h("div", { class: "date-wrap" },
      h("div", { class: "date-main" }, obj.name),
      h("div", { class: "sub" }, `${fmtDate(state.date)} · отмечено ${onThis.length}`)
    ),
    h("span", { class: "spacer" })
  );

  const list = h("div", { class: "workers-list" });
  const active = state.workers.filter((w) => w.active !== false);
  if (active.length === 0) {
    list.append(h("div", { class: "empty" }, "Рабочих нет. Добавьте в настройках."));
  }
  for (const w of active) {
    const cur = assignments[w.id];
    const here = cur === id;
    const other = cur && cur !== id ? objById(cur) : null;
    const absent = !!state.day.absent[w.id];
    const hasComment = !!state.day.workerComments[w.id];

    // строка "имя + статус + кнопка не был + комментарий"
    const row = h("div", { class: `worker-row ${here ? "on" : ""} ${absent ? "absent" : ""}` });

    const main = h("button", { class: "worker-main", onclick: async () => { await setAssignment(w.id, id); render(); } },
      h("span", { class: "worker-name" }, w.name),
      h("span", { class: "worker-state" },
        here ? "✓ здесь" : (other ? `на «${other.name}»` : "")
      )
    );

    const absentBtn = h("button", {
      class: `absent-btn ${absent ? "active" : ""}`,
      title: "Не был",
      onclick: async (e) => { e.stopPropagation(); await toggleAbsent(w.id); render(); },
    }, "✕");

    const commentBtn = h("button", {
      class: `comment-btn ${hasComment ? "active" : ""}`,
      title: "Комментарий к рабочему",
      onclick: (e) => { e.stopPropagation(); toggleWorkerComment(w.id, hasComment ? state.day.workerComments[w.id] : ""); },
    }, "💬");

    row.append(main, absentBtn, commentBtn);
    list.append(row);

    // раскрытое поле комментария
    if (state.openCommentFor === w.id) {
      const ta = h("textarea", {
        class: "worker-comment",
        placeholder: "",
        rows: "2",
      });
      ta.value = state.day.workerComments[w.id] || "";
      const save = () => setWorkerComment(w.id, ta.value);
      ta.addEventListener("blur", save);
      ta.addEventListener("change", save);
      const wrap = h("div", { class: "worker-comment-wrap" }, ta);
      list.append(wrap);
      setTimeout(() => ta.focus(), 0);
    }
  }

  const hint = h("div", { class: "hint" }, "Тап по имени — отметить «здесь». ✕ — не был (красным). 💬 — комментарий к рабочему.");

  $app.append(header, list, hint);
}

function toggleWorkerComment(workerId, initial) {
  state.openCommentFor = state.openCommentFor === workerId ? null : workerId;
  state.openCommentInitial = initial;
  render();
}

// ---------- Настройки ----------
// Строка управления: имя (тап — редактировать), вкл/выкл, удалить.
function manageRow({ kind, id, name, active, onToggle, onRename, onDelete }) {
  const isEditing = state.editing && state.editing.kind === kind && String(state.editing.id) === String(id);

  if (isEditing) {
    const input = h("input", { class: "add-input edit-input", type: "text", value: name });
    const save = async () => {
      const v = input.value.trim();
      state.editing = null;
      if (v && v !== name) await onRename(v);
      else render();
    };
    const cancel = () => { state.editing = null; render(); };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") save();
      if (e.key === "Escape") cancel();
    });
    setTimeout(() => { input.focus(); input.select(); }, 0);
    return h("div", { class: "manage-row editing" },
      input,
      h("button", { class: "mini ok", onclick: save }, "ок"),
      h("button", { class: "mini", onclick: cancel }, "отмена")
    );
  }

  return h("div", { class: "manage-row" },
    h("button", {
      class: `manage-name ${active === false ? "muted" : ""}`,
      title: "Переименовать",
      onclick: () => { state.editing = { kind, id }; render(); },
    }, name, h("span", { class: "edit-pencil" }, "✎")),
    h("button", { class: "mini", onclick: onToggle }, active === false ? "вкл" : "выкл"),
    h("button", { class: "mini danger", onclick: onDelete }, "удал")
  );
}

function renderSettings() {
  state.view = "settings";
  const header = h("header", { class: "topbar" },
    h("button", { class: "icon-btn", onclick: () => { state.view = "day"; render(); } }, "◀"),
    h("div", { class: "date-wrap" }, h("div", { class: "date-main" }, "Настройки")),
    h("span", { class: "spacer" })
  );

  const body = h("div", { class: "settings" });

  // Рабочие
  body.append(h("div", { class: "section-title" }, "Рабочие"));
  const wInput = h("input", { class: "add-input", placeholder: "Имя рабочего", type: "text" });
  const addWorkerBtn = h("button", { class: "add-btn", onclick: async () => {
    const v = wInput.value.trim(); if (!v) return;
    await Store.addWorker(v); wInput.value = ""; state.workers = await Store.listWorkers(); render();
  } }, "+");
  body.append(h("div", { class: "add-row" }, wInput, addWorkerBtn));

  for (const w of state.workers) {
    body.append(manageRow({
      kind: "worker", id: w.id, name: w.name, active: w.active,
      onToggle: async () => { await Store.updateWorker(w.id, { active: w.active === false }); state.workers = await Store.listWorkers(); render(); },
      onRename: async (newName) => { await Store.updateWorker(w.id, { name: newName }); state.workers = await Store.listWorkers(); render(); },
      onDelete: async () => { if (!confirm(`Удалить рабочего «${w.name}»?`)) return; await Store.deleteWorker(w.id); state.workers = await Store.listWorkers(); render(); },
    }));
  }

  // Объекты
  body.append(h("div", { class: "section-title" }, "Объекты"));
  const oInput = h("input", { class: "add-input", placeholder: "Название объекта", type: "text" });
  const addObjBtn = h("button", { class: "add-btn", onclick: async () => {
    const v = oInput.value.trim(); if (!v) return;
    await Store.addObject(v); oInput.value = ""; state.objects = await Store.listObjects(); render();
  } }, "+");
  body.append(h("div", { class: "add-row" }, oInput, addObjBtn));

  for (const o of state.objects) {
    body.append(manageRow({
      kind: "object", id: o.id, name: o.name, active: o.active,
      onToggle: async () => { await Store.updateObject(o.id, { active: o.active === false }); state.objects = await Store.listObjects(); render(); },
      onRename: async (newName) => { await Store.updateObject(o.id, { name: newName }); state.objects = await Store.listObjects(); render(); },
      onDelete: async () => { if (!confirm(`Удалить объект «${o.name}»?`)) return; await Store.deleteObject(o.id); state.objects = await Store.listObjects(); render(); },
    }));
  }
  body.append(h("div", { class: "section-title" }, "Отдых"));
  body.append(h("div", { class: "hint" }, "«Отдых» — встроенный объект, он всегда есть на главном экране."));

  // Данные
  body.append(h("div", { class: "section-title" }, "Данные"));
  body.append(h("div", { class: "add-row" },
    h("button", { class: "wide-btn", onclick: exportData }, "Экспорт (бэкап)"),
  ));
  const fileInput = h("input", { type: "file", accept: ".json", style: "display:none" });
  fileInput.addEventListener("change", () => importData(fileInput.files[0]));
  body.append(h("div", { class: "add-row" },
    h("button", { class: "wide-btn", onclick: () => fileInput.click() }, "Импорт из файла"),
    fileInput
  ));

  // Облако: статус и выход
  if (AUTH.enabled()) {
    body.append(h("div", { class: "section-title" }, "Облако"));
    body.append(h("div", { class: "hint" }, "Данные хранятся в облаке и доступны с любого устройства."));
    body.append(h("div", { class: "add-row" },
      h("button", { class: "wide-btn", onclick: async () => {
        await Store.flushQueue();
        alert("Синхронизация выполнена.");
      } }, "Синхронизировать"),
    ));
    body.append(h("div", { class: "add-row" },
      h("button", { class: "wide-btn danger", onclick: async () => {
        if (!confirm("Выйти из аккаунта? Данные останутся в облаке.")) return;
        AUTH.clearSession();
        await Cloud.logout();
        location.reload();
      } }, "Выйти из аккаунта"),
    ));
  }

  $app.append(header, body, bottomNav("settings"));
}

async function exportData() {
  const data = {
    workers: await Store.listWorkers(),
    objects: await Store.listObjects(),
    days: await Store.listDays(),
    exportedAt: new Date().toISOString(),
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `uchet-backup-${todayISO()}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

async function importData(file) {
  if (!file) return;
  const text = await file.text();
  let data;
  try { data = JSON.parse(text); } catch { alert("Не удалось прочитать файл."); return; }
  if (!confirm("Импорт заменит текущие данные. Продолжить?")) return;
  await Store.clearAll();
  for (const w of (data.workers || [])) await Store.addWorker(w.name);
  for (const o of (data.objects || [])) await Store.addObject(o.name);
  for (const d of (data.days || [])) await Store.saveDay(d);
  state.workers = await Store.listWorkers();
  state.objects = await Store.listObjects();
  alert("Импорт выполнен.");
  render();
}

// ---------- История ----------
async function renderHistory() {
  state.view = "history";
  const days = await Store.listDays();
  state.historyCache = days;

  const header = h("header", { class: "topbar" },
    h("button", { class: "icon-btn", onclick: () => { state.view = "day"; render(); } }, "◀"),
    h("div", { class: "date-wrap" }, h("div", { class: "date-main" }, "История")),
    h("button", {
      class: "icon-btn cal-btn",
      "aria-label": "Календарь",
      onclick: () => openCalendar(state.date),
    }, navIcon("calendar"))
  );

  const body = h("div", { class: "history" });
  if (days.length === 0) {
    body.append(h("div", { class: "empty" }, "Записей пока нет."));
  }
  for (const d of days) {
    ensureDayShape(d);
    const assigned = Object.keys(d.assignments || {}).length;
    const rest = Object.values(d.assignments || {}).filter((v) => v === RESORT_ID).length;
    const absent = Object.keys(d.absent || {}).length;
    const wcCount = Object.keys(d.workerComments || {}).length;
    const row = h("button", { class: "history-row", onclick: async () => {
      state.returnTo = "history";
      state.date = d.date;
      state.view = "day";
      await refreshDay();
    } },
      h("div", { class: "history-date" }, fmtDate(d.date)),
      h("div", { class: "history-sum" },
        `${assigned} отмечено · ${rest} отдых`,
        absent ? h("span", { class: "history-absent" }, ` · ${absent} не был`) : null,
        wcCount ? h("span", { class: "history-comment" }, ` · 💬 ${wcCount}`) : null,
        d.comment ? h("span", { class: "history-comment" }, ` · ${d.comment.slice(0, 40)}`) : null
      )
    );
    body.append(row);
  }

  $app.append(header, body, bottomNav("history"));
}

// ---------- Экран «Рабочие» ----------
function renderWorkers() {
  state.view = "workers";
  const header = h("header", { class: "topbar" },
    h("div", { class: "date-wrap" }, h("div", { class: "date-main" }, "Рабочие")),
    h("span", { class: "spacer" })
  );

  const body = h("div", { class: "workers-tab" });
  const active = state.workers.filter((w) => w.active !== false);
  if (active.length === 0) {
    body.append(h("div", { class: "empty" }, "Рабочих нет. Добавьте в настройках."));
  }
  for (const w of active) {
    body.append(h("button", {
      class: "worker-tab-row",
      onclick: () => { state.currentWorkerId = w.id; state.view = "worker"; render(); },
    },
      h("span", { class: "wt-avatar" }, initials(w.name)),
      h("span", { class: "wt-name" }, w.name),
      h("span", { class: "wt-arrow" }, "›")
    ));
  }

  $app.append(header, body, bottomNav("workers"));
}

function initials(name) {
  const parts = (name || "").trim().split(/\s+/);
  return parts.slice(0, 2).map((p) => p[0] ? p[0].toUpperCase() : "").join("") || "?";
}

// ---------- Карточка рабочего ----------
async function renderWorker() {
  state.view = "worker";
  const id = state.currentWorkerId;
  const worker = state.workers.find((w) => w.id === id);
  if (!worker) { state.view = "workers"; render(); return; }

  // собираем все дни, где рабочий упомянут
  const days = await Store.listDays();
  const entries = [];
  let statWork = 0, statRest = 0, statAbsent = 0;
  for (const d of days) {
    ensureDayShape(d);
    const wid = String(id);
    const assignedTo = d.assignments[wid];
    const isAbsent = !!d.absent[wid];
    const comment = d.workerComments[wid];
    if (assignedTo === undefined && !isAbsent && !comment) continue;
    const obj = assignedTo === undefined ? null : objById(assignedTo);
    if (isAbsent) statAbsent++;
    else if (assignedTo === RESORT_ID) statRest++;
    else if (assignedTo !== undefined) statWork++;
    entries.push({ date: d.date, obj, isAbsent, comment: comment || "" });
  }

  const header = h("header", { class: "topbar" },
    h("button", { class: "icon-btn", onclick: () => { state.view = "workers"; render(); } }, "◀"),
    h("div", { class: "date-wrap" },
      h("div", { class: "date-main" }, worker.name),
      h("div", { class: "sub" }, `Записей: ${entries.length}`)
    ),
    h("span", { class: "spacer" })
  );

  const summary = h("div", { class: "summary" },
    chip("Работал", statWork, "work"),
    chip("Отдыхал", statRest, "rest"),
    chip("Не был", statAbsent, "absent")
  );

  const timeline = h("div", { class: "timeline" });
  if (entries.length === 0) {
    timeline.append(h("div", { class: "empty" }, "Пока нет записей по этому рабочему."));
  }
  for (const e of entries) {
    let statusText, statusClass;
    if (e.isAbsent) { statusText = "Не был"; statusClass = "absent"; }
    else if (e.obj && e.obj.id === RESORT_ID) { statusText = "Отдых"; statusClass = "rest"; }
    else if (e.obj) { statusText = e.obj.name; statusClass = "work"; }
    else { statusText = "—"; statusClass = "none"; }

    timeline.append(h("button", {
      class: "tl-row",
      onclick: async () => { state.returnTo = null; state.date = e.date; state.view = "day"; await refreshDay(); },
    },
      h("div", { class: "tl-dot " + statusClass }),
      h("div", { class: "tl-body" },
        h("div", { class: "tl-top" },
          h("span", { class: "tl-date" }, fmtDate(e.date)),
          h("span", { class: "tl-status " + statusClass }, statusText)
        ),
        e.comment ? h("div", { class: "tl-comment" }, "💬 " + e.comment) : null
      )
    ));
  }

  $app.append(header, summary, timeline, bottomNav("workers"));
}

// ---------- иконки ----------
function navIcon(kind) {
  const span = h("span", { class: "nav-icon" });
  const paths = {
    calendar: "M7 2v2M17 2v2M3 7h18M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z",
    clock: "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z",
    users: "M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
    gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-2.82 1.17V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 6.8 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 2.6 15a1.65 1.65 0 0 0-1.51-1H1a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 2.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 2.6 1.65 1.65 0 0 0 10 1.09V1a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 21.4 9c.14.36.4.68.72.91H23a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
  };
  span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[kind]}"/></svg>`;
  return span;
}

// ---------- Авторизация (облако Supabase) ----------
const AUTH = (() => {
  const cfg = window.APP_CONFIG || {};
  const url = cfg.SUPABASE_URL;
  const key = cfg.SUPABASE_ANON_KEY;
  const SESSION_KEY = "uchet_session";

  const enabled = () => !!(url && key);

  function saveSession(s) { try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch {} }
  function loadSession() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); } catch { return null; }
  }
  function clearSession() { try { localStorage.removeItem(SESSION_KEY); } catch {} }

  async function signIn(email, password) {
    const res = await fetch(`${url}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { "apikey": key, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error_description || data.msg || "Не удалось войти");
    saveSession(data);
    return data;
  }

  async function refresh(refreshToken) {
    const res = await fetch(`${url}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { "apikey": key, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    saveSession(data);
    return data;
  }

  function isValid(s) { return s && s.access_token && (!s.expires_at || s.expires_at * 1000 > Date.now() + 30000); }

  return { enabled, signIn, refresh, loadSession, saveSession, clearSession, isValid };
})();

function renderLogin(message) {
  const logo = h("div", { class: "login-logo" },
    h("div", { class: "login-icon" }, navIcon("calendar"))
  );
  const emailInput = h("input", { class: "add-input", type: "text", placeholder: "Логин", autocomplete: "username", autocapitalize: "none" });
  const passInput = h("input", { class: "add-input", type: "password", placeholder: "Пароль", autocomplete: "current-password" });
  const errBox = h("div", { class: "login-error" }, message || "");
  const btn = h("button", { class: "login-btn", onclick: async () => {
    errBox.textContent = "";
    btn.disabled = true; btn.textContent = "Вход…";
    try {
      let login = emailInput.value.trim();
      // Если ввели без "@" — дописываем служебный домен (вход логином, без почты)
      if (login && !login.includes("@")) login += (window.APP_CONFIG.EMAIL_DOMAIN || "@uchet.local");
      const session = await AUTH.signIn(login, passInput.value);
      await startWithSession(session);
    } catch (e) {
      errBox.textContent = e.message || "Ошибка входа";
      btn.disabled = false; btn.textContent = "Войти";
    }
  } }, "Войти");
  passInput.addEventListener("keydown", (e) => { if (e.key === "Enter") btn.click(); });

  const form = h("div", { class: "login-box" },
    logo,
    h("div", { class: "login-title" }, "Учёт выходов"),
    h("div", { class: "login-sub" }, "Войдите, чтобы данные сохранялись в облаке и были доступны с любого устройства"),
    emailInput, passInput, errBox, btn
  );
  $app.replaceChildren(h("div", { class: "login-screen" }, form));
}

async function startWithSession(session) {
  Cloud.setSession(session);
  await Cloud.openLocal();
  await Cloud.pullAll();          // подтянуть данные из облака
  await afterLoad();
}

let _syncInterval = null;
function startAutoSync() {
  if (_syncInterval) return;
  _syncInterval = setInterval(() => Cloud.flushQueue().catch(() => {}), 15000);
  window.addEventListener("online", () => Cloud.flushQueue().catch(() => {}));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") Cloud.pullAll().then(render).catch(() => {});
  });
}

async function afterLoad() {
  await loadAll();
  render();
  startAutoSync();
}

// ---------- старт ----------
(async function start() {
  const cloudOn = AUTH.enabled();

  if (cloudOn) {
    Cloud.setSession(null);
    // пробуем восстановить сессию
    let session = AUTH.loadSession();
    if (session && !AUTH.isValid(session) && session.refresh_token) {
      session = await AUTH.refresh(session.refresh_token);
    }
    if (session && AUTH.isValid(session)) {
      await startWithSession(session);
    } else {
      renderLogin();
      return;
    }
  } else {
    await Store.open();
    // Демо-данные при первом запуске (только в локальном режиме)
    const seeded = localStorage.getItem("uchet_seeded");
    const workers = await Store.listWorkers();
    const objects = await Store.listObjects();
    if (!seeded && workers.length === 0 && objects.length === 0) {
      await Store.addWorker("Иван Петров");
      await Store.addWorker("Сергей Смирнов");
      await Store.addWorker("Алексей Кузнецов");
      await Store.addObject("Объект №1");
      await Store.addObject("Объект №2");
      localStorage.setItem("uchet_seeded", "1");
    }
    await afterLoad();
  }

  // Service worker для офлайн-работы
  if ("serviceWorker" in navigator) {
    const swUrl = new URL("sw.js", document.baseURI).href;
    navigator.serviceWorker.register(swUrl).then((reg) => {
      if (reg.waiting) reg.waiting.postMessage("SKIP_WAITING");
      reg.addEventListener("updatefound", () => {
        const nw = reg.installing;
        if (!nw) return;
        nw.addEventListener("statechange", () => {
          if (nw.state === "installed" && navigator.serviceWorker.controller) window.location.reload();
        });
      });
      reg.update().catch(() => {});
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") reg.update().catch(() => {});
      });
    }).catch(() => {});

    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloading) return;
      reloading = true;
      window.location.reload();
    });
  }
})();
