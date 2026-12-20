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
  clients:  { id, name, contactName, email, archived }
  projects: { id, name, client (name), billing: 'hourly'|'flat', rate (per hour), flatFee, rounds, flatBilled,
              brief, links, notes, archived }
  tasks:    the project's parts { id, name ('' = whole project), projectId, extra, done, archived, refs, links }
  entries:  time in the log { id, taskId, task, projectId, extra, start, durationMs, notes, billed, refs, links }
  current:  what's being timed { taskId, startedAt (null when paused) }
  invoice:  the invoice you're editing (see section 6)
*/

function defaultData() {
  return {
    version: 5,
    projects: [],
    tasks: [], // parts are optional
    entries: [],
    current: { taskId: null, startedAt: null },
    invoice: null,
    files: {}, // attachment names and kinds (the files themselves are in the browser's file storage)
    settings: { bizName: '', bizEmail: '', bizContact: '', currency: 'CAD', defaultRate: 35, rateSet: false,
      rateIn: { income: 45000, costs: 5000, weeks: 46, hoursPerWeek: 35, billablePct: 60 },
      rounding: 6, taxOn: false, taxNumber: '', taxLabel: 'HST', taxPct: 13, dueDays: 14, invoiceNotes: '',
      invoiceCounter: 1, invoiceDetail: 'summary' },
    clients: [],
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
    if (!p.services && !(d.version >= 4)) {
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
    if (!e.taskId) { const t = d.tasks.find((x) => x.name === e.task && x.projectId === e.projectId); e.taskId = t ? t.id : null; }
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
  // Version 4 (hourly-first): one rate per project, no retainers, no draft time, no Free flow mode
  if (d.version < 4) {
    for (const p of d.projects) {
      const hourly = (p.services || []).find((x) => x.type === 'hourly');
      if (p.rate === undefined || p.rate === null || typeof p.rate === 'string') p.rate = hourly ? +hourly.amount : +d.settings.defaultRate || 0;
      if (p.billing !== 'flat') p.billing = 'hourly';
      if (p.rounds === undefined) p.rounds = 2;
    }
    for (const t of d.tasks) {
      if (t.draftMs > 0) {
        d.entries.unshift({ id: uid(), taskId: t.id, task: t.name, projectId: t.projectId, start: t.firstStart || Date.now() - t.draftMs,
          durationMs: t.draftMs, notes: '', billed: false, refs: [...(t.refs || [])], links: [...(t.links || [])] });
      }
      delete t.draftMs; delete t.firstStart; delete t.serviceId; delete t.rate;
      if (t.name === 'Untitled task') t.name = '';
    }
    for (const e of d.entries) if (e.task === 'Untitled task') e.task = '';
    d.settings.taxOn = +d.settings.taxPct > 0;
    if (!d.settings.taxOn) { d.settings.taxLabel = 'HST'; d.settings.taxPct = 13; }
    delete d.settings.mode; delete d.session;
    d.current = { taskId: d.current.startedAt ? d.current.taskId : null, startedAt: d.current.startedAt ?? null };
    d.version = 4;
  }
  // Version 5: $35 starting rate, one "Brief and notes" box, project start dates for Recent projects
  if (d.version < 5) {
    const oldDefault = !d.settings.rateSet && +d.settings.defaultRate === 50;
    if (oldDefault) d.settings.defaultRate = 35;
    d.projects.forEach((p, i) => {
      if (oldDefault && +p.rate === 50) p.rate = 35;
      if (p.notes) { p.brief = [p.brief, p.notes].filter(Boolean).join('\n\n'); p.notes = ''; }
      if (!p.createdAt) {
        const starts = d.entries.filter((e) => e.projectId === p.id).map((e) => e.start);
        p.createdAt = starts.length ? Math.min(...starts) : Date.now() - (d.projects.length - i) * 1000;
      }
    });
    d.version = 5;
  }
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
const task = (id) => data.tasks.find((t) => t.id === id);
/** A project's hourly rate (also used for extra work on flat-fee projects). */
const rateOf = (p) => +(p?.rate ?? data.settings.defaultRate) || 0;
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
/* ---------- 3. NOW TIMING & PROJECT BREAKDOWN ---------- */
/*
  How time works:
  - The Project Breakdown is a tree: your project is the main branch, tasks branch off it.
  - "Now timing" is a stopwatch. It times the main branch (By project) or one task (By task).
    "Add to project" (or switching to another task) drops that stretch onto its branch as draft time.
  - Draft time (entry.draft = true) waits in the breakdown. Tick tasks and press Log to make them
    final: they move to Time logged, ready for the invoice.
*/

const isRunning = () => data.current.startedAt !== null;
const currentTask = () => task(data.current.taskId);
const partName = (t) => (t && t.name) || project(t?.projectId)?.name || 'General work';
const draftMs = (t) => data.entries.filter((e) => e.taskId === t.id && e.draft).reduce((s, e) => s + e.durationMs, 0);
/** The stopwatch: time since the last "Add to project". */
const elapsed = () => (data.current.sessionMs || 0) + (isRunning() ? Date.now() - data.current.startedAt : 0);
const hasTimer = () => elapsed() > 0;
/** Time on a branch that isn't logged yet (its drafts + the stopwatch, if it's the one being timed). */
function taskMs(t) {
  if (!t) return 0;
  return draftMs(t) + (t.id === data.current.taskId ? elapsed() : 0);
}
const loggedEntries = () => data.entries.filter((e) => !e.draft);

/** The tasks for the project on screen. */
const projectTasks = () => openTasks().filter((t) => t.projectId === (currentProject()?.id ?? null));
const namedParts = () => projectTasks().filter((t) => t.name);
const listedParts = namedParts;
const clientTasks = projectTasks; // the mini window shows the same list

/** Adds a task under the project (in the order you add them). An empty name = the main branch. */
function addTask(name, projectId, extra = false) {
  const p = project(projectId) || project(defaultProjectId());
  const t = { id: uid(), name: name || '', projectId: p?.id || null, extra, done: false, archived: false, createdAt: Date.now() };
  data.tasks.push(t);
  return t;
}
/** The main branch for the project on screen (the project itself). */
function wholeTask() {
  const pid = currentProject()?.id || defaultProjectId();
  return projectTasks().find((t) => !t.name && t.projectId === pid) || addTask('', pid);
}
/** What Start times: the task you typed or picked, or the whole project if you didn't name one. */
function ensureTask() {
  const t = currentTask();
  const name = $('#taskInput').value.trim();
  if (name && !(t && t.name === name)) return projectTasks().find((x) => x.name.toLowerCase() === name.toLowerCase()) || addTask(name, currentProject()?.id);
  if (t && !t.done && !t.archived && t.projectId === currentProject()?.id) return t;
  const nt = addTask('Unnamed task', currentProject()?.id);
  nt.unnamed = true;
  return nt;
}

/** Saves time as a draft on a branch: added to today's draft for it, or a new one. */
function logTime(t, ms, start = Date.now() - ms) {
  if (!t || ms < 1000) return;
  const day = new Date(start); day.setHours(0, 0, 0, 0);
  const e = data.entries.find((x) => x.taskId === t.id && x.draft && new Date(x.start).setHours(0, 0, 0, 0) === day.getTime());
  if (e) {
    e.durationMs += ms;
    e.refs = [...new Set([...(e.refs || []), ...(t.refs || [])])];
    e.links = [...(t.links || [])];
  } else {
    data.entries.unshift({ id: uid(), taskId: t.id, task: t.name, projectId: t.projectId, extra: !!t.extra,
      start, durationMs: ms, notes: '', billed: false, draft: true, refs: [...(t.refs || [])], links: [...(t.links || [])] });
  }
}
/** Drops the stopwatch onto its branch. Keeps running if it was running. */
function commitSession() {
  const t = currentTask();
  const ms = elapsed();
  if (t && ms >= 1000) logTime(t, ms, Date.now() - ms);
  data.current.sessionMs = 0;
  if (isRunning()) data.current.startedAt = Date.now();
  return ms;
}

/** The timer never asks first: with no project picked, time goes on an "Untitled project" you name when you stop. */
function ensureSomeProject() {
  if (currentProject()) return currentProject();
  const c = currentClient() || ensureClient('No client yet');
  const p = newProjectFor(c, 'Untitled project');
  p.placeholder = true;
  data.settings.clientId = c.id; data.settings.projectId = p.id;
  return p;
}
function play() {
  if (isRunning()) return pause();
  ensureSomeProject();
  const t = ensureTask();
  data.current.taskId = t.id;
  data.current.startedAt = Date.now();
  save(); renderAll();
}
function pause() {
  if (!isRunning()) return;
  data.current.sessionMs = (data.current.sessionMs || 0) + Date.now() - data.current.startedAt;
  data.current.startedAt = null;
  save(); renderAll();
  $('#timerHint').textContent = 'Paused. Resume when you\'re back, or press Stop when you\'re done.';
}
/** "Start a new task": this task's time stays in the breakdown, and the timer is cleared for the next one. */
function startNewTask() {
  const t = currentTask();
  if (isRunning()) pause();
  const ms = commitSession();
  data.current.taskId = null;
  save(); renderAll();
  const input = $('#taskInput');
  input.value = ''; input.focus();
  $('#timerHint').textContent = `${ms >= 1000 ? `${short(ms)} on ${partName(t)} is in My session. ` : ''}Name your next task, then press Start.`;
}
/** Switch branches in one go: the time so far is added to the old one, and the new one starts if the timer was running. */
function switchToTask(id, { start = false } = {}) {
  const wasRunning = isRunning();
  if (id !== data.current.taskId) commitSession();
  data.current.taskId = id;
  if ((start || wasRunning) && !isRunning()) play(); else { save(); renderAll(); }
}
/* ---- Free flow: Start, "Mark a switch" when you change gears (each switch = a new task timer), Stop ---- */
const CHUNK_COLORS = ['#7c3aed', '#0ea5e9', '#16a34a', '#f59e0b', '#db2777'];
/** This run (since Start): the chunks already handed to the breakdown, oldest first. */
const runChunks = () => data.current.run || (data.current.run = []);
function chunkList() { return [...runChunks().map((c) => c.ms), elapsed()]; }
/** Everything on the project being timed: its logged and draft time, plus the clock. */
function projectTotalMs() {
  const t = currentTask();
  const pid = t?.projectId || currentProject()?.id;
  return data.entries.filter((e) => e.projectId === pid).reduce((a, e) => a + e.durationMs, 0) + elapsed();
}
function swipe() {
  const cards = [$('#swipeLayer'), miniWin && $('.mini', miniWin.document)].filter(Boolean);
  for (const c of cards) { c.classList.remove('is-swiping'); void c.offsetWidth; c.classList.add('is-swiping'); setTimeout(() => c.classList.remove('is-swiping'), 700); }
}
/* ---- Clouds: everyday design work, one tap to name or switch the task ---- */
const CLOUD_TASKS = ['Sketches', 'Moodboard', 'Research', 'Revisions', 'Client call', 'Exporting', 'Admin'];
const MAX_CLOUDS = 11;
const CLOUD_SLOTS = [0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11]; // slot 5 (right side) is the "+" cloud
function myClouds() {
  const s = data.settings;
  if (!s.clouds) s.clouds = CLOUD_TASKS.slice();
  if (!s.cloudsV2) { s.clouds = s.clouds.filter((n) => n !== 'Emails'); s.cloudsV2 = true; } // the "+" cloud took Emails' place
  return s.clouds;
}
function cloudHtml() {
  const cur = currentTask();
  const on = hasTimer() || isRunning();
  return myClouds().map((n, i) => {
    const isOn = on && cur && !cur.unnamed && cur.name.toLowerCase() === n.toLowerCase();
    return `<div class="sky-cloud sc${CLOUD_SLOTS[i]}${isOn ? ' is-on' : ''}">
      <button type="button" class="cloud-pick" data-cloud="${esc(n)}">${esc(n)}</button>
      <span class="cloud-tools"><button type="button" class="cloud-tool" data-cloud-edit="${i}" aria-label="Rename the ${esc(n)} cloud" title="Rename">✎</button><button type="button" class="cloud-tool" data-cloud-x="${i}" aria-label="Remove the ${esc(n)} cloud" title="Remove">×</button></span>
    </div>`;
  }).join('');
}
function renderClouds() {
  const key = myClouds().join('|') + '|' + (currentTask()?.name || '') + (hasTimer() || isRunning());
  const box = $('#cloudList');
  if (box.dataset.key !== key && !box.querySelector('input:focus')) { box.innerHTML = cloudHtml(); box.dataset.key = key; }
  placeClouds();
}
/* v74: drag a cloud anywhere; it remembers where you left it. A plain tap still names or switches. */
const cloudKey = (el) => (el.id === 'newCloud' ? '+' : el.querySelector('[data-cloud]')?.dataset.cloud || '');
function placeClouds() {
  const pos = data.settings.cloudPos || {};
  const box = $('#skyClouds'); const w = box.clientWidth;
  $$('#skyClouds .sky-cloud').forEach((el) => {
    const p = pos[cloudKey(el).toLowerCase()];
    if (p && w) { el.style.left = `${p.fx * w}px`; el.style.top = `${p.y}px`; el.style.right = 'auto'; }
    else { el.style.left = el.style.top = el.style.right = ''; }
  });
}
window.addEventListener('resize', placeClouds);
let cloudDrag = null, cloudJustDragged = false;
$('#skyClouds').addEventListener('pointerdown', (ev) => {
  const el = ev.target.closest('.sky-cloud');
  if (!el || ev.button !== 0 || ev.target.closest('input, .cloud-tool') || window.innerWidth <= 860) return;
  const r = el.getBoundingClientRect();
  cloudDrag = { el, sx: ev.clientX, sy: ev.clientY, ox: ev.clientX - r.left, oy: ev.clientY - r.top, moved: false, id: ev.pointerId };
});
window.addEventListener('pointermove', (ev) => {
  const d = cloudDrag; if (!d) return;
  if (!d.moved && Math.hypot(ev.clientX - d.sx, ev.clientY - d.sy) < 6) return;
  if (!d.moved) { d.moved = true; d.el.classList.add('is-dragging'); try { d.el.setPointerCapture(d.id); } catch (e) { /* fine */ } }
  const b = $('#skyClouds').getBoundingClientRect();
  const x = Math.max(-b.left, Math.min(ev.clientX - d.ox - b.left, window.innerWidth - b.left - d.el.offsetWidth));
  const y = Math.max(-b.top, ev.clientY - d.oy - b.top);
  d.el.style.left = `${x}px`; d.el.style.top = `${y}px`; d.el.style.right = 'auto';
});
window.addEventListener('pointerup', () => {
  const d = cloudDrag; cloudDrag = null; if (!d || !d.moved) return;
  d.el.classList.remove('is-dragging');
  const w = $('#skyClouds').clientWidth;
  const k = cloudKey(d.el).toLowerCase();
  if (k && w) { (data.settings.cloudPos ||= {})[k] = { fx: parseFloat(d.el.style.left) / w, y: parseFloat(d.el.style.top) }; save(); }
  cloudJustDragged = true; setTimeout(() => { cloudJustDragged = false; }, 0);
});
$('#skyClouds').addEventListener('click', (ev) => { if (cloudJustDragged) { ev.stopImmediatePropagation(); ev.preventDefault(); } }, true);
/** Turns a cloud (or the empty rainbow one) into a little text box. */
function cloudInput(host, value, done) {
  host.innerHTML = `<input class="cloud-input" type="text" maxlength="40" value="${esc(value)}" placeholder="Name a task" aria-label="Task name for this cloud">`;
  const inp = host.querySelector('input'); inp.focus(); inp.select();
  let fin = false;
  const finish = (keep) => { if (fin) return; fin = true; done(keep ? inp.value.trim() : null); };
  inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); finish(true); } if (ev.key === 'Escape') finish(false); });
  inp.addEventListener('blur', () => finish(true));
}
$('#skyClouds').addEventListener('click', (ev) => {
  const x = ev.target.closest('[data-cloud-x]');
  if (x) { myClouds().splice(+x.dataset.cloudX, 1); save(); $('#cloudList').dataset.key = ''; renderClouds(); return; }
  const ed = ev.target.closest('[data-cloud-edit]');
  if (ed) {
    const i = +ed.dataset.cloudEdit; const host = ed.closest('.sky-cloud');
    cloudInput(host, myClouds()[i], (v) => {
      if (v === '') myClouds().splice(i, 1); else if (v) myClouds()[i] = v;
      save(); $('#cloudList').dataset.key = ''; renderClouds();
    });
  }
});
$('#newCloud').addEventListener('keydown', (ev) => { if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.id === 'newCloud') { ev.preventDefault(); $('#newCloud').click(); } });
$('#newCloud').addEventListener('click', () => { // same as "Add new task": start a fresh task and name it up top
  if (isRunning()) markSwitch();
  else { const inp = $('#taskInput'); inp.focus(); inp.select(); }
});
/** A brand-new task name gets its own cloud (the oldest one drifts off if the sky is full). */
function addCloudFor(name) {
  if (!name || name === 'Unnamed task' || myClouds().some((n) => n.toLowerCase() === name.toLowerCase())) return;
  if (myClouds().length >= MAX_CLOUDS) myClouds().shift();
  myClouds().push(name);
  $('#cloudList').dataset.key = '';
}
const NEW_CLOUD_HTML = '<span class="new-cloud-label" aria-hidden="true">+</span>';
function cloudPick(name) {
  const cur = currentTask();
  const on = hasTimer() || isRunning();
  if (!on) { // not started yet: the cloud just names what you're about to time
    const inp = $('#taskInput'); inp.value = name; inp.dispatchEvent(new Event('change'));
    $('#playBtn').focus();
    return;
  }
  if (cur && cur.name.toLowerCase() === name.toLowerCase()) return;
  if (cur && cur.unnamed && elapsed() < 60000) { renameTask(cur, name); save(); renderAll(); return; } // just switched: name it
  const ms = elapsed();
  if (cur && ms >= 1000 && isRunning()) runChunks().push({ taskId: cur.id, ms, start: Date.now() - ms });
  const nt = projectTasks().find((x) => x.name.toLowerCase() === name.toLowerCase()) || addTask(name, cur?.projectId || currentProject()?.id);
  switchToTask(nt.id);
  swipe();
}
document.addEventListener('click', (ev) => { const c = ev.target.closest('[data-cloud]'); if (c && !ev.target.closest('input')) cloudPick(c.dataset.cloud); });
function markSwitch() {
  if (!isRunning()) return;
  const t = currentTask();
  const ms = elapsed();
  if (!t || ms < 1000) return;
  commitSession(); // this stretch goes to its task in the breakdown; the clock starts again
  runChunks().push({ taskId: t.id, ms, start: Date.now() - ms });
  const nt = addTask('Unnamed task', t.projectId);
  nt.unnamed = true;
  data.current.taskId = nt.id;
  save(); renderAll(); swipe();
  const inp = $('#taskInput'); inp.value = ''; inp.focus();
  $('#timerHint').textContent = 'New task started. Name it now, or later.';
}
function stopTimer() {
  if (isRunning()) pause();
  const t = currentTask();
  const ms = commitSession();
  data.current.taskId = null; data.current.run = [];
  save(); renderAll();
  $('#timerHint').textContent = ms >= 1000 ? `Stopped. ${short(ms)} on ${partName(t)} is in My session.` : '';
}
document.addEventListener('click', (ev) => {
  if (!ev.target.closest('[data-open-who]')) return;
  const p = currentProject(); const f = $('#fileForm');
  f.client.value = p && p.client !== 'No client yet' ? p.client : '';
  f.project.value = p && p.name !== 'Untitled project' ? p.name : '';
  $('#fileDialog').showModal();
});
$('#fileForm').addEventListener('submit', (ev) => {
  if (ev.submitter && ev.submitter.value !== 'save') return;
  const f = ev.target;
  const cname = f.client.value.trim(), pname = f.project.value.trim();
  if (!cname && !pname) return;
  const cur = currentProject();
  if (cur && !cur.placeholder) { // a real project: rename it, unless they picked another one that already exists
    const c = cname ? ensureClient(cname) : client(data.settings.clientId) || ensureClient(cur.client);
    const name = pname || cur.name;
    const other = data.projects.find((p) => p !== cur && p.client === c.name && p.name.toLowerCase() === name.toLowerCase());
    if (!other) {
      const oldClient = cur.client;
      c.archived = false; cur.client = c.name; cur.name = name; data.settings.clientId = c.id;
      if (oldClient !== c.name && !data.projects.some((x) => x.client === oldClient)) data.clients = data.clients.filter((x) => x.name !== oldClient);
      save(); renderAll(); return;
    }
  }
  applyWho(cname, pname);
});

/* v76: soft glass dropdowns for client and project boxes. Pick from the list, or just type a new name. */
const comboClients = () => data.clients.filter((c) => !c.archived && c.name !== 'No client yet').map((c) => c.name);
const comboProjects = (cname) => {
  const c = data.clients.find((x) => x.name.toLowerCase() === (cname || '').trim().toLowerCase());
  if ((cname || '').trim() && !c) return [];
  return [...new Set(data.projects.filter((p) => !p.archived && !p.placeholder && (!c || p.client === c.name)).map((p) => p.name))];
};
function combo(input, getOpts) {
  if (input.dataset.combo) return;
  input.dataset.combo = '1';
  const doc = input.ownerDocument;
  input.removeAttribute('list');
  input.setAttribute('role', 'combobox'); input.setAttribute('aria-expanded', 'false'); input.setAttribute('aria-autocomplete', 'list');
  const wrap = doc.createElement('span'); wrap.className = 'combo';
  input.parentNode.insertBefore(wrap, input); wrap.appendChild(input);
  const btn = doc.createElement('button'); btn.type = 'button'; btn.className = 'combo-btn'; btn.tabIndex = -1;
  btn.setAttribute('aria-label', 'Show the list'); btn.textContent = '▾';
  const ul = doc.createElement('ul'); ul.className = 'combo-list'; ul.hidden = true; ul.setAttribute('role', 'listbox');
  wrap.append(btn, ul);
  const hide = () => { ul.hidden = true; input.setAttribute('aria-expanded', 'false'); };
  const show = (all) => {
    const q = input.value.trim().toLowerCase();
    let o = getOpts();
    if (!all && q) o = o.filter((n) => n.toLowerCase().includes(q));
    if (!all && (!o.length || (o.length === 1 && o[0].toLowerCase() === q))) { hide(); return; } // a new name: just let them type
    ul.innerHTML = o.length
      ? o.map((n) => `<li role="option"><button type="button" class="combo-opt">${esc(n)}</button></li>`).join('')
      : '<li class="combo-empty">Nothing here yet. Type a new name.</li>';
    ul.hidden = false; input.setAttribute('aria-expanded', 'true');
  };
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  btn.addEventListener('click', () => { if (ul.hidden) { input.focus(); show(true); } else hide(); });
  input.addEventListener('click', () => { if (ul.hidden) show(true); });
  input.addEventListener('input', () => show(false));
  input.addEventListener('blur', () => setTimeout(hide, 150));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !ul.hidden) { e.preventDefault(); e.stopPropagation(); hide(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); if (ul.hidden) show(true); ul.querySelector('.combo-opt')?.focus(); }
  });
  ul.addEventListener('keydown', (e) => {
    const b = e.target.closest('.combo-opt'); if (!b) return;
    const li = b.parentElement;
    if (e.key === 'ArrowDown') { e.preventDefault(); li.nextElementSibling?.querySelector('.combo-opt')?.focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); (li.previousElementSibling?.querySelector('.combo-opt') || input).focus(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hide(); input.focus(); }
  });
  ul.addEventListener('mousedown', (e) => e.preventDefault());
  ul.addEventListener('click', (e) => {
    const b = e.target.closest('.combo-opt'); if (!b) return;
    input.value = b.textContent;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    hide(); input.focus();
  });
}
combo($('#fileForm').client, comboClients);
$('#fileForm').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); $('#fileForm [value=save]').click(); } });
combo($('#fileForm').project, () => comboProjects($('#fileForm').client.value));
/* Client details (for "Bill to") */
function openClientEdit(id) {
  const c = client(id); if (!c) return;
  const f = $('#clientEditForm'); f.dataset.id = id;
  ['name', 'contactName', 'email', 'phone', 'address'].forEach((k) => { f[k].value = c[k] || ''; });
  $('#clientEditDialog').showModal(); f.address.focus();
}
document.addEventListener('click', (ev) => { const b = ev.target.closest('[data-edit-client]'); if (b) openClientEdit(b.dataset.editClient); });
$('#clientEditForm').addEventListener('submit', (ev) => {
  if (ev.submitter && ev.submitter.value !== 'save') return;
  const f = ev.target; const c = client(f.dataset.id); if (!c) return;
  const newName = f.name.value.trim() || c.name;
  if (newName !== c.name) { data.projects.forEach((p) => { if (p.client === c.name) p.client = newName; }); c.name = newName; }
  ['contactName', 'email', 'phone', 'address'].forEach((k) => { c[k] = f[k].value.trim(); });
  if (data.invoice && !data.invoice.sent && data.invoice.client === c.name && !data.invoice.edited) data.invoice = null;
  else if (data.invoice && !data.invoice.sent && data.invoice.client === c.name) data.invoice.billTo = [c.name, c.contactName, c.address, c.email, c.phone].filter(Boolean).join('\n');
  save(); renderAll();
});
/** Say who the work is for: pick or type a client, and pick or name a project. Time already on an untitled project moves with it. */
function applyWho(cname, pname) {
  if (!cname && !pname) return 'Add a client, a project, or both.';
  const cur = currentProject();
  const c = cname ? ensureClient(cname) : (cur ? client(data.settings.clientId) : null) || ensureClient('No client yet');
  c.archived = false;
  const name = pname || (cur && cur.name) || 'Untitled project';
  const existing = data.projects.find((p) => p.client === c.name && p.name.toLowerCase() === name.toLowerCase() && p !== cur);
  const oldClient = cur?.client;
  if (cur && cur.placeholder && existing) { // fold the untitled work into the project they picked
    data.tasks.forEach((t) => { if (t.projectId === cur.id) t.projectId = existing.id; });
    data.entries.forEach((e) => { if (e.projectId === cur.id) e.projectId = existing.id; });
    data.projects = data.projects.filter((p) => p !== cur);
    data.settings.clientId = c.id; data.settings.projectId = existing.id;
  } else if (cur && cur.placeholder) { // name the untitled project
    cur.client = c.name; cur.name = name;
    if (c.name !== 'No client yet' && name !== 'Untitled project') cur.placeholder = false;
    data.settings.clientId = c.id; data.settings.projectId = cur.id;
  } else if (existing || (cur && cur.client === c.name && cur.name.toLowerCase() === name.toLowerCase())) {
    const target = existing || cur;
    if (target !== cur) { if (isRunning()) pause(); commitSession(); data.current.taskId = null; }
    data.settings.clientId = c.id; data.settings.projectId = target.id;
  } else { // a brand new project
    if (isRunning()) pause();
    commitSession(); data.current.taskId = null;
    const p = newProjectFor(c, name);
    data.settings.clientId = c.id; data.settings.projectId = p.id;
  }
  if (oldClient && oldClient !== c.name && !data.projects.some((x) => x.client === oldClient)) data.clients = data.clients.filter((x) => x.name !== oldClient);
  save(); renderAll();
  return '';
}
/** "Start over": takes this run's time back out of the breakdown and clears the clock. */
function resetTimer() {
  if (!confirm('Are you sure you want to start over? The time from this run will be cleared.')) return;
  if (isRunning()) pause();
  for (const c of runChunks()) {
    let left = c.ms;
    for (const e of data.entries.filter((x) => x.taskId === c.taskId && x.draft).reverse()) {
      const take = Math.min(left, e.durationMs);
      e.durationMs -= take; left -= take;
      if (left <= 0) break;
    }
  }
  data.entries = data.entries.filter((e) => !(e.draft && e.durationMs < 1000));
  const t = currentTask();
  for (const id of [...runChunks().map((c) => c.taskId), t?.id]) {
    const x = task(id);
    if (x && x.unnamed && !data.entries.some((e) => e.taskId === x.id)) x.archived = true;
  }
  data.current.sessionMs = 0; data.current.taskId = null; data.current.run = [];
  save(); renderAll();
  $('#timerHint').textContent = 'Cleared. Press Start when you\'re ready.';
}
function chunkBarHtml(chunks) {
  const total = chunks.reduce((a, b) => a + b, 0);
  const H = 3600000;
  const scale = Math.max(H, Math.ceil(total / H) * H);
  return chunks.map((ms, i) => `<span style="width:${(ms / scale) * 100}%;background:${CHUNK_COLORS[i % CHUNK_COLORS.length]}"></span>`).join('');
}
function renderChunks() {
  const t = currentTask();
  const show = hasTimer() || runChunks().length > 0;
  $('#resetBtn').hidden = !show;
  const pid = t?.projectId || currentProject()?.id;
  $('#projectTotal').textContent = pid ? short(projectTotalMs()) : '—';
}
$('#whoDoneBtn').addEventListener('click', () => { if (!currentProject()) return; data.settings.whoDone = true; clientOpen = false; projectOpen = false; save(); renderAll(); $('#taskInput').focus(); });
$('#changeWhoBtn').addEventListener('click', () => { data.settings.whoDone = false; save(); renderAll(); $('#clientSelect').focus(); });
$('#newProjectLink').addEventListener('click', () => openNewProject(currentClient()?.id));
$('#doneList').addEventListener('click', (ev) => {
  const pl = ev.target.closest('[data-play]');
  if (pl) { switchToTask(pl.dataset.play, { start: true }); return; }
  const rf = ev.target.closest('[data-ref-task]');
  if (rf) { openRefDialog(rf.dataset.refTask); return; }
  const ed = ev.target.closest('[data-edit-task]');
  if (ed) openTaskDialog(ed.dataset.editTask);
});
$('#markBtn').addEventListener('click', markSwitch);
$('#stopBtn').addEventListener('click', stopTimer);
$('#resetBtn').addEventListener('click', resetTimer);

/** Starts timing a task by name (makes it if it doesn't exist yet), e.g. "Calls & emails". */
function timePart(name) {
  const t = projectTasks().find((x) => x.name.toLowerCase() === name.toLowerCase()) || addTask(name, currentProject()?.id);
  switchToTask(t.id, { start: true });
}

/* --- Log: ticked branches (or everything) move to Time logged --- */
const ticked = new Set();
function logBranches(ids) {
  let ms = 0, n = 0;
  for (const id of ids) {
    const t = task(id);
    if (!t) continue;
    if (t.id === data.current.taskId) { if (isRunning()) pause(); commitSession(); }
    const rows = data.entries.filter((e) => e.taskId === t.id && e.draft);
    rows.forEach((e) => { e.draft = false; ms += e.durationMs; e.refs = [...new Set([...(e.refs || []), ...(t.refs || [])])]; e.links = [...(t.links || [])]; });
    if (t.name) { t.done = true; n++; if (data.current.taskId === t.id) data.current.taskId = null; }
    ticked.delete(id);
  }
  save(); renderAll();
  $('#logHint').textContent = ms ? `${short(ms)} added to your invoice draft.` : n ? 'Ticked off.' : 'Nothing to add yet.';
}
function finishTask(id) { logBranches([id]); }
$('#logSelectedBtn').addEventListener('click', () => {
  const all = projectTasks();
  const ids = ticked.size ? [...ticked] : all.filter((t) => taskMs(t) > 0).map((t) => t.id);
  if (!ticked.size && !ids.length) { $('#logHint').textContent = 'Nothing to add yet. Time a task first.'; return; }
  logBranches(ids);
});

/* --- Now timing box --- */
function renderTimer() {
  const ct = currentTask();
  const ms = ct ? taskMs(ct) : elapsed(); // a task picks up where it left off
  $('#timeDisplay').textContent = clock(ms);
  const t = currentTask();
  if (t && document.activeElement?.dataset?.timeEdit !== t.id) $$(`[data-todo-time="${t.id}"]`).forEach((el) => { el.textContent = short(taskMs(t)); });
  renderChunks();
  renderTodoSession();
  document.title = isRunning() ? `${clock(ms)} · ${partName(t)}` : 'Designtime';
  renderMini();
}
function renderTimerControls() {
  const t = currentTask();
  const running = isRunning();
  const p = currentProject();
  const input = $('#taskInput');
  if (document.activeElement !== input) input.value = t && t.name && !t.unnamed ? t.name : '';
  const on = hasTimer() || running;
  input.placeholder = on ? 'Name this task (Sketches)' : 'Task name (Sketches)';
  $('#askLabel').textContent = 'Now working on';
  $('#timerStep').classList.toggle('is-on', on);
  renderClouds();
  // first time (or after Change): ask who it's for before anything else
  const who = false;
  $('#whoStep').hidden = !who;
  $('#timerStep').hidden = who;
  $('#contextRow').hidden = who;
  $('#whoDoneBtn').disabled = !p;
  $('#timerDate').textContent = new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const tp0 = project(t?.projectId) || p;
  $('#ctxWho').textContent = tp0 ? `${tp0.client} · ${tp0.name}` : '';
  $('#playBtn').innerHTML = running ? '<span aria-hidden="true">❚❚</span> Pause' : `<span aria-hidden="true">▶</span> ${on ? 'Resume' : 'Start'}`;
  $('#playBtn').classList.toggle('rainbow-btn', !on);
  $('#markBtn').classList.remove('rainbow-btn');
  $('#markBtn').hidden = !running;
  $('#stopBtn').hidden = !on;
  renderDoneSoFar();
  const pid = p?.id;
  const review = !on && !!pid && data.entries.some((e) => e.projectId === pid);
  const solo = !p;
  $('#buildBadge').hidden = !on;
  const view = $('#view-timer');
  if (view.classList.contains('is-solo') && !solo) { $('.col-right').classList.remove('slide-in'); void $('.col-right').offsetWidth; $('.col-right').classList.add('slide-in'); }
  view.classList.toggle('is-solo', solo);
  $('#timerStep').classList.toggle('is-paused', hasTimer() && !running);
  const dot = $('#liveDot');
  const state = running ? 'Timer running' : 'Timer stopped';
  dot.className = 'live-dot' + (running ? ' is-running' : '');
  dot.setAttribute('aria-label', state); dot.title = state;
  const tp = project(t?.projectId);
  if (running) $('#timerHint').textContent = tp && p && tp.id !== p.id ? `This timer is for ${tp.name} (${tp.client}).` : '';
  const r = moneyShort(+data.settings.defaultRate);
  renderRateNudge();
  renderRefs();
  renderTimer();
}
function renderRateNudge() {
  const r = moneyShort(+data.settings.defaultRate);
  $('#rateNudgeText').textContent = data.settings.rateSet
    ? `Your current default rate is ${r}/h. Every new project starts with it.`
    : `Let's set up your hourly default rate. Until you do, your current default is ${r}/h.`;
  $('#rateNudgeBtn').textContent = data.settings.rateSet ? 'Change it here' : 'Set it up here';
}
/** "Done so far": tasks you switched away from this session (only shows once you've switched). */
function renderDoneSoFar() {
  const p = currentProject();
  const lastStart = (x) => data.entries.filter((e) => e.taskId === x.id).reduce((m, e) => Math.max(m, e.start), x.id === data.current.taskId ? Date.now() : 0);
  const list = (p ? projectTasks() : []).filter((x) => x.name && (x.id === data.current.taskId || data.entries.some((e) => e.taskId === x.id)))
    .sort((a, b) => lastStart(b) - lastStart(a));
  $('#doneSoFar').hidden = !list.length;
  $('#doneList').innerHTML = list.map((x) => {
    const refs = (x.refs?.length || 0) + (x.links?.length || 0);
    const live = x.id === data.current.taskId && hasTimer();
    return `<li class="done-row ${x.unnamed ? 'is-unnamed' : ''} ${live ? 'is-live' : ''}">
      <span class="done-name">${x.unnamed ? 'Unnamed task <span class="todo-needs">· needs a name</span>' : esc(x.name)}</span>
      ${live ? '<span class="todo-live">Timing</span>' : ''}<span class="done-time" data-todo-time="${x.id}">${short(taskMs(x))}</span>
      <button type="button" class="ref-line" data-ref-task="${x.id}"><span aria-hidden="true">📎</span> ${refs ? `${refs} attached` : 'Attach'}</button>
      <button type="button" class="btn-link" data-edit-task="${x.id}" aria-label="Edit ${esc(partName(x))}: name and time">Edit</button>
      ${live ? '' : `<button type="button" class="todo-play" data-play="${x.id}" aria-label="Time ${esc(partName(x))} again">▶</button>`}
    </li>`;
  }).join('');
}
$('#taskInput').addEventListener('change', (ev) => {
  const name = ev.target.value.trim();
  addCloudFor(name);
  if (name) ensureSomeProject();
  const t = currentTask();
  if (!name && t && t.name && !hasTimer()) data.current.taskId = null; // cleared: Start times the whole project
  else if (t && t.name && name) renameTask(t, name);
  else if (name) { // typing a name picks that task (and moves a running timer to it)
    const nt = projectTasks().find((x) => x.name.toLowerCase() === name.toLowerCase()) || addTask(name, currentProject()?.id);
    switchToTask(nt.id);
  }
  save(); renderAll();
});
$('#taskInput').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') ev.target.blur(); });
/** Renaming a task renames its unbilled time too, so the invoice matches. */
function renameTask(t, name) {
  t.name = name;
  if (name !== 'Unnamed task') t.unnamed = false;
  data.entries.forEach((e) => { if (e.taskId === t.id && !e.billed) e.task = name; });
}
/** Typed a new time on a branch: its draft time becomes exactly that. */
function setDraftTime(t, ms) {
  if (t.id === data.current.taskId) { if (isRunning()) pause(); commitSession(); }
  const rows = data.entries.filter((e) => e.taskId === t.id && e.draft);
  const start = rows.length ? Math.min(...rows.map((e) => e.start)) : Date.now() - ms;
  data.entries = data.entries.filter((e) => !(e.taskId === t.id && e.draft));
  if (ms >= 1000) logTime(t, ms, start);
  save(); renderAll();
}

/* --- Project Breakdown (a tree: the project, with tasks branching off it) --- */
const SUGGESTED_PARTS = ['Sketches', 'First design', 'Revisions', 'Final files', 'Admin (meetings & consultations)'];
function timeCellHtml(t) {
  return `<button type="button" class="todo-time time-edit" data-time-for="${t.id}" data-todo-time="${t.id}"
    aria-label="Edit time on ${esc(partName(t))}: ${short(taskMs(t))}" title="Edit time">${short(taskMs(t))}</button>`;
}
function branchHtml(t, isMain) {
  const on = t.id === data.current.taskId;
  const live = on && isRunning();
  const refs = (t.refs?.length || 0) + (t.links?.length || 0);
  return `<li class="todo ${isMain ? 'todo-parent' : 'todo-sub'} ${on ? 'is-current' : ''} ${t.unnamed ? 'is-unnamed' : ''}">
    <input type="checkbox" class="todo-check" data-tick="${t.id}" ${ticked.has(t.id) ? 'checked' : ''} aria-label="Select ${esc(partName(t))} to add to the invoice draft" title="Select to add to the invoice draft">
    <span class="todo-main">
      ${t.unnamed ? `<button type="button" class="todo-name todo-rename" data-edit-task="${t.id}" aria-label="Name this task">Unnamed task <span class="todo-needs">· needs a name</span></button>` : `<span class="todo-name">${esc(partName(t))}</span>`}
      <span class="todo-meta">${isMain ? 'Main branch: general work on the project' : ''}${live ? `${isMain ? ' · ' : ''}<span class="todo-live">Timing</span>` : ''}${t.extra ? ' <span class="todo-extra">Extra</span>' : ''}</span>
      ${t.unnamed ? `<span class="name-chips" role="group" aria-label="Quick names">${SUGGESTED_PARTS.map((n) => `<button type="button" class="chip" data-name-task="${t.id}" data-name="${esc(n)}">${esc(n.replace(' (meetings & consultations)', ''))}</button>`).join('')}</span>` : ''}
      ${isMain ? '' : `<button type="button" class="ref-line" data-ref-task="${t.id}" aria-label="Attachments for ${esc(t.name)}: ${refs}"><span aria-hidden="true">📎</span> ${refs ? `${refs} attached` : 'Attach'}</button>`}
    </span>
    ${on ? '<span class="mini-nowtag todo-nowtag" data-todo-now hidden></span>' : ''}${timeCellHtml(t)}
    <button class="todo-play ${live ? 'is-live' : ''}" data-play="${t.id}" aria-label="${live ? 'Pause' : 'Start timing'} ${esc(partName(t))}">${live ? '❚❚' : '▶'}</button>
    ${isMain ? `<button class="todo-edit" data-edit-project="${t.projectId}" aria-label="Edit project ${esc(partName(t))}: name, client and rate">Edit</button>` : `<button class="todo-edit" data-edit-task="${t.id}" aria-label="Edit ${esc(t.name)}">Edit</button>`}
  </li>`;
}
function renderTodos() {
  const p = currentProject();
  if (!p) {
    $('#todoList').innerHTML = '<li class="hint">Pick or add a client and project in Details, and it becomes your main branch here.</li>';
  } else {
    const main = projectTasks().find((x) => !x.name);
    $('#todoList').innerHTML = (main && taskMs(main) > 0 ? branchHtml(main, true) : '') + namedParts().map((t) => branchHtml(t, false)).join('');
  }
  const have = new Set(projectTasks().map((t) => t.name.toLowerCase()));
  const sugg = SUGGESTED_PARTS.filter((n) => !have.has(n.toLowerCase()));
  $('#partSuggest').innerHTML = sugg.map((n) => `<button type="button" class="chip" data-suggest="${esc(n)}">+ ${esc(n)}</button>`).join('');
  $('#partSuggest').hidden = !sugg.length || !p;
  $('.tree-add').hidden = !p;
  const withTime = projectTasks().filter((t) => taskMs(t) > 0);
  const btn = $('#logSelectedBtn');
  btn.textContent = ticked.size ? `Add ${ticked.size} ticked to invoice draft` : `Add to invoice draft${withTime.length ? ` (${short(withTime.reduce((a, t) => a + taskMs(t), 0))})` : ''}`;
  btn.disabled = !ticked.size && !withTime.length;
}
/** The main branch may not exist yet (no time on it): make it when it's first used. */
const realId = (id) => (id === '__main' ? wholeTask().id : id);
$('#todoList').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-name-task]');
  if (!b) return;
  const t = data.tasks.find((x) => x.id === b.dataset.nameTask);
  if (t) { renameTask(t, b.dataset.name); save(); renderAll(); }
});
$('#partSuggest').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-suggest]');
  if (!b) return;
  addTask(b.dataset.suggest);
  save(); renderAll();
});
function addFromInput(start) {
  const input = $('#newTaskInput');
  const name = input.value.trim();
  if (!name) { input.focus(); return; }
  const t = addTask(name);
  input.value = '';
  if (start) switchToTask(t.id, { start: true }); else { save(); renderAll(); input.focus(); }
}
$('#newTaskForm').addEventListener('submit', (ev) => { ev.preventDefault(); addFromInput(false); });
$('#newTaskPlay').addEventListener('click', () => addFromInput(true));
$('#todoArea').addEventListener('click', (ev) => {
  const playBtn = ev.target.closest('[data-play]');
  if (playBtn) {
    const id = realId(playBtn.dataset.play);
    if (id === data.current.taskId && isRunning()) pause();
    else switchToTask(id, { start: true });
    return;
  }
  const te = ev.target.closest('[data-time-for]');
  if (te) {
    const id = te.dataset.timeFor;
    const t = id === '__main' ? null : task(id);
    const cur = short(t ? taskMs(t) : 0);
    te.outerHTML = `<input class="time-input" data-time-edit="${id}" value="${cur === '0m' ? '' : cur}" placeholder="1h 30m" aria-label="Time, like 1h 30m or 45m">`;
    const inp = $(`[data-time-edit="${id}"]`); inp.focus(); inp.select();
    return;
  }
  const rf = ev.target.closest('[data-ref-task]');
  if (rf) { openRefDialog(rf.dataset.refTask); return; }
  const ed = ev.target.closest('[data-edit-task]');
  if (ed) openTaskDialog(ed.dataset.editTask);
});
function finishTimeEdit(inp, keep) {
  if (!inp.isConnected || inp.dataset.done) return;
  inp.dataset.done = '1';
  const ms = parseDuration(inp.value || '0m');
  if (keep && ms !== null) setDraftTime(task(realId(inp.dataset.timeEdit)), ms); else renderAll();
}
$('#todoArea').addEventListener('keydown', (ev) => {
  const inp = ev.target.closest('[data-time-edit]');
  if (!inp) return;
  if (ev.key === 'Enter') { ev.preventDefault(); finishTimeEdit(inp, true); }
  if (ev.key === 'Escape') finishTimeEdit(inp, false);
});
$('#todoArea').addEventListener('focusout', (ev) => { const inp = ev.target.closest('[data-time-edit]'); if (inp) finishTimeEdit(inp, true); });
$('#todoArea').addEventListener('change', (ev) => {
  const box = ev.target.closest('[data-tick]');
  if (!box) return;
  const id = realId(box.dataset.tick);
  if (box.checked) ticked.add(id); else ticked.delete(id);
  $('#logHint').textContent = '';
  renderTodos();
});

/* --- Part dialog: rename, move to another project, mark as extra work, remove --- */
let editingTaskId = null;
function toggleExtraField(f) {
  $('.extra-field', f).hidden = project(f.projectId.value)?.billing !== 'flat';
}
function openTaskDialog(id) {
  const t = task(id);
  const f = $('#taskForm');
  editingTaskId = id || null;
  $('#taskDialogTitle').textContent = t ? 'Edit task' : 'New task';
  f.name.value = t ? (t.unnamed ? '' : t.name) : '';
  f.spent.value = t && taskMs(t) >= 1000 ? short(taskMs(t)) : '';
  f.spent.dataset.was = f.spent.value;
  f.projectId.innerHTML = projectOptions(t ? t.projectId : currentProject()?.id);
  f.extra.checked = !!t?.extra;
  toggleExtraField(f);
  $('#removeTaskBtn').hidden = !t;
  $('#taskDialog').showModal();
}
for (const f of [$('#taskForm'), $('#entryForm')]) f.projectId.addEventListener('change', () => toggleExtraField(f));
$('#taskForm').addEventListener('submit', (ev) => {
  if (ev.submitter && ev.submitter.value !== 'save') return;
  const f = ev.target;
  const t = task(editingTaskId) || addTask(f.name.value.trim(), f.projectId.value);
  const newName = f.name.value.trim() || (t.unnamed ? 'Unnamed task' : t.name);
  renameTask(t, newName);
  const extra = project(f.projectId.value)?.billing === 'flat' && f.extra.checked;
  t.projectId = f.projectId.value; t.extra = extra;
  data.entries.forEach((e) => { if (e.taskId === t.id && !e.billed) { e.projectId = t.projectId; e.extra = extra; } });
  if (f.spent.value.trim() !== (f.spent.dataset.was || '')) setDraftTime(t, parseDuration(f.spent.value.trim() || '0m'));
  save(); renderAll();
});
$('#removeTaskBtn').addEventListener('click', () => {
  const t = task(editingTaskId);
  if (!t || !confirm(`Remove "${partName(t)}" from your parts? Its time stays in the time log.`)) return;
  if (t.id === data.current.taskId) { if (isRunning()) pause(); commitSession(); }
  t.archived = true;
  if (data.current.taskId === t.id) data.current.taskId = null;
  $('#taskDialog').close(); save(); renderAll();
});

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
/** Attach files to a task (any kind: images, PDFs, docs…). Pictures are shrunk so they don't fill up the computer. */
async function addRefs(files) {
  const list = [...files];
  if (!list.length) return;
  const t = ensureRefTask();
  t.refs = t.refs || [];
  data.files = data.files || {};
  for (const f of list) {
    const id = uid();
    const isImg = f.type.startsWith('image/');
    await putRef(id, isImg ? await shrinkImage(f) : f);
    data.files[id] = { name: f.name || (isImg ? 'Screenshot' : 'File'), type: isImg ? 'image' : (f.type || 'file') };
    t.refs.push(id);
  }
  save(); renderAll();
}
const fileMeta = (id) => (data.files || {})[id] || { name: 'Picture', type: 'image' }; // older attachments were all pictures
/** Fills in <img data-ref-img="id"> pictures once they've loaded from storage. */
function hydrateRefs(root = document) {
  $$('img[data-ref-img]', root).forEach(async (img) => {
    if (img.getAttribute('src')) return;
    const url = await refUrl(img.dataset.refImg);
    if (url) img.src = url; else img.closest('.ref-thumb')?.classList.add('is-missing');
  });
}
function refThumbsHtml(ids, owner, label) {
  return ids.map((id) => {
    const m = fileMeta(id);
    return m.type === 'image'
      ? `<button type="button" class="ref-thumb" data-ref-open="${id}" data-ref-owner="${owner}" aria-label="Open ${esc(m.name)}, attached to ${esc(label)}"><img data-ref-img="${id}" alt=""></button>`
      : `<button type="button" class="file-chip" data-ref-open="${id}" data-ref-owner="${owner}" aria-label="Open ${esc(m.name)}, attached to ${esc(label)}"><span aria-hidden="true">📄</span> ${esc(m.name)}</button>`;
  }).join('');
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
/* Which task the Reference box is for: the one being timed, or a task you opened from the breakdown. */
let refTargetId = null;
const refTask = () => (refTargetId ? task(refTargetId) : currentTask());
const ensureRefTask = () => (refTargetId ? task(refTargetId) : ensureTask());
function openRefDialog(id) {
  refTargetId = id;
  $('#refDialogTitle').textContent = `Attachments for ${partName(task(id))}`;
  $('#refDialogBody').appendChild($('#refsBox'));
  renderRefs();
  $('#refDialog').showModal();
}
$('#refDialog').addEventListener('close', () => {
  refTargetId = null;
  $('#refsWrap').appendChild($('#refsBox'));
  renderAll();
});
function renderRefs() {
  const t = refTask();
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
  const files = [...(ev.clipboardData?.files || [])];
  if (!files.length) return;
  ev.preventDefault();
  addRefs(files);
});
$('#refLinkForm').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const input = $('#refLinkInput');
  const href = /^\S+\.\S+$/.test(input.value.trim()) ? safeUrl(input.value) : '';
  if (!href) { input.setCustomValidity('Paste a web link, like figma.com/file/…'); input.reportValidity(); return; }
  const t = ensureRefTask();
  t.links = [...(t.links || []), { url: input.value.trim(), label: '' }];
  input.value = '';
  save(); renderAll();
});
$('#refLinkInput').addEventListener('input', (ev) => ev.target.setCustomValidity(''));
$('#refLinks').addEventListener('click', (ev) => {
  const x = ev.target.closest('[data-link-remove]');
  const t = refTask();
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
  const m = fileMeta(viewing.id);
  const url = await refUrl(viewing.id);
  $('#refViewerImg').hidden = m.type !== 'image';
  $('#refViewerImg').src = m.type === 'image' ? url : '';
  $('#refViewerName').textContent = m.name;
  $('#refViewerOpen').href = url; $('#refViewerOpen').download = m.name;
  $('#refViewer').showModal();
});
$('#refRemoveBtn').addEventListener('click', () => {
  if (!viewing || !confirm(`Remove ${fileMeta(viewing.id).name}?`)) return;
  const [kind, id] = viewing.owner.split(':');
  const holder = kind === 'task' ? task(id) : data.entries.find((e) => e.id === id);
  if (holder) holder.refs = (holder.refs || []).filter((x) => x !== viewing.id);
  save();
  deleteRef(viewing.id);
  $('#refViewer').close();
  viewing = null;
  renderAll();
});

/* ---------- 4. TIME LOGGED ----------
   No billed switches: everything you log goes on your next invoice. Saving an invoice tags its time
   "Invoiced <date> · <number>" (entry.billed, entry.invoicedOn, entry.invoiceNo) so it's never charged twice. */

function entryHtml(e) {
    const name = e.task || 'General work';
    return `<li class="entry ${e.billed ? 'is-invoiced' : ''}" data-id="${e.id}">
      <button class="entry-main" data-edit="${e.id}" aria-label="Edit ${esc(name)}, ${short(e.durationMs)}">
        <span class="entry-task">${esc(name)}${e.extra ? ' <span class="todo-extra">Extra</span>' : ''}</span>
        <span class="entry-meta">${prettyDate(e.start)}${e.notes ? ' · ' + esc(e.notes) : ''}</span>
      </button>
      <span class="entry-time">${short(e.durationMs)}</span>
      ${e.billed ? `<span class="invoiced-tag">Invoiced${e.invoicedOn ? ' ' + prettyDate(e.invoicedOn) : ''}${e.invoiceNo ? ' · ' + esc(e.invoiceNo) : ''}</span>` : ''}
      ${e.refs?.length || e.links?.length ? `<div class="entry-refs">${refThumbsHtml(e.refs || [], `entry:${e.id}`, name)}${refLinksHtml(e.links || [], false)}</div>` : ''}
    </li>`;
}
function renderEntries() {
  const cp = currentProject();
  const all = loggedEntries().filter((e) => e.projectId === (cp?.id ?? null)).sort((a, b) => (b.start + b.durationMs) - (a.start + a.durationMs));
  const open = all.filter((e) => !e.billed);
  const done = all.filter((e) => e.billed);
  const ms = open.reduce((s, e) => s + e.durationMs, 0);
  const dp = currentProject();
  $('#draftFor').innerHTML = !dp ? '' : (dp.placeholder
    ? `<span>${esc(dp.client === 'No client yet' ? 'No client yet' : dp.client)} · ${esc(dp.name)}</span> <button type="button" class="btn-link" data-open-who>Choose client and project</button>`
    : `<span class="draft-for-client">${esc(dp.client)}</span> · <span class="draft-for-proj">${esc(dp.name)}</span> <button type="button" class="btn-link" data-open-who aria-label="Change client and project">✎ Change</button>`);
  $('#entriesTotals').innerHTML = open.length ? esc(`${short(ms)} ready for your next invoice${cp ? ' · ' + money(hours(ms) * rateOf(cp)) + ' at ' + moneyShort(rateOf(cp)) + '/h' : ''}`) + ' <button type="button" class="btn-link rate-edit-link" data-view="settings" data-goto="rateHelper" aria-label="Edit your hourly rate in Settings"><span aria-hidden="true">✎</span> Edit rate</button>' : '';
  $('#entriesEmpty').hidden = open.length > 0;
  $('#invoiceCta').hidden = !open.length;
  $('#entriesList').innerHTML = open.map(entryHtml).join('');
  $('#invoicedWrap').hidden = !done.length;
  $('#invoicedCount').textContent = done.length;
  $('#invoicedList').innerHTML = done.map(entryHtml).join('');
  hydrateRefs($('#entriesList')); hydrateRefs($('#invoicedList'));
}

$('.logged').addEventListener('click', (ev) => {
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

/* Edit time, or "Add time" for work you forgot to time (a call, an email…) */
let editingEntryId = null;
function openEntryDialog(id, note) {
  const f = $('#entryForm');
  const e = id ? data.entries.find((x) => x.id === id) : null;
  const t = currentTask();
  editingEntryId = id || null;
  $('#entryDialogTitle').textContent = e ? 'Edit time' : 'Add time you forgot to track';
  $('#entryDialogNote').hidden = !note;
  $('#entryDialogNote').textContent = note || '';
  $('#deleteEntryBtn').hidden = !e;
  const pid = e ? e.projectId : currentProject()?.id || activeProjects()[0]?.id;
  f.projectId.innerHTML = projectOptions(pid, true);
  f.task.value = e ? e.task : (t && t.projectId === pid ? t.name : '');
  $('#entryPartList').innerHTML = data.tasks.filter((x) => x.projectId === pid && x.name && !x.archived)
    .map((x) => `<option value="${esc(x.name)}">`).join('') + SUGGESTED_PARTS.map((n) => `<option value="${esc(n)}">`).join('');
  f.date.value = dateInputValue(e ? e.start : Date.now());
  f.duration.value = e ? short(e.durationMs) : '';
  f.notes.value = e ? e.notes || '' : '';
  f.extra.checked = !!e?.extra;
  toggleExtraField(f);
  $('#entryDialog').showModal();
}

$('#entryForm').addEventListener('submit', (ev) => {
  if (ev.submitter && ev.submitter.value !== 'save') return;
  const f = ev.target;
  const ms = parseDuration(f.duration.value);
  if (ms === null) { ev.preventDefault(); f.duration.setCustomValidity('Try 20m, 1:30 or 1.5h'); f.duration.reportValidity(); return; }
  let e = data.entries.find((x) => x.id === editingEntryId);
  if (!e) { e = { id: uid(), billed: false }; data.entries.unshift(e); }
  const day = fromDateInput(f.date.value);
  const keepTime = e.start ? new Date(e.start) : new Date(Date.now() - ms); // new entries count as "just finished"
  day.setHours(keepTime.getHours(), keepTime.getMinutes());
  const name = f.task.value.trim();
  // Time for a part goes with that part (it's made if it's new), so it shows in the Parts list too.
  let t = data.tasks.find((x) => x.name.toLowerCase() === name.toLowerCase() && x.projectId === f.projectId.value && !x.archived);
  if (!t) { t = { id: uid(), name, projectId: f.projectId.value, extra: false, done: false, archived: false, createdAt: Date.now() }; data.tasks.push(t); }
  const extra = project(f.projectId.value)?.billing === 'flat' && f.extra.checked;
  Object.assign(e, { task: name, taskId: t.id, projectId: f.projectId.value, extra,
    start: day.getTime(), durationMs: ms, notes: f.notes.value.trim() });
  save(); renderAll();
});
$('#entryForm').duration.addEventListener('input', (ev) => ev.target.setCustomValidity(''));
$('#deleteEntryBtn').addEventListener('click', () => {
  if (!confirm('Delete this time?')) return;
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
function clientEntries(c) { const ids = new Set(clientProjects(c).map((p) => p.id)); return loggedEntries().filter((e) => ids.has(e.projectId)); }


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
  const p = { id: uid(), name, client: c.name, billing: 'hourly', rate: +data.settings.defaultRate || 0, flatFee: 0, rounds: 2,
    archived: false, brief: '', links: [], notes: '', due: '', createdAt: Date.now() };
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
  if (!isRunning()) { commitSession(); data.current.taskId = null; } // a running timer keeps running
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
  return openNewProject(currentClient()?.id);
}
function oldNewProject() {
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
  const c = currentClient();
  const p = currentProject();
  // client menu
  const cs = $('#clientSelect');
  if (document.activeElement !== cs) {
    cs.innerHTML = data.clients.filter((x) => !x.archived).sort((a, b) => a.name.localeCompare(b.name))
      .map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('') + '<option value="__new">+ New client…</option>';
    if (!c) cs.insertAdjacentHTML('afterbegin', '<option value="" disabled>Pick or add a client</option>');
    cs.value = c ? c.id : '';
  }
  $('#clientInfo').hidden = !(clientOpen && c);
  setArrow($('#clientToggle'), clientOpen && !!c, 'client profile');
  $('#clientToggle').hidden = !c;
  $('#clientSummary').textContent = c && !clientOpen ? [c.contactName, c.email, c.phone].filter(Boolean).join(' · ') : (!c ? 'Add your first client to start.' : '');
  if (c && (builtClientId !== c.id)) {
    builtClientId = c.id;
    ['name', 'contactName', 'email', 'phone', 'notes'].forEach((k) => { $(`#clientInfo [data-cfield=${k}]`).value = c[k] || ''; });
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
  const noClient = !c;
  ps.disabled = noClient;
  $('#projectBox').classList.toggle('is-disabled', noClient);
  if (noClient) ps.innerHTML = '<option value="">Choose a client first</option>';
  $('#projectInfo').hidden = !(projectOpen && p);
  // Nothing below Details works until a client and a project are chosen
  const locked = !p && !hasTimer();
  for (const el of [$('.col-right')]) { el.inert = locked; el.classList.toggle('is-locked', locked); }
  setArrow($('#projectToggle'), projectOpen && !!p, 'project brief and links');
  $('#projectToggle').hidden = !p;
  const links = (p?.links || []).filter((l) => safeUrl(l.url));
  const first = (p?.brief || '').split('\n').find((x) => x.trim()) || '';
  $('#projectSummary').textContent = !p || projectOpen ? '' : [first.length > 60 ? first.slice(0, 60) + '…' : first,
    links.length ? `${links.length} link${links.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ') || (c ? 'No brief yet' : 'Each client has their own projects.');
  if (p) {
    $('#projectBilling').textContent = billingText(p);
  }
  if (p && (builtProjectId !== p.id)) {
    builtProjectId = p.id;
    ['name', 'brief', 'due'].forEach((k) => { $(`#projectInfo [data-pfield=${k}]`).value = p[k] || ''; });
    $('#projectLinks').innerHTML = (p.links?.length ? p.links : [{ label: '', url: '' }]).map(linkRowHtml).join('');
  }
}

$('#clientSelect').addEventListener('change', (ev) => (ev.target.value === '__new' ? newClient() : pickClient(ev.target.value)));
$('#projectSelect').addEventListener('change', (ev) => {
  if (ev.target.value === '__new') return void newProject();
  if (ev.target.value) pickProject(ev.target.value);
});
document.addEventListener('click', (ev) => {
  const f = ev.target.closest('[data-fold]');
  if (!f) return;
  if (f.dataset.fold === 'client') clientOpen = false; else projectOpen = false;
  builtClientId = null; builtProjectId = null;
  renderAll();
  (f.dataset.fold === 'client' ? $('#clientToggle') : $('#projectToggle')).focus();
});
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
const projSortNewest = () => data.settings.projSort !== 'old';
function sortProjects(list) {
  const dir = projSortNewest() ? -1 : 1;
  return [...list].sort((a, b) => dir * ((a.createdAt || 0) - (b.createdAt || 0)));
}
function sortToggleHtml() {
  return `<button type="button" class="btn-small" data-proj-sort aria-label="Sort projects: ${projSortNewest() ? 'newest first' : 'oldest first'}. Press to flip.">${projSortNewest() ? 'Newest first ↓' : 'Oldest first ↑'}</button>`;
}
function dueText(p) {
  if (!p.due) return '';
  const d = new Date(p.due + 'T00:00');
  return isNaN(d) ? '' : 'Due ' + d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
function projectCardHtml(p, { withClient = true, canWork = true } = {}) {
  const cover = p.cover ? `<img class="project-cover" src="${esc(p.cover)}" alt="">` : '<span class="project-cover project-cover-empty" aria-hidden="true"></span>';
  const es = data.entries.filter((e) => e.projectId === p.id);
  const ms = es.reduce((a, e) => a + e.durationMs, 0);
  const ready = es.filter((e) => !e.draft && !e.billed).reduce((a, e) => a + e.durationMs, 0);
  const last = es.reduce((m, e) => Math.max(m, e.start), 0);
  return `<li class="project-card ${p.archived ? 'is-finished' : ''}">
    ${cover}
    <span class="project-card-name">${esc(p.name)}${p.archived ? ' <span class="entry-meta">· finished</span>' : ''}</span>
    <span class="entry-meta">${[withClient ? esc(p.client) : '', 'Started ' + prettyDate(p.createdAt || Date.now()), esc(dueText(p))].filter(Boolean).join(' · ')}</span>
    <span class="entry-meta">${esc(billingText(p))}</span>
    <span class="entry-meta">${short(ms)} tracked${ready ? ` · ${short(ready)} ready to invoice` : ''}${last ? ' · last worked ' + prettyDate(last) : ''}</span>
    ${p.brief ? `<p class="brief project-card-brief">${esc(p.brief)}</p>` : ''}
    <span class="card-actions">
      ${canWork && !p.archived ? `<button class="btn-small btn-primary-small" data-work-project="${p.id}">Start working</button>` : ''}
      <button class="btn-link" data-edit-project="${p.id}">Edit</button>
    </span>
  </li>`;
}
function renderProjectCards() {
  const past = data.settings.projTab === 'past';
  $$('[data-proj-tab]').forEach((b) => { const on = (b.dataset.projTab === 'past') === past; b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', on); });
  const list = sortProjects(data.projects.filter((p) => !!p.archived === past));
  $('#projectsGrid').innerHTML = list.map((p) => projectCardHtml(p)).join('');
  $('#projectsEmpty').hidden = list.length > 0;
  $('#homeTools').hidden = !list.length;
  $('#projectsEmptyTitle').textContent = past ? 'No past projects' : 'No projects yet';
  $('#projectsEmptySub').textContent = past ? 'Finished projects land here.' : 'Why not start one?';
  $$('#view-projects [data-proj-sort]').forEach((b) => { b.outerHTML = sortToggleHtml(); });
}
document.addEventListener('click', (ev) => {
  const pt = ev.target.closest('[data-proj-tab]');
  if (pt) { data.settings.projTab = pt.dataset.projTab; save(); renderProjectCards(); return; }
  if (ev.target.closest('[data-new-project]')) { openNewProject(); return; }
  const npf = ev.target.closest('[data-new-project-for]');
  if (npf) { openNewProject(npf.dataset.newProjectFor); return; }
  if (ev.target.closest('[data-proj-sort]')) {
    data.settings.projSort = projSortNewest() ? 'old' : 'new';
    save(); renderProjectCards(); renderClients();
    return;
  }
  const wp = ev.target.closest('[data-work-project]');
  if (wp) {
    const p = project(wp.dataset.workProject);
    data.settings.clientId = clientByName(p.client)?.id || null;
    pickProject(p.id); showView('timer');
  }
});
function clientProjectsHtml(x) {
  const ps = clientProjects(x);
  if (!ps.length) return '<p class="hint">No projects yet.</p>';
  return `<div class="card-projects-head"><span class="box-title">Projects</span>${sortToggleHtml()}</div>
    <ul class="project-cards">${sortProjects(ps).map((p) => projectCardHtml(p, { withClient: false, canWork: !x.archived })).join('')}</ul>`;
}
function oldClientProjectsHtml(x) {
  const projects = clientProjects(x).sort((a, b) => a.archived - b.archived || a.name.localeCompare(b.name));
  if (!projects.length) return '<p class="hint">No projects yet.</p>';
  return `<ul class="card-projects">${projects.map((p) => {
    const es = loggedEntries().filter((e) => e.projectId === p.id);
    const ms = es.reduce((s, e) => s + e.durationMs, 0);
    const unbilled = es.filter((e) => !e.billed).reduce((s, e) => s + e.durationMs, 0);
    const links = (p.links || []).filter((l) => safeUrl(l.url));
    return `<li class="card-project">
      <div class="card-project-head">
        <span class="entry-task">${esc(p.name)}${p.archived ? ' <span class="entry-meta">· finished</span>' : ''}</span>
        <button class="btn-link" data-edit-project="${p.id}">Edit rate</button>
        ${!x.archived && !p.archived ? `<button class="btn-small" data-work-project="${p.id}">Start working</button>` : ''}
      </div>
      <span class="entry-meta">${esc(billingText(p))} · ${short(ms)} tracked${unbilled ? ` · ${short(unbilled)} ready to invoice` : ''}</span>
      ${p.brief ? `<p class="brief">${esc(p.brief)}</p>` : ''}
      ${links.length ? `<ul class="link-list">${links.map((l) => `<li><a href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener noreferrer">${esc(l.label || l.url)}</a></li>`).join('')}</ul>` : ''}
      ${p.notes ? `<p class="entry-meta">${esc(p.notes)}</p>` : ''}
    </li>`;
  }).join('')}</ul>`;
}
function clientInvoicesHtml(x) {
  const list = (data.invoices || []).filter((v) => v.client === x.name);
  if (!list.length) return '';
  return `<p class="field-title">Past invoices</p><ul class="link-list">${list.map((v) =>
    `<li>${esc(v.number)} · ${prettyDate(fromDateInput(v.date))} · ${money(v.total)}</li>`).join('')}</ul>`;
}
function initials(name) {
  return (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
}
function clientCardHtml(x) {
  const entries = clientEntries(x);
  const unbilled = entries.filter((e) => !e.draft && !e.billed).reduce((s, e) => s + e.durationMs, 0);
  const total = entries.reduce((s, e) => s + e.durationMs, 0);
  const projects = clientProjects(x);
  const last = entries.reduce((m, e) => Math.max(m, e.start), 0);
  const open = openCards.has(x.id);
  const cover = x.cover
    ? `<img class="project-cover" src="${esc(x.cover)}" alt="">`
    : `<span class="project-cover project-cover-empty client-cover-initials" aria-hidden="true"><svg viewBox="0 0 48 48" width="56" height="56"><circle cx="24" cy="17" r="9" fill="currentColor"/><path d="M6 44c0-10 8-16 18-16s18 6 18 16z" fill="currentColor"/></svg></span>`;
  return `<li class="project-card client-card ${x.archived ? 'is-finished' : ''}">
    <span class="client-cover-wrap">${cover}
      <label class="cover-change">${x.cover ? 'Change picture' : 'Add picture'}<input type="file" accept="image/*" data-client-cover="${x.id}" class="visually-hidden"></label>
    </span>
    <span class="project-card-name">${esc(x.name)}${x.archived ? ' <span class="entry-meta">· archived</span>' : ''}</span>
    <span class="entry-meta">${[x.contactName, x.email].filter(Boolean).map(esc).join(' · ') || 'No contact saved'}</span>
    <span class="entry-meta client-address">${x.address ? esc(x.address.replace(/\n/g, ', ')) : 'No address yet'}</span>
    <span class="entry-meta">${projects.length} project${projects.length === 1 ? '' : 's'} · ${short(total)} tracked${last ? ' · last worked ' + prettyDate(last) : ''}</span>
    <span class="entry-meta">${unbilled ? short(unbilled) + ' ready to invoice' : 'All invoiced'}</span>
    ${projects.length ? `<button class="btn-link client-show-projects" data-toggle-card="${x.id}" aria-expanded="${open}">${open ? 'Hide projects ▴' : 'Show projects ▾'}</button>` : '<span class="entry-meta client-show-projects is-none">No projects yet</span>'}
    ${open ? clientProjectsHtml(x) + clientInvoicesHtml(x) : ''}
    <span class="card-actions">
      ${x.archived
        ? `<button class="btn-small" data-restore-client="${x.id}">Restore</button>`
        : `<button class="btn-small btn-primary-small" data-new-project-for="${x.id}">+ New project</button>
           <button class="btn-link" data-edit-client="${x.id}">Edit details</button>
           <button class="btn-link btn-link-muted" data-archive-client="${x.id}">Archive</button>`}
    </span>
  </li>`;
}
function renderClients() {
  renderBars();
  const past = data.settings.clientTab === 'past';
  $$('[data-client-tab]').forEach((b) => { const on = (b.dataset.clientTab === 'past') === past; b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', on); });
  const list = data.clients.filter((c) => !!c.archived === past).sort((a, b) => a.name.localeCompare(b.name));
  $('#clientsList').innerHTML = list.map(clientCardHtml).join('');
  $('#clientsList').classList.add('project-cards');
  $('#clientsEmpty').hidden = list.length > 0 || !$('#newClientForm').hidden;
  $('#clientTools').hidden = !list.length || past;
  $('#clientsEmptyTitle').textContent = past ? 'No past clients' : 'No clients yet';
  $('#clientsEmptySub').textContent = past ? 'Archived clients land here.' : 'Add the people you design for.';
  $$('#clientsEmpty [data-new-client]').forEach((b) => { b.hidden = past; });
}
function openNewClientForm() {
  data.settings.clientTab = 'active';
  $('#newClientForm').hidden = false;
  renderClients();
  $('#newClientName').value = ''; $('#newClientName').focus();
}
document.addEventListener('click', (ev) => {
  const ct = ev.target.closest('[data-client-tab]');
  if (ct) { data.settings.clientTab = ct.dataset.clientTab; save(); renderClients(); return; }
  if (ev.target.closest('[data-new-client]')) openNewClientForm();
});
$('#newClientForm').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const name = $('#newClientName').value.trim();
  if (!name) { $('#newClientName').focus(); return; }
  const c = ensureClient(name);
  c.archived = false;
  // new clients stay compact like the rest
  $('#newClientForm').hidden = true;
  save(); renderAll();
});
$('#newClientCancel').addEventListener('click', () => { $('#newClientForm').hidden = true; renderClients(); });
$('#view-clients').addEventListener('click', (ev) => {
  const tg = ev.target.closest('[data-toggle-card]');
  if (tg) {
    const id = tg.dataset.toggleCard;
    if (openCards.has(id)) openCards.delete(id); else openCards.add(id);
    renderClients(); $(`[data-toggle-card="${id}"]`)?.focus(); return;
  }
  if (ev.target.closest('[data-work-project], [data-proj-sort]')) return;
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

/* ---------- 5. PROJECTS: hourly rate, or one agreed price ---------- */

/** "Hourly · $52/h" or "Flat fee $1,500 · 2 rounds · extra work $52/h" */
function billingText(p) {
  if (p.billing === 'flat') return `Flat fee ${money(p.flatFee)} · ${p.rounds ?? 2} revision round${p.rounds === 1 ? '' : 's'} included · extra work ${moneyShort(rateOf(p))}/h`;
  return `Hourly · ${moneyShort(rateOf(p))}/h`;
}

function clients() { return [...new Set([...data.clients.filter((c) => !c.archived).map((c) => c.name), ...data.projects.filter((p) => !p.archived).map((p) => p.client)])].sort(); }
function renderProjects() {
  $('#clientSuggestions').innerHTML = clients().map((c) => `<option value="${esc(c)}">`).join('');
}

let editingProjectId = null;
function openProjectDialog(id) {
  const p = project(id);
  const f = $('#projectForm');
  editingProjectId = id || null;
  $('#projectDialogTitle').textContent = p ? 'Project and rate' : 'New project';
  f.name.value = p ? p.name : '';
  f.client.value = p ? p.client : (currentClient()?.name || '');
  f.billing.value = p ? p.billing : 'hourly';
  f.rate.value = p ? rateOf(p) : (data.settings.defaultRate || '');
  f.flatFee.value = p ? p.flatFee || '' : '';
  f.rounds.value = p ? p.rounds ?? 2 : 2;
  $('#archiveProjectBtn').hidden = !p;
  $('#archiveProjectBtn').textContent = p && p.archived ? 'Move back to active' : 'Mark as finished';
  toggleBillingFields();
  $('#projectDialog').showModal();
}
function toggleBillingFields() {
  const f = $('#projectForm');
  const flat = f.billing.value === 'flat';
  f.classList.toggle('is-flat', flat);
  $('[data-rate-label]', f).textContent = flat ? 'Hourly rate for extra work' : 'Hourly rate';
}
for (const r of $$('#projectForm [name=billing]')) r.addEventListener('change', toggleBillingFields);

$('#projectForm').addEventListener('submit', (ev) => {
  builtProjectId = null; // refresh the project box with what was saved
  if (ev.submitter && ev.submitter.value !== 'save') return;
  const f = ev.target;
  let p = project(editingProjectId);
  if (!p) { p = { id: uid(), archived: false, brief: '', links: [], notes: '', due: '', createdAt: Date.now() }; data.projects.push(p); }
  Object.assign(p, {
    name: f.name.value.trim(), client: (ensureClient(f.client.value) || { name: f.client.value.trim() }).name,
    billing: f.billing.value, rate: +f.rate.value || 0, flatFee: +f.flatFee.value || 0, rounds: f.rounds.value === '' ? 2 : +f.rounds.value,
  });
  if (p.billing !== 'flat') data.entries.forEach((e) => { if (e.projectId === p.id) e.extra = false; });
  save(); renderAll();
});

$('#archiveProjectBtn').addEventListener('click', () => {
  const p = project(editingProjectId);
  if (p) { p.archived = !p.archived; save(); renderAll(); }
  $('#projectDialog').close();
});
document.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-edit-project]');
  if (b) openProjectDialog(b.dataset.editProject);
});

/* ---------- 6. INVOICE ---------- */
/*
  The invoice is built from unbilled time, then kept as a draft you can edit freely:
  data.invoice = { client, number, date, due, from, billTo, notes, taxOn, taxLabel, taxPct, entryIds, flatIds, edited,
                   lines: [{ id, kind: 'item'|'detail', desc, qty, unit, rate }] }
  "detail" lines are grey notes with no price (what a flat fee covered, a link to the work).
  A line with unit "discount" takes its amount off the total.
*/

function invoiceEntries() {
  const client = $('#invClient').value;
  const from = $('#invFrom').value ? fromDateInput($('#invFrom').value).setHours(0, 0, 0, 0) : 0;
  const to = $('#invTo').value ? fromDateInput($('#invTo').value).setHours(23, 59, 59, 999) : Infinity;
  return data.entries.filter((e) => {
    const p = project(e.projectId);
    return p && p.client === client && e.start >= from && e.start <= to && !e.billed && !e.draft;
  });
}

function line(kind, desc, qty, unit, rate) { return { id: uid(), kind, desc, qty: round2(qty), unit, rate: round2(rate) }; }
/** Hours for the invoice, rounded to the step in Settings (nearest, never less than one step). */
function billHours(ms) {
  const step = +data.settings.rounding || 0;
  if (!step) return round2(hours(ms));
  const mins = ms / 60000;
  return round2((Math.max(1, Math.round(mins / step)) * step) / 60);
}
const lineAmount = (l) => (l.unit === 'discount' ? -Math.abs((+l.qty || 0) * (+l.rate || 0)) : (+l.qty || 0) * (+l.rate || 0));

/** Turns unbilled time into invoice lines. Simple = one line per part. Detailed = every session with its date and note. */
function buildLines(entries, detailed = false) { // v77: invoices are always Simple, one line per task
  const lines = [];
  const flatIds = [];
  const byProject = new Map();
  for (const e of entries) {
    if (!byProject.has(e.projectId)) byProject.set(e.projectId, []);
    byProject.get(e.projectId).push(e);
  }
  // Flat-fee projects not billed yet get their price even with no time logged in these dates
  for (const p of data.projects) {
    if (p.billing === 'flat' && !p.flatBilled && !p.archived && p.client === $('#invClient').value && !byProject.has(p.id)) byProject.set(p.id, []);
  }
  for (const [pid, list] of byProject) {
    const p = project(pid);
    const rate = rateOf(p);
    const flat = p.billing === 'flat';
    const hourly = flat ? list.filter((e) => e.extra) : list;
    const covered = flat ? list.filter((e) => !e.extra) : [];
    const label = (name) => (name ? `${p.name}: ${name}` : `${p.name}: Design work`);
    if (flat && !p.flatBilled) {
      lines.push(line('item', `${p.name}: agreed price (includes ${p.rounds ?? 2} revision round${p.rounds === 1 ? '' : 's'})`, 1, 'project', p.flatFee));
      flatIds.push(p.id);
    }
    if (flat && covered.length) {
      const byPart = new Map();
      for (const e of [...covered].sort((x, y) => x.start - y.start)) byPart.set(e.task || 'Design work', (byPart.get(e.task || 'Design work') || 0) + e.durationMs);
      for (const [name, ms] of byPart) lines.push(line('detail', `${name} (included in the agreed price)`, billHours(ms), 'hrs', 0));
    }
    if (detailed) {
      for (const e of [...hourly].sort((a, b) => a.start - b.start)) {
        lines.push(line('item', `${prettyDate(e.start)} · ${label(e.task)}${e.extra ? ' (extra work)' : ''}${e.notes ? ': ' + e.notes : ''}`, billHours(e.durationMs), 'hrs', rate));
        for (const l of e.links || []) { const href = safeUrl(l.url); if (href) lines.push(line('detail', `See the work: ${href}`, 0, '', 0)); }
      }
    } else {
      const byPart = new Map();
      for (const e of [...hourly].sort((x, y) => x.start - y.start)) {
        const k = (e.task || '') + (e.extra ? ' (extra work)' : '');
        byPart.set(k, (byPart.get(k) || 0) + e.durationMs);
      }
      for (const [name, ms] of byPart) lines.push(line('item', label(name), billHours(ms), 'hrs', rate));
    }
  }
  return { lines, flatIds };
}

function dueWords(inv) {
  if (!inv.due) return '';
  const d = fromDateInput(inv.due);
  const days = Math.round((d - fromDateInput(inv.date || dateInputValue(Date.now()))) / 86400000);
  return `Please pay by ${d.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}${days > 0 ? ` (${days} days)` : ''}.`;
}

function buildInvoice() {
  const s = data.settings;
  const entries = invoiceEntries();
  const due = new Date(); due.setDate(due.getDate() + (+s.dueDays || 0));
  const { lines, flatIds } = buildLines(entries);
  const c = clientByName($('#invClient').value);
  data.invoice = {
    client: $('#invClient').value,
    number: `INV-${String(s.invoiceCounter).padStart(4, '0')}`,
    date: dateInputValue(Date.now()),
    due: dateInputValue(due),
    from: [s.bizName, s.bizEmail, s.bizContact, s.taxOn && s.taxNumber ? `GST/HST no. ${s.taxNumber}` : ''].filter(Boolean).join('\n'),
    billTo: [$('#invClient').value, c?.contactName, c?.address, c?.email, c?.phone].filter(Boolean).join('\n'),
    lines,
    notes: s.invoiceNotes,
    taxOn: !!s.taxOn,
    taxLabel: s.taxLabel || 'HST',
    taxPct: s.taxOn ? +s.taxPct || 0 : 0,
    entryIds: entries.map((e) => e.id),
    flatIds,
    edited: false,
  };
  save();
}

function invoiceTotals(inv) {
  const subtotal = inv.lines.filter((l) => l.kind === 'item').reduce((s, l) => s + lineAmount(l), 0);
  const tax = inv.taxOn ? subtotal * ((+inv.taxPct || 0) / 100) : 0;
  return { subtotal, tax, total: subtotal + tax };
}

function renderInvoice() {
  $('#invDetail').value = data.settings.invoiceDetail || 'summary';
  const sel = $('#invClient');
  const keep = data.invoice?.client || currentClient()?.name || sel.value;
  sel.innerHTML = clients().map((c) => `<option>${esc(c)}</option>`).join('') + '<option value="__new">+ New client…</option>';
  if (keep && clients().includes(keep)) sel.value = keep;
  if (!clients().length) { $('#invoiceSheet').innerHTML = '<p class="empty">Add a client first (Clients tab).</p>'; return; }
  if (!data.invoice || (!data.invoice.edited && !data.invoice.sent)) buildInvoice(); // follows your latest time until you edit it
  const inv = data.invoice;
  const t = invoiceTotals(inv);
  const rows = inv.lines.map((l, i) => l.kind === 'detail' ? `
      <tr class="inv-sub" data-line="${l.id}">
        <td><input class="inv-field" data-k="desc" value="${esc(l.desc)}" aria-label="Breakdown line ${i + 1} description"></td>
        <td class="num">${l.qty ? `<input class="inv-field num" data-k="qty" type="number" step="0.01" value="${l.qty}" aria-label="Breakdown line ${i + 1} hours">` : ''}</td>
        <td class="num">${l.qty ? esc(l.unit) : ''}</td><td></td><td></td>
        <td class="no-print"><button class="icon-btn small" data-del-line aria-label="Remove breakdown line ${i + 1}">✕</button></td>
      </tr>` : `
      <tr data-line="${l.id}">
        <td><input class="inv-field" data-k="desc" value="${esc(l.desc)}" placeholder="Describe the work" aria-label="Line ${i + 1} description"></td>
        <td class="num"><input class="inv-field num" data-k="qty" type="number" step="0.01" value="${l.qty}" aria-label="Line ${i + 1} quantity"></td>
        <td class="num"><input class="inv-field unit" data-k="unit" value="${esc(l.unit)}" aria-label="Line ${i + 1} unit"></td>
        <td class="num"><input class="inv-field num" data-k="rate" type="number" step="0.01" value="${l.rate}" aria-label="Line ${i + 1} rate"></td>
        <td class="num" data-amount>${money(lineAmount(l))}</td>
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
          <p class="inv-due-words" data-due-words>${esc(dueWords(inv))}</p>
        </div>
      </div>
    </div>
    <div class="inv-parties">
      <label class="inv-party"><span class="inv-party-h">From</span><textarea class="inv-field" data-inv="from" rows="5" placeholder="Your name, email and address">${esc(inv.from)}</textarea>
        ${inv.from ? '' : '<button type="button" class="btn-link no-print" data-view="settings">Add your details in Settings</button>'}</label>
      <label class="inv-party"><span class="inv-party-h">Bill to</span><textarea class="inv-field" data-inv="billTo" rows="5" placeholder="Client name, contact and address">${esc(inv.billTo)}</textarea>
        ${clientByName(inv.client) && !clientByName(inv.client).address ? `<button type="button" class="btn-link no-print" data-edit-client="${clientByName(inv.client).id}">Add ${esc(inv.client)}'s address</button>` : ''}</label>
    </div>
    <table class="inv-table">
      <thead><tr><th>Description</th><th class="num">Qty</th><th class="num">Unit</th><th class="num">Rate</th><th class="num">Amount</th><th class="no-print"><span class="visually-hidden">Remove</span></th></tr></thead>
      <tbody>${rows || '<tr><td colspan="6" class="empty">No tracked time for these dates. Add your own lines below.</td></tr>'}</tbody>
    </table>
    <div class="panel-actions no-print">
      <button class="btn-small" data-add-line="item">+ Line with a price</button>
      <button class="btn-small" data-add-line="detail">+ Note (no price)</button>
      <button class="btn-small" data-add-line="discount">+ Discount</button>
    </div>
    <table class="inv-table inv-totals">
      <tr><td>Subtotal</td><td class="num" data-total="subtotal">${money(t.subtotal)}</td></tr>
      ${inv.taxOn ? `<tr><td><input class="inv-field tax-label" data-inv="taxLabel" value="${esc(inv.taxLabel)}" aria-label="Tax name">
        <input class="inv-field num tax-pct" data-inv="taxPct" type="number" step="0.01" min="0" value="${inv.taxPct}" aria-label="Tax percent">%</td>
        <td class="num" data-total="tax">${money(t.tax)}</td></tr>` : '<tr class="no-print"><td colspan="2" class="hint">No sales tax: you don\'t need to charge GST/HST until you earn over $30,000. Turn it on in Settings once you register.</td></tr>'}
      <tr class="grand"><td>Total</td><td class="num" data-total="total">${money(t.total)}</td></tr>
    </table>
    <label class="inv-notes">Notes <textarea class="inv-field" data-inv="notes" rows="3" placeholder="Payment instructions, thank-you note...">${esc(inv.notes)}</textarea></label>`;
  $('#rebuildInvoiceBtn').hidden = !inv.edited;
  $('#printInvoiceBtn').disabled = !inv.lines.length;
}

function refreshInvoiceTotals() {
  const t = invoiceTotals(data.invoice);
  $('[data-total=subtotal]').textContent = money(t.subtotal);
  if ($('[data-total=tax]')) $('[data-total=tax]').textContent = money(t.tax);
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
    if (amt) amt.textContent = money(lineAmount(l));
  }
  if (el.dataset.inv === 'due' || el.dataset.inv === 'date') $('[data-due-words]').textContent = dueWords(inv);
  inv.edited = true; $('#rebuildInvoiceBtn').hidden = false;
  refreshInvoiceTotals(); save();
});
$('#invoiceSheet').addEventListener('click', (ev) => {
  const inv = data.invoice;
  const del = ev.target.closest('[data-del-line]');
  if (del) { inv.lines = inv.lines.filter((l) => l.id !== del.closest('[data-line]').dataset.line); inv.edited = true; save(); renderInvoice(); return; }
  const add = ev.target.closest('[data-add-line]');
  if (add) {
    const kind = add.dataset.addLine;
    inv.lines.push(kind === 'item' ? line('item', '', 1, 'item', 0) : kind === 'discount' ? line('item', 'Courtesy discount', 1, 'discount', 0) : line('detail', '', 0, '', 0));
    inv.edited = true; save(); renderInvoice();
    $$('#invoiceSheet [data-line]').pop()?.querySelector('input')?.focus();
  }
});

let invClientBefore = '';
$('#invClient').addEventListener('focus', () => { invClientBefore = $('#invClient').value; });
function maybeRebuild() {
  if ($('#invClient').value === '__new') { // type a new client right here
    $('#invClient').value = invClientBefore || clients()[0] || '';
    $('#invNewClient').hidden = false; $('#invNewClientName').value = ''; $('#invNewClientName').focus();
    return;
  }
  if (data.invoice?.edited && !data.invoice.sent && !confirm('Undo your edits and fill the invoice from your tracked time again?')) return;
  $('#billedNote').hidden = true;
  buildInvoice(); renderInvoice();
}
if (data.settings.invoiceDetail === 'itemised') { // v77: Detailed is gone; start an unsent, unedited draft over as Simple
  data.settings.invoiceDetail = 'summary';
  if (data.invoice && !data.invoice.sent && !data.invoice.edited) data.invoice = null;
  save();
}
$('#invDetail').addEventListener('change', (ev) => { data.settings.invoiceDetail = ev.target.value; save(); });
['#invClient', '#invFrom', '#invTo', '#invDetail'].forEach((id) => $(id).addEventListener('change', maybeRebuild));
$('#rebuildInvoiceBtn').addEventListener('click', maybeRebuild);
$('#invNewClient').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const name = $('#invNewClientName').value.trim();
  if (!name) { $('#invNewClientName').focus(); return; }
  const c = ensureClient(name); c.archived = false;
  $('#invNewClient').hidden = true;
  save(); renderInvoice();
  $('#invClient').value = c.name; invClientBefore = c.name;
  maybeRebuild();
});
$('#invNewClientCancel').addEventListener('click', () => { $('#invNewClient').hidden = true; });
// Save as PDF / Print: afterwards the time on this invoice counts as billed (with an Undo), so it's never billed twice.
let lastBilled = null;
$('#printInvoiceBtn').addEventListener('click', () => {
  const inv = data.invoice;
  if (!inv) return;
  window.print();
  if (inv.sent) return; // printing the same invoice again doesn't bill anything twice
  const ids = inv.entryIds.filter((id) => data.entries.find((x) => x.id === id && !x.billed));
  const flats = (inv.flatIds || []).filter((id) => project(id) && !project(id).flatBilled);
  lastBilled = { ids, flats, counter: data.settings.invoiceCounter, invoice: inv };
  const today = Date.now();
  data.entries.forEach((x) => { if (ids.includes(x.id)) { x.billed = true; x.invoicedOn = today; x.invoiceNo = inv.number; } });
  flats.forEach((id) => { project(id).flatBilled = true; });
  data.invoices = data.invoices || [];
  data.invoices.unshift({ number: inv.number, date: inv.date, client: inv.client, total: invoiceTotals(inv).total, savedAt: today });
  data.settings.invoiceCounter = (+data.settings.invoiceCounter || 1) + 1;
  inv.sent = true;
  save(); renderAll();
  const ms = data.entries.filter((x) => ids.includes(x.id)).reduce((s2, x) => s2 + x.durationMs, 0);
  $('#billedNoteText').textContent = ids.length ? `Done. ${short(ms)} for ${inv.client} is tagged "Invoiced" and won't show up on your next invoice.` : 'Done.';
  $('#billedNote').hidden = !ids.length && !flats.length;
});
$('#undoBilledBtn').addEventListener('click', () => {
  if (!lastBilled) return;
  data.entries.forEach((x) => { if (lastBilled.ids.includes(x.id)) { x.billed = false; delete x.invoicedOn; delete x.invoiceNo; } });
  data.invoices = (data.invoices || []).filter((v) => v.number !== lastBilled.invoice.number);
  (lastBilled.flats || []).forEach((id) => { if (project(id)) project(id).flatBilled = false; });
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
    if (el.dataset.setting === 'rounding' && data.invoice && !data.invoice.edited) data.invoice = null;
    save(); renderAll();
  });
}

for (const el of $$('[data-setting-bool]')) {
  el.addEventListener('change', () => { data.settings[el.dataset.settingBool] = el.checked; save(); renderAll(); });
}

/* --- "Your hourly rate" helper ---
   rate = (income goal + business costs) ÷ (weeks × hours a week × billable share)
   Method from AIGA's "Calculating a freelance rate". Market ranges: Canadian freelance graphic designers,
   direct clients, CAD (SoloHourly, Aug 2026). Toronto and Vancouver run about 15–20% higher. */
const MARKET = [
  { level: 'junior (0 to 2 years)', low: 22, high: 38 },
  { level: 'mid-level (2 to 5 years)', low: 38, high: 65 },
  { level: 'senior (5+ years)', low: 65, high: 110 },
];
function calcRate() {
  const r = data.settings.rateIn;
  const billHrs = (+r.weeks || 0) * (+r.hoursPerWeek || 0) * ((+r.billablePct || 0) / 100);
  return { billHrs: Math.round(billHrs), rate: billHrs ? Math.ceil(((+r.income || 0) + (+r.costs || 0)) / billHrs) : 0 };
}
function renderRateHelper() {
  const r = data.settings.rateIn;
  for (const el of $$('[data-rate-in]')) if (document.activeElement !== el) el.value = r[el.dataset.rateIn] ?? '';
  $('#billableOut').textContent = `${r.billablePct}%`;
  const { billHrs, rate } = calcRate();
  $('#rateCalc').textContent = moneyShort(rate);
  $('#rateMath').textContent = billHrs
    ? `${money((+r.income || 0) + (+r.costs || 0))} ÷ ${billHrs} billable hours a year. Never charge less than this: it's what covers your costs and pay.`
    : 'Fill in the weeks and hours to see your rate.';
  const fit = MARKET.find((m) => rate >= m.low && rate <= m.high);
  $('#rateMarket').textContent = !rate ? '' : rate < MARKET[0].low
    ? `That's below what junior designers in Canada usually charge (${moneyShort(MARKET[0].low)} to ${moneyShort(MARKET[0].high)}). You can likely charge more.`
    : fit ? `In Canada that's a typical rate for a ${fit.level} freelance designer (${moneyShort(fit.low)} to ${moneyShort(fit.high)} an hour). Toronto and Vancouver run 15 to 20 percent higher.`
      : `That's above the usual senior range in Canada (up to ${moneyShort(MARKET[2].high)}). Be ready to explain your value, or check your billable hours.`;
  $('#useRateBtn').textContent = +data.settings.defaultRate === rate && data.settings.rateSet ? `Your rate: ${moneyShort(rate)}/h` : `Use ${moneyShort(rate)}/h as my rate`;
  $('.tax-fields').hidden = !data.settings.taxOn;
}
for (const el of $$('[data-rate-in]')) {
  el.addEventListener('input', () => {
    data.settings.rateIn[el.dataset.rateIn] = +el.value || 0;
    save(); renderRateHelper();
  });
}
$('#useRateBtn').addEventListener('click', () => {
  const { rate } = calcRate();
  if (!rate) return;
  const old = +data.settings.defaultRate;
  data.settings.defaultRate = rate; data.settings.rateSet = true;
  // projects that were still on the old default rate move to the new one
  data.projects.forEach((p) => { if (+p.rate === old || !p.rate) p.rate = rate; });
  save(); renderAll();
});
// Typing your own rate counts as setting it
let rateBefore = null;
$('[data-setting=defaultRate]').addEventListener('focus', () => { rateBefore = +data.settings.defaultRate; });
$('[data-setting=defaultRate]').addEventListener('change', () => {
  data.settings.rateSet = true;
  const now = +data.settings.defaultRate;
  // projects still on the old default rate follow the new one
  if (rateBefore !== null && now) data.projects.forEach((p) => { if (+p.rate === rateBefore || !p.rate) p.rate = now; });
  rateBefore = now;
  save(); renderAll();
});
// "Work out your hourly rate" link on the Timer page scrolls to the helper
document.addEventListener('click', (ev) => {
  const g = ev.target.closest('[data-goto]');
  if (g) setTimeout(() => document.getElementById(g.dataset.goto)?.scrollIntoView({ behavior: 'smooth' }), 50);
});


function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$('#eraseBtn').addEventListener('click', () => {
  if (!confirm('Erase all clients, projects, parts and logged time? Your name, rate and invoice settings stay. This can\'t be undone, so download a backup first if you might want it.')) return;
  const settings = { ...data.settings, clientId: null, projectId: null, whoDone: false };
  data = { ...defaultData(), settings };
  try { indexedDB.deleteDatabase(REF_DB); } catch { /* no pictures saved */ }
  refDbPromise = null; refUrls.clear();
  builtClientId = null; builtProjectId = null;
  save(); showView('timer');
});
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
  const lines = [['Date', 'Client', 'Project', 'Part', 'Hours', 'Rate', 'Extra work', 'Invoiced', 'Notes'].join(',')];
  for (const e of loggedEntries()) {
    const p = project(e.projectId);
    lines.push([dateInputValue(e.start), p?.client, p?.name, e.task || 'General work', hours(e.durationMs).toFixed(2), rateOf(p), e.extra ? 'yes' : 'no', e.billed ? 'yes' : 'no', e.notes].map(q).join(','));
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
  miniWin = await documentPictureInPicture.requestWindow({ width: 340, height: 400 });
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
  $('[data-mini=mark]', d).addEventListener('click', markSwitch);
  $('[data-mini=stop]', d).addEventListener('click', stopTimer);
  const who = $('[data-mini=who]', d), wc = $('[data-mini=wclient]', d), wp = $('[data-mini=wproject]', d);
  const fillProjects = () => {
    const c = data.clients.find((x) => x.name.toLowerCase() === wc.value.trim().toLowerCase());
    $('#miniProjects', d).innerHTML = (c ? data.projects.filter((p) => p.client === c.name && !p.archived && !p.placeholder) : []).map((p) => `<option value="${esc(p.name)}">`).join('');
  };
  const openWho = (show) => {
    who.hidden = !show; $('[data-mini=edit]', d).setAttribute('aria-expanded', show);
    if (!show) return;
    const cp = currentProject();
    wc.value = cp && cp.client !== 'No client yet' ? cp.client : '';
    wp.value = cp && cp.name !== 'Untitled project' ? cp.name : '';
    $('#miniClients', d).innerHTML = data.clients.filter((c) => !c.archived && c.name !== 'No client yet').map((c) => `<option value="${esc(c.name)}">`).join('');
    fillProjects(); $('[data-mini=werr]', d).textContent = '';
    (wc.value ? wp : wc).focus();
  };
  $('[data-mini=edit]', d).addEventListener('click', () => openWho(who.hidden));
  $('[data-mini=wcancel]', d).addEventListener('click', () => openWho(false));
  wc.addEventListener('input', fillProjects);
  combo(wc, comboClients); combo(wp, () => comboProjects(wc.value));
  who.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const err = applyWho(wc.value.trim(), wp.value.trim());
    if (err) { $('[data-mini=werr]', d).textContent = err; return; }
    openWho(false);
  });
  $('[data-mini=ask]', d).addEventListener('submit', (ev) => {
    ev.preventDefault();
    $('#taskInput').value = $('[data-mini=name]', d).value.trim();
    $('[data-mini=name]', d).value = '';
    play();
  });
  const tn = $('[data-mini=taskname]', d);
  tn.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') tn.blur(); if (ev.key === 'Escape') { tn.value = ''; tn.blur(); } });
  tn.addEventListener('change', () => {
    const t = currentTask(); const name = tn.value.trim();
    if (t && name) { renameTask(t, name); addCloudFor(name); save(); renderAll(); }
    renderMini();
  });
  $('[data-mini=list]', d).addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-task]');
    if (b && b.dataset.task !== data.current.taskId) { switchToTask(b.dataset.task, { start: true }); swipe(); }
  });
  miniWin.addEventListener('pagehide', () => { miniWin = null; });
  renderMini();
});
function renderMini() {
  if (!miniWin) return;
  const d = miniWin.document;
  const t = currentTask();
  const cp = project(t?.projectId) || currentProject();
  const on = hasTimer() || isRunning();
  $('[data-mini=proj]', d).textContent = cp ? `${cp.client} · ${cp.name}` : 'Pick a client in the main window';
  $('[data-mini=ask]', d).hidden = on;
  $('[data-mini=run]', d).hidden = !on;
  const tn = $('[data-mini=taskname]', d);
  if (d.activeElement !== tn) { tn.value = t && !t.unnamed ? partName(t) : ''; tn.placeholder = t?.unnamed ? 'Unnamed task: name it' : 'Whole project'; }
  $('[data-mini=time]', d).textContent = clock(t ? taskMs(t) : elapsed());
  const running = isRunning();
  const playBtn = $('[data-mini=play]', d);
  playBtn.textContent = running ? '❚❚' : '▶';
  playBtn.setAttribute('aria-label', running ? 'Pause timer' : 'Resume timer');
  $('[data-mini=mark]', d).hidden = !running;
  // one clean list: every task on this project with its total; the live one shows this stretch as "+0:12 now"
  const rows = projectTasks().filter((x) => x.id === data.current.taskId || taskMs(x) > 0);
  const key = JSON.stringify([rows.map((x) => [x.id, partName(x), x.unnamed]), data.current.taskId, running]);
  const list = $('[data-mini=list]', d);
  if (key !== miniTabsKey) {
    miniTabsKey = key;
    list.innerHTML = rows.map((x) => {
      const live = x.id === data.current.taskId;
      return `<li><button class="mini-row ${live ? 'is-live' : ''}" data-task="${x.id}" aria-label="${live ? 'Now timing' : 'Time'} ${esc(partName(x))}">
      ${live && running ? '<span class="mini-dot" aria-hidden="true"></span>' : ''}<span class="mini-row-name">${esc(x.unnamed ? 'Unnamed task' : partName(x))}</span>${live ? '<span class="mini-nowtag" data-mini-now></span>' : ''}<span class="mini-row-time" data-mini-time="${x.id}"></span></button></li>`;
    }).join('') + (rows.length ? '<li class="mini-foot"><span data-mini-sesslabel></span><span data-mini-sess></span></li>' : '');
  }
  list.hidden = !rows.length;
  for (const x of rows) { const el = d.querySelector(`[data-mini-time="${x.id}"]`); if (el) el.textContent = hms(taskMs(x)); }
  const now = d.querySelector('[data-mini-now]'); if (now) { now.textContent = `+${ms2(elapsed())} now`; now.hidden = elapsed() < 1000; }
  const chunks = runChunks();
  const sessMs = chunks.reduce((s, c) => s + c.ms, 0) + elapsed();
  const n = new Set([...chunks.map((c) => c.taskId), ...(elapsed() >= 1000 && data.current.taskId ? [data.current.taskId] : [])]).size;
  const sl = d.querySelector('[data-mini-sesslabel]'); if (sl) sl.textContent = on ? `This session · ${n} task${n === 1 ? '' : 's'}` : 'Total on this project';
  const sv = d.querySelector('[data-mini-sess]'); if (sv) sv.textContent = hms(on ? sessMs : rows.reduce((s, x) => s + taskMs(x), 0));
}
/** Main page breakdown: "+0:12 now" on the current task and a "This session · N tasks" total, same as the pop-up. */
function renderTodoSession() {
  const el = $('#todoSession'); if (!el) return;
  const now = $('[data-todo-now]');
  if (now) { now.textContent = `+${ms2(elapsed())} now`; now.hidden = elapsed() < 1000; }
  const chunks = runChunks();
  const sessMs = chunks.reduce((s, c) => s + c.ms, 0) + elapsed();
  const n = new Set([...chunks.map((c) => c.taskId), ...(elapsed() >= 1000 && data.current.taskId ? [data.current.taskId] : [])]).size;
  const inSession = !!data.current.taskId && sessMs >= 1000;
  const withTime = projectTasks().filter((t) => taskMs(t) > 0);
  el.hidden = !inSession && !withTime.length;
  if (!el.hidden) el.innerHTML = inSession
    ? `<span>This session · ${n} task${n === 1 ? '' : 's'}</span><span>${hms(sessMs)}</span>`
    : `<span>Total · ${withTime.length} task${withTime.length === 1 ? '' : 's'}</span><span>${hms(withTime.reduce((s, t) => s + taskMs(t), 0))}</span>`;
}
const hms = (ms) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
const ms2 = (ms) => { const s = Math.floor(ms / 1000); return s >= 3600 ? hms(ms) : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/* ---------- New project page ---------- */
let npCover = '';
function openNewProject(clientId) {
  const f = $('#npForm');
  f.reset();
  npCover = '';
  $('#npCoverImg').hidden = true; $('#npCoverHint').hidden = false; $('#npCoverRemove').hidden = true;
  $('#npClient').value = client(clientId || data.settings.clientId)?.name || '';
  $('#npStart').value = dateInputValue(Date.now());
  $('#npRate').value = +data.settings.defaultRate || 35;
  $('#npFlat').value = ''; $('#npRounds').value = 2;
  $('#npError').textContent = '';
  npBillingFields();
  showView('newproject');
  (($('#npClient').value) ? $('#npName') : $('#npClient')).focus();
}
function npBillingFields() {
  const flat = $('#npForm').npBilling.value === 'flat';
  $$('.np-flat').forEach((el) => { el.hidden = !flat; });
  $('#npRateLabel').textContent = flat ? 'Hourly rate for extra work' : 'Hourly rate';
}
$$('#npForm [name=npBilling]').forEach((r) => r.addEventListener('change', npBillingFields));
function coverFromFile(file, done) { // shrink a picture so it fits in the browser's storage
  const img = new Image();
  img.onload = () => {
    const scale = Math.min(1, 900 / Math.max(img.width, img.height));
    const cv = document.createElement('canvas');
    cv.width = Math.round(img.width * scale); cv.height = Math.round(img.height * scale);
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    URL.revokeObjectURL(img.src);
    done(cv.toDataURL('image/jpeg', 0.8));
  };
  img.src = URL.createObjectURL(file);
}
$('#npCoverInput').addEventListener('change', (ev) => {
  const file = ev.target.files[0];
  if (!file) return;
  coverFromFile(file, (url) => {
    npCover = url;
    $('#npCoverImg').src = npCover; $('#npCoverImg').hidden = false; $('#npCoverHint').hidden = true; $('#npCoverRemove').hidden = false;
  });
  ev.target.value = '';
});
$('#view-clients').addEventListener('change', (ev) => {
  const inp = ev.target.closest('[data-client-cover]');
  if (!inp || !inp.files[0]) return;
  const c = client(inp.dataset.clientCover);
  coverFromFile(inp.files[0], (url) => {
    c.cover = url;
    try { save(); } catch { c.cover = ''; save(); alert('That picture is too big to save in this browser. Try a smaller one.'); }
    renderClients();
  });
});
$('#npCoverRemove').addEventListener('click', () => { npCover = ''; $('#npCoverImg').hidden = true; $('#npCoverHint').hidden = false; $('#npCoverRemove').hidden = true; });
$('#npForm').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const cname = $('#npClient').value.trim();
  const name = $('#npName').value.trim();
  if (!cname) { $('#npError').textContent = 'Type who this project is for first.'; $('#npClient').focus(); return; }
  if (!name) { $('#npError').textContent = 'Give your project a name.'; $('#npName').focus(); return; }
  const c = ensureClient(cname);
  c.archived = false;
  const p = newProjectFor(c, name);
  const flat = $('#npForm').npBilling.value === 'flat';
  p.billing = flat ? 'flat' : 'hourly';
  p.rate = +$('#npRate').value || +data.settings.defaultRate || 35;
  p.flatFee = flat ? +$('#npFlat').value || 0 : 0;
  p.rounds = flat ? +$('#npRounds').value || 0 : 2;
  p.due = $('#npDue').value || '';
  const start = $('#npStart').value ? new Date($('#npStart').value + 'T09:00').getTime() : Date.now();
  p.createdAt = isNaN(start) ? Date.now() : start;
  p.brief = $('#npBrief').value.trim();
  p.links = $('#npLinks').value.split('\n').map((x) => x.trim()).filter(Boolean).map((url) => ({ label: '', url }));
  if (npCover) p.cover = npCover;
  data.settings.clientId = c.id;
  data.settings.projectId = p.id;
  data.settings.whoDone = true;
  clientOpen = false; projectOpen = false;
  try { save(); } catch { p.cover = ''; save(); }
  showView('timer');
  $('#taskInput').focus();
});

/* ---------- 9. START-UP ---------- */

if (data.pending) { // from the short-lived "label each chunk" version
  const base = task(data.pending.taskId);
  if (base) for (const c of data.pending.chunks || []) logTime(base, c.ms, c.start);
  delete data.pending; save();
}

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

// Keyboard on the Timer screen: Space = start/pause (when you're not typing or on a button)
document.addEventListener('keydown', (ev) => {
  if (ev.target.closest('input, textarea, select, dialog, button')) return;
  if (!$('#view-timer').classList.contains('is-active')) return;
  if (ev.code === 'Space') { ev.preventDefault(); play(); }
});

function renderAll() {
  const ct = currentTask();
  if (!hasTimer() && !isRunning() && (!ct || ct.done || ct.archived || ct.projectId !== currentProject()?.id)) data.current.taskId = null;
  renderBars();
  renderTimerControls();
  renderTodos();
  renderEntries();
  renderProjects();
  renderClients();
  renderProjectCards();
  if ($('#view-invoice').classList.contains('is-active')) renderInvoice();
  renderSettings();
  renderRateHelper();
}

$('#invFrom').value = dateInputValue(startOf('month'));
$('#invTo').value = dateInputValue(Date.now());

renderAll();
function showIntro() {
  const el = $('#intro');
  el.hidden = false; el.classList.remove('is-leaving');
  void el.offsetWidth; el.classList.add('is-on');
  setTimeout(() => $('#introGo').focus(), 50);
}
function closeIntro() {
  const el = $('#intro');
  if (el.hidden) return;
  data.settings.introSeen = true; save();
  el.classList.add('is-leaving');
  setTimeout(() => { el.hidden = true; el.classList.remove('is-on', 'is-leaving'); }, 400);
  showView('timer');
}
$('#introGo').addEventListener('click', closeIntro);
$('#introSkip').addEventListener('click', closeIntro);
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !$('#intro').hidden) closeIntro(); });
$('#replayIntroBtn').addEventListener('click', showIntro);
if (!data.settings.introSeen) showIntro();
setInterval(renderTimer, 1000);
