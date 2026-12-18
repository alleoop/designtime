# designtime

A forgiving time tracker for creative teams. Track what you're working on, jump between tasks without losing anything, and turn your hours into an invoice, either billed by the hour or counted against a monthly retainer.

**Use it:** https://alleoop.github.io/designtime/

## What it does

- **Sessions.** A session holds up to 4 tasks you're juggling right now, with an optional name and a running total. Click a task to switch to it; the time on the task you left is saved automatically. A toggle decides whether switching also starts the timer (off by default). "End session" clears all tasks after you confirm; logged time is kept.
- **Big circle timer with arrows.** ‹ and › beside the timer jump to the previous/next task (keyboard: ← →). Space starts and pauses. Click the task name to rename it.
- **Finished tasks** with a billed / unbilled switch on each one. Click a task to fix its name, project, service, date or time ("1:30", "90m", "1.5h" all work). If a timer ran more than 3 hours you're asked to check it.
- **Projects** are billed by the hour, as a monthly retainer, or as a flat fee. Each project has its own **services and rates**, hourly or flat price (e.g. Logo design $95/h, Social post pack $400 flat).
- **Invoice** built from your tracked time, then fully editable: change any line, add your own lines and breakdown notes, set dates, tax and notes. Print or save as PDF, then mark the time as billed.
- **Settings** (⚙): your name and details, currency, default rate, tax, payment terms, invoice notes, backups. Accounts/sign-in are planned for later.
- **Works next to your design apps.** Install it (⤓ in Chrome or Edge) and use ⧉ to float a mini timer, with task arrows, above Figma, Photoshop or anything else.
- **Private.** Your data stays in your browser on your computer. Use Settings → "Download backup" now and then.

## The files

| File | What it is |
| --- | --- |
| `index.html` | The structure: every button, box and screen. |
| `styles.css` | The look. Colours, fonts and sizes are at the very top. |
| `app.js` | The behaviour: timer, list, invoice, saving. |
| `manifest.webmanifest`, `sw.js`, `icons/` | What makes it installable and work offline. |

## Restyling it with your own design

1. Open `styles.css`. The block at the top (`:root { ... }`) holds the colours, corner roundness, fonts and timer size. Change those first; it updates the whole app.
2. To move things around, edit `index.html`. Keep the `id="..."` names the same, because `app.js` uses them to find each button.
3. To use your own drawn icons or images, put them in `icons/` and swap them in.

## Running it on your computer

Double-click `index.html` to open it in your browser. Everything works except "install" and the floating mini timer, which need it to be served from a web address (GitHub Pages does this).

If you update `sw.js` or other files and people don't see changes, change `VERSION` at the top of `sw.js`.
