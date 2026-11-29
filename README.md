# OpenPomodoro

A desktop Obsidian plugin for planning a day by vault folder and tracking focused time. Open **Daily Plan** from the timer ribbon or the command palette.

- Choose **Edit plan** to add vault folders, set target minutes, add tasks or link notes. A module can hold several tasks. Check each task when delivered. Use the pin beside a task to put it first and set the default for the next focus. Pinning another task replaces the previous pin for that day. Adding another note from the file menu appends it to the module. Reorder modules by dragging their handles or using the arrow keys. **Cancel** discards the draft. **Save plan** saves today’s changes. **Save as default plan** also uses the current modules, order and target minutes for future days. Templates start with empty task lists. Each linked path can appear once per day. Written task names are unique within a module. Historical plans show their tasks and offer **Bring to today** for unfinished items. Days begin empty until you save a default. Save an empty default to clear it.
- Each row shows completed pomodoros and time spent against its target. A timer icon marks a met time target. Each concrete task has its own completion checkbox. A zero-minute target is available for manual selection. Choose a row to override the suggested next module. After 90 minutes on one module, another unfinished module takes priority when available.
- Start a 25–60 minute focus from the card. End a focus early, record overtime, or start a break. Before 15 minutes, choose to keep the elapsed time without counting a pomodoro, continue, or discard. Ending an overtime session from the card or command records the actual duration. The recording menu also offers the original planned duration. **Save & start** saves a plan draft and starts the selected task together. By default three consecutive pomodoros earn a 15-minute break. A rest shorter than 10 minutes keeps the long break due. The native status bar follows the timer across notes.
- **Later** holds quick thoughts. Choose **Add to today** and a module to turn a thought into a task. Mark thoughts done, remove them or undo the last completion or deletion. Browse earlier days with the date control.
- Timers retain exact timestamps. Timeline ranges and their duration labels use minute boundaries. Timer records under one minute are tucked into the short-records view. Reports add elapsed time before formatting, assigning overlaps to the earlier interval. A manual edit that crosses a neighboring endpoint by less than one minute snaps to that endpoint; larger or contained conflicts require correction.
- The timeline and daily totals assign gaps shorter than five minutes to an adjacent break or waking non-focus activity. Sleep keeps its recorded bedtime and wake time. The preceding activity takes priority when both qualify. **Show short gaps** reveals the original times for review and editing. The historical summary then uses the same raw times. The daily report and timeline show gaps between confirmed boundaries belonging to that plan. A day without records shows an unknown unrecorded duration.
- Use the timeline to add or edit records, account for gaps and compare focus against the daily goal and a previous best. Add record suggests the most recent recorded gap when available. Drag a record endpoint or edit its time fields. For **Focus**, choose a vault folder, then select one or more of its subfolders or files as tasks. Expand the focus row to see its tasks and remark. Each session counts once regardless of the number of tasks. Choose **Other** in the folder picker for a standalone written task. **Break** accepts an optional remark. **Other** offers everyday activities including sleep and wash-up. The first sleep ending on the selected date appears at the top as **Sleep**.
- Set **Today’s deadline** under **Settings → OpenPomodoro → Day**. Choose a clock time and **Same day** or **Next day**. Early morning times initially select **Next day**. You can change or clear the deadline until it passes. Once reached, the plan and its records are read-only. Open plan and record drafts are retained as selectable text on that device, visible on the original day and the following day. A deadline already in the past uses an explicit lock action. Only timers that fit can start. An earlier deadline can settle an active timer. Each new planner day starts without a deadline.
- Each activity stores its exact interval and one `planDay`. Sleep belongs to its wake date. The timeline starts with last night’s sleep or a slot to fill in. Other activities belong to the plan active at their start. A next-day deadline keeps that plan active after midnight until the deadline itself. With no overnight deadline the calendar date applies. Reports count the whole session once. Older records acquire the same ownership using saved dated deadlines.
- In the timer, choose **Other…** to name an off-plan focus category and optionally enter a task. The timeline and daily totals include this time and its completed pomodoros. Plan progress counts only focus attributed to folders in that day’s plan. Older folderless plan entries are excluded from targets.

## Install a development build

Use Node.js 22.18 or newer and Obsidian Desktop.

```sh
npm ci
npm test
npm run deploy -- "/path/to/test-vault"
```

Enable **OpenPomodoro** in **Settings → Community plugins** and open it from the timer ribbon icon or **OpenPomodoro: Open daily plan** in the command palette. For a vault with a renamed configuration directory, pass its directory name as the second argument to the deploy command.

Dated plans, default plans, Later notes, settings and completed time records live in `.obsidian/plugins/open-pomodoro/data.json`. The running timer stays in vault-scoped device storage and resumes on the same device after a restart. Only a settled interval enters the shared history. Back up this file and use one device at a time for planning. Existing OpenPomodoro data migrates on load. Migration preserves recorded sessions and active timers, keeps dated tasks with their day, and copies unscheduled open tasks or extra open tasks in the same dated module into Later.

Timeline categories and activities use stable storage IDs. Keep existing IDs when changing labels or icons in `src/catalog.ts`. Set an activity’s `offered` flag to false to retire it from the picker and quick actions. Keep its registry entry for historical display. Unrecognized activity IDs remain readable and editable. Recorded focus stores its task title and directory attribution independently of the daily plan. Vault renames update linked paths. A deleted file leaves its recorded task title visible.

A new vault starts with an empty plan. Modules and linked tasks come from this vault’s folders and notes.

## Regression tests

Run `npm test` for the unit tests, build and desktop layout checks. Use `npm run test:unit` for the model and index tests, or `npm run test:layout` for the layout suite alone.

The layout suite opens the installed Obsidian Desktop executable with a temporary profile and vault. Set `OBSIDIAN_BINARY` to the executable path for a nonstandard installation. The runner needs a graphical desktop session.

The suite checks English and Chinese at window widths of 360, 480, 640, 768, 1024 and 1512 CSS pixels. At each width it compares focus, overtime, breaks, deadlines and completed targets with the ready layout. Timer and plan dimensions, toolbar and chart positions, the top of the records list and the status bar must stay within one CSS pixel. The records list can grow as entries are added.
