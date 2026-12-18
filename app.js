/* ==========================================================================
   DESIGNTIME APP LOGIC
   --------------------------------------------------------------------------
   Plain JavaScript, no frameworks, no build step. Open index.html and it runs.

   Sections:
     1. Data: what we store and how we save it (in the browser's localStorage)
     2. Small helpers: formatting money and time, reading "1h30m" etc.
     3. Tasks & timer: task tabs, arrows, start, pause, stop, switch
     4. Finished tasks list (with billed toggles)
     5. Projects & services
     6. Invoice (generated from time, then fully editable)
     7. Settings & backups
     8. Install as app + floating mini timer
     9. Start-up
   ========================================================================== */

/* ---------- 1. DATA ---------- */

const STORAGE_KEY = 'designtime-v1';
const MAX_TASKS = 4;          // tasks in a session / the mini window
const LONG_SESSION_HOURS = 3; // ask "is this right?" when a single timer runs longer than this

/*
  What's stored:
  projects: { id, name, client, color, billing: 'hourly'|'retainer'|'flat',
              retainerFee, retainerHours, flatFee, archived,
              services: [{ id, name, type: 'hourly'|'flat', amount }] }
  tasks:    the tabs at the top of the timer { id, name, projectId, serviceId, archived }
  entries:  finished time { id, taskId, task, projectId, serviceId, start, durationMs, notes, billed }
  current:  the running/paused timer { taskId, startedAt, accumulatedMs, firstStart }
  invoice:  the invoice you're editing (see section 6)
*/

function defaultData() {
  const services = [{ id: uid(), name: 'Design', type: 'hourly', amount: 75 }];
  const p = { id: uid(), name: 'Example project', client: 'Example client', color: '#7c3aed', billing: 'hourly',
    retainerFee: 0, retainerHours: 0, flatFee: 0, archived: false, services };
  return {
    version: 2,
    projects: [p],
    tasks: [], // your to-do list starts empty
    entries: [],
    current: { taskId: null, startedAt: null, accumulatedMs: 0, firstStart: null },
    invoice: null,
    settings: { bizName: '', bizEmail: '', bizContact: '', currency: 'CAD', defaultRate: 75, taxLabel: 'Tax',
      taxPct: 0, dueDays: 14, invoiceNotes: '', invoiceCounter: 1, autoStart: false, invoiceDetail: 'summary' },
    clients: [{ id: uid(), name: 'Example client', contactName: '', email: '', brief: '', links: [], notes: '', archived: false, createdAt: Date.now() }],
    session: { active: false, name: '', taskIds: [], startedAt: Date.now() },
  };
}

let data = load();

function load() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY)); } catch (e) { console.warn('Could not read saved data', e); }
  if (!saved || !saved.projects) return defaultData();
  return migrate(saved);
}

/** Brings data saved by older versions of the app up to date. */
function migrate(d) {
  const base = defaultData();
  d.settings = { ...base.settings, ...d.settings };
  for (const p of d.projects) {
    if (!p.services) {
      // version 1 had one rate per project
      p.services = [{ id: uid(), name: 'Design', type: 'hourly', amount: +p.rate || d.settings.defaultRate || 0 }];
      p.billing = p.type === 'retainer' ? 'retainer' : 'hourly';
      p.flatFee = 0;
    }
  }
  if (!d.tasks) {
    d.tasks = [];
    const seen = new Set();
    for (const e of d.entries) {
      const key = e.task + '|' + e.projectId;
      if (!seen.has(key) && d.tasks.length < 8) {
        seen.add(key);
        d.tasks.push({ id: uid(), name: e.task, projectId: e.projectId, serviceId: null, archived: false });
      }
    }
    if (d.current && d.current.task) {
      const t = { id: uid(), name: d.current.task, projectId: d.current.projectId, serviceId: null, archived: false };
      d.tasks.unshift(t); d.current.taskId = t.id;
    }
  }
  for (const e of d.entries) {
    if (!e.serviceId) { const p = d.projects.find((x) => x.id === e.projectId); e.serviceId = p ? p.services[0].id : null; }
    if (!e.taskId) { const t = d.tasks.find((x) => x.name === e.task && x.projectId === e.projectId); e.taskId = t ? t.id : null; }
  }
  for (const t of d.tasks) {
    if (!t.serviceId) { const p = d.projects.find((x) => x.id === t.projectId); t.serviceId = p ? p.services[0].id : null; }
  }
  d.current = { taskId: null, startedAt: null, accumulatedMs: 0, firstStart: null, ...d.current };
  if (!d.session || !Array.isArray(d.session.taskIds)) {
    // earlier versions: every visible tab was part of the session; now they're just your to-do list
    d.session = { active: false, name: '', taskIds: [], startedAt: Date.now() };
  }
  for (const t of d.tasks) { if (t.done === undefined) t.done = false; }
  if (!d.clients) {
    // older versions only had client names on projects: turn each into a client
    d.clients = [...new Set(d.projects.map((p) => p.client).filter(Boolean))].map((name) => ({
      id: uid(), name, contactName: '', email: '', brief: '', links: [], notes: '', archived: false, createdAt: Date.now() }));
  }
  // Tidy the time log: rows for the same task on the same day (unbilled) become one row.
  const keep = new Map();
  d.entries = d.entries.filter((e) => {
    if (e.billed || !e.taskId) return true;
    const day = new Date(e.start); day.setHours(0, 0, 0, 0);
    const key = [e.taskId, day.getTime(), e.projectId, e.serviceId, e.rate ?? null].join('|');
    const first = keep.get(key);
    if (!first) { keep.set(key, e); return true; }
    first.durationMs += e.durationMs; first.start = Math.min(first.start, e.start);
    if (e.notes) first.notes = [first.notes, e.notes].filter(Boolean).join(' / ');
    return false;
  });
  d.version = 2;
  return d;
}

function save() { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); }

// If the app is open in two windows, keep them in sync.
window.addEventListener('storage', (e) => { if (e.key === STORAGE_KEY) { data = load(); renderAll(); } });

/* ---------- 2. HELPERS ---------- */

function uid() { return Math.random().toString(36).slice(2, 10) + Date.now().toString(36); }
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const pad = (n) => String(n).padStart(2, '0');

/** 5025000 ms -> "01:23:45" */
function clock(ms) {
  const s = Math.floor(ms / 1000);
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}
/** 5400000 ms -> "1h 30m" */
function short(ms) {
  if (ms < 60000) return ms < 1000 ? '0m' : `${Math.floor(ms / 1000)}s`;
  const m = Math.round(ms / 60000);
  const h = Math.floor(m / 60);
  if (h === 0) return `${m}m`;
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}
const hours = (ms) => ms / 3600000;
const round2 = (n) => Math.round(n * 100) / 100;

/** Understands "1:30", "90m", "1.5", "1.5h", "1h 30m", "45 min". Returns ms or null. */
function parseDuration(text) {
  const t = String(text).trim().toLowerCase();
  if (!t) return null;
  let m;
  if ((m = t.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?$/))) return ((+m[1] * 60 + +m[2]) * 60 + (+m[3] || 0)) * 1000;
  if ((m = t.match(/^(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?\s*(?:(\d+)\s*m(?:in(?:utes?)?)?)?$/))) return (parseFloat(m[1]) * 60 + (+m[2] || 0)) * 60000;
  if ((m = t.match(/^(\d+(?:\.\d+)?)\s*m(?:in(?:utes?)?)?$/))) return parseFloat(m[1]) * 60000;
  if ((m = t.match(/^(\d+)\s*s(?:ec(?:onds?)?)?$/))) return +m[1] * 1000;
  if ((m = t.match(/^(\d+(?:\.\d+)?)$/))) return parseFloat(m[1]) * 3600000; // plain number = hours
  return null;
}

function money(n) {
  const cur = (data.settings.currency || 'CAD').toUpperCase();
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur }).format(n || 0); }
  catch { return `${cur} ${(n || 0).toFixed(2)}`; }
}

function dateInputValue(d) { d = new Date(d); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function fromDateInput(v) { const [y, m, d] = v.split('-').map(Number); return new Date(y, m - 1, d, 12); }
function prettyDate(d) { return new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); }

function startOf(range) {
  const d = new Date(); d.setHours(0, 0, 0, 0);
  if (range === 'week') d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // Monday
  if (range === 'month') d.setDate(1);
  if (range === 'all') return 0;
  return d.getTime();
}

const project = (id) => data.projects.find((p) => p.id === id);
const service = (p, id) => (p ? p.services.find((s) => s.id === id) || p.services[0] : null);
const task = (id) => data.tasks.find((t) => t.id === id);
/** The rate an entry is billed at: its own rate if someone changed it, otherwise its service's rate. */
const rateOf = (x) => (x.rate !== null && x.rate !== undefined && x.rate !== '' ? +x.rate : service(project(x.projectId), x.serviceId)?.amount || 0);
const unitOf = (x) => (service(project(x.projectId), x.serviceId)?.type === 'flat' ? '(flat price)' : '(per hour)');
const activeProjects = () => data.projects.filter((p) => !p.archived);
const openTasks = () => data.tasks.filter((t) => !t.archived && !t.done);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Short money for tight spots: "$75" instead of "CA$75.00". */
function moneyShort(n) {
  const cur = (data.settings.currency || 'CAD').toUpperCase();
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, currencyDisplay: 'narrowSymbol', maximumFractionDigits: Number.isInteger(+n) ? 0 : 2 }).format(n || 0); }
  catch { return money(n); }
}
// compact: true gives shorter labels for the small pickers on the timer card (full names stay in the dialogs).
function projectOptions(selectedId, includeArchived = false, compact = false) {
  return data.projects.filter((p) => includeArchived || !p.archived || p.id === selectedId)
    .map((p) => `<option value="${p.id}" ${p.id === selectedId ? 'selected' : ''}>${esc(p.name)}${compact ? '' : ' · ' + esc(p.client)}</option>`).join('');
}
function serviceOptions(projectId, selectedId, compact = false) {
  const p = project(projectId);
  if (!p) return '<option value="">No services</option>';
  const price = (s) => compact ? `${moneyShort(s.amount)}${s.type === 'flat' ? ' flat' : '/h'}` : (s.type === 'flat' ? money(s.amount) + ' flat' : money(s.amount) + '/h');
  return p.services.map((s) => `<option value="${s.id}" ${s.id === selectedId ? 'selected' : ''}>${esc(s.name)} · ${price(s)}</option>`).join('');
}

/* ---------- 3. TO-DO LIST & TIMER ---------- */
/*
  data.tasks is your to-do list. It starts empty; add tasks as they come in.
  data.session is optional: { active, name, taskIds (up to 4), startedAt } for juggling a few tasks at once.
*/

const isRunning = () => data.current.startedAt !== null;
const hasTimer = () => isRunning() || data.current.accumulatedMs > 0;
const currentTask = () => task(data.current.taskId);
function elapsed() {
  const c = data.current;
  return c.accumulatedMs + (c.startedAt ? Date.now() - c.startedAt : 0);
}

/** Tasks shown in the session row (and the mini window): the session's, otherwise the first 4 open to-dos. */
function quickTasks() {
  if (data.session.active) return data.session.taskIds.map(task).filter((t) => t && !t.archived);
  return openTasks().slice(0, MAX_TASKS);
}

/** Adds a task to the to-do list. Name can wait: an empty name becomes "Untitled task". */
function addTask(name, projectId, serviceId, rate = null) {
  const p = project(projectId) || project(currentTask()?.projectId) || activeProjects()[0];
  const t = { id: uid(), name: name || 'Untitled task', projectId: p?.id || null, serviceId: serviceId || p?.services[0]?.id || null,
    rate, done: false, archived: false, createdAt: Date.now() };
  data.tasks.unshift(t); // newest at the top, like a to-do app
  if (data.session.active && data.session.taskIds.length < MAX_TASKS) data.session.taskIds.push(t.id);
  if (!hasTimer()) data.current.taskId = t.id;
  return t;
}

/** Make sure there is a task selected; pressing play with nothing selected makes an "Untitled task" you can name later. */
function ensureTask() {
  return currentTask() || addTask($('#taskInput').value.trim());
}

function play() {
  if (isRunning()) return pause();
  ensureTask();
  data.current.startedAt = Date.now();
  if (!data.current.firstStart) data.current.firstStart = data.current.startedAt;
  hintNote = '';
  save(); renderAll();
}

function pause() {
  const c = data.current;
  if (!isRunning()) return;
  c.accumulatedMs += Date.now() - c.startedAt;
  c.startedAt = null;
  save(); renderAll();
}

/** Saves the current timer to the time log. The task stays selected so you can start it again. */
function stop({ quiet = false } = {}) {
  if (!hasTimer()) return null;
  const t = ensureTask();
  const ms = elapsed();
  // One row per task per day: if this task already has unbilled time today, add to it instead of making a new row.
  let entry = data.entries.find((e) => e.taskId === t.id && !e.billed && e.start >= startOf('today') && e.projectId === t.projectId && e.serviceId === t.serviceId && (e.rate ?? null) === (t.rate ?? null));
  if (entry) { entry.durationMs += ms; entry.task = t.name; }
  else {
    entry = { id: uid(), taskId: t.id, task: t.name, projectId: t.projectId, serviceId: t.serviceId, rate: t.rate ?? null,
      start: data.current.firstStart || Date.now() - ms, durationMs: Math.max(ms, 1000), notes: '', billed: false };
    data.entries.unshift(entry);
  }
  data.current = { taskId: t.id, startedAt: null, accumulatedMs: 0, firstStart: null };
  save(); renderAll();
  if (!quiet && hours(ms) >= LONG_SESSION_HOURS) {
    openEntryDialog(entry.id, `This timer ran for ${short(ms)}. Did you step away? Fix the time if needed.`);
  }
  return entry;
}

function discard() {
  if (!hasTimer()) return;
  const t = currentTask();
  if (elapsed() > 60000 && !confirm(`Throw away ${short(elapsed())} on "${t ? t.name : 'this task'}"?`)) return;
  data.current = { taskId: data.current.taskId, startedAt: null, accumulatedMs: 0, firstStart: null };
  save(); renderAll();
}

/**
 * Switch to another task. The time on the task you leave is saved first.
 * If auto-start is on (or `start` is true, e.g. its ▶ button), the new task starts timing right away.
 */
function switchToTask(id, { start = false } = {}) {
  if (id === data.current.taskId) { if (start || data.settings.autoStart || hasTimer()) play(); return; }
  const wasRunning = isRunning();
  if (hasTimer()) stop({ quiet: true });
  data.current.taskId = id;
  if (start || data.settings.autoStart) play();
  else {
    hintNote = wasRunning ? `Saved your time. "${task(id).name}" is ready: press Start.` : '';
    save(); renderAll();
  }
}

/** Time logged today on a task (time log + the running timer). */
function todayMs(taskId) {
  const from = startOf('today');
  let ms = data.entries.filter((e) => e.taskId === taskId && e.start >= from).reduce((s, e) => s + e.durationMs, 0);
  if (taskId === data.current.taskId) ms += elapsed();
  return ms;
}

/* --- Timer card --- */
let hintNote = ''; // a one-off message shown under the timer until you press Start
function renderTimer() {
  const ms = elapsed();
  $('#timeDisplay').textContent = clock(ms);
  $$(`[data-todo-time="${data.current.taskId}"]`).forEach((el) => { el.textContent = short(todayMs(data.current.taskId)); });
  const ct = $('#clientTime');
  if (ct && (hasTimer() || client(openClientId) && clientProjects(client(openClientId)).some((p) => p.id === currentTask()?.projectId))) ct.textContent = clock(ms);
  if (data.session.active) $('#sessionTotal').textContent = short(sessionMs());
  document.title = isRunning() ? `${clock(ms)} · ${currentTask()?.name || ''}` : 'Designtime';
  renderMini();
}

function renderTimerControls() {
  const t = currentTask();
  const running = isRunning();
  if (document.activeElement !== $('#taskInput')) $('#taskInput').value = t ? t.name : '';
  $('#projectSelect').innerHTML = projectOptions(t ? t.projectId : activeProjects()[0]?.id, false, true) || '<option value="">No projects yet</option>';
  $('#serviceSelect').innerHTML = serviceOptions($('#projectSelect').value, t ? t.serviceId : null, true) + '<option value="__new">+ New or edit service…</option>';
  const p = project($('#projectSelect').value);
  $('#projectSelect').title = p ? `${p.name} · ${p.client}` : ''; // full name on hover
  $('#playBtn').innerHTML = running ? '<span aria-hidden="true">❚❚</span> Pause' : `<span aria-hidden="true">▶</span> ${hasTimer() ? 'Resume' : 'Start'}`;
  $('#stopBtn').disabled = !hasTimer();
  $('#discardBtn').hidden = !hasTimer();
  $('.timer-card').classList.toggle('is-paused', hasTimer() && !running);
  const dot = $('#liveDot');
  const state = running ? 'Timer running' : hasTimer() ? 'Timer paused' : 'Timer stopped';
  dot.className = 'live-dot' + (running ? ' is-running' : hasTimer() ? ' is-paused' : '');
  dot.setAttribute('aria-label', state); dot.title = state;
  $('#autoStartToggle').checked = !!data.settings.autoStart;
  $('#timerHint').textContent = hintNote || (running ? '' : hasTimer() ? 'Paused.' : '');
  renderTimer();
}

$('#taskInput').addEventListener('change', (ev) => {
  const name = ev.target.value.trim();
  const t = currentTask();
  if (t && name) t.name = name; else if (!t && name) addTask(name);
  save(); renderAll();
});
$('#taskInput').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') ev.target.blur(); });
$('#projectSelect').addEventListener('change', (ev) => {
  const t = ensureTask();
  t.projectId = ev.target.value;
  t.serviceId = project(t.projectId)?.services[0]?.id || null;
  t.rate = null;
  save(); renderAll();
});
$('#serviceSelect').addEventListener('change', (ev) => {
  const t = ensureTask();
  if (ev.target.value === '__new') { save(); renderAll(); openTaskDialog(t.id); $('#taskForm').serviceName.select(); return; }
  t.serviceId = ev.target.value; t.rate = null; save(); renderAll();
});
$('#autoStartToggle').addEventListener('change', (ev) => { data.settings.autoStart = ev.target.checked; save(); renderAll(); });

/* --- To-do list --- */
function todoHtml(t) {
  const p = project(t.projectId);
  const on = t.id === data.current.taskId;
  return `<li class="todo ${on ? 'is-current' : ''} ${t.done ? 'is-done' : ''}" style="--task-color:${p ? esc(p.color) : '#ccc'}">
    <input type="checkbox" class="todo-check" data-done="${t.id}" ${t.done ? 'checked' : ''} aria-label="Mark ${esc(t.name)} as done">
    <button class="todo-main" data-select="${t.id}" aria-label="${esc(t.name)}${on ? ', selected' : ''}. ${data.settings.autoStart ? 'Switch and start' : 'Switch to this task'}">
      <span class="todo-name">${esc(t.name)}</span>
      <span class="todo-meta">${p ? esc(p.name) : 'No project'} · <span data-todo-time="${t.id}">${short(todayMs(t.id))}</span> today</span>
    </button>
    ${t.done || on ? '' : `<button class="todo-play" data-play="${t.id}" aria-label="Start timing ${esc(t.name)}">▶</button>`}
    <button class="todo-edit" data-edit-task="${t.id}" aria-label="Edit ${esc(t.name)}">Edit</button>
  </li>`;
}

function renderTodos() {
  const open = openTasks();
  const done = data.tasks.filter((t) => t.done && !t.archived);
  $('#todoList').innerHTML = open.map(todoHtml).join('');
  $('#todoEmpty').hidden = open.length > 0;
  $('#doneWrap').hidden = done.length === 0;
  $('#doneCount').textContent = done.length;
  $('#doneList').innerHTML = done.map(todoHtml).join('');
}

$('#newTaskForm').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const input = $('#newTaskInput');
  if (!input.value.trim()) return;
  addTask(input.value.trim());
  input.value = '';
  save(); renderAll(); input.focus();
});

$('#todoArea').addEventListener('click', (ev) => {
  const playBtn = ev.target.closest('[data-play]');
  if (playBtn) { switchToTask(playBtn.dataset.play, { start: true }); return; }
  const sel = ev.target.closest('[data-select]');
  if (sel) { switchToTask(sel.dataset.select); return; }
  const ed = ev.target.closest('[data-edit-task]');
  if (ed) openTaskDialog(ed.dataset.editTask);
});
$('#todoArea').addEventListener('change', (ev) => {
  const box = ev.target.closest('[data-done]');
  if (!box) return;
  const t = task(box.dataset.done);
  if (box.checked && t.id === data.current.taskId && hasTimer()) stop({ quiet: true }); // finishing a task saves its time
  t.done = box.checked;
  if (t.done && t.id === data.current.taskId) data.current.taskId = openTasks()[0]?.id || null;
  save(); renderAll();
});

/* --- Optional session: a few tasks you're juggling at once --- */
function sessionMs() {
  const ids = new Set(data.session.taskIds);
  let ms = data.entries.filter((e) => ids.has(e.taskId) && e.start >= data.session.startedAt).reduce((s, e) => s + e.durationMs, 0);
  if (ids.has(data.current.taskId)) ms += elapsed();
  return ms;
}

function renderSession() {
  const s = data.session;
  $('#sessionInvite').hidden = s.active;
  $('#sessionBox').hidden = !s.active;
  if (!s.active) return;
  if (document.activeElement !== $('#sessionName')) $('#sessionName').value = s.name || '';
  $('#sessionChips').innerHTML = quickTasks().map((t) => {
    const on = t.id === data.current.taskId;
    return `<button class="chip ${on ? 'is-active' : ''}" data-select="${t.id}" aria-pressed="${on}" style="--task-color:${esc(project(t.projectId)?.color || '#999')}">${esc(t.name)}</button>`;
  }).join('') || '<span class="hint-inline">Pick tasks to add.</span>';
  $('#sessionTotal').textContent = short(sessionMs());
}

function openSessionPicker() {
  const open = openTasks();
  if (!open.length) { alert('Add a few tasks to your list first, then start a session with them.'); return; }
  const chosen = new Set(data.session.active ? data.session.taskIds : quickTasks().map((t) => t.id));
  $('#sessionPickList').innerHTML = open.map((t) => `<label class="check"><input type="checkbox" value="${t.id}" ${chosen.has(t.id) ? 'checked' : ''}> ${esc(t.name)}</label>`).join('');
  limitSessionPicks();
  $('#sessionDialog').showModal();
}
function limitSessionPicks() {
  const boxes = $$('#sessionPickList input');
  const n = boxes.filter((b) => b.checked).length;
  boxes.forEach((b) => { b.disabled = !b.checked && n >= MAX_TASKS; });
  $('#sessionPickCount').textContent = `${n} of ${MAX_TASKS} picked`;
}
$('#sessionPickList').addEventListener('change', limitSessionPicks);
$('#sessionForm').addEventListener('submit', (ev) => {
  if (ev.submitter && ev.submitter.value !== 'save') return;
  const ids = $$('#sessionPickList input:checked').map((b) => b.value);
  if (!data.session.active) data.session = { active: true, name: '', taskIds: ids, startedAt: Date.now() };
  else data.session.taskIds = ids;
  if (ids.length && !ids.includes(data.current.taskId) && !hasTimer()) data.current.taskId = ids[0];
  save(); renderAll();
});
function endSession() {
  if (!confirm('End this session? Your tasks stay in your list and all logged time is kept.')) return;
  data.session = { active: false, name: '', taskIds: [], startedAt: Date.now() };
  save(); renderAll();
}
$('#startSessionBtn').addEventListener('click', openSessionPicker);
$('#editSessionBtn').addEventListener('click', openSessionPicker);
$('#endSessionBtn').addEventListener('click', endSession);
$('#sessionChips').addEventListener('click', (ev) => { const b = ev.target.closest('[data-select]'); if (b) switchToTask(b.dataset.select); });
$('#sessionName').addEventListener('change', (ev) => { data.session.name = ev.target.value.trim(); save(); });

/* --- Task dialog: rename, project, service, rate, delete --- */
let editingTaskId = null;
function openTaskDialog(id) {
  const t = task(id);
  const f = $('#taskForm');
  editingTaskId = id || null;
  $('#taskDialogTitle').textContent = t ? 'Edit task' : 'New task';
  f.name.value = t ? t.name : '';
  const pid = t ? t.projectId : (currentTask()?.projectId || activeProjects()[0]?.id);
  f.projectId.innerHTML = projectOptions(pid);
  fillServiceFields(f, t || { projectId: f.projectId.value, serviceId: null, rate: null });
  $('#removeTaskBtn').hidden = !t;
  $('#taskDialog').showModal();
}
/* --- Service fields in the task and entry dialogs: type a service, choose per hour or flat fee, set the amount --- */
function fillServiceFields(f, x) {
  const p = project(f.projectId.value);
  const s = p && x.projectId === p.id ? service(p, x.serviceId) : p?.services[0];
  f.serviceName.value = s ? s.name : '';
  f.serviceType.value = s ? s.type : 'hourly';
  f.amount.value = s ? rateOf({ projectId: p.id, serviceId: s.id, rate: x.rate }) : (data.settings.defaultRate || '');
  $('datalist', f).innerHTML = (p?.services || []).map((sv) => `<option value="${esc(sv.name)}">`).join('');
  explainServiceType(f);
}
function explainServiceType(f) {
  const flat = f.serviceType.value === 'flat';
  $('[data-amount-label]', f).textContent = flat ? 'Price (one fixed amount)' : 'Rate per hour';
  $('[data-type-help]', f).textContent = flat
    ? 'Flat fee: the client pays one fixed price, however long it takes. Your time is still tracked so you can see if it was worth it.'
    : 'Per hour: the invoice charges the time you track × this rate.';
}
/** Finds the service by name and type in the project, or adds it as a new service. Returns { serviceId, rate }. */
function resolveService(f) {
  const p = project(f.projectId.value);
  if (!p) return { serviceId: null, rate: null };
  const name = f.serviceName.value.trim() || (p.services[0]?.name ?? 'Service');
  const type = f.serviceType.value;
  const amount = f.amount.value === '' ? null : +f.amount.value;
  let s = p.services.find((sv) => sv.name.toLowerCase() === name.toLowerCase() && sv.type === type);
  if (!s) { s = { id: uid(), name, type, amount: amount ?? 0 }; p.services.push(s); }
  // A different amount only for this task/entry is kept as its own rate; the service itself is left alone.
  return { serviceId: s.id, rate: amount !== null && amount !== +s.amount ? amount : null };
}
for (const f of [$('#taskForm'), $('#entryForm')]) {
  f.projectId.addEventListener('change', () => fillServiceFields(f, { projectId: f.projectId.value, serviceId: null, rate: null }));
  f.serviceName.addEventListener('change', () => {
    // picked an existing service? fill in how it's charged and its amount
    const p = project(f.projectId.value);
    const s = p?.services.find((sv) => sv.name.toLowerCase() === f.serviceName.value.trim().toLowerCase());
    if (s) { f.serviceType.value = s.type; f.amount.value = s.amount; explainServiceType(f); }
  });
  $$('[name=serviceType]', f).forEach((radio) => radio.addEventListener('change', () => explainServiceType(f)));
}
$('#taskForm').addEventListener('submit', (ev) => {
  if (ev.submitter && ev.submitter.value !== 'save') return;
  const f = ev.target;
  const svc = resolveService(f);
  const t = task(editingTaskId) || addTask(f.name.value.trim(), f.projectId.value, svc.serviceId);
  Object.assign(t, { name: f.name.value.trim() || 'Untitled task', projectId: f.projectId.value, ...svc });
  save(); renderAll();
});
$('#removeTaskBtn').addEventListener('click', () => {
  const t = task(editingTaskId);
  if (!t || !confirm(`Delete "${t.name}" from your list? Time already logged on it is kept.`)) return;
  if (t.id === data.current.taskId && hasTimer()) stop({ quiet: true });
  t.archived = true;
  data.session.taskIds = data.session.taskIds.filter((x) => x !== t.id);
  if (data.current.taskId === t.id) data.current.taskId = openTasks()[0]?.id || null;
  $('#taskDialog').close(); save(); renderAll();
});
$('#editTaskBtn').addEventListener('click', () => { const t = ensureTask(); save(); renderAll(); openTaskDialog(t.id); });

/* ---------- 4. TIME LOG (finished stretches of work, with billed switches) ---------- */

function renderEntries() {
  const from = startOf($('#entriesRange').value);
  const list = data.entries.filter((e) => e.start >= from).sort((a, b) => (b.start + b.durationMs) - (a.start + a.durationMs));
  const total = list.reduce((s, e) => s + e.durationMs, 0);
  const unbilled = list.filter((e) => !e.billed).reduce((s, e) => s + e.durationMs, 0);
  $('#entriesTotals').textContent = list.length ? `${short(total)} total · ${short(unbilled)} unbilled` : '';
  $('#entriesEmpty').hidden = list.length > 0;
  $('#entriesList').innerHTML = list.map((e) => {
    const p = project(e.projectId);
    const s = service(p, e.serviceId);
    return `<li class="entry" data-id="${e.id}" style="--task-color:${p ? esc(p.color) : '#ccc'}">
      <button class="entry-main" data-edit="${e.id}" aria-label="Edit ${esc(e.task)}, ${short(e.durationMs)}">
        <span class="entry-task">${esc(e.task)}</span>
        <span class="entry-meta">${p ? esc(p.name) + ' · ' + esc(p.client) : 'No project'}${s ? ' · ' + esc(s.name) : ''} · ${prettyDate(e.start)}</span>
      </button>
      <span class="entry-time">${short(e.durationMs)}</span>
      <button class="bill-toggle ${e.billed ? 'is-on' : ''}" role="switch" aria-checked="${e.billed}" data-bill="${e.id}"
        aria-label="Billed: ${esc(e.task)}">
        <span class="bill-track" aria-hidden="true"><span class="bill-knob"></span></span>
        <span class="bill-text" aria-hidden="true">${e.billed ? 'Billed' : 'Unbilled'}</span>
      </button>
    </li>`;
  }).join('');
}

$('#entriesList').addEventListener('click', (ev) => {
  const bill = ev.target.closest('[data-bill]');
  if (bill) {
    const e = data.entries.find((x) => x.id === bill.dataset.bill);
    e.billed = !e.billed; save(); renderEntries(); renderProjects();
    $(`[data-bill="${e.id}"]`)?.focus();
    return;
  }
  const edit = ev.target.closest('[data-edit]');
  if (edit) openEntryDialog(edit.dataset.edit);
});

let editingEntryId = null;
function openEntryDialog(id, note) {
  const f = $('#entryForm');
  const e = id ? data.entries.find((x) => x.id === id) : null;
  const t = currentTask();
  editingEntryId = id || null;
  $('#entryDialogTitle').textContent = e ? 'Edit entry' : 'Add time';
  $('#entryDialogNote').hidden = !note;
  $('#entryDialogNote').textContent = note || '';
  $('#deleteEntryBtn').hidden = !e;
  f.task.value = e ? e.task : (t ? t.name : '');
  f.projectId.innerHTML = projectOptions(e ? e.projectId : t?.projectId || activeProjects()[0]?.id, true);
  fillServiceFields(f, e || { projectId: f.projectId.value, serviceId: t?.serviceId, rate: null });
  f.date.value = dateInputValue(e ? e.start : Date.now());
  f.duration.value = e ? short(e.durationMs) : '';
  f.notes.value = e ? e.notes || '' : '';
  f.billed.checked = e ? e.billed : false;
  $('#entryDialog').showModal();
}

$('#entryForm').addEventListener('submit', (ev) => {
  if (ev.submitter && ev.submitter.value !== 'save') return;
  const f = ev.target;
  const ms = parseDuration(f.duration.value);
  if (ms === null) { ev.preventDefault(); f.duration.setCustomValidity('Try 1:30, 90m or 1.5h'); f.duration.reportValidity(); return; }
  let e = data.entries.find((x) => x.id === editingEntryId);
  if (!e) { e = { id: uid(), billed: false }; data.entries.unshift(e); }
  const day = fromDateInput(f.date.value);
  const keepTime = e.start ? new Date(e.start) : new Date(Date.now() - ms); // new entries count as "just finished"
  day.setHours(keepTime.getHours(), keepTime.getMinutes());
  const t = data.tasks.find((x) => x.name === f.task.value.trim() && x.projectId === f.projectId.value);
  Object.assign(e, { task: f.task.value.trim(), taskId: t ? t.id : null, projectId: f.projectId.value, ...resolveService(f),
    start: day.getTime(), durationMs: ms, notes: f.notes.value.trim(), billed: f.billed.checked });
  save(); renderAll();
});
$('#entryForm').duration.addEventListener('input', (ev) => ev.target.setCustomValidity(''));
$('#deleteEntryBtn').addEventListener('click', () => {
  if (!confirm('Delete this entry?')) return;
  data.entries = data.entries.filter((x) => x.id !== editingEntryId);
  $('#entryDialog').close(); save(); renderAll();
});
$('#addManualBtn').addEventListener('click', () => openEntryDialog(null));
$('#entriesRange').addEventListener('change', renderEntries);

/* ---------- 4b. CLIENTS (the landing page) ---------- */
/*
  data.clients: { id, name, contactName, email, brief, links: [{ label, url }], notes, archived, createdAt }
  A project belongs to a client by name (project.client), so renaming a client renames it on its projects too.
*/

const client = (id) => data.clients.find((c) => c.id === id);
const clientByName = (name) => data.clients.find((c) => c.name.toLowerCase() === String(name).trim().toLowerCase());

/** Makes sure a client with this name exists (used when a project names a new client). */
function ensureClient(name) {
  name = String(name || '').trim();
  if (!name) return null;
  let c = clientByName(name);
  if (!c) { c = { id: uid(), name, contactName: '', email: '', brief: '', links: [], notes: '', archived: false, createdAt: Date.now() }; data.clients.push(c); }
  return c;
}

/** Only allow normal web links, so a pasted link can't run code. */
function safeUrl(u) {
  u = String(u || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  try { const x = new URL(u); return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : ''; } catch { return ''; }
}

function clientProjects(c) { return data.projects.filter((p) => p.client === c.name); }
function clientEntries(c) { const ids = new Set(clientProjects(c).map((p) => p.id)); return data.entries.filter((e) => ids.has(e.projectId)); }

let openClientId = null; // which client's page is open (null = the list)
let builtClientId = null; // the client whose editable fields are on screen (so typing is never interrupted)

function renderClients() {
  const list = data.clients.filter((c) => !c.archived).sort((a, b) => a.name.localeCompare(b.name));
  const c = client(openClientId);
  $('#clientsListWrap').hidden = !!c;
  $('#clientDetail').hidden = !c;
  $('#clientsEmpty').hidden = list.length > 0;
  $('#clientsList').innerHTML = list.map((x) => {
    const entries = clientEntries(x);
    const unbilled = entries.filter((e) => !e.billed).reduce((s, e) => s + e.durationMs, 0);
    const total = entries.reduce((s, e) => s + e.durationMs, 0);
    const projects = clientProjects(x).filter((p) => !p.archived);
    const timing = isRunning() && projects.some((p) => p.id === currentTask()?.projectId);
    return `<li><button class="client-card" data-client="${x.id}">
      <span class="client-name">${esc(x.name)}</span>
      <span class="entry-meta">${projects.length} project${projects.length === 1 ? '' : 's'} · ${short(total)} tracked</span>
      <span class="client-unbilled ${unbilled ? '' : 'is-zero'}">${timing ? 'Timing now · ' : ''}${unbilled ? short(unbilled) + ' not billed yet' : 'All billed'}</span>
    </button></li>`;
  }).join('');
  if (!c) { builtClientId = null; return; }
  if (builtClientId !== c.id) buildClientPage(c);
  renderClientWork(c);
}

/* The client page: everything is a field you can type in right away. Changes save as you type. */
function linkRowHtml(l = { label: '', url: '' }) {
  const href = safeUrl(l.url);
  return `<div class="link-row">
    <label>Name <input type="text" data-link="label" value="${esc(l.label)}" maxlength="60" placeholder="Brand guidelines"></label>
    <label>Link <input type="text" data-link="url" value="${esc(l.url)}" maxlength="500" placeholder="Paste a Drive, Dropbox or Figma link"></label>
    <a class="btn-small link-open" data-link-open href="${esc(href)}" target="_blank" rel="noopener noreferrer" ${href ? '' : 'hidden'}>Open</a>
    <button type="button" class="icon-btn small" data-remove-link aria-label="Remove this link">✕</button>
  </div>`;
}

function buildClientPage(c) {
  builtClientId = c.id;
  $('#clientDetailBody').innerHTML = `
    <div class="client-head">
      <label class="visually-hidden" for="cName">Client name</label>
      <input id="cName" class="client-title-input" data-field="name" value="${esc(c.name)}" maxlength="80" placeholder="Client name" autocomplete="off">
      <p id="cNameMsg" class="field-msg" role="status"></p>
      <div class="client-contact">
        <label>Contact person <input type="text" data-field="contactName" value="${esc(c.contactName)}" maxlength="80" placeholder="Sam Lee"></label>
        <label>Email <input type="email" data-field="email" value="${esc(c.email)}" maxlength="120" placeholder="sam@northwind.co"></label>
      </div>
    </div>

    <div class="client-grid">
      <section class="panel client-info">
        <label class="field-title">What they're asking for
          <textarea data-field="brief" rows="5" placeholder="Paste their email, or list the deliverables: logo refresh, 3 social templates, due Jan 15…">${esc(c.brief)}</textarea></label>
        <h3>Links &amp; files</h3>
        <p class="hint">Brand guidelines, shared folders, mood boards. Paste the link to where the file lives.</p>
        <div id="clientLinks" class="links-editor">${(c.links?.length ? c.links : [{ label: '', url: '' }]).map(linkRowHtml).join('')}</div>
        <button type="button" id="addLinkBtn" class="btn-small">+ Add link</button>
        <label class="field-title">Notes
          <textarea data-field="notes" rows="2" placeholder="Anything else to remember">${esc(c.notes)}</textarea></label>
        <p class="hint">Everything here saves as you type.</p>
        <button type="button" id="archiveClientBtn" class="btn-link btn-link-danger">Archive this client</button>
      </section>

      <section class="panel client-work">
        <div id="clientTimer"></div>
        <h3>Tasks</h3>
        <form id="clientTaskForm" class="new-task">
          <label class="visually-hidden" for="clientTaskName">What are you working on?</label>
          <input id="clientTaskName" name="task" type="text" maxlength="120" placeholder="What are you working on?" autocomplete="off">
          <label class="visually-hidden" for="clientTaskProject">Project</label>
          <select id="clientTaskProject" name="projectId"></select>
          <button class="btn-small btn-primary-small" type="submit">▶ Start timing</button>
        </form>
        <ul id="clientTasks" class="client-tasks"></ul>
        <h3>Projects</h3>
        <div id="clientProjectsBox"></div>
        <h3>Money</h3>
        <div id="clientMoney"></div>
      </section>
    </div>`;
}

/** The parts of the client page that change while you work: timer, tasks, projects, money. */
function renderClientWork(c) {
  const projects = clientProjects(c).filter((p) => !p.archived);
  const ids = new Set(projects.map((p) => p.id));
  const t = currentTask();
  const mine = t && ids.has(t.projectId);
  const running = isRunning();

  // Timer: shows this client's task, or whatever is being timed for someone else (so nothing is hidden)
  let head;
  if (mine || hasTimer()) {
    const p = project(t?.projectId);
    const other = !mine && p ? ` · ${esc(p.client)}` : '';
    head = `<div class="ct-task">${esc(t?.name || 'Untitled task')}<small>${p ? esc(p.name) : ''}${other}</small></div>`;
  } else {
    head = '<div class="ct-task">Not timing yet<small>Type a task below and press Start timing</small></div>';
  }
  $('#clientTimer').innerHTML = `<div class="client-timer ${running ? 'is-running' : ''}">
      ${head}
      <div class="ct-time" id="clientTime">${clock(mine || hasTimer() ? elapsed() : 0)}</div>
      <div class="ct-controls">
        <button type="button" class="btn btn-primary" data-ct="play">${running ? '❚❚ Pause' : (hasTimer() ? '▶ Resume' : '▶ Start')}</button>
        <button type="button" class="btn" data-ct="stop" ${hasTimer() ? '' : 'disabled'}>■ Stop &amp; save</button>
      </div>
    </div>`;

  // Task form: project picker only when there's more than one project
  const sel = $('#clientTaskProject');
  if (document.activeElement !== sel) {
    const keep = sel.value;
    sel.innerHTML = projects.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    if (projects.some((p) => p.id === keep)) sel.value = keep;
    else if (mine) sel.value = t.projectId;
  }
  sel.hidden = projects.length < 2;

  const tasks = openTasks().filter((x) => ids.has(x.projectId));
  $('#clientTasks').innerHTML = tasks.map((x) => {
    const on = x.id === data.current.taskId;
    const live = on && running;
    return `<li class="${on ? 'is-current' : ''}" style="--task-color:${esc(project(x.projectId)?.color || '#999')}">
      <button class="ct-row" data-ct-task="${x.id}" aria-label="${live ? 'Pause' : 'Start timing'} ${esc(x.name)}">
        <span class="mini-row-icon" aria-hidden="true">${live ? '❚❚' : '▶'}</span>
        <span class="ct-row-text"><span class="todo-name">${esc(x.name)}</span>
        <span class="todo-meta">${projects.length > 1 ? esc(project(x.projectId)?.name) + ' · ' : ''}<span data-todo-time="${x.id}">${short(todayMs(x.id))}</span> today</span></span>
      </button>
      <label class="ct-done"><input type="checkbox" data-ct-done="${x.id}"> Done</label>
    </li>`;
  }).join('') || '<li class="hint">No tasks yet. Timing the whole project? Just press Start timing.</li>';

  $('#clientProjectsBox').innerHTML = `${projects.length ? `<ul class="client-projects">${projects.map((p) => {
      const ms = data.entries.filter((e) => e.projectId === p.id).reduce((s, e) => s + e.durationMs, 0);
      return `<li><span class="dot" style="background:${esc(p.color)}" aria-hidden="true"></span>
        <span class="project-text"><span class="entry-task">${esc(p.name)}</span>
        <span class="entry-meta">${BILLING_LABEL[p.billing]} · ${short(ms)} tracked</span></span>
        <button class="btn-link" data-edit-project="${p.id}">Edit</button></li>`;
    }).join('')}</ul>` : '<p class="hint">No project yet. One is made for you when you start timing.</p>'}
    <button type="button" class="btn-small" data-new-project-for="${c.id}">+ New project</button>`;

  const unbilled = clientEntries(c).filter((e) => !e.billed).reduce((s, e) => s + e.durationMs, 0);
  $('#clientMoney').innerHTML = `<p class="entry-meta">${short(unbilled)} not billed yet</p>
    <button type="button" class="btn-small" data-invoice-client="${c.id}">Make an invoice</button>`;
}

/** A client with no project yet gets a simple hourly one, so you can just start timing. */
function ensureClientProject(c) {
  const p = clientProjects(c).find((x) => !x.archived);
  if (p) return p;
  const np = { id: uid(), name: 'Main project', client: c.name, color: '#7c3aed', billing: 'hourly', retainerFee: 0, retainerHours: 0, flatFee: 0,
    archived: false, services: [{ id: uid(), name: 'Design', type: 'hourly', amount: data.settings.defaultRate || 0 }] };
  data.projects.push(np);
  return np;
}
function startForClient(c, name, projectId) {
  const p = project(projectId) && project(projectId).client === c.name ? project(projectId) : ensureClientProject(c);
  const t = addTask(name, p.id);
  switchToTask(t.id, { start: true });
}

function newClient() {
  let name = 'New client', n = 2;
  while (clientByName(name)) name = `New client ${n++}`;
  const c = ensureClient(name);
  openClientId = c.id;
  save(); renderAll();
  $('#cName').focus(); $('#cName').select();
}
$('#newClientBtn').addEventListener('click', newClient);
$('#newClientBtn2').addEventListener('click', newClient);

$('#clientsList').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-client]');
  if (b) { openClientId = b.dataset.client; renderClients(); $('#clientBackBtn').focus(); }
});
$('#clientBackBtn').addEventListener('click', () => { openClientId = null; renderClients(); });

const clientBody = $('#clientDetailBody');
function saveLinks(c) {
  c.links = $$('#clientLinks .link-row').map((row) => ({ label: $('[data-link=label]', row).value.trim(), url: $('[data-link=url]', row).value.trim() })).filter((l) => l.url || l.label);
  save();
}
clientBody.addEventListener('input', (ev) => {
  const c = client(openClientId);
  if (!c) return;
  const f = ev.target.dataset.field;
  if (f === 'name') {
    const name = ev.target.value.trim();
    const clash = clientByName(name);
    const msg = !name ? 'Give this client a name.' : (clash && clash.id !== c.id ? `You already have a client called ${clash.name}.` : '');
    $('#cNameMsg').textContent = msg;
    if (msg) return;
    data.projects.forEach((p) => { if (p.client === c.name) p.client = name; }); // renaming a client renames it on its projects
    c.name = name;
    save();
  } else if (f) {
    c[f] = ev.target.value;
    save();
  } else if (ev.target.dataset.link) {
    const row = ev.target.closest('.link-row');
    const href = safeUrl($('[data-link=url]', row).value);
    const a = $('[data-link-open]', row);
    a.hidden = !href; a.href = href || '#';
    saveLinks(c);
  }
});
clientBody.addEventListener('change', (ev) => {
  const c = client(openClientId);
  if (!c) return;
  if (ev.target.dataset.field === 'name') { ev.target.value = c.name; $('#cNameMsg').textContent = ''; renderAll(); return; }
  const done = ev.target.closest('[data-ct-done]');
  if (done) {
    const t = task(done.dataset.ctDone);
    if (t.id === data.current.taskId && hasTimer()) stop({ quiet: true }); // finishing a task saves its time
    t.done = true;
    if (t.id === data.current.taskId) data.current.taskId = null;
    save(); renderAll();
  }
});
clientBody.addEventListener('click', (ev) => {
  const c = client(openClientId);
  if (!c) return;
  const ct = ev.target.closest('[data-ct]');
  if (ct) {
    if (ct.dataset.ct === 'stop') return void stop();
    const mine = clientProjects(c).some((p) => p.id === currentTask()?.projectId);
    if (mine || hasTimer()) return void play();
    return void startForClient(c, $('#clientTaskName').value.trim(), $('#clientTaskProject').value);
  }
  const row = ev.target.closest('[data-ct-task]');
  if (row) {
    if (row.dataset.ctTask === data.current.taskId && isRunning()) pause();
    else switchToTask(row.dataset.ctTask, { start: true });
    return;
  }
  if (ev.target.closest('#addLinkBtn')) {
    $('#clientLinks').insertAdjacentHTML('beforeend', linkRowHtml());
    $('#clientLinks .link-row:last-child input').focus();
    return;
  }
  const rm = ev.target.closest('[data-remove-link]');
  if (rm) { rm.closest('.link-row').remove(); saveLinks(c); return; }
  if (ev.target.closest('#archiveClientBtn')) {
    if (!confirm(`Archive ${c.name}? Their projects and time stay, they just leave this list.`)) return;
    c.archived = true; openClientId = null;
    save(); renderAll();
    return;
  }
  const ep = ev.target.closest('[data-edit-project]');
  if (ep) return void openProjectDialog(ep.dataset.editProject);
  const np = ev.target.closest('[data-new-project-for]');
  if (np) { openProjectDialog(null); $('#projectForm').client.value = c.name; return; }
  if (ev.target.closest('[data-invoice-client]')) {
    data.invoice = null; showView('invoice'); $('#invClient').value = c.name; buildInvoice(); renderInvoice();
  }
});
clientBody.addEventListener('submit', (ev) => {
  if (ev.target.id !== 'clientTaskForm') return;
  ev.preventDefault();
  const c = client(openClientId);
  const input = $('#clientTaskName');
  startForClient(c, input.value.trim(), $('#clientTaskProject').value);
  input.value = '';
});

/* ---------- Start fresh: clear the timer, to-dos and session ---------- */
function openResetDialog() {
  $('#resetForm').alsoLog.checked = false;
  $('#resetDialog').showModal();
}
$('#resetForm').addEventListener('submit', (ev) => {
  if (ev.submitter && ev.submitter.value !== 'reset') return;
  data.current = { taskId: null, startedAt: null, accumulatedMs: 0, firstStart: null };
  data.tasks.forEach((t) => { t.archived = true; }); // kept hidden so old time log rows still know their task
  data.session = { active: false, name: '', taskIds: [], startedAt: Date.now() };
  if (ev.target.alsoLog.checked) { data.entries = data.entries.filter((e) => e.billed); data.invoice = null; }
  hintNote = 'Fresh start. Add a task or just press Start.';
  save(); renderAll();
});
$$('[data-reset]').forEach((b) => b.addEventListener('click', openResetDialog));

/* ---------- 5. PROJECTS & SERVICES ---------- */

function monthMs(projectId) {
  const from = startOf('month');
  return data.entries.filter((e) => e.projectId === projectId && e.start >= from).reduce((s, e) => s + e.durationMs, 0);
}

const BILLING_LABEL = { hourly: 'Hourly', retainer: 'Monthly retainer', flat: 'Flat fee' };

function renderProjects() {
  const list = [...data.projects].sort((a, b) => a.archived - b.archived || a.client.localeCompare(b.client));
  $('#projectsList').innerHTML = list.map((p) => {
    const used = hours(monthMs(p.id));
    let detail, meter = '';
    if (p.billing === 'retainer') {
      const pct = p.retainerHours ? Math.min(100, (used / p.retainerHours) * 100) : 0;
      detail = `${money(p.retainerFee)}/month · ${used.toFixed(1)} of ${p.retainerHours || 0}h used this month`;
      meter = `<span class="meter ${used > p.retainerHours ? 'over' : ''}" role="img" aria-label="${Math.round(pct)}% of retainer hours used"><span style="width:${pct}%"></span></span>`;
    } else if (p.billing === 'flat') {
      detail = `${money(p.flatFee)} project price · ${used.toFixed(1)}h this month`;
    } else {
      detail = `${used.toFixed(1)}h this month`;
    }
    const services = p.services.map((s) => `${esc(s.name)} ${s.type === 'flat' ? money(s.amount) + ' flat' : money(s.amount) + '/h'}`).join(' · ');
    return `<li><button class="project-row" data-id="${p.id}" ${p.archived ? 'style="opacity:.5"' : ''}>
      <span class="dot" style="background:${esc(p.color)}" aria-hidden="true"></span>
      <span class="project-text">
        <span class="entry-task">${esc(p.name)} <span class="entry-meta">· ${esc(p.client)}</span></span>
        <span class="entry-meta"><strong>${BILLING_LABEL[p.billing]}</strong> · ${detail}${p.archived ? ' · archived' : ''}</span>
        <span class="entry-meta">Services: ${services}</span>${meter}
      </span>
    </button></li>`;
  }).join('');
  $('#clientSuggestions').innerHTML = clients().map((c) => `<option value="${esc(c)}">`).join('');
}

function clients() { return [...new Set([...data.clients.filter((c) => !c.archived).map((c) => c.name), ...data.projects.filter((p) => !p.archived).map((p) => p.client)])].sort(); }

function serviceRowHtml(s) {
  return `<div class="service-row" data-service="${s.id}">
    <label>Service name <input type="text" data-field="name" value="${esc(s.name)}" maxlength="60" placeholder="Logo design"></label>
    <label>Charged <select data-field="type">
      <option value="hourly" ${s.type === 'hourly' ? 'selected' : ''}>per hour</option>
      <option value="flat" ${s.type === 'flat' ? 'selected' : ''}>flat price</option></select></label>
    <label>Amount <input type="number" data-field="amount" min="0" step="0.01" value="${s.amount ?? ''}"></label>
    <button type="button" class="icon-btn small" data-remove-service aria-label="Remove service ${esc(s.name)}">✕</button>
  </div>`;
}

let editingProjectId = null;
function openProjectDialog(id) {
  const p = project(id);
  const f = $('#projectForm');
  editingProjectId = id || null;
  $('#projectDialogTitle').textContent = p ? 'Edit project' : 'New project';
  f.name.value = p ? p.name : '';
  f.client.value = p ? p.client : '';
  f.color.value = p ? p.color : '#7c3aed';
  f.billing.value = p ? p.billing : 'hourly';
  f.retainerFee.value = p ? p.retainerFee || '' : '';
  f.retainerHours.value = p ? p.retainerHours || '' : '';
  f.flatFee.value = p ? p.flatFee || '' : '';
  const services = p ? p.services : [{ id: uid(), name: 'Design', type: 'hourly', amount: data.settings.defaultRate || 0 }];
  $('#servicesEditor').innerHTML = services.map(serviceRowHtml).join('');
  $('#archiveProjectBtn').hidden = !p;
  $('#archiveProjectBtn').textContent = p && p.archived ? 'Unarchive' : 'Archive';
  toggleBillingFields();
  $('#projectDialog').showModal();
}
function toggleBillingFields() {
  const f = $('#projectForm');
  f.classList.toggle('is-retainer', f.billing.value === 'retainer');
  f.classList.toggle('is-flat', f.billing.value === 'flat');
}
$$('#projectForm [name=billing]').forEach((r) => r.addEventListener('change', toggleBillingFields));
$('#addServiceBtn').addEventListener('click', () => {
  $('#servicesEditor').insertAdjacentHTML('beforeend', serviceRowHtml({ id: uid(), name: '', type: 'hourly', amount: data.settings.defaultRate || '' }));
  $('#servicesEditor .service-row:last-child input').focus();
});
$('#servicesEditor').addEventListener('click', (ev) => {
  const rm = ev.target.closest('[data-remove-service]');
  if (!rm) return;
  if ($$('#servicesEditor .service-row').length === 1) { alert('A project needs at least one service.'); return; }
  rm.closest('.service-row').remove();
});

$('#projectForm').addEventListener('submit', (ev) => {
  if (ev.submitter && ev.submitter.value !== 'save') return;
  const f = ev.target;
  let p = project(editingProjectId);
  if (!p) { p = { id: uid(), archived: false }; data.projects.push(p); }
  const services = $$('#servicesEditor .service-row').map((row) => ({
    id: row.dataset.service,
    name: $('[data-field=name]', row).value.trim() || 'Service',
    type: $('[data-field=type]', row).value,
    amount: +$('[data-field=amount]', row).value || 0,
  }));
  Object.assign(p, {
    name: f.name.value.trim(), client: (ensureClient(f.client.value) || { name: f.client.value.trim() }).name, color: f.color.value, billing: f.billing.value,
    retainerFee: +f.retainerFee.value || 0, retainerHours: +f.retainerHours.value || 0, flatFee: +f.flatFee.value || 0, services,
  });
  // Tasks/entries pointing at a removed service fall back to the first one.
  for (const x of [...data.tasks, ...data.entries]) {
    if (x.projectId === p.id && !services.some((s) => s.id === x.serviceId)) x.serviceId = services[0].id;
  }
  save(); renderAll();
});

$('#archiveProjectBtn').addEventListener('click', () => {
  const p = project(editingProjectId);
  if (p) { p.archived = !p.archived; save(); renderAll(); }
  $('#projectDialog').close();
});
$('#addProjectBtn').addEventListener('click', () => openProjectDialog(null));
$('#projectsList').addEventListener('click', (ev) => {
  const row = ev.target.closest('.project-row');
  if (row) openProjectDialog(row.dataset.id);
});

/* ---------- 6. INVOICE ---------- */
/*
  The invoice is built from tracked time, then kept as a draft you can edit freely:
  data.invoice = { client, number, date, due, from, billTo, notes, taxLabel, taxPct, entryIds, edited,
                   lines: [{ id, kind: 'item'|'detail', desc, qty, unit, rate }] }
  "detail" lines are the grey breakdown rows (no price), e.g. tasks covered by a retainer.
*/

function invoiceEntries() {
  const client = $('#invClient').value;
  const from = $('#invFrom').value ? fromDateInput($('#invFrom').value).setHours(0, 0, 0, 0) : 0;
  const to = $('#invTo').value ? fromDateInput($('#invTo').value).setHours(23, 59, 59, 999) : Infinity;
  const unbilledOnly = $('#invUnbilledOnly').checked;
  return data.entries.filter((e) => {
    const p = project(e.projectId);
    return p && p.client === client && e.start >= from && e.start <= to && (!unbilledOnly || !e.billed);
  });
}

function line(kind, desc, qty, unit, rate) { return { id: uid(), kind, desc, qty: round2(qty), unit, rate: round2(rate) }; }
const groupHours = (g) => [...g.tasks.values()].reduce((a, b) => a + hours(b), 0);

/** Turns tracked time into invoice lines, based on how each project and service is billed. */
function buildLines(entries, itemised = data.settings.invoiceDetail === 'itemised') {
  const lines = [];
  const byProject = new Map();
  for (const e of entries) {
    if (!byProject.has(e.projectId)) byProject.set(e.projectId, []);
    byProject.get(e.projectId).push(e);
  }
  for (const [pid, list] of byProject) {
    const p = project(pid);
    // group by service, then by task name
    const bySvc = new Map();
    for (const e of list) {
      const s = service(p, e.serviceId);
      if (!bySvc.has(s.id)) bySvc.set(s.id, { s, tasks: new Map(), rates: new Map() });
      const g = bySvc.get(s.id);
      const key = e.task + '\u0000' + rateOf(e); // same task at two different rates = two lines
      g.tasks.set(key, (g.tasks.get(key) || 0) + e.durationMs);
      g.rates.set(key, rateOf(e));
    }
    const groups = [...bySvc.values()];
    const flatSvcs = groups.filter((g) => g.s.type === 'flat');
    const hourlySvcs = groups.filter((g) => g.s.type === 'hourly');
    const name = (key) => key.split('\u0000')[0];
    const details = (g) => [...g.tasks].map(([k, ms]) => line('detail', name(k), hours(ms), 'hrs', 0));

    if (p.billing === 'hourly') {
      for (const g of hourlySvcs) {
        if (itemised) {
          for (const [k, ms] of g.tasks) lines.push(line('item', `${p.name}: ${g.s.name} (${name(k)})`, hours(ms), 'hrs', g.rates.get(k)));
        } else {
          // simple: one line per project + service (+ rate, if some tasks had their own rate)
          const byRate = new Map();
          for (const [k, ms] of g.tasks) byRate.set(g.rates.get(k), (byRate.get(g.rates.get(k)) || 0) + ms);
          for (const [rate, ms] of byRate) lines.push(line('item', `${p.name}: ${g.s.name}`, hours(ms), 'hrs', rate));
        }
      }
    } else {
      const totalH = hourlySvcs.reduce((s, g) => s + groupHours(g), 0);
      if (p.billing === 'retainer') {
        lines.push(line('item', `${p.name}: monthly retainer (${p.retainerHours}h included, ${round2(totalH)}h used)`, 1, 'month', p.retainerFee));
      } else {
        lines.push(line('item', `${p.name}: project fee`, 1, 'project', p.flatFee));
      }
      if (itemised) for (const g of hourlySvcs) lines.push(...details(g));
      if (p.billing === 'retainer' && totalH > p.retainerHours) {
        // extra hours are charged at the rate of the most-used hourly service
        const main = [...hourlySvcs].sort((a, b) => groupHours(b) - groupHours(a))[0];
        lines.push(line('item', `${p.name}: hours over retainer`, totalH - p.retainerHours, 'hrs', main.s.amount));
      }
    }
    for (const g of flatSvcs) {
      lines.push(line('item', `${p.name}: ${g.s.name}`, 1, 'item', Math.max(...g.rates.values())));
      if (itemised) lines.push(...details(g));
    }
  }
  return lines;
}

function buildInvoice() {
  const s = data.settings;
  const entries = invoiceEntries();
  const due = new Date(); due.setDate(due.getDate() + (+s.dueDays || 0));
  data.invoice = {
    client: $('#invClient').value,
    number: `INV-${String(s.invoiceCounter).padStart(4, '0')}`,
    date: dateInputValue(Date.now()),
    due: dateInputValue(due),
    from: [s.bizName, s.bizEmail, s.bizContact].filter(Boolean).join('\n'),
    billTo: $('#invClient').value,
    lines: buildLines(entries),
    notes: s.invoiceNotes,
    taxLabel: s.taxLabel || 'Tax',
    taxPct: +s.taxPct || 0,
    entryIds: entries.map((e) => e.id),
    edited: false,
  };
  save();
}

function invoiceTotals(inv) {
  const subtotal = inv.lines.filter((l) => l.kind === 'item').reduce((s, l) => s + (+l.qty || 0) * (+l.rate || 0), 0);
  const tax = subtotal * ((+inv.taxPct || 0) / 100);
  return { subtotal, tax, total: subtotal + tax };
}

function renderInvoice() {
  $('#invDetail').value = data.settings.invoiceDetail || 'summary';
  const sel = $('#invClient');
  const keep = data.invoice?.client || sel.value;
  sel.innerHTML = clients().map((c) => `<option>${esc(c)}</option>`).join('');
  if (keep && clients().includes(keep)) sel.value = keep;
  if (!clients().length) { $('#invoiceSheet').innerHTML = '<p class="empty">Add a project with a client first (Projects tab).</p>'; return; }
  if (!data.invoice || (!data.invoice.edited && data.invoice.client !== sel.value)) buildInvoice();
  const inv = data.invoice;
  const t = invoiceTotals(inv);
  const rows = inv.lines.map((l, i) => l.kind === 'detail' ? `
      <tr class="inv-sub" data-line="${l.id}">
        <td><input class="inv-field" data-k="desc" value="${esc(l.desc)}" aria-label="Breakdown line ${i + 1} description"></td>
        <td class="num"><input class="inv-field num" data-k="qty" type="number" step="0.01" value="${l.qty}" aria-label="Breakdown line ${i + 1} hours"></td>
        <td class="num">${esc(l.unit)}</td><td></td><td></td>
        <td class="no-print"><button class="icon-btn small" data-del-line aria-label="Remove breakdown line ${i + 1}">✕</button></td>
      </tr>` : `
      <tr data-line="${l.id}">
        <td><input class="inv-field" data-k="desc" value="${esc(l.desc)}" placeholder="Describe the work" aria-label="Line ${i + 1} description"></td>
        <td class="num"><input class="inv-field num" data-k="qty" type="number" step="0.01" value="${l.qty}" aria-label="Line ${i + 1} quantity"></td>
        <td class="num"><input class="inv-field unit" data-k="unit" value="${esc(l.unit)}" aria-label="Line ${i + 1} unit"></td>
        <td class="num"><input class="inv-field num" data-k="rate" type="number" step="0.01" value="${l.rate}" aria-label="Line ${i + 1} rate"></td>
        <td class="num" data-amount>${money((+l.qty || 0) * (+l.rate || 0))}</td>
        <td class="no-print"><button class="icon-btn small" data-del-line aria-label="Remove line ${i + 1}">✕</button></td>
      </tr>`).join('');

  $('#invoiceSheet').innerHTML = `
    <div class="inv-head">
      <div>
        <h1>Invoice</h1>
        <div class="inv-meta">
          <label>Number <input class="inv-field" data-inv="number" value="${esc(inv.number)}"></label>
          <label>Date <input class="inv-field" type="date" data-inv="date" value="${esc(inv.date)}"></label>
          <label>Due <input class="inv-field" type="date" data-inv="due" value="${esc(inv.due)}"></label>
        </div>
      </div>
      <label class="inv-from">From <textarea class="inv-field" data-inv="from" rows="3" placeholder="Your name (set it once in Settings)">${esc(inv.from)}</textarea></label>
    </div>
    <label class="inv-billto">Bill to <textarea class="inv-field" data-inv="billTo" rows="2">${esc(inv.billTo)}</textarea></label>
    <table class="inv-table">
      <thead><tr><th>Description</th><th class="num">Qty</th><th class="num">Unit</th><th class="num">Rate</th><th class="num">Amount</th><th class="no-print"><span class="visually-hidden">Remove</span></th></tr></thead>
      <tbody>${rows || '<tr><td colspan="6" class="empty">No tracked time for these dates. Add your own lines below.</td></tr>'}</tbody>
    </table>
    <div class="panel-actions no-print">
      <button class="btn-small" data-add-line="item">+ Line with a price</button>
      <button class="btn-small" data-add-line="detail">+ Breakdown note</button>
    </div>
    <table class="inv-table inv-totals">
      <tr><td>Subtotal</td><td class="num" data-total="subtotal">${money(t.subtotal)}</td></tr>
      <tr><td><input class="inv-field tax-label" data-inv="taxLabel" value="${esc(inv.taxLabel)}" aria-label="Tax name">
        <input class="inv-field num tax-pct" data-inv="taxPct" type="number" step="0.01" min="0" value="${inv.taxPct}" aria-label="Tax percent">%</td>
        <td class="num" data-total="tax">${money(t.tax)}</td></tr>
      <tr class="grand"><td>Total</td><td class="num" data-total="total">${money(t.total)}</td></tr>
    </table>
    <label class="inv-notes">Notes <textarea class="inv-field" data-inv="notes" rows="3" placeholder="Payment instructions, thank-you note...">${esc(inv.notes)}</textarea></label>`;
  $('#markBilledBtn').disabled = !inv.entryIds.length;
}

function refreshInvoiceTotals() {
  const t = invoiceTotals(data.invoice);
  $('[data-total=subtotal]').textContent = money(t.subtotal);
  $('[data-total=tax]').textContent = money(t.tax);
  $('[data-total=total]').textContent = money(t.total);
}

// Typing in the invoice edits the draft directly (no re-render, so you keep your place).
$('#invoiceSheet').addEventListener('input', (ev) => {
  const inv = data.invoice; if (!inv) return;
  const el = ev.target;
  if (el.dataset.inv) inv[el.dataset.inv] = el.type === 'number' ? +el.value : el.value;
  const row = el.closest('[data-line]');
  if (row && el.dataset.k) {
    const l = inv.lines.find((x) => x.id === row.dataset.line);
    l[el.dataset.k] = el.type === 'number' ? +el.value : el.value;
    const amt = $('[data-amount]', row);
    if (amt) amt.textContent = money((+l.qty || 0) * (+l.rate || 0));
  }
  inv.edited = true;
  refreshInvoiceTotals(); save();
});
$('#invoiceSheet').addEventListener('click', (ev) => {
  const inv = data.invoice;
  const del = ev.target.closest('[data-del-line]');
  if (del) { inv.lines = inv.lines.filter((l) => l.id !== del.closest('[data-line]').dataset.line); inv.edited = true; save(); renderInvoice(); return; }
  const add = ev.target.closest('[data-add-line]');
  if (add) {
    inv.lines.push(add.dataset.addLine === 'item' ? line('item', '', 1, 'item', 0) : line('detail', '', 0, 'hrs', 0));
    inv.edited = true; save(); renderInvoice();
    $$('#invoiceSheet [data-line]').pop()?.querySelector('input')?.focus();
  }
});

function maybeRebuild() {
  if (data.invoice?.edited && !confirm('Rebuild the invoice from tracked time? Your edits to this invoice will be replaced.')) return;
  buildInvoice(); renderInvoice();
}
$('#invDetail').addEventListener('change', (ev) => { data.settings.invoiceDetail = ev.target.value; save(); });
['#invClient', '#invFrom', '#invTo', '#invUnbilledOnly', '#invDetail'].forEach((id) => $(id).addEventListener('change', maybeRebuild));
$('#rebuildInvoiceBtn').addEventListener('click', maybeRebuild);
$('#printInvoiceBtn').addEventListener('click', () => window.print());
$('#markBilledBtn').addEventListener('click', () => {
  const ids = data.invoice?.entryIds || [];
  if (!ids.length || !confirm(`Mark ${ids.length} time entries as billed and move to the next invoice number?`)) return;
  data.entries.forEach((e) => { if (ids.includes(e.id)) e.billed = true; });
  data.settings.invoiceCounter = (+data.settings.invoiceCounter || 1) + 1;
  data.invoice = null;
  save(); renderAll();
});

/* ---------- 7. SETTINGS & BACKUPS ---------- */

function renderSettings() {
  for (const el of $$('[data-setting-bool]')) el.checked = !!data.settings[el.dataset.settingBool];
  for (const el of $$('[data-setting]')) {
    if (document.activeElement !== el) el.value = data.settings[el.dataset.setting] ?? '';
  }
}
for (const el of $$('[data-setting]')) {
  el.addEventListener('change', () => {
    let v = el.hasAttribute('data-number') ? +el.value || 0 : el.value.trim();
    if (el.dataset.setting === 'currency') v = (v || 'CAD').toUpperCase();
    data.settings[el.dataset.setting] = v;
    save(); renderAll();
  });
}

for (const el of $$('[data-setting-bool]')) {
  el.addEventListener('change', () => { data.settings[el.dataset.settingBool] = el.checked; save(); renderAll(); });
}

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$('#exportBtn').addEventListener('click', () => download(`designtime-backup-${dateInputValue(Date.now())}.json`, JSON.stringify(data, null, 2), 'application/json'));
$('#importInput').addEventListener('change', async (ev) => {
  const file = ev.target.files[0]; if (!file) return;
  try {
    const incoming = JSON.parse(await file.text());
    if (!incoming.projects || !incoming.entries) throw new Error('Not a designtime backup');
    if (!confirm('Replace everything in the app with this backup?')) return;
    data = migrate(incoming); save(); renderAll();
  } catch (e) { alert('That file could not be restored: ' + e.message); }
  ev.target.value = '';
});
$('#exportCsvBtn').addEventListener('click', () => {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Date', 'Client', 'Project', 'Service', 'Task', 'Hours', 'Billed', 'Notes'].join(',')];
  for (const e of data.entries) {
    const p = project(e.projectId);
    const s = service(p, e.serviceId);
    lines.push([dateInputValue(e.start), p?.client, p?.name, s?.name, e.task, hours(e.durationMs).toFixed(2), e.billed ? 'yes' : 'no', e.notes].map(q).join(','));
  }
  download(`designtime-time-${dateInputValue(Date.now())}.csv`, lines.join('\n'), 'text/csv');
});

/* ---------- 8. INSTALL + FLOATING MINI TIMER ---------- */

let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; $('#installBtn').hidden = false; });
$('#installBtn').addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; $('#installBtn').hidden = true;
});
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').then((reg) => reg.update());
  // When a new version of the app arrives, reload once so you're never stuck on an old copy.
  let reloaded = !navigator.serviceWorker.controller; // first visit: nothing old to replace
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded && !document.querySelector('dialog[open]')) { reloaded = true; location.reload(); }  }); // your timer survives a reload
}

// Mini timer that floats above Figma, Photoshop, etc. (Chrome & Edge "Document Picture-in-Picture").
let miniWin = null;
let miniTabsKey = ''; // so the task buttons are only redrawn when something about them changes
if ('documentPictureInPicture' in window) $('#popoutBtn').hidden = false;
$('#popoutBtn').addEventListener('click', async () => {
  if (miniWin) { miniWin.close(); return; }
  miniWin = await documentPictureInPicture.requestWindow({ width: 300, height: 340 });
  miniTabsKey = '';
  for (const sheet of document.styleSheets) {
    try {
      const style = miniWin.document.createElement('style');
      style.textContent = [...sheet.cssRules].map((r) => r.cssText).join('\n');
      miniWin.document.head.appendChild(style);
    } catch { /* ignore */ }
  }
  miniWin.document.title = 'Designtime';
  miniWin.document.body.style.margin = '0';
  miniWin.document.body.appendChild($('#miniTemplate').content.cloneNode(true));
  const d = miniWin.document;
  $('[data-mini=play]', d).addEventListener('click', play);
  $('[data-mini=stop]', d).addEventListener('click', () => stop());
  $('[data-mini=list]', d).addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-task]');
    if (!b) return;
    // pressing the running task pauses it; pressing any other task times it
    if (b.dataset.task === data.current.taskId && isRunning()) pause();
    else switchToTask(b.dataset.task, { start: true });
  });
  $('[data-mini=newform]', d).addEventListener('submit', (ev) => {
    ev.preventDefault();
    const input = $('[data-mini=newname]', d);
    const t = addTask(input.value.trim()); // a blank name is fine: "Untitled task", rename later
    input.value = '';
    switchToTask(t.id, { start: true });
  });
  miniWin.addEventListener('pagehide', () => { miniWin = null; });
  renderMini();
});
function renderMini() {
  if (!miniWin) return;
  const d = miniWin.document;
  const t = currentTask();
  const p = t ? project(t.projectId) : null;
  $('[data-mini=task]', d).innerHTML = t ? `${esc(t.name)}<small>${p ? esc(p.name) : ''}</small>` : 'No task yet';
  $('[data-mini=time]', d).textContent = clock(elapsed());
  const playBtn = $('[data-mini=play]', d);
  playBtn.textContent = isRunning() ? '❚❚' : '▶';
  playBtn.setAttribute('aria-label', isRunning() ? 'Pause timer' : 'Start timer');
  $('[data-mini=stop]', d).disabled = !hasTimer();
  const list = openTasks();
  const key = JSON.stringify([list.map((x) => [x.id, x.name]), data.current.taskId, isRunning()]);
  if (key !== miniTabsKey) {
    miniTabsKey = key;
    $('[data-mini=list]', d).innerHTML = list.map((x) => {
      const on = x.id === data.current.taskId;
      const running = on && isRunning();
      return `<li><button class="mini-row ${on ? 'is-active' : ''}" data-task="${x.id}" style="--task-color:${esc(project(x.projectId)?.color || '#999')}"
        aria-label="${running ? 'Pause' : 'Start timing'} ${esc(x.name)}">
        <span class="mini-row-icon" aria-hidden="true">${running ? '❚❚' : '▶'}</span>
        <span class="mini-row-name">${esc(x.name)}</span></button></li>`;
    }).join('') || '<li class="hint">No tasks yet. Add one below.</li>';
  }
}

/* ---------- 9. START-UP ---------- */

function showView(name) {
  $$('.tab').forEach((t) => {
    const on = t.dataset.view === name;
    t.classList.toggle('is-active', on);
    if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
  });
  $$('.view').forEach((v) => v.classList.toggle('is-active', v.id === 'view-' + name));
  renderAll();
}
document.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-view]');
  if (b) showView(b.dataset.view);
});

$('#playBtn').addEventListener('click', play);
$('#stopBtn').addEventListener('click', () => stop());
$('#discardBtn').addEventListener('click', discard);

// Keyboard on the Timer screen: Space = start/pause (when you're not typing or on a button)
document.addEventListener('keydown', (ev) => {
  if (ev.target.closest('input, textarea, select, dialog, button')) return;
  if (!$('#view-timer').classList.contains('is-active')) return;
  if (ev.code === 'Space') { ev.preventDefault(); play(); }
});

function renderAll() {
  if (!task(data.current.taskId) && openTasks().length) data.current.taskId = openTasks()[0].id;
  renderTimerControls();
  renderTodos();
  renderSession();
  renderEntries();
  renderProjects();
  renderClients();
  if ($('#view-invoice').classList.contains('is-active')) renderInvoice();
  renderSettings();
}

$('#invFrom').value = dateInputValue(startOf('month'));
$('#invTo').value = dateInputValue(Date.now());

renderAll();
setInterval(renderTimer, 1000);
