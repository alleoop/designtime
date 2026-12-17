# designtime

A forgiving time tracker for creative teams. Track what you're working on, jump between tasks without losing anything, and turn your hours into an invoice, either billed by the hour or counted against a monthly retainer.

**Use it:** https://alleoop.github.io/designtime/

## What it does

- **Big circle timer.** Type the task, pick a project, press play. Pause, stop (saves it), or ✕ (throws it away). The ring fills once every hour. Space bar starts and pauses.
- **Jump between tasks.** Every finished task has a ▶ button. Press it while another timer is running and the running one is saved first, then the new one starts. No lost time.
- **Forgot to stop?** If a timer runs more than 3 hours, the app asks you to check the time when you stop it.
- **Fix anything.** Click a finished task to change its name, project, date or time ("1:30", "90m", "1.5h" all work). "+ Add time" logs work you did away from the timer.
- **Projects.** Each project belongs to a client and is billed either by the hour or as a monthly retainer (a monthly fee that includes some hours; extra hours use the hourly rate). Retainer projects show a bar of hours used this month.
- **Invoice.** Pick a client and dates. Time is grouped by project and task. Print it or save it as a PDF, then "Mark as billed" so it won't be billed twice.
- **Works next to your design apps.** Install it as its own app window (the ⤓ button in Chrome or Edge), and use ⧉ to float a mini timer above Figma, Photoshop or anything else.
- **Private.** Your data stays in your browser on your computer. Use Projects → "Download backup" now and then.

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
