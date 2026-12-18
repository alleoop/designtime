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
const MAX_TASKS = 4;          // tasks in one session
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
    tasks: [{ id: uid(), name: 'First task', projectId: p.id, serviceId: services[0].id, archived: false }],
    entries: [],
    current: { taskId: null, startedAt: null, accumulatedMs: 0, firstStart: null },
    invoice: null,
    settings: { bizName: '', bizEmail: '', bizContact: '', currency: 'CAD', defaultRate: 75, taxLabel: 'Tax',
      taxPct: 0, dueDays: 14, invoiceNotes: '', invoiceCounter: 1, autoStart: false },
    session: { name: '', startedAt: Date.now() },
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
  if (!d.session) d.session = { name: '', startedAt: startOf('today') };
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
const tabTasks = () => data.tasks.filter((t) => !t.archived);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function projectOptions(selectedId, includeArchived = false) {
  return data.projects.filter((p) => includeArchived || !p.archived || p.id === selectedId)
    .map((p) => `<option value="${p.id}" ${p.id === selectedId ? 'selected' : ''}>${esc(p.name)} · ${esc(p.client)}</option>`).join('');
}
function serviceOptions(projectId, selectedId) {
  const p = project(projectId);
  if (!p) return '<option value="">No services</option>';
  return p.services.map((s) => `<option value="${s.id}" ${s.id === selectedId ? 'selected' : ''}>${esc(s.name)} · ${s.type === 'flat' ? money(s.amount) + ' flat' : money(s.amount) + '/h'}</option>`).join('');
}

/* ---------- 3. TASKS & TIMER ---------- */

const isRunning = () => data.current.startedAt !== null;
const hasTimer = () => isRunning() || data.current.accumulatedMs > 0;
const currentTask = () => task(data.current.taskId);
function elapsed() {
  const c = data.current;
  return c.accumulatedMs + (c.startedAt ? Date.now() - c.startedAt : 0);
}

/** Make sure there is a task selected; create one from the name box if needed. */
function ensureTask() {
  let t = currentTask();
  if (!t) {
    const p = activeProjects()[0];
    t = { id: uid(), name: $('#taskInput').value.trim() || 'Untitled task', projectId: p ? p.id : null,
      serviceId: p ? p.services[0].id : null, archived: false };
    data.tasks.push(t);
    data.current.taskId = t.id;
  }
  return t;
}

function play() {
  if (isRunning()) return pause();
  ensureTask();
  data.current.startedAt = Date.now();
  if (!data.current.firstStart) data.current.firstStart = data.current.startedAt;
  save(); renderAll();
}

function pause() {
  const c = data.current;
  if (!isRunning()) return;
  c.accumulatedMs += Date.now() - c.startedAt;
  c.startedAt = null;
  save(); renderAll();
}

/** Saves the current timer as a finished entry. The task stays selected so you can start it again. */
function stop({ quiet = false } = {}) {
  if (!hasTimer()) return null;
  const t = ensureTask();
  const ms = elapsed();
  const entry = { id: uid(), taskId: t.id, task: t.name, projectId: t.projectId, serviceId: t.serviceId, rate: t.rate ?? null,
    start: data.current.firstStart || Date.now() - ms, durationMs: Math.max(ms, 1000), notes: '', billed: false };
  data.entries.unshift(entry);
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
 * The heart of "flexible": jump to any task. The time on the task you were on is saved first,
 * then the new task's timer starts. Clicking the task you're already on pauses / resumes it.
 */
function switchToTask(id) {
  if (id === data.current.taskId) return play();
  const wasRunning = isRunning();
  if (hasTimer()) stop({ quiet: true });
  data.current.taskId = id;
  // Auto-start is a setting (off by default). When off, the new task waits for you to press play.
  if (data.settings.autoStart) play(); else { save(); renderAll(); }
  if (!data.settings.autoStart && wasRunning) { hintNote = `Saved your time. "${task(id).name}" is ready; press play to start.`; renderTimerControls(); }
}

/** Arrows: move to the previous (-1) or next (+1) task tab and start it. */
function stepTask(dir) {
  const n = neighbour(dir);
  if (n) switchToTask(n.id);
}

function neighbour(dir) {
  const list = tabTasks();
  if (list.length < 2) return null;
  const i = list.findIndex((t) => t.id === data.current.taskId);
  return list[(i + dir + list.length) % list.length];
}

/** Time on all the session's tasks since the session started. */
function sessionMs() {
  const ids = new Set(tabTasks().map((t) => t.id));
  let ms = data.entries.filter((e) => ids.has(e.taskId) && e.start >= data.session.startedAt).reduce((s, e) => s + e.durationMs, 0);
  if (ids.has(data.current.taskId)) ms += elapsed();
  return ms;
}

/** Adds a task to the session (max 4). Returns the task, or null if the session is full. */
function addTask(name, projectId, serviceId, rate = null) {
  if (tabTasks().length >= MAX_TASKS) { alert(`A session holds up to ${MAX_TASKS} tasks. End the session or remove a task first.`); return null; }
  const p = project(projectId) || activeProjects()[0];
  const t = { id: uid(), name, projectId: p?.id || null, serviceId: serviceId || p?.services[0]?.id || null, rate, archived: false };
  data.tasks.push(t);
  if (!hasTimer()) data.current.taskId = t.id;
  return t;
}

function endSession() {
  const n = tabTasks().length;
  if (!n) return;
  const running = hasTimer() ? " The running timer will be saved first." : "";
  if (!confirm(`End this session and clear all ${n} task${n > 1 ? 's' : ''}? Your logged time stays in Finished tasks.${running}`)) return;
  if (hasTimer()) stop({ quiet: true });
  tabTasks().forEach((t) => { t.archived = true; });
  data.current.taskId = null;
  data.session = { name: '', startedAt: Date.now() };
  save(); renderAll();
}
$('#endSessionBtn').addEventListener('click', endSession);
$('#sessionName').addEventListener('change', (ev) => { data.session.name = ev.target.value.trim(); save(); });
$('#autoStartToggle').addEventListener('change', (ev) => { data.settings.autoStart = ev.target.checked; save(); renderAll(); });

/** Time logged today on a task (finished entries + the running timer). */
function todayMs(taskId) {
  const from = startOf('today');
  let ms = data.entries.filter((e) => e.taskId === taskId && e.start >= from).reduce((s, e) => s + e.durationMs, 0);
  if (taskId === data.current.taskId) ms += elapsed();
  return ms;
}

function renderTaskTabs() {
  const list = tabTasks();
  $('#taskTabs').innerHTML = list.map((t) => {
    const p = project(t.projectId);
    const active = t.id === data.current.taskId;
    const state = active ? (isRunning() ? 'running' : hasTimer() ? 'paused' : 'selected') : '';
    return `<button class="task-tab ${active ? 'is-active' : ''} ${state === 'running' ? 'is-running' : ''}" data-task="${t.id}"
        aria-pressed="${active}" style="--task-color:${p ? esc(p.color) : '#999'}"
        aria-label="${esc(t.name)}, ${p ? esc(p.name) : 'no project'}, ${short(todayMs(t.id))} today${state ? ', ' + state : ''}. ${active ? 'Press to ' + (isRunning() ? 'pause' : 'start') : (data.settings.autoStart ? 'Press to switch and start' : 'Press to switch')}">
      <span class="task-tab-name">${esc(t.name)}</span>
      <span class="task-tab-meta">${p ? esc(p.name) : 'No project'} · <span data-tab-time="${t.id}">${short(todayMs(t.id))}</span></span>
    </button>`;
  }).join('') || '<p class="hint">Add up to 4 tasks you\'re juggling right now. Click one to switch to it.</p>';
}

$('#taskTabs').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-task]');
  if (b) { switchToTask(b.dataset.task); $(`[data-task="${b.dataset.task}"]`)?.focus(); }
});
$('#prevTaskBtn').addEventListener('click', () => stepTask(-1));
$('#nextTaskBtn').addEventListener('click', () => stepTask(1));

function renderTimer() {
  const ms = elapsed();
  $('#timeDisplay').textContent = clock(ms);
  const circle = $('#ringProgress');
  const len = 2 * Math.PI * 88;
  circle.style.strokeDasharray = len;
  circle.style.strokeDashoffset = len * (1 - (ms % 3600000) / 3600000);
  $('#sessionTotal').textContent = tabTasks().length ? `${short(sessionMs())} this session` : '';
  const tabTime = $(`[data-tab-time="${data.current.taskId}"]`);
  if (tabTime) tabTime.textContent = short(todayMs(data.current.taskId));
  document.title = isRunning() ? `${clock(ms)} · ${currentTask()?.name || ''}` : 'Designtime';
  renderMini();
}

let hintNote = ''; // a one-off message shown under the timer until you press play
function renderTimerControls() {
  const t = currentTask();
  const running = isRunning();
  if (document.activeElement !== $('#taskInput')) $('#taskInput').value = t ? t.name : '';
  $('#projectSelect').innerHTML = projectOptions(t ? t.projectId : activeProjects()[0]?.id) || '<option value="">No projects yet</option>';
  $('#serviceSelect').innerHTML = serviceOptions($('#projectSelect').value, t ? t.serviceId : null);
  $('#playBtn').textContent = running ? '❚❚' : '▶';
  $('#playBtn').setAttribute('aria-label', running ? 'Pause timer' : 'Start timer');
  $('#stopBtn').disabled = !hasTimer();
  $('#discardBtn').disabled = !hasTimer();
  $('#editTaskBtn').hidden = !t;
  $('.timer-card').classList.toggle('is-paused', hasTimer() && !running);
  const count = tabTasks().length;
  $('#addTaskBtn').disabled = count >= MAX_TASKS;
  $('#sessionCount').textContent = count >= MAX_TASKS ? `${MAX_TASKS} of ${MAX_TASKS} tasks (full)` : `${count} of ${MAX_TASKS} tasks`;
  $('#endSessionBtn').hidden = count === 0;
  if (document.activeElement !== $('#sessionName')) $('#sessionName').value = data.session.name || '';
  $('#autoStartToggle').checked = !!data.settings.autoStart;
  const verb = data.settings.autoStart ? 'switch and start' : 'switch';
  const prev = neighbour(-1), next = neighbour(1);
  for (const [btn, n, word] of [[$('#prevTaskBtn'), prev, 'previous'], [$('#nextTaskBtn'), next, 'next']]) {
    btn.disabled = !n;
    btn.setAttribute('aria-label', n ? `${verb === 'switch' ? 'Switch' : 'Switch and start'} ${word} task: ${n.name}` : `No ${word} task`);
    btn.title = n ? n.name : '';
  }
  if (running) hintNote = '';
  $('#timerHint').textContent = hintNote || (running ? `Timing "${t.name}". Click another task or use the arrows to switch; this time gets saved.`
    : hasTimer() ? 'Paused. Press play to continue or ■ to save it.'
    : 'Pick a task above (or name a new one) and press play.');
  renderTimer();
}

// Name box renames the selected task (or names a new one when nothing is selected).
$('#taskInput').addEventListener('change', (ev) => {
  const t = currentTask();
  const name = ev.target.value.trim();
  if (t && name) { t.name = name; save(); renderAll(); }
});
$('#taskInput').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') { ev.target.blur(); if (!isRunning()) play(); }
});
$('#projectSelect').addEventListener('change', (ev) => {
  const t = ensureTask();
  t.projectId = ev.target.value;
  t.serviceId = project(t.projectId)?.services[0]?.id || null;
  t.rate = null;
  save(); renderAll();
});
$('#serviceSelect').addEventListener('change', (ev) => {
  const t = ensureTask(); t.serviceId = ev.target.value; t.rate = null; save(); renderAll();
});

/* Task dialog: add / rename / move / remove a task tab */
let editingTaskId = null;
function openTaskDialog(id) {
  const t = task(id);
  const f = $('#taskForm');
  editingTaskId = id || null;
  $('#taskDialogTitle').textContent = t ? 'Edit task' : 'New task';
  f.name.value = t ? t.name : '';
  const pid = t ? t.projectId : (currentTask()?.projectId || activeProjects()[0]?.id);
  f.projectId.innerHTML = projectOptions(pid);
  f.serviceId.innerHTML = serviceOptions(f.projectId.value, t ? t.serviceId : null);
  syncRateField(f, t ? t.rate : null);
  $('#removeTaskBtn').hidden = !t;
  $('#taskDialog').showModal();
}
/** Fills a dialog's rate box: the custom rate if there is one, otherwise the chosen service's rate. */
function syncRateField(f, custom) {
  const fake = { projectId: f.projectId.value, serviceId: f.serviceId.value, rate: custom };
  f.rate.value = rateOf(fake);
  f.rate.dataset.serviceRate = rateOf({ ...fake, rate: null });
  $('[data-rate-unit]', f).textContent = unitOf(fake);
}
/** Only keep a custom rate when it differs from the service's rate. */
function customRate(f) {
  return f.rate.value !== '' && +f.rate.value !== +f.rate.dataset.serviceRate ? +f.rate.value : null;
}
for (const f of [$('#taskForm'), $('#entryForm')]) {
  f.projectId.addEventListener('change', () => { f.serviceId.innerHTML = serviceOptions(f.projectId.value); syncRateField(f, null); });
  f.serviceId.addEventListener('change', () => syncRateField(f, null));
}
$('#taskForm').addEventListener('submit', (ev) => {
  if (ev.submitter && ev.submitter.value !== 'save') return;
  const f = ev.target;
  let t = task(editingTaskId);
  if (!t) { t = addTask(f.name.value.trim(), f.projectId.value, f.serviceId.value); if (!t) return; }
  Object.assign(t, { name: f.name.value.trim(), projectId: f.projectId.value, serviceId: f.serviceId.value, rate: customRate(f) });
  save(); renderAll();
});
$('#removeTaskBtn').addEventListener('click', () => {
  const t = task(editingTaskId);
  if (!t) return;
  if (t.id === data.current.taskId && hasTimer()) stop({ quiet: true });
  t.archived = true;
  if (data.current.taskId === t.id) data.current.taskId = tabTasks()[0]?.id || null;
  $('#taskDialog').close(); save(); renderAll();
});
$('#addTaskBtn').addEventListener('click', () => { if (tabTasks().length < MAX_TASKS) openTaskDialog(null); });
$('#editTaskBtn').addEventListener('click', () => openTaskDialog(data.current.taskId));

/* ---------- 4. FINISHED TASKS LIST ---------- */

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
      <button class="resume-btn" data-resume="${e.id}" aria-label="Work on ${esc(e.task)} again">▶</button>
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
  const resume = ev.target.closest('[data-resume]');
  if (resume) {
    const e = data.entries.find((x) => x.id === resume.dataset.resume);
    // Reuse the task tab if it still exists, otherwise bring it back.
    let t = task(e.taskId) || data.tasks.find((x) => x.name === e.task && x.projectId === e.projectId);
    if (t && t.archived && tabTasks().length >= MAX_TASKS) t = null;
    if (t) t.archived = false;
    else { t = addTask(e.task, e.projectId, e.serviceId, e.rate ?? null); if (!t) return; }
    switchToTask(t.id);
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
  f.serviceId.innerHTML = serviceOptions(f.projectId.value, e ? e.serviceId : t?.serviceId);
  syncRateField(f, e ? e.rate : null);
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
  Object.assign(e, { task: f.task.value.trim(), taskId: t ? t.id : null, projectId: f.projectId.value, serviceId: f.serviceId.value, rate: customRate(f),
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

function clients() { return [...new Set(data.projects.filter((p) => !p.archived).map((p) => p.client))].sort(); }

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
    name: f.name.value.trim(), client: f.client.value.trim(), color: f.color.value, billing: f.billing.value,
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
function buildLines(entries) {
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
        for (const [k, ms] of g.tasks) lines.push(line('item', `${p.name}: ${g.s.name} (${name(k)})`, hours(ms), 'hrs', g.rates.get(k)));
      }
    } else {
      const totalH = hourlySvcs.reduce((s, g) => s + groupHours(g), 0);
      if (p.billing === 'retainer') {
        lines.push(line('item', `${p.name}: monthly retainer (${p.retainerHours}h included, ${round2(totalH)}h used)`, 1, 'month', p.retainerFee));
      } else {
        lines.push(line('item', `${p.name}: project fee`, 1, 'project', p.flatFee));
      }
      for (const g of hourlySvcs) lines.push(...details(g));
      if (p.billing === 'retainer' && totalH > p.retainerHours) {
        // extra hours are charged at the rate of the most-used hourly service
        const main = [...hourlySvcs].sort((a, b) => groupHours(b) - groupHours(a))[0];
        lines.push(line('item', `${p.name}: hours over retainer`, totalH - p.retainerHours, 'hrs', main.s.amount));
      }
    }
    for (const g of flatSvcs) {
      lines.push(line('item', `${p.name}: ${g.s.name}`, 1, 'item', Math.max(...g.rates.values())));
      lines.push(...details(g));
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
['#invClient', '#invFrom', '#invTo', '#invUnbilledOnly'].forEach((id) => $(id).addEventListener('change', maybeRebuild));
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
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js');

// Mini timer that floats above Figma, Photoshop, etc. (Chrome & Edge "Document Picture-in-Picture").
let miniWin = null;
let miniTabsKey = ''; // so the task buttons are only redrawn when something about them changes
if ('documentPictureInPicture' in window) $('#popoutBtn').hidden = false;
$('#popoutBtn').addEventListener('click', async () => {
  if (miniWin) { miniWin.close(); return; }
  miniWin = await documentPictureInPicture.requestWindow({ width: 300, height: 250 });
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
  $('[data-mini=prev]', d).addEventListener('click', () => stepTask(-1));
  $('[data-mini=next]', d).addEventListener('click', () => stepTask(1));
  $('[data-mini=tabs]', d).addEventListener('click', (ev) => {
    if (ev.target.closest('[data-mini-new]')) {
      $('[data-mini=newform]', d).hidden = false; $('[data-mini=newname]', d).focus(); return;
    }
    const b = ev.target.closest('[data-task]');
    if (b) switchToTask(b.dataset.task);
  });
  $('[data-mini=newform]', d).addEventListener('submit', (ev) => {
    ev.preventDefault();
    const input = $('[data-mini=newname]', d);
    const cur = currentTask();
    const t = addTask(input.value.trim(), cur?.projectId, cur?.serviceId); // same project as the task you're on
    input.value = ''; $('[data-mini=newform]', d).hidden = true;
    if (t) switchToTask(t.id);
  });
  $('[data-mini=newname]', d).addEventListener('keydown', (ev) => { if (ev.key === 'Escape') $('[data-mini=newform]', d).hidden = true; });
  d.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowLeft') stepTask(-1);
    if (ev.key === 'ArrowRight') stepTask(1);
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
  for (const [dir, word] of [[-1, 'prev'], [1, 'next']]) {
    const n = neighbour(dir);
    const b = $(`[data-mini=${word}]`, d);
    b.disabled = !n;
    b.setAttribute('aria-label', n ? `${data.settings.autoStart ? 'Switch and start' : 'Switch to'} ${dir < 0 ? 'previous' : 'next'} task: ${n.name}` : 'No other task');
    b.title = n ? n.name : '';
  }
  const key = JSON.stringify([tabTasks().map((x) => [x.id, x.name]), data.current.taskId, isRunning(), data.settings.autoStart]);
  if (key !== miniTabsKey) {
    miniTabsKey = key;
    $('[data-mini=tabs]', d).innerHTML = tabTasks().map((x) => {
      const on = x.id === data.current.taskId;
      const c = project(x.projectId)?.color || '#999';
      return `<button class="mini-tab ${on ? 'is-active' : ''}" data-task="${x.id}" aria-pressed="${on}" style="--task-color:${esc(c)}"
        aria-label="${esc(x.name)}${on ? (isRunning() ? ', running. Press to pause' : ', selected. Press to start') : (data.settings.autoStart ? '. Press to switch and start' : '. Press to switch')}">${esc(x.name)}</button>`;
    }).join('') + (tabTasks().length < MAX_TASKS ? '<button class="mini-tab mini-tab-new" data-mini-new aria-label="Add a new task to this session">+ New</button>' : '');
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

// Keyboard on the Timer screen: Space = start/pause, ← → = switch task (when you're not typing)
document.addEventListener('keydown', (ev) => {
  if (ev.target.closest('input, textarea, select, dialog')) return;
  if (!$('#view-timer').classList.contains('is-active')) return;
  if (ev.code === 'Space' && !ev.target.closest('button')) { ev.preventDefault(); play(); }
  if (ev.key === 'ArrowLeft') stepTask(-1);
  if (ev.key === 'ArrowRight') stepTask(1);
});

function renderAll() {
  if (!task(data.current.taskId) && tabTasks().length) data.current.taskId = tabTasks()[0].id;
  renderTaskTabs();
  renderTimerControls();
  renderEntries();
  renderProjects();
  if ($('#view-invoice').classList.contains('is-active')) renderInvoice();
  renderSettings();
}

$('#invFrom').value = dateInputValue(startOf('month'));
$('#invTo').value = dateInputValue(Date.now());

renderAll();
setInterval(renderTimer, 1000);
