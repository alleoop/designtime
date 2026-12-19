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
  tasks also hold draftMs: time on a to-do that isn't in the time log yet
  current:  the active task { taskId, startedAt (null when paused) }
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
  for (const t of d.tasks) { if (t.done === undefined) t.done = false; if (t.draftMs === undefined) t.draftMs = 0; }
  // Version 3: a paused timer's time now lives on its task as draft time
  if (d.current.accumulatedMs > 0) {
    const t = d.tasks.find((x) => x.id === d.current.taskId);
    if (t) t.draftMs += d.current.accumulatedMs;
    d.current.accumulatedMs = 0;
  }
  if (d.session) d.session.active = false;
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
  // Version 3: briefs, links and notes belong to projects (a returning client can have many projects)
  for (const c of d.clients || []) {
    if (c.briefMoved) continue;
    c.briefMoved = true;
    if (!c.brief && !(c.links || []).length && !c.notes) continue;
    const p = d.projects.find((x) => x.client === c.name && !x.archived) || d.projects.find((x) => x.client === c.name);
    if (p && !p.brief && !(p.links || []).length) { p.brief = c.brief || ''; p.links = c.links || []; p.notes = p.notes || c.notes || ''; }
  }
  d.version = 3;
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

/* ---------- 3. ACTIVE TASK & TO-DO (drafts) ---------- */
/*
  How time works now:
  - Each task on the to-do list is a draft. Its time adds up in task.draftMs and does NOT show in the time log.
  - Ticking a task (or "Log all") moves its time into the time log as a finished entry.
*/

const isRunning = () => data.current.startedAt !== null;
const currentTask = () => task(data.current.taskId);
/** Time on a task so far (its saved draft time + the stretch running now). */
function taskMs(t) {
  if (!t) return 0;
  return (t.draftMs || 0) + (t.id === data.current.taskId && isRunning() ? Date.now() - data.current.startedAt : 0);
}
const elapsed = () => taskMs(currentTask());
const hasTimer = () => elapsed() > 0;

/** The drafts for the project on screen. */
/** Free flow mode: just work, and pick a client and project for each task later. */
const freeMode = () => data.settings.mode === 'free';
const projectTasks = () => (freeMode() ? openTasks() : openTasks().filter((t) => t.projectId === (currentProject()?.id ?? null)));
const clientTasks = projectTasks; // the mini window shows the same list

/** Adds a task to the to-do list (newest at the top). An empty name becomes "Untitled task". */
function addTask(name, projectId, serviceId, rate = null) {
  const p = project(projectId) || (freeMode() ? null : project(defaultProjectId()));
  const t = { id: uid(), name: name || 'Untitled task', projectId: p?.id || null, serviceId: serviceId || p?.services[0]?.id || null,
    rate, done: false, archived: false, draftMs: 0, createdAt: Date.now() };
  data.tasks.unshift(t);
  if (!isRunning()) data.current.taskId = t.id;
  return t;
}
function ensureTask() { return currentTask() || addTask($('#taskInput').value.trim()); }

function play() {
  if (isRunning()) return pause();
  const t = ensureTask();
  data.current.startedAt = Date.now();
  if (!t.firstStart) t.firstStart = data.current.startedAt;
  save(); renderAll();
}
function pause() {
  if (!isRunning()) return;
  const t = currentTask();
  if (t) t.draftMs = (t.draftMs || 0) + Date.now() - data.current.startedAt;
  data.current.startedAt = null;
  save(); renderAll();
}
/** Make a task the active one. Its time keeps adding up from where it was. */
function switchToTask(id, { start = false } = {}) {
  if (id !== data.current.taskId && isRunning()) pause();
  data.current.taskId = id;
  if (start && !isRunning()) play(); else { save(); renderAll(); }
}

/** Moves a draft into the time log. */
function logTask(id, { render = true } = {}) {
  const t = task(id);
  if (!t) return;
  if (t.id === data.current.taskId && isRunning()) {
    t.draftMs = (t.draftMs || 0) + Date.now() - data.current.startedAt;
    data.current.startedAt = null;
  }
  const ms = t.draftMs || 0;
  if (ms > 0) {
    data.entries.unshift({ id: uid(), taskId: t.id, task: t.name, projectId: t.projectId, serviceId: t.serviceId, rate: t.rate ?? null,
      start: t.firstStart || Date.now() - ms, durationMs: Math.max(ms, 1000), notes: '', billed: false, refs: [...(t.refs || [])], links: [...(t.links || [])] });
  }
  t.done = true; t.draftMs = 0; t.firstStart = null;
  if (data.current.taskId === t.id) data.current.taskId = null;
  if (render) { save(); renderAll(); }
}
function stop() { if (currentTask()) logTask(currentTask().id); }

function logAll() {
  const list = projectTasks().filter((t) => taskMs(t) > 0);
  if (!list.length) return;
  const total = list.reduce((s, t) => s + taskMs(t), 0);
  if (!confirm(`Log ${list.length} task${list.length === 1 ? '' : 's'} (${short(total)}) to the time log?`)) return;
  list.forEach((t) => logTask(t.id, { render: false }));
  save(); renderAll();
}

/* --- Active task box --- */
function renderTimer() {
  const ms = elapsed();
  $('#timeDisplay').textContent = clock(ms);
  const t = currentTask();
  if (t) $$(`[data-todo-time="${t.id}"]`).forEach((el) => { el.textContent = short(taskMs(t)); });
  const draftTotal = $('#draftTotal');
  if (draftTotal) draftTotal.textContent = short(projectTasks().reduce((s, x) => s + taskMs(x), 0));
  document.title = isRunning() ? `${clock(ms)} · ${t?.name || ''}` : 'Designtime';
  renderMini();
}
function renderTimerControls() {
  const t = currentTask();
  const running = isRunning();
  if (document.activeElement !== $('#taskInput')) $('#taskInput').value = t ? t.name : '';
  $('#playBtn').innerHTML = running ? '<span aria-hidden="true">❚❚</span> Pause' : `<span aria-hidden="true">▶</span> ${hasTimer() ? 'Resume' : 'Start'}`;
  $('#stopBtn').disabled = !t;
  $('.timer-card').classList.toggle('is-paused', hasTimer() && !running);
  const dot = $('#liveDot');
  const state = running ? 'Timer running' : 'Timer stopped';
  dot.className = 'live-dot' + (running ? ' is-running' : '');
  dot.setAttribute('aria-label', state); dot.title = state;
  const tp = project(t?.projectId);
  const cp = currentProject();
  $('#timerHint').textContent = !freeMode() && running && tp && cp && tp.id !== cp.id ? `This timer is for ${tp.name} (${tp.client}).` : '';
  renderRefs();
  renderTimer();
}
$('#taskInput').addEventListener('change', (ev) => {
  const name = ev.target.value.trim();
  const t = currentTask();
  if (t && name) t.name = name; else if (!t && name) addTask(name);
  save(); renderAll();
});
$('#taskInput').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') ev.target.blur(); });

/* --- To-do list (drafts) --- */
function assignHtml(t) {
  const p = project(t.projectId);
  const c = p ? clientByName(p.client) : null;
  const clients = data.clients.filter((x) => !x.archived || x.id === c?.id).sort((a, b) => a.name.localeCompare(b.name));
  const projects = c ? clientProjects(c).filter((x) => !x.archived || x.id === p?.id) : [];
  return `<div class="todo-assign">
    <label><span class="visually-hidden">Client for ${esc(t.name)}</span>
      <select data-assign-client="${t.id}">
        <option value="" ${c ? '' : 'selected'}>Pick a client</option>
        ${clients.map((x) => `<option value="${x.id}" ${x.id === c?.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}
      </select></label>
    <label><span class="visually-hidden">Project for ${esc(t.name)}</span>
      <select data-assign-project="${t.id}" ${c ? '' : 'disabled'}>
        ${c ? projects.map((x) => `<option value="${x.id}" ${x.id === p?.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('') : '<option>Then a project</option>'}
      </select></label>
  </div>`;
}
function todoHtml(t) {
  const on = t.id === data.current.taskId;
  const live = on && isRunning();
  return `<li class="todo ${on ? 'is-current' : ''}" style="--task-color:${esc(project(t.projectId)?.color || '#ccc')}">
    <input type="checkbox" class="todo-check" data-log="${t.id}" aria-label="Log ${esc(t.name)} to the time log" title="Log it">
    <button class="todo-main" data-select="${t.id}" aria-label="Make ${esc(t.name)} the active task">
      <span class="todo-name">${esc(t.name)}</span>
    </button>
    ${(t.refs?.length || 0) + (t.links?.length || 0) ? `<span class="todo-refs">${(t.refs?.length || 0) + (t.links?.length || 0)} ref${(t.refs?.length || 0) + (t.links?.length || 0) === 1 ? '' : 's'}</span>` : ''}
    <span class="todo-time" data-todo-time="${t.id}">${short(taskMs(t))}</span>
    <button class="todo-play ${live ? 'is-live' : ''}" data-play="${t.id}" aria-label="${live ? 'Pause' : 'Start timing'} ${esc(t.name)}">${live ? '❚❚' : '▶'}</button>
    <button class="todo-edit" data-edit-task="${t.id}" aria-label="Edit ${esc(t.name)}">Edit</button>
    <button class="todo-edit todo-remove" data-remove-task="${t.id}" aria-label="Remove ${esc(t.name)}">Remove</button>
    ${freeMode() ? assignHtml(t) : ''}
  </li>`;
}
function renderTodos() {
  const open = projectTasks();
  $('#todoList').innerHTML = open.map(todoHtml).join('');
  $('#todoEmpty').hidden = open.length > 0;
  const withTime = open.filter((t) => taskMs(t) > 0).length;
  $('#logAllBtn').hidden = !withTime;
  $('#logAllBtn').innerHTML = `✓ Log all to time log (<span id="draftTotal">${short(open.reduce((s, x) => s + taskMs(x), 0))}</span>)`;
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
  if (playBtn) {
    if (playBtn.dataset.play === data.current.taskId && isRunning()) pause();
    else switchToTask(playBtn.dataset.play, { start: true });
    return;
  }
  const sel = ev.target.closest('[data-select]');
  if (sel) { switchToTask(sel.dataset.select); return; }
  const ed = ev.target.closest('[data-edit-task]');
  if (ed) { openTaskDialog(ed.dataset.editTask); return; }
  const rm = ev.target.closest('[data-remove-task]');
  if (rm) removeTask(rm.dataset.removeTask);
});
/** Remove a task from the list (asks first, like the Delete button in the Edit pop-up). */
function removeTask(id) {
  const t = task(id);
  if (!t) return false;
  const ms = taskMs(t);
  if (!confirm(`Remove "${t.name}" from your list?${ms > 0 ? ` Its ${short(ms)} of untracked draft time will be lost.` : ''} Time already in the time log is kept.`)) return false;
  if (t.id === data.current.taskId && isRunning()) pause();
  t.archived = true;
  if (data.current.taskId === t.id) data.current.taskId = projectTasks()[0]?.id || null;
  save(); renderAll();
  return true;
}
$('#todoArea').addEventListener('change', (ev) => {
  const box = ev.target.closest('[data-log]');
  if (box && box.checked) logTask(box.dataset.log);
  const ac = ev.target.closest('[data-assign-client]');
  if (ac) {
    const t = task(ac.dataset.assignClient);
    const c = client(ac.value);
    const p = c ? (clientProjects(c).find((x) => !x.archived) || newProjectFor(c)) : null;
    t.projectId = p?.id || null; t.serviceId = p?.services[0]?.id || null; t.rate = null;
    save(); renderAll();
  }
  const ap = ev.target.closest('[data-assign-project]');
  if (ap) {
    const t = task(ap.dataset.assignProject);
    t.projectId = ap.value; t.serviceId = project(ap.value)?.services[0]?.id || null; t.rate = null;
    save(); renderAll();
  }
});
$('#logAllBtn').addEventListener('click', logAll);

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
  if (!t || !confirm(`Delete "${t.name}" from your list? Time already in the time log is kept.`)) return;
  if (t.id === data.current.taskId && isRunning()) pause();
  t.archived = true;
  if (data.current.taskId === t.id) data.current.taskId = projectTasks()[0]?.id || null;
  $('#taskDialog').close(); save(); renderAll();
});
$('#editTaskBtn').addEventListener('click', () => { const t = ensureTask(); save(); renderAll(); openTaskDialog(t.id); });

/* ---------- 3b. REFERENCE SCREENSHOTS ----------
   Pictures are big, so they're kept in the browser's file storage (IndexedDB), not with the rest of your data.
   A task (and the time log row it becomes) just remembers their ids in task.refs / entry.refs. */
const REF_DB = 'designtime-files';
let refDbPromise = null;
function refDb() {
  if (!refDbPromise) {
    refDbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(REF_DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('images');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return refDbPromise;
}
async function refStore(mode) { return (await refDb()).transaction('images', mode).objectStore('images'); }
async function putRef(id, blob) {
  const st = await refStore('readwrite');
  return new Promise((res, rej) => { const r = st.put(blob, id); r.onsuccess = res; r.onerror = () => rej(r.error); });
}
const refUrls = new Map();
async function refUrl(id) {
  if (refUrls.has(id)) return refUrls.get(id);
  const st = await refStore('readonly');
  const blob = await new Promise((res) => { const r = st.get(id); r.onsuccess = () => res(r.result); r.onerror = () => res(null); });
  const url = blob ? URL.createObjectURL(blob) : '';
  refUrls.set(id, url);
  return url;
}
async function deleteRef(id) {
  // only delete the picture once nothing points at it any more
  if (data.tasks.some((t) => !t.archived && (t.refs || []).includes(id)) || data.entries.some((e) => (e.refs || []).includes(id))) return;
  const st = await refStore('readwrite');
  st.delete(id);
  if (refUrls.get(id)) URL.revokeObjectURL(refUrls.get(id));
  refUrls.delete(id);
}
/** Shrinks a picture to at most 1600px wide so it doesn't fill up the computer. */
async function shrinkImage(file) {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const cv = document.createElement('canvas');
    cv.width = Math.round(bmp.width * scale); cv.height = Math.round(bmp.height * scale);
    cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
    return await new Promise((res) => cv.toBlob((b) => res(b || file), 'image/jpeg', 0.85));
  } catch { return file; }
}
async function addRefs(files) {
  const imgs = [...files].filter((f) => f.type.startsWith('image/'));
  if (!imgs.length) return;
  const t = ensureTask();
  t.refs = t.refs || [];
  for (const f of imgs) {
    const id = uid();
    await putRef(id, await shrinkImage(f));
    t.refs.push(id);
  }
  save(); renderAll();
}
/** Fills in <img data-ref-img="id"> pictures once they've loaded from storage. */
function hydrateRefs(root = document) {
  $$('img[data-ref-img]', root).forEach(async (img) => {
    if (img.getAttribute('src')) return;
    const url = await refUrl(img.dataset.refImg);
    if (url) img.src = url; else img.closest('.ref-thumb')?.classList.add('is-missing');
  });
}
function refThumbsHtml(ids, owner, label) {
  return ids.map((id, i) => `<button type="button" class="ref-thumb" data-ref-open="${id}" data-ref-owner="${owner}"
    aria-label="Open reference ${i + 1} for ${esc(label)}"><img data-ref-img="${id}" alt=""></button>`).join('');
}
/** Links: a web address with an optional name. Shown as the site name if there's no name. */
function refLinksHtml(links, owner) {
  return links.map((l, i) => {
    const href = safeUrl(l.url);
    if (!href) return '';
    const text = l.label || new URL(href).hostname.replace(/^www\./, '');
    return `<span class="ref-link"><a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(text)} ↗</a>${owner ? `<button type="button" class="ref-link-x" data-link-remove="${i}" aria-label="Remove link ${esc(text)}">✕</button>` : ''}</span>`;
  }).join('');
}
function renderRefs() {
  const t = currentTask();
  const ids = t?.refs || [];
  $('#refList').innerHTML = refThumbsHtml(ids, `task:${t?.id || ''}`, t?.name || 'this task');
  $('#refLinks').innerHTML = refLinksHtml(t?.links || [], true);
  $('#refEmpty').hidden = ids.length > 0 || (t?.links || []).length > 0;
  hydrateRefs($('#refList'));
}
$('#refInput').addEventListener('change', async (ev) => { await addRefs(ev.target.files); ev.target.value = ''; });
// Paste a screenshot anywhere on the Timer page (when you're not typing in a box)
document.addEventListener('paste', (ev) => {
  if (!$('#view-timer').classList.contains('is-active')) return;
  const files = [...(ev.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
  if (!files.length) return;
  ev.preventDefault();
  addRefs(files);
});
$('#refLinkForm').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const input = $('#refLinkInput');
  const href = /^\S+\.\S+$/.test(input.value.trim()) ? safeUrl(input.value) : '';
  if (!href) { input.setCustomValidity('Paste a web link, like figma.com/file/…'); input.reportValidity(); return; }
  const t = ensureTask();
  t.links = [...(t.links || []), { url: input.value.trim(), label: '' }];
  input.value = '';
  save(); renderAll();
});
$('#refLinkInput').addEventListener('input', (ev) => ev.target.setCustomValidity(''));
$('#refLinks').addEventListener('click', (ev) => {
  const x = ev.target.closest('[data-link-remove]');
  const t = currentTask();
  if (!x || !t || !confirm('Remove this link?')) return;
  t.links.splice(+x.dataset.linkRemove, 1);
  save(); renderAll();
});
const refsBox = $('#refsBox');
refsBox.addEventListener('dragover', (ev) => { ev.preventDefault(); refsBox.classList.add('is-drop'); });
refsBox.addEventListener('dragleave', () => refsBox.classList.remove('is-drop'));
refsBox.addEventListener('drop', (ev) => { ev.preventDefault(); refsBox.classList.remove('is-drop'); addRefs(ev.dataTransfer.files); });

// Big view of a picture, with Remove (asks first)
let viewing = null;
document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-ref-open]');
  if (!b) return;
  viewing = { id: b.dataset.refOpen, owner: b.dataset.refOwner };
  $('#refViewerImg').src = await refUrl(viewing.id);
  $('#refViewer').showModal();
});
$('#refRemoveBtn').addEventListener('click', () => {
  if (!viewing || !confirm('Remove this reference picture?')) return;
  const [kind, id] = viewing.owner.split(':');
  const holder = kind === 'task' ? task(id) : data.entries.find((e) => e.id === id);
  if (holder) holder.refs = (holder.refs || []).filter((x) => x !== viewing.id);
  save();
  deleteRef(viewing.id);
  $('#refViewer').close();
  viewing = null;
  renderAll();
});

/* ---------- 4. TIME LOGGED (finished tasks, with billed switches) ---------- */

function renderEntries() {
  const cp = currentProject();
  const list = data.entries.filter((e) => freeMode() || e.projectId === (cp?.id ?? null)).sort((a, b) => (b.start + b.durationMs) - (a.start + a.durationMs));
  const total = list.reduce((s, e) => s + e.durationMs, 0);
  const unbilled = list.filter((e) => !e.billed).reduce((s, e) => s + e.durationMs, 0);
  $('#entriesTotals').textContent = list.length ? `${short(total)} logged · ${short(unbilled)} not billed yet` : '';
  $('#entriesEmpty').hidden = list.length > 0;
  $('#invoiceCta').hidden = !unbilled;
  $('#entriesList').innerHTML = list.map((e) => {
    const s = service(project(e.projectId), e.serviceId);
    return `<li class="entry" data-id="${e.id}" style="--task-color:${esc(project(e.projectId)?.color || '#ccc')}">
      <button class="entry-main" data-edit="${e.id}" aria-label="Edit ${esc(e.task)}, ${short(e.durationMs)}">
        <span class="entry-task">${esc(e.task)}</span>
        <span class="entry-meta">${freeMode() ? (project(e.projectId) ? esc(project(e.projectId).client) + ' · ' + esc(project(e.projectId).name) : 'No project yet: tap to pick one') + ' · ' : (s ? esc(s.name) + ' · ' : '')}${prettyDate(e.start)}</span>
      </button>
      <span class="entry-time">${short(e.durationMs)}</span>
      <button class="bill-toggle ${e.billed ? 'is-on' : ''}" role="switch" aria-checked="${e.billed}" data-bill="${e.id}"
        aria-label="Billed: ${esc(e.task)}">
        <span class="bill-track" aria-hidden="true"><span class="bill-knob"></span></span>
        <span class="bill-text" aria-hidden="true">${e.billed ? 'Billed' : 'Unbilled'}</span>
      </button>
      ${e.refs?.length || e.links?.length ? `<div class="entry-refs">${refThumbsHtml(e.refs || [], `entry:${e.id}`, e.task)}${refLinksHtml(e.links || [], false)}</div>` : ''}
    </li>`;
  }).join('');
  hydrateRefs($('#entriesList'));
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
$('#invoiceCta').addEventListener('click', () => {
  const c = currentClient();
  data.invoice = null;
  showView('invoice');
  if (c) $('#invClient').value = c.name;
  buildInvoice(); renderInvoice();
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

/* ---------- 4b. CLIENT & PROJECT BOXES (top of the Timer page) ---------- */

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


function currentClient() {
  const c = client(data.settings.clientId);
  if (c && !c.archived) return c;
  return data.clients.filter((x) => !x.archived).sort((a, b) => a.name.localeCompare(b.name))[0] || null;
}
function currentProject() {
  const c = currentClient();
  if (!c) return null;
  const p = project(data.settings.projectId);
  if (p && !p.archived && p.client === c.name) return p;
  return clientProjects(c).find((x) => !x.archived) || null;
}
function newProjectFor(c, name = 'Main project') {
  const p = { id: uid(), name, client: c.name, color: '#7c3aed', billing: 'hourly', retainerFee: 0, retainerHours: 0, flatFee: 0,
    archived: false, brief: '', links: [], notes: '', services: [{ id: uid(), name: 'Design', type: 'hourly', amount: data.settings.defaultRate || 0 }] };
  data.projects.push(p);
  return p;
}
/** Where a new task goes: the project on screen (one is made if the client has none yet). */
function defaultProjectId() {
  const p = currentProject();
  if (p) return p.id;
  const c = currentClient();
  if (!c) return activeProjects()[0]?.id;
  const np = newProjectFor(c);
  data.settings.projectId = np.id;
  return np.id;
}

function afterPick() {
  if (!isRunning()) data.current.taskId = projectTasks()[0]?.id || null; // a running timer keeps running
  if (data.invoice && !data.invoice.edited) data.invoice = null;
  save(); renderAll();
}
function pickClient(id) {
  data.settings.clientId = id;
  data.settings.projectId = null;
  afterPick();
}
function pickProject(id) { data.settings.projectId = id; afterPick(); }

// Both boxes start folded when the page opens.
let clientOpen = false, projectOpen = false;

function newClient() {
  let name = 'New client', n = 2;
  while (clientByName(name)) name = `New client ${n++}`;
  const c = ensureClient(name);
  clientOpen = true;
  pickClient(c.id);
  showView('timer');
  $('#cName').focus(); $('#cName').select();
}
function newProject() {
  const c = currentClient();
  if (!c) return newClient();
  const taken = new Set(clientProjects(c).map((p) => p.name));
  let name = 'New project', n = 2;
  while (taken.has(name)) name = `New project ${n++}`;
  const p = newProjectFor(c, name);
  projectOpen = true;
  pickProject(p.id);
  $('#pName').focus(); $('#pName').select();
}

function linkRowHtml(l = { label: '', url: '' }) {
  const href = safeUrl(l.url);
  return `<div class="link-row">
    <label>Name <input type="text" data-link="label" value="${esc(l.label)}" maxlength="60" placeholder="Brand guidelines"></label>
    <label>Link <input type="text" data-link="url" value="${esc(l.url)}" maxlength="500" placeholder="Paste a Drive, Dropbox or Figma link"></label>
    <a class="btn-small link-open" data-link-open href="${esc(href || '#')}" target="_blank" rel="noopener noreferrer" ${href ? '' : 'hidden'}>Open</a>
    <button type="button" class="icon-btn small" data-remove-link aria-label="Remove this link">✕</button>
  </div>`;
}
function setArrow(btn, open, what) {
  btn.setAttribute('aria-expanded', open);
  btn.setAttribute('aria-label', `${open ? 'Hide' : 'Show'} ${what}`);
  btn.title = `${open ? 'Hide' : 'Show'} ${what}`;
  btn.classList.toggle('is-open', open);
}

let builtClientId = null, builtProjectId = null; // whose details are in the boxes (so typing is never interrupted)
function renderBars() {
  const free = freeMode();
  $$('[data-mode]').forEach((b) => { const on = b.dataset.mode === (free ? 'free' : 'organized'); b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', on); });
  $('#modeHint').textContent = free ? 'Just start working. Pick a client and project for each task later.' : 'Pick a client and project first, then time your tasks.';
  $('.pick-row').hidden = free;
  const c = currentClient();
  const p = currentProject();
  // client menu
  const cs = $('#clientSelect');
  if (document.activeElement !== cs) {
    cs.innerHTML = data.clients.filter((x) => !x.archived).sort((a, b) => a.name.localeCompare(b.name))
      .map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('') + '<option value="__new">+ New client…</option>';
    cs.value = c ? c.id : '__new';
  }
  $('#clientInfo').hidden = !(clientOpen && c);
  setArrow($('#clientToggle'), clientOpen && !!c, 'client profile');
  $('#clientToggle').hidden = !c;
  $('#clientSummary').textContent = c && !clientOpen ? [c.contactName, c.email].filter(Boolean).join(' · ') : '';
  if (c && (builtClientId !== c.id)) {
    builtClientId = c.id;
    ['name', 'contactName', 'email'].forEach((k) => { $(`#clientInfo [data-cfield=${k}]`).value = c[k] || ''; });
    $('#cNameMsg').textContent = '';
  }
  // project menu
  const ps = $('#projectSelect');
  if (document.activeElement !== ps) {
    const list = c ? clientProjects(c).filter((x) => !x.archived) : [];
    ps.innerHTML = (list.length ? list.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('') : '<option value="">No project yet</option>')
      + '<option value="__new">+ New project…</option>';
    ps.value = p ? p.id : '';
  }
  $('#projectInfo').hidden = !(projectOpen && p);
  setArrow($('#projectToggle'), projectOpen && !!p, 'project brief and links');
  $('#projectToggle').hidden = !p;
  const links = (p?.links || []).filter((l) => safeUrl(l.url));
  const first = (p?.brief || '').split('\n').find((x) => x.trim()) || '';
  $('#projectSummary').textContent = !p || projectOpen ? '' : [first.length > 60 ? first.slice(0, 60) + '…' : first,
    links.length ? `${links.length} link${links.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ') || 'No brief yet';
  if (p) {
    const s = p.services[0];
    $('#projectBilling').textContent = `${BILLING_LABEL[p.billing]}${s ? ` · ${s.name} ${s.type === 'flat' ? money(s.amount) + ' flat' : money(s.amount) + '/h'}` : ''}${p.services.length > 1 ? ` + ${p.services.length - 1} more` : ''}`;
  }
  if (p && (builtProjectId !== p.id)) {
    builtProjectId = p.id;
    ['name', 'brief', 'notes'].forEach((k) => { $(`#projectInfo [data-pfield=${k}]`).value = p[k] || ''; });
    $('#projectLinks').innerHTML = (p.links?.length ? p.links : [{ label: '', url: '' }]).map(linkRowHtml).join('');
  }
}

$('#clientSelect').addEventListener('change', (ev) => (ev.target.value === '__new' ? newClient() : pickClient(ev.target.value)));
$('#projectSelect').addEventListener('change', (ev) => {
  if (ev.target.value === '__new') return void newProject();
  if (ev.target.value) pickProject(ev.target.value);
});
$$('[data-mode]').forEach((b) => b.addEventListener('click', () => {
  data.settings.mode = b.dataset.mode;
  if (!isRunning() && !freeMode()) data.current.taskId = projectTasks()[0]?.id || null;
  save(); renderAll();
}));
$('#clientToggle').addEventListener('click', () => { clientOpen = !clientOpen; renderBars(); });
$('#projectToggle').addEventListener('click', () => { projectOpen = !projectOpen; renderBars(); });
$('#editRatesBtn').addEventListener('click', () => { const p = currentProject(); if (p) openProjectDialog(p.id); });

$('#clientInfo').addEventListener('input', (ev) => {
  const c = currentClient();
  const f = ev.target.dataset.cfield;
  if (!c || !f) return;
  if (f !== 'name') { c[f] = ev.target.value; save(); return; }
  const name = ev.target.value.trim();
  const clash = clientByName(name);
  const msg = !name ? 'Give this client a name.' : (clash && clash.id !== c.id ? `You already have a client called ${clash.name}.` : '');
  $('#cNameMsg').textContent = msg;
  if (msg) return;
  data.projects.forEach((p) => { if (p.client === c.name) p.client = name; }); // renaming a client renames it on its projects
  if (data.invoice?.client === c.name) data.invoice.client = name;
  c.name = name;
  const opt = $(`#clientSelect option[value="${c.id}"]`);
  if (opt) opt.textContent = name;
  save();
});
$('#clientInfo').addEventListener('change', (ev) => {
  if (ev.target.dataset.cfield !== 'name') return;
  ev.target.value = currentClient()?.name || '';
  $('#cNameMsg').textContent = '';
  renderAll();
});

function saveLinks(p) {
  p.links = $$('#projectLinks .link-row').map((row) => ({ label: $('[data-link=label]', row).value.trim(), url: $('[data-link=url]', row).value.trim() })).filter((l) => l.url || l.label);
  save();
}
$('#projectInfo').addEventListener('input', (ev) => {
  const p = currentProject();
  if (!p) return;
  const f = ev.target.dataset.pfield;
  if (f) {
    p[f] = f === 'name' ? (ev.target.value.trim() || p.name) : ev.target.value;
    if (f === 'name') { const opt = $(`#projectSelect option[value="${p.id}"]`); if (opt) opt.textContent = p.name; }
    save();
  } else if (ev.target.dataset.link) {
    const row = ev.target.closest('.link-row');
    const href = safeUrl($('[data-link=url]', row).value);
    const a = $('[data-link-open]', row);
    a.hidden = !href; a.href = href || '#';
    saveLinks(p);
  }
});
$('#projectInfo').addEventListener('change', (ev) => { if (ev.target.dataset.pfield === 'name') renderProjects(); });
$('#projectInfo').addEventListener('click', (ev) => {
  const p = currentProject();
  if (!p) return;
  if (ev.target.closest('#addLinkBtn')) {
    $('#projectLinks').insertAdjacentHTML('beforeend', linkRowHtml());
    $('#projectLinks .link-row:last-child input').focus();
    return;
  }
  const rm = ev.target.closest('[data-remove-link]');
  if (rm) { rm.closest('.link-row').remove(); saveLinks(p); }
});

/* --- Clients tab: an archive of everyone you've worked with --- */
const openCards = new Set(); // client cards that are opened up to show their projects
function clientProjectsHtml(x) {
  const projects = clientProjects(x).sort((a, b) => a.archived - b.archived || a.name.localeCompare(b.name));
  if (!projects.length) return '<p class="hint">No projects yet.</p>';
  return `<ul class="card-projects">${projects.map((p) => {
    const es = data.entries.filter((e) => e.projectId === p.id);
    const ms = es.reduce((s, e) => s + e.durationMs, 0);
    const unbilled = es.filter((e) => !e.billed).reduce((s, e) => s + e.durationMs, 0);
    const links = (p.links || []).filter((l) => safeUrl(l.url));
    return `<li class="card-project" style="--task-color:${esc(p.color)}">
      <div class="card-project-head">
        <span class="entry-task">${esc(p.name)}${p.archived ? ' <span class="entry-meta">· finished</span>' : ''}</span>
        ${!x.archived && !p.archived ? `<button class="btn-small" data-work-project="${p.id}">Start working</button>` : ''}
      </div>
      <span class="entry-meta">${BILLING_LABEL[p.billing]} · ${short(ms)} tracked${unbilled ? ` · ${short(unbilled)} not billed yet` : ''}</span>
      ${p.brief ? `<p class="brief">${esc(p.brief)}</p>` : ''}
      ${links.length ? `<ul class="link-list">${links.map((l) => `<li><a href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener noreferrer">${esc(l.label || l.url)}</a></li>`).join('')}</ul>` : ''}
      ${p.notes ? `<p class="entry-meta">${esc(p.notes)}</p>` : ''}
    </li>`;
  }).join('')}</ul>`;
}
function clientCardHtml(x) {
  const entries = clientEntries(x);
  const unbilled = entries.filter((e) => !e.billed).reduce((s, e) => s + e.durationMs, 0);
  const total = entries.reduce((s, e) => s + e.durationMs, 0);
  const projects = clientProjects(x);
  const last = entries.reduce((m, e) => Math.max(m, e.start), 0);
  const open = openCards.has(x.id);
  return `<li class="client-card ${open ? 'is-open' : ''}">
    <button class="client-card-head" data-toggle-card="${x.id}" aria-expanded="${open}">
      <span class="client-name">${esc(x.name)}</span>
      <span class="arrow-mini" aria-hidden="true">${open ? '▴' : '▾'}</span>
    </button>
    <span class="entry-meta">${[x.contactName, x.email].filter(Boolean).map(esc).join(' · ') || 'No contact saved'}</span>
    <span class="entry-meta">${projects.length} project${projects.length === 1 ? '' : 's'} · ${short(total)} tracked${last ? ' · last worked ' + prettyDate(last) : ''}</span>
    <span class="client-unbilled ${unbilled ? '' : 'is-zero'}">${unbilled ? short(unbilled) + ' not billed yet' : 'All billed'}</span>
    ${open ? clientProjectsHtml(x) : ''}
    <span class="card-actions">
      ${x.archived
        ? `<button class="btn-small" data-restore-client="${x.id}">Restore</button>`
        : `<button class="btn-small btn-primary-small" data-open-client="${x.id}">Start working</button>
           <button class="btn-link btn-link-muted" data-archive-client="${x.id}">Archive</button>`}
    </span>
  </li>`;
}
function renderClients() {
  renderBars();
  const byName = (a, b) => a.name.localeCompare(b.name);
  const active = data.clients.filter((c) => !c.archived).sort(byName);
  const archived = data.clients.filter((c) => c.archived).sort(byName);
  $('#clientsList').innerHTML = active.map(clientCardHtml).join('') || '<li class="hint">No clients yet. Add one from the Client menu on the Timer page.</li>';
  $('#archivedClientsWrap').hidden = !archived.length;
  $('#archivedClientsCount').textContent = archived.length;
  $('#archivedClientsList').innerHTML = archived.map(clientCardHtml).join('');
}
$('#view-clients').addEventListener('click', (ev) => {
  const tg = ev.target.closest('[data-toggle-card]');
  if (tg) {
    const id = tg.dataset.toggleCard;
    if (openCards.has(id)) openCards.delete(id); else openCards.add(id);
    renderClients(); $(`[data-toggle-card="${id}"]`)?.focus(); return;
  }
  const wp = ev.target.closest('[data-work-project]');
  if (wp) {
    const p = project(wp.dataset.workProject);
    data.settings.clientId = clientByName(p.client)?.id || null;
    pickProject(p.id); showView('timer'); return;
  }
  const o = ev.target.closest('[data-open-client]');
  if (o) { pickClient(o.dataset.openClient); showView('timer'); return; }
  const a = ev.target.closest('[data-archive-client]');
  if (a) {
    const c = client(a.dataset.archiveClient);
    if (!confirm(`Archive ${c.name}? Their projects and time stay; they just leave the Client menu. You can restore them here.`)) return;
    c.archived = true;
    if (data.settings.clientId === c.id) data.settings.clientId = null;
    save(); renderAll(); return;
  }
  const r = ev.target.closest('[data-restore-client]');
  if (r) { client(r.dataset.restoreClient).archived = false; save(); renderAll(); }
});
$('#newClientBtn').addEventListener('click', newClient);

/* ---------- 5. PROJECTS & SERVICES ---------- */

function monthMs(projectId) {
  const from = startOf('month');
  return data.entries.filter((e) => e.projectId === projectId && e.start >= from).reduce((s, e) => s + e.durationMs, 0);
}

const BILLING_LABEL = { hourly: 'Hourly', retainer: 'Monthly retainer', flat: 'Flat fee' };

function renderProjects() {
  const list = [...data.projects].sort((a, b) => a.archived - b.archived || a.client.localeCompare(b.client));
  const rowHtml = (p) => {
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
        <span class="entry-meta"><strong>${BILLING_LABEL[p.billing]}</strong> · ${detail}${p.archived ? ' · finished' : ''}</span>
        <span class="entry-meta">Services: ${services}</span>${meter}
      </span>
    </button></li>`;
  };
  $('#projectsList').innerHTML = list.filter((p) => !p.archived).map(rowHtml).join('') || '<li class="hint">No active projects.</li>';
  const fin = list.filter((p) => p.archived);
  $('#finishedWrap').hidden = !fin.length;
  $('#finishedCount').textContent = fin.length;
  $('#finishedProjectsList').innerHTML = fin.map(rowHtml).join('');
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
  $('#archiveProjectBtn').textContent = p && p.archived ? 'Move back to active' : 'Mark as finished';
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
  builtProjectId = null; // refresh the project box with what was saved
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
$('#addProjectBtn').addEventListener('click', () => { openProjectDialog(null); $('#projectForm').client.value = currentClient()?.name || ''; });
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
  return data.entries.filter((e) => {
    const p = project(e.projectId);
    return p && p.client === client && e.start >= from && e.start <= to && (e.billed ? $('#invIncBilled').checked : $('#invIncUnbilled').checked);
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
  const keep = data.invoice?.client || currentClient()?.name || sel.value;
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
  $('#rebuildInvoiceBtn').hidden = !inv.edited;
  $('#printInvoiceBtn').disabled = !inv.lines.length;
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
  inv.edited = true; $('#rebuildInvoiceBtn').hidden = false;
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
  if (data.invoice?.edited && !data.invoice.sent && !confirm('Undo your edits and fill the invoice from your tracked time again?')) return;
  $('#billedNote').hidden = true;
  buildInvoice(); renderInvoice();
}
$('#invDetail').addEventListener('change', (ev) => { data.settings.invoiceDetail = ev.target.value; save(); });
['#invClient', '#invFrom', '#invTo', '#invDetail', '#invIncUnbilled', '#invIncBilled'].forEach((id) => $(id).addEventListener('change', maybeRebuild));
$('#rebuildInvoiceBtn').addEventListener('click', maybeRebuild);
// Save as PDF / Print: afterwards the time on this invoice counts as billed (with an Undo), so it's never billed twice.
let lastBilled = null;
$('#printInvoiceBtn').addEventListener('click', () => {
  const inv = data.invoice;
  if (!inv) return;
  window.print();
  if (inv.sent) return; // printing the same invoice again doesn't bill anything twice
  const ids = inv.entryIds.filter((id) => data.entries.find((x) => x.id === id && !x.billed));
  lastBilled = { ids, counter: data.settings.invoiceCounter, invoice: inv };
  data.entries.forEach((x) => { if (ids.includes(x.id)) x.billed = true; });
  data.settings.invoiceCounter = (+data.settings.invoiceCounter || 1) + 1;
  inv.sent = true;
  save(); renderAll();
  const ms = data.entries.filter((x) => ids.includes(x.id)).reduce((s2, x) => s2 + x.durationMs, 0);
  $('#billedNoteText').textContent = ids.length ? `Done. ${short(ms)} for ${inv.client} is now marked as billed.` : 'Done.';
  $('#billedNote').hidden = !ids.length;
});
$('#undoBilledBtn').addEventListener('click', () => {
  if (!lastBilled) return;
  data.entries.forEach((x) => { if (lastBilled.ids.includes(x.id)) x.billed = false; });
  data.settings.invoiceCounter = lastBilled.counter;
  lastBilled.invoice.sent = false;
  data.invoice = lastBilled.invoice;
  lastBilled = null;
  $('#billedNote').hidden = true;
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
  $('[data-mini=stop]', d).disabled = !currentTask();
  const list = clientTasks();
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
  // leaving the invoice builder after saving an invoice: the next visit starts a fresh one
  if (name !== 'invoice' && data.invoice?.sent) { data.invoice = null; lastBilled = null; $('#billedNote').hidden = true; }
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

// Keyboard on the Timer screen: Space = start/pause (when you're not typing or on a button)
document.addEventListener('keydown', (ev) => {
  if (ev.target.closest('input, textarea, select, dialog, button')) return;
  if (!$('#view-timer').classList.contains('is-active')) return;
  if (ev.code === 'Space') { ev.preventDefault(); play(); }
});

function renderAll() {
  if (!task(data.current.taskId) && projectTasks().length && !isRunning()) data.current.taskId = projectTasks()[0].id;
  renderBars();
  renderTimerControls();
  renderTodos();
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
