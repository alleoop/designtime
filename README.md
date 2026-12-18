# designtime

A forgiving time tracker for creative teams. Track what you're working on, jump between tasks without losing anything, and turn your hours into an invoice, either billed by the hour or counted against a monthly retainer.

**Use it:** https://alleoop.github.io/designtime/

## What it does

- **Big, simple timer.** The time, the task name under it (name it now or later), Start/Pause and Stop & save.
- **To-do list.** Starts empty; add tasks as your manager hands them out. Each has a ▶ to time it, Edit, and a checkbox to mark it done (done tasks move to Completed).
- **Auto-start switch** (off by default): when on, switching tasks starts timing the new one right away.
- **Optional session.** "Working on different things at the same time? Start a session" lets you pick up to 4 tasks as quick buttons, also shown in the mini timer.
- **Time log** with a billed / unbilled switch on each one. Click a task to fix its name, project, service, date or time ("1:30", "90m", "1.5h" all work). If a timer ran more than 3 hours you're asked to check it.
- **Projects** are billed by the hour, as a monthly retainer, or as a flat fee. Each project has its own **services and rates**, hourly or flat price (e.g. Logo design $95/h, Social post pack $400 flat).
- **Invoice** built from your tracked time, then fully editable: change any line, add your own lines and breakdown notes, set dates, tax and notes. Print or save as PDF, then mark the time as billed.
- **Settings** (⚙): your name and details, currency, default rate, tax, payment terms, invoice notes, backups. Accounts/sign-in are planned for later.
- **Works next to your design apps.** Install it (⤓ in Chrome or Edge) and use ⧉ to float a mini timer (task buttons, + New, auto-start switch) above Figma, Photoshop or anything else.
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
