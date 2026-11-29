# OpenPomodoro

Plan your day by vault folder, pick a task, and start a Pomodoro in Obsidian Desktop 1.9.10 or later. Each finished session adds to the task's progress and appears on your daily timeline.

![Daily Plan showing a running focus timer, task targets and the day's timeline](docs/daily-plan.png)

## Start your first Pomodoro

1. In **Settings → OpenPomodoro → Task modules**, pick a folder you already use, such as **Writing**. For a task without a folder, skip this step and choose **Other** in the plan.
2. Run **OpenPomodoro: Open daily plan** from the command palette. Choose **Edit plan**, then **+** to add your folder or name an **Other** task. Set a target in minutes and choose **Save plan**.
3. Select the task and choose **Start** on the timer. You can switch notes and follow the countdown in the status bar. When the timer rings, choose **Record & rest** to record the session and rest.

The running timer resumes on the same device after a restart. Completed sessions and saved plans live in the vault. Use one device at a time for planning.

## Manual installation

1. Download `main.js`, `manifest.json` and `styles.css` from the same [GitHub release](https://github.com/daniellaah/OpenPomodoro/releases). To try the plugin before its first release, follow [Install a development build](#install-a-development-build).
2. In your vault's configuration directory (usually `.obsidian`), create `plugins/open-pomodoro/` and place the three files directly inside it.
3. Restart Obsidian Desktop. In **Settings → Community plugins**, turn on community plugins if prompted, then enable **OpenPomodoro**.

## Daily planning and records

- In **Settings → OpenPomodoro → Task modules**, add existing vault folders such as Coding and System Design. In **Daily Plan → Edit plan**, select a configured module and set its target minutes. For **Other**, enter the task name to display in the plan. Existing plan folders populate the module list on upgrade. Reorder modules by dragging their handles or using the arrow keys. **Cancel** discards the draft. **Save plan** saves today’s changes. **Save as default plan** also updates the template in **Settings → OpenPomodoro → Default plan**, where you can edit the modules, their order and target minutes directly. Default folder modules start each day with empty task details. Default **Other** items keep their task names. Days begin empty until you save a default. Save an empty default to clear it.
- Each row shows its pomodoro count and time spent against its target. Each focus record counts as one pomodoro, including manual entries, regardless of duration. It gains a read-only check when recorded focus meets its target. A zero-minute target is available for manual selection. Choose a row to override the suggested next module. After 90 minutes on one module, another unfinished module takes priority when available.
- Start a 25–60 minute focus from the timer card. For a folder module, **Link task** optionally associates a file or subfolder with that session. Finish early after 15 minutes, record overtime, or start a break. By default three consecutive pomodoros earn a 15-minute break. A rest shorter than 10 minutes keeps the long break due. Ending a timer before one full minute clears it. Older timer sessions under a minute remain in storage and are excluded from the timeline, totals, and overlap checks. The native status bar follows the timer across notes.
- **Later** holds quick thoughts. Mark them done, remove them or undo the last change. Browse earlier days with the date control.
- Timers retain exact timestamps. Timeline ranges and their duration labels use minute boundaries. Reports add elapsed time before formatting, assigning overlaps to the earlier interval. A manual edit that crosses a neighboring endpoint by less than one minute snaps to that endpoint; larger or contained conflicts require correction.
- The timeline and daily totals assign gaps shorter than five minutes to an adjacent break or waking non-focus activity. Sleep keeps its recorded bedtime and wake time. The preceding activity takes priority when both qualify. **Show short gaps** reveals the original times for review and editing. The daily report and timeline show gaps between confirmed boundaries belonging to that plan. A day without records shows an unknown unrecorded duration.
- Use the timeline to add or edit records, account for gaps and compare focus against the daily goal and a previous best. Drag a record endpoint or edit its time fields. For **Focus**, choose a task from the plan for the record’s start date. You can add remarks and links. Expand the focus row to see its tasks and remark. Each session counts once regardless of the number of tasks. **Break** accepts an optional remark. **Other** offers everyday activities including sleep and wash-up. The first sleep ending on the selected date appears at the top as **Sleep**.
- Set **Today’s deadline** under **Settings → OpenPomodoro → Day**. Choose a clock time and **Same day** or **Next day**. Early morning times initially select **Next day**. You can change or clear the deadline until it passes. Once reached, the plan and its records are read-only. Only timers that fit can start. An earlier deadline can settle an active timer. Each new planner day starts without a deadline.
- Each activity stores its exact interval and one `planDay`. Sleep belongs to its wake date. The timeline starts with last night’s sleep or a slot to fill in. Other activities belong to the plan active at their start. A next-day deadline keeps that plan active after midnight until the deadline itself. With no overnight deadline the calendar date applies. Reports count the whole session once. Older records acquire the same ownership using saved dated deadlines.
- Plan focus tasks before starting the timer. The timer, manual entry and record editor offer that plan’s tasks in order. Add **Other** to the plan as often as needed and name each task. Each has its own target and progress. Removing a task from the plan preserves its recorded time and label.

## Install a development build

Use Node.js 22.18 or newer and Obsidian Desktop.

```sh
npm ci
npm run build
npm run deploy -- "/path/to/test-vault"
```

Enable **OpenPomodoro** in **Settings → Community plugins** and open it from the timer ribbon icon or **OpenPomodoro: Open daily plan** in the command palette. For a vault with a renamed configuration directory, pass its directory name as the second argument to the deploy command.

## Data and backups

Dated plans, default plans, Later notes, settings and completed time records live in `plugins/open-pomodoro/data.json` inside your vault's configuration directory. Back up this file before updating or uninstalling. The running timer is stored separately on the current device. Existing OpenPomodoro data migrates on load. Migration preserves recorded sessions and active timers, keeps dated tasks with their day, and copies unscheduled open tasks or extra open tasks in the same dated module into Later.

Timeline categories and activities use stable storage IDs. Keep existing IDs when changing labels or icons in `src/catalog.ts`. Set an activity’s `offered` flag to false to retire it from the picker. Keep its registry entry for historical display. Unrecognized activity IDs remain readable and editable. Renaming a planned task updates the titles of its focus records and running timer for that plan day. Records retain their last title when the task is removed and keep the file they were recorded against. Vault renames update linked paths. A deleted file leaves its recorded task title visible.

A new vault starts with an empty plan. Modules and linked tasks come from this vault’s folders and notes.

## Regression tests

Run `npm test` for the unit tests, build and desktop layout checks. Use `npm run test:unit` for the model and index tests, or `npm run test:layout` for the layout suite alone.

The layout suite opens the installed Obsidian Desktop executable with a temporary profile and vault. Set `OBSIDIAN_BINARY` to the executable path for a nonstandard installation. The runner needs a graphical desktop session.

The suite checks English and Chinese at window widths of 360, 480, 640, 768, 1024 and 1512 CSS pixels. At each width it compares focus, overtime, breaks, deadlines and completed targets with the ready layout. Timer and plan dimensions, toolbar and chart positions, the top of the records list and the status bar must stay within one CSS pixel. The records list can grow as entries are added.

## License

The plugin and its original [tomato artwork](src/tomato.svg) are available under the [MIT License](LICENSE).
