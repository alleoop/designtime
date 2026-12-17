/* ==========================================================================
   DESIGNTIME APP LOGIC
   --------------------------------------------------------------------------
   Plain JavaScript, no frameworks, no build step. Open index.html and it runs.

   Sections:
     1. Data: what we store and how we save it (in the browser's localStorage)
     2. Small helpers: formatting money and time, reading "1h30m" etc.
     3. Timer: start, pause, stop, switch tasks
     4. Finished tasks list
     5. Projects
     6. Invoice
     7. Backup / export
     8. Install as app + floating mini timer
     9. Start-up
   ========================================================================== */

/* ---------- 1. DATA ---------- */

const STORAGE_KEY = 'designtime-v1';
const LONG_SESSION_HOURS = 3; // ask "is this right?" when a single timer runs longer than this

const defaultData = () => ({
  projects: [
    // One example so the app isn't empty on first open. Delete or edit it.
    { id: uid(), name: 'Example project', client: 'Example client', color: '#7c3aed',
      type: 'hourly', rate: 75, retainerFee: 0, retainerHours: 0, archived: false },
  ],
  entries: [],            // finished tasks: { id, task, projectId, start, durationMs, notes, billed }
  current: {              // the running/paused timer
    task: '', projectId: null, startedAt: null, accumulatedMs: 0, firstStart: null,
  },
  settings: { bizName: '', bizContact: '', currency: 'CAD', taxPct: 0, invoiceCounter: 1 },
});

let data = load();

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && saved.projects) return { ...defaultData(), ...saved, settings: { ...defaultData().settings, ...saved.settings } };
  } catch (e) { console.warn('Could not read saved data', e); }
  return defaultData();
}

function save() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

// If the app is open in two windows, keep them in sync.
window.addEventListener('storage', (e) => {
  if (e.key === STORAGE_KEY) { data = load(); renderAll(); }
});

/* ---------- 2. HELPERS ---------- */

function uid() { return Math.random().toString(36).slice(2, 10) + Date.now().toString(36); }
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function pad(n) { return String(n).padStart(2, '0'); }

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
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur }).format(n); }
  catch { return `${cur} ${n.toFixed(2)}`; }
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
const activeProjects = () => data.projects.filter((p) => !p.archived);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- 3. TIMER ---------- */

const isRunning = () => data.current.startedAt !== null;
const hasTimer = () => isRunning() || data.current.accumulatedMs > 0;
function elapsed() {
  const c = data.current;
  return c.accumulatedMs + (c.startedAt ? Date.now() - c.startedAt : 0);
}

function play() {
  const c = data.current;
  if (isRunning()) return pause();
  c.task = $('#taskInput').value.trim() || c.task || 'Untitled task';
  $('#taskInput').value = c.task;
  c.projectId = $('#projectSelect').value || c.projectId;
  c.startedAt = Date.now();
  if (!c.firstStart) c.firstStart = c.startedAt;
  save(); renderTimer();
}

function pause() {
  const c = data.current;
  if (!isRunning()) return;
  c.accumulatedMs += Date.now() - c.startedAt;
  c.startedAt = null;
  save(); renderTimer();
}

/** Saves the current timer as a finished task. Returns the new entry (or null). */
function stop({ quiet = false } = {}) {
  if (!hasTimer()) return null;
  const c = data.current;
  const ms = elapsed();
  const entry = {
    id: uid(),
    task: ($('#taskInput').value.trim() || c.task || 'Untitled task'),
    projectId: $('#projectSelect').value || c.projectId,
    start: c.firstStart || Date.now() - ms,
    durationMs: Math.max(ms, 1000),
    notes: '',
    billed: false,
  };
  data.entries.unshift(entry);
  resetTimer();
  // Forgot to stop the timer? Offer to fix it right away.
  if (!quiet && hours(ms) >= LONG_SESSION_HOURS) {
    openEntryDialog(entry.id, `This timer ran for ${short(ms)}. Did you step away? Fix the time if needed.`);
  }
  return entry;
}

function discard() {
  if (!hasTimer()) return;
  if (elapsed() > 60000 && !confirm(`Throw away ${short(elapsed())} on "${data.current.task}"?`)) return;
  resetTimer();
}

function resetTimer() {
  data.current = { task: '', projectId: data.current.projectId, startedAt: null, accumulatedMs: 0, firstStart: null };
  $('#taskInput').value = '';
  save(); renderAll();
}

/** Jump to another task without losing the one you're on: saves current, starts the new one. */
function switchTo(task, projectId) {
  if (hasTimer()) stop({ quiet: true });
  $('#taskInput').value = task;
  if (projectId) $('#projectSelect').value = projectId;
  data.current.task = task;
  data.current.projectId = projectId;
  play();
}

function renderTimer() {
  const ms = elapsed();
  $('#timeDisplay').textContent = clock(ms);
  // Ring fills once per hour.
  const circle = $('#ringProgress');
  const len = 2 * Math.PI * 88;
  circle.style.strokeDasharray = len;
  circle.style.strokeDashoffset = len * (1 - (ms % 3600000) / 3600000);

  const running = isRunning();
  $('#playBtn').textContent = running ? '❚❚' : '▶';
  $('#playBtn').title = running ? 'Pause (Space)' : 'Start (Space)';
  $('#stopBtn').disabled = !hasTimer();
  $('#discardBtn').disabled = !hasTimer();
  $('.timer-card').classList.toggle('is-paused', hasTimer() && !running);
  $('#timerHint').textContent = running ? 'Tracking. Click a task below to switch to it; this one gets saved.'
    : hasTimer() ? 'Paused. Press play to continue or ■ to save it.'
    : 'Type a task, pick a project, press play. Switch tasks any time from the list below.';
  document.title = running ? `${clock(ms)} · ${data.current.task}` : 'Designtime';
  renderMini();
}

function renderProjectSelects() {
  const opts = activeProjects().map((p) => `<option value="${p.id}">${esc(p.name)} · ${esc(p.client)}</option>`).join('');
  const sel = $('#projectSelect');
  const keep = data.current.projectId || sel.value;
  sel.innerHTML = opts || '<option value="">No projects yet</option>';
  if (keep && project(keep)) sel.value = keep;
  $('#entryForm').projectId.innerHTML = data.projects.map((p) => `<option value="${p.id}">${esc(p.name)} · ${esc(p.client)}${p.archived ? ' (archived)' : ''}</option>`).join('');
  // task name suggestions from history
  const names = [...new Set(data.entries.map((e) => e.task))].slice(0, 30);
  $('#taskSuggestions').innerHTML = names.map((n) => `<option value="${esc(n)}">`).join('');
}

/* ---------- 4. FINISHED TASKS LIST ---------- */

function renderEntries() {
  const from = startOf($('#entriesRange').value);
  const list = data.entries.filter((e) => e.start >= from).sort((a, b) => (b.start + b.durationMs) - (a.start + a.durationMs)); // newest finished first
  const total = list.reduce((s, e) => s + e.durationMs, 0);
  const unbilled = list.filter((e) => !e.billed).reduce((s, e) => s + e.durationMs, 0);
  $('#entriesTotals').textContent = list.length ? `${short(total)} total · ${short(unbilled)} unbilled` : '';
  $('#entriesEmpty').hidden = list.length > 0;
  $('#entriesList').innerHTML = list.map((e) => {
    const p = project(e.projectId);
    return `<li class="entry" data-id="${e.id}">
      <span class="dot" style="background:${p ? esc(p.color) : '#ccc'}"></span>
      <div class="entry-main">
        <div class="entry-task">${esc(e.task)}</div>
        <div class="entry-meta">${p ? esc(p.name) + ' · ' + esc(p.client) : 'No project'} · ${prettyDate(e.start)}
          ${e.billed ? '<span class="badge">billed</span>' : '<span class="badge badge-unbilled">unbilled</span>'}</div>
      </div>
      <span class="entry-time">${short(e.durationMs)}</span>
      <button class="resume-btn" data-resume="${e.id}" title="Work on this again">▶</button>
    </li>`;
  }).join('');
}

$('#entriesList').addEventListener('click', (ev) => {
  const resume = ev.target.closest('[data-resume]');
  if (resume) {
    const e = data.entries.find((x) => x.id === resume.dataset.resume);
    if (e) switchTo(e.task, e.projectId);
    return;
  }
  const row = ev.target.closest('.entry');
  if (row) openEntryDialog(row.dataset.id);
});

let editingEntryId = null;
function openEntryDialog(id, note) {
  const f = $('#entryForm');
  const e = id ? data.entries.find((x) => x.id === id) : null;
  editingEntryId = id || null;
  $('#entryDialogTitle').textContent = e ? 'Edit entry' : 'Add time';
  $('#entryDialogNote').hidden = !note;
  $('#entryDialogNote').textContent = note || '';
  $('#deleteEntryBtn').hidden = !e;
  f.task.value = e ? e.task : '';
  f.projectId.value = e ? e.projectId : ($('#projectSelect').value || '');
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
  // keep the original time of day; brand-new entries are treated as "just finished"
  const keepTime = e.start ? new Date(e.start) : new Date(Date.now() - ms);
  day.setHours(keepTime.getHours(), keepTime.getMinutes());
  Object.assign(e, { task: f.task.value.trim(), projectId: f.projectId.value, start: day.getTime(), durationMs: ms, notes: f.notes.value.trim(), billed: f.billed.checked });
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

/* ---------- 5. PROJECTS ---------- */

/** Time logged on a project in the current calendar month. */
function monthMs(projectId) {
  const from = startOf('month');
  return data.entries.filter((e) => e.projectId === projectId && e.start >= from).reduce((s, e) => s + e.durationMs, 0);
}

function renderProjects() {
  const list = [...data.projects].sort((a, b) => a.archived - b.archived || a.client.localeCompare(b.client));
  $('#projectsList').innerHTML = list.map((p) => {
    const used = hours(monthMs(p.id));
    let detail, meter = '';
    if (p.type === 'retainer') {
      const pct = p.retainerHours ? Math.min(100, (used / p.retainerHours) * 100) : 0;
      detail = `Retainer ${money(+p.retainerFee || 0)}/mo · ${used.toFixed(1)} of ${p.retainerHours || 0}h used this month`;
      meter = `<div class="meter ${used > p.retainerHours ? 'over' : ''}"><span style="width:${pct}%"></span></div>`;
    } else {
      detail = `${money(+p.rate || 0)}/h · ${used.toFixed(1)}h this month`;
    }
    return `<li class="project-row" data-id="${p.id}" ${p.archived ? 'style="opacity:.5"' : ''}>
      <span class="dot" style="background:${esc(p.color)}"></span>
      <div class="entry-main"><div class="entry-task">${esc(p.name)} <span class="entry-meta">· ${esc(p.client)}</span></div>
      <div class="entry-meta">${detail}${p.archived ? ' · archived' : ''}</div>${meter}</div>
    </li>`;
  }).join('');
  $('#clientSuggestions').innerHTML = clients().map((c) => `<option value="${esc(c)}">`).join('');
}

function clients() { return [...new Set(data.projects.map((p) => p.client))].sort(); }

let editingProjectId = null;
function openProjectDialog(id) {
  const p = project(id);
  const f = $('#projectForm');
  editingProjectId = id || null;
  $('#projectDialogTitle').textContent = p ? 'Edit project' : 'New project';
  f.name.value = p ? p.name : '';
  f.client.value = p ? p.client : '';
  f.color.value = p ? p.color : '#7c3aed';
  f.type.value = p ? p.type : 'hourly';
  f.rate.value = p ? p.rate : '';
  f.retainerFee.value = p ? p.retainerFee || '' : '';
  f.retainerHours.value = p ? p.retainerHours || '' : '';
  $('#archiveProjectBtn').hidden = !p;
  $('#archiveProjectBtn').textContent = p && p.archived ? 'Unarchive' : 'Archive';
  toggleRetainerFields();
  $('#projectDialog').showModal();
}
function toggleRetainerFields() { $('#projectForm').classList.toggle('is-retainer', $('#projectForm').type.value === 'retainer'); }
$$('#projectForm [name=type]').forEach((r) => r.addEventListener('change', toggleRetainerFields));

$('#projectForm').addEventListener('submit', (ev) => {
  if (ev.submitter && ev.submitter.value !== 'save') return;
  const f = ev.target;
  let p = project(editingProjectId);
  if (!p) { p = { id: uid(), archived: false }; data.projects.push(p); }
  Object.assign(p, {
    name: f.name.value.trim(), client: f.client.value.trim(), color: f.color.value, type: f.type.value,
    rate: +f.rate.value || 0, retainerFee: +f.retainerFee.value || 0, retainerHours: +f.retainerHours.value || 0,
  });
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

let invoiceEntryIds = [];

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

function renderInvoice() {
  const sel = $('#invClient');
  const keep = sel.value;
  sel.innerHTML = clients().map((c) => `<option>${esc(c)}</option>`).join('');
  if (keep) sel.value = keep;
  const s = data.settings;
  $('#setBizName').value = s.bizName; $('#setBizContact').value = s.bizContact;
  $('#setCurrency').value = s.currency; $('#setTax').value = s.taxPct || '';

  const entries = invoiceEntries();
  invoiceEntryIds = entries.map((e) => e.id);
  const client = sel.value;

  // Group entries by project, then by task name, so the client sees a clean breakdown.
  const byProject = new Map();
  for (const e of entries) {
    if (!byProject.has(e.projectId)) byProject.set(e.projectId, new Map());
    const tasks = byProject.get(e.projectId);
    tasks.set(e.task, (tasks.get(e.task) || 0) + e.durationMs);
  }

  let rows = '', subtotal = 0, notes = '';
  for (const [pid, tasks] of byProject) {
    const p = project(pid);
    const projMs = [...tasks.values()].reduce((a, b) => a + b, 0);
    if (p.type === 'retainer') {
      const over = Math.max(0, hours(projMs) - (p.retainerHours || 0));
      rows += `<tr class="inv-group"><td>${esc(p.name)} — monthly retainer</td><td class="num">${hours(projMs).toFixed(2)}</td><td class="num"></td><td class="num">${money(p.retainerFee)}</td></tr>`;
      for (const [task, ms] of tasks) rows += `<tr class="inv-sub"><td>${esc(task)}</td><td class="num">${hours(ms).toFixed(2)}</td><td></td><td></td></tr>`;
      subtotal += +p.retainerFee || 0;
      if (over > 0) {
        rows += `<tr><td>${esc(p.name)} — hours over retainer</td><td class="num">${over.toFixed(2)}</td><td class="num">${money(p.rate)}</td><td class="num">${money(over * p.rate)}</td></tr>`;
        subtotal += over * p.rate;
      }
      notes += `<div class="retainer-note">${esc(p.name)}: ${hours(projMs).toFixed(2)} of ${p.retainerHours}h included hours used${over > 0 ? `, ${over.toFixed(2)}h over` : `, ${(p.retainerHours - hours(projMs)).toFixed(2)}h left`}.</div>`;
    } else {
      rows += `<tr class="inv-group"><td colspan="4">${esc(p.name)}</td></tr>`;
      for (const [task, ms] of tasks) {
        const amt = hours(ms) * p.rate;
        subtotal += amt;
        rows += `<tr><td>${esc(task)}</td><td class="num">${hours(ms).toFixed(2)}</td><td class="num">${money(p.rate)}</td><td class="num">${money(amt)}</td></tr>`;
      }
    }
  }

  const tax = subtotal * ((+s.taxPct || 0) / 100);
  const number = `INV-${String(s.invoiceCounter).padStart(4, '0')}`;
  $('#invoiceSheet').innerHTML = !client ? '<p class="empty">Add a project with a client first.</p>' : `
    <div class="inv-head">
      <div><h1>Invoice</h1><div class="inv-small">${number} · ${new Date().toLocaleDateString()}</div></div>
      <div style="text-align:right"><strong>${esc(s.bizName) || 'Your name'}</strong><div class="inv-small">${esc(s.bizContact)}</div></div>
    </div>
    <div class="inv-small">Bill to</div><p style="margin:2px 0 16px"><strong>${esc(client)}</strong></p>
    ${entries.length ? `
    <table class="inv-table">
      <thead><tr><th>Service</th><th class="num">Hours</th><th class="num">Rate</th><th class="num">Amount</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    ${notes}
    <table class="inv-table inv-totals">
      <tr><td>Subtotal</td><td class="num">${money(subtotal)}</td></tr>
      ${s.taxPct ? `<tr><td>Tax (${s.taxPct}%)</td><td class="num">${money(tax)}</td></tr>` : ''}
      <tr class="grand"><td>Total</td><td class="num">${money(subtotal + tax)}</td></tr>
    </table>` : '<p class="empty">No time to bill for this client in these dates.</p>'}`;
  $('#markBilledBtn').disabled = !entries.length;
}

['#invClient', '#invFrom', '#invTo', '#invUnbilledOnly'].forEach((id) => $(id).addEventListener('change', renderInvoice));
[['#setBizName', 'bizName'], ['#setBizContact', 'bizContact'], ['#setCurrency', 'currency'], ['#setTax', 'taxPct']].forEach(([id, key]) => {
  $(id).addEventListener('change', (ev) => {
    data.settings[key] = key === 'taxPct' ? +ev.target.value || 0 : ev.target.value.trim();
    if (key === 'currency') data.settings.currency = data.settings.currency.toUpperCase() || 'CAD';
    save(); renderAll();
  });
});
$('#printInvoiceBtn').addEventListener('click', () => window.print());
$('#markBilledBtn').addEventListener('click', () => {
  if (!invoiceEntryIds.length || !confirm(`Mark ${invoiceEntryIds.length} entries as billed?`)) return;
  data.entries.forEach((e) => { if (invoiceEntryIds.includes(e.id)) e.billed = true; });
  data.settings.invoiceCounter += 1;
  save(); renderAll();
});

/* ---------- 7. BACKUP / EXPORT ---------- */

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
    data = { ...defaultData(), ...incoming }; save(); renderAll();
  } catch (e) { alert('That file could not be restored: ' + e.message); }
  ev.target.value = '';
});
$('#exportCsvBtn').addEventListener('click', () => {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Date', 'Client', 'Project', 'Task', 'Hours', 'Billed', 'Notes'].join(',')];
  for (const e of data.entries) {
    const p = project(e.projectId) || {};
    lines.push([dateInputValue(e.start), p.client, p.name, e.task, hours(e.durationMs).toFixed(2), e.billed ? 'yes' : 'no', e.notes].map(q).join(','));
  }
  download(`designtime-time-${dateInputValue(Date.now())}.csv`, lines.join('\n'), 'text/csv');
});

/* ---------- 8. INSTALL + FLOATING MINI TIMER ---------- */

// "Install" puts Designtime in its own window with a dock/taskbar icon (Chrome & Edge).
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; $('#installBtn').hidden = false; });
$('#installBtn').addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; $('#installBtn').hidden = true;
});
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js');

// Mini timer that floats above Figma, Photoshop, etc. (Chrome & Edge "Document Picture-in-Picture").
let miniWin = null;
if ('documentPictureInPicture' in window) $('#popoutBtn').hidden = false;
$('#popoutBtn').addEventListener('click', async () => {
  if (miniWin) { miniWin.close(); return; }
  miniWin = await documentPictureInPicture.requestWindow({ width: 220, height: 150 });
  // copy our styles into the little window
  for (const sheet of document.styleSheets) {
    try {
      const style = miniWin.document.createElement('style');
      style.textContent = [...sheet.cssRules].map((r) => r.cssText).join('\n');
      miniWin.document.head.appendChild(style);
    } catch { /* ignore */ }
  }
  miniWin.document.body.style.margin = '0';
  miniWin.document.body.appendChild($('#miniTemplate').content.cloneNode(true));
  $('[data-mini=play]', miniWin.document).addEventListener('click', play);
  $('[data-mini=stop]', miniWin.document).addEventListener('click', () => stop());
  miniWin.addEventListener('pagehide', () => { miniWin = null; });
  renderMini();
});
function renderMini() {
  if (!miniWin) return;
  const d = miniWin.document;
  $('[data-mini=task]', d).textContent = data.current.task || 'No task';
  $('[data-mini=time]', d).textContent = clock(elapsed());
  $('[data-mini=play]', d).textContent = isRunning() ? '❚❚' : '▶';
  $('[data-mini=stop]', d).disabled = !hasTimer();
}

/* ---------- 9. START-UP ---------- */

$$('.tab').forEach((tab) => tab.addEventListener('click', () => {
  $$('.tab').forEach((t) => t.classList.toggle('is-active', t === tab));
  $$('.view').forEach((v) => v.classList.toggle('is-active', v.id === 'view-' + tab.dataset.view));
  renderAll();
}));

$('#playBtn').addEventListener('click', play);
$('#stopBtn').addEventListener('click', () => stop());
$('#discardBtn').addEventListener('click', discard);
$('#taskInput').addEventListener('change', (ev) => { data.current.task = ev.target.value.trim(); save(); renderMini(); });
$('#taskInput').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.target.blur(); if (!isRunning()) play(); } });
$('#projectSelect').addEventListener('change', (ev) => { data.current.projectId = ev.target.value; save(); });

// Space bar = start/pause (when you're not typing in a box)
document.addEventListener('keydown', (ev) => {
  if (ev.code === 'Space' && !ev.target.closest('input, textarea, select, button, dialog')) { ev.preventDefault(); play(); }
});

function renderAll() {
  renderProjectSelects();
  $('#taskInput').value = data.current.task || $('#taskInput').value;
  renderTimer();
  renderEntries();
  renderProjects();
  renderInvoice();
}

// Default invoice dates: this month so far.
$('#invFrom').value = dateInputValue(startOf('month'));
$('#invTo').value = dateInputValue(Date.now());

renderAll();
setInterval(renderTimer, 1000);
