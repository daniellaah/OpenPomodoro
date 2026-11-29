# OpenPomodoro

A desktop Obsidian plugin for planning a day by vault folder and tracking focused time. Open **Daily Plan** from the timer ribbon or the command palette.

- Choose **Edit plan** to add folders, set target minutes, link a note or enter a task. Reorder modules by dragging their handles or using the arrow keys. **Cancel** discards the draft. **Save plan** saves today’s changes. **Save as default plan** also uses the current modules, order and target minutes for future days. Task descriptions and note links start empty each day. Days begin empty until you save a default. Save an empty default to clear it.
- Each row shows completed pomodoros and time spent against its target. It gains a read-only check when recorded focus meets its target. A zero-minute target is available for manual selection. Choose a row to override the suggested next module. After 90 minutes on one module, another unfinished module takes priority when available.
- Start a 25–60 minute focus from the card. Finish early after 15 minutes, record overtime, or start a break. By default three consecutive pomodoros earn a 15-minute break. A rest shorter than 10 minutes keeps the long break due. The native status bar follows the timer across notes.
- **Later** holds quick thoughts. Mark them done, remove them or undo the last change. Browse earlier days with the date control.
- Use the timeline to add or edit records, account for gaps and compare focus against the daily goal and a previous best. Drag a record endpoint or edit its time fields. For **Focus**, choose a vault folder and a subfolder, file or written task. Choose **Other** in the folder picker for a standalone written task. **Break** accepts an optional remark. **Other** offers everyday activities including sleep and wash-up. The first sleep ending on the selected date appears at the top as **Sleep**.
- Set **Today’s deadline** under **Settings → OpenPomodoro → Day**. Choose an hour and minute, compare it with the estimated finish including breaks, or clear it. Only timers that fit can start. An earlier deadline can settle an active timer. Each new planner day starts without a deadline.
- The planner day starts at 04:00 by default. Across this boundary, a 03:50–04:15 focus contributes 10 minutes to the previous day and 15 minutes and one pomodoro to the new day. It remains one editable record.
- **Other** combines focus from folderless tasks and focus without an associated task. Manual focus contributes minutes. Completed timer sessions also contribute pomodoros. Reports include all recorded focus, including time logged after a deadline.

## Install a development build

Use Node.js 22.18 or newer and Obsidian Desktop.

```sh
npm ci
npm test
npm run deploy -- "/path/to/test-vault"
```

Enable **OpenPomodoro** in **Settings → Community plugins** and open it from the timer ribbon icon or **OpenPomodoro: Open daily plan** in the command palette. For a vault with a renamed configuration directory, pass its directory name as the second argument to the deploy command.

Dated plans, default plans, Later notes, records and the running timer live in the plugin data file, normally `.obsidian/plugins/open-pomodoro/data.json`. Back up this file and use one device at a time for planning. Existing OpenPomodoro data migrates on load. Migration preserves recorded sessions and active timers, keeps dated tasks with their day, and copies unscheduled open tasks or extra open tasks in the same dated module into Later.

Timeline categories and activities use stable storage IDs. Keep existing IDs when changing labels or icons in `src/catalog.ts`. Set an activity’s `offered` flag to false to retire it from the picker and quick actions. Keep its registry entry for historical display. Unrecognized activity IDs remain readable and editable. Recorded focus stores its task title and directory attribution independently of the daily plan. Vault renames update linked paths. A deleted file leaves its recorded task title visible.

A new vault starts with an empty plan. Modules and linked tasks come from this vault’s folders and notes.

## Regression tests

Run `npm test` for the unit tests, build and desktop layout checks. Use `npm run test:unit` for the model and index tests, or `npm run test:layout` for the layout suite alone.

The layout suite opens the installed Obsidian Desktop executable with a temporary profile and vault. Set `OBSIDIAN_BINARY` to the executable path for a nonstandard installation. The runner needs a graphical desktop session.

The suite checks English and Chinese at window widths of 360, 480, 640, 768, 1024 and 1512 CSS pixels. At each width it compares focus, overtime, breaks, deadlines and completed targets with the ready layout. Timer and plan dimensions, toolbar and chart positions, the top of the records list and the status bar must stay within one CSS pixel. The records list can grow as entries are added.
