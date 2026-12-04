<p align="center">
  <img src="src/tomato.svg" width="88" height="88" alt="">
</p>
<h1 align="center">OpenPomodoro</h1>
<p align="center">Plan your day around your vault folders and see where your focus time went.</p>
<p align="center">
  <a href="https://github.com/daniellaah/OpenPomodoro/releases/latest"><img src="https://img.shields.io/github/v/release/daniellaah/OpenPomodoro?label=release&amp;color=c9503c" alt="Latest GitHub release"></a>
  <a href="#manual-installation"><img src="https://img.shields.io/badge/Obsidian_Desktop-1.9.10%2B-7254bb" alt="Requires Obsidian Desktop 1.9.10 or later"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-52783f" alt="MIT License"></a>
</p>
<p align="center">
  <a href="#manual-installation">Install</a> ·
  <a href="#start-your-first-pomodoro">Quick start</a> ·
  <a href="#daily-planning-and-records">User guide</a> ·
  <a href="#install-a-development-build">Development</a> ·
  <a href="https://github.com/daniellaah/OpenPomodoro/issues">Report an issue</a>
</p>

![Daily Plan in Obsidian. A Reading session has 17 minutes left on the timer, with 25 of 30 target minutes already recorded.](docs/daily-plan.png)

## Manual installation

Requires **Obsidian Desktop 1.9.10 or later**.

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/daniellaah/OpenPomodoro/releases/latest).
2. Put all three files in `.obsidian/plugins/open-pomodoro/` inside your vault. Create the plugin folder if needed. If your vault has a custom configuration directory, use it in place of `.obsidian`.
3. Restart Obsidian. In **Settings → Community plugins**, turn on community plugins if prompted, then enable **OpenPomodoro**.

## Start your first Pomodoro

1. **Pick a folder.** In **Settings → OpenPomodoro → Task modules**, select a vault folder such as **Writing**. For a standalone task, skip ahead and use **Other** in the plan.
2. **Set a target.** Open **Daily Plan** from the timer ribbon icon or run **OpenPomodoro: Open daily plan** from the command palette. Choose **+ Add module**, select your folder or name an **Other** module, then click its target to change the minutes.
3. **Start focusing.** Choose **Start 25 min** to focus on the first unfinished item in your plan. The status bar shows the countdown while you work in other notes. When the timer rings, choose **Record & rest**. Your plan updates and the session appears on the timeline.

> [!NOTE]
> A running timer resumes on the same device after a restart. Completed sessions and saved plans live in the vault. Use one device at a time for planning.

## Daily planning and records

| In Daily Plan | What you can do |
| --- | --- |
| Plan | Set a focus target for each folder or standalone task. Save a default plan to reuse tomorrow. |
| Timer | Choose a 25–60 minute session and optionally link a file or subfolder to it. |
| Timeline | Review focus and breaks, fill gaps, and compare the day with your goal or previous best. |
| Later | Capture thoughts while focusing. Move a note into today’s plan, mark it done, or remove it. |

<details>
<summary><strong>Tasks, targets, and default plans</strong></summary>

Add module folders under **Settings → OpenPomodoro → Task modules**. In Daily Plan, choose **+ Add module**, select a folder or name an **Other** module, and enter a budget from 0 to 1,440 whole minutes. Click the budget to edit it later. A zero-minute module stays in the plan and becomes eligible for focus when it has time budgeted and work left.

Choose **+ Add task** on a folder module. Search or browse its subfolders and press Enter to select a note. Change the search to find more notes. Expand the selected list to review or remove items. Press Cmd+Enter on macOS or Ctrl+Enter on Windows and Linux to add them in selection order. Choose **Add one task…** to enter a text task or add a subfolder itself.

Check a task when you finish it. Drag its handle or use the arrow keys to reorder it. The trash button removes the task from the plan. **Undo removal** restores its position. To move a **Later** note into the checklist, drag it onto the module or choose **Move to module…**.

![An expanded Writing module with a 60-minute budget, open tasks, and two checked tasks.](docs/images/daily-plan-tasks.png)

The total planned time adds up the budgets of the modules shown in today's plan. The remaining time subtracts the focus already spent on each module, including the current session. A module leaves the queue when it uses up its budget or you check its last open task. If a focus is running, it stays with that module through settlement. If the module has budget left, adding or reopening a task puts it at the back of the queue. The focus window warning uses the remaining time.

**Start** uses the first runnable module. After at least 90 minutes of recorded timer focus on its turn, that module moves behind the other runnable modules. Three 25-minute sessions leave it first. The fourth moves it to the back. Breaks preserve the turn.

Choose **Save as default plan** in the plan header menu to reuse the budgets and module order on future days. Each new day starts with an empty checklist. Edit the template in **Settings → OpenPomodoro → Default plan**.

</details>

<details>
<summary><strong>Focus sessions, breaks, and daily focus hours</strong></summary>

The timer shows the next module and session length. Use **Link task** to attach a reference file or folder. During focus, enter a thought in **Later** and press Enter to save it.

![The timer offers a 25-minute focus for Writing, with 4 hours and 10 minutes left in its budget.](docs/images/plan-driven-timer.png)

When you record a focus, the timer saves the interval to its module and starts the break. Select any tasks you worked on, including tasks you checked during the session. Close the prompt to keep just the module. You can change the selection later on an editable record. Task completion stays under your control in the checklist.

Once you have focused for 15 minutes, you can finish early and keep the elapsed time. At the bell, you can record overtime or take a break. By default, three consecutive Pomodoros earn a 15-minute break. A rest shorter than 10 minutes keeps the long break due.

Set **Daily focus hours** under **Settings → OpenPomodoro → Day**. Choose a start and a later end on the same calendar date, such as 08:00–22:30. The window repeats daily. Before it opens you can plan, log activities and take breaks. During the window, only focus sessions that fit before the end can start. Moving the start later leaves running timers alone. Moving the end earlier can settle a running timer. At the end the plan and its records become read-only. Saving or clearing the window takes effect today and on later days. Extending the window after it ends reopens today if the new end is still ahead. **Clear** reopens today without a time limit. Both keep existing records. If today has a per-day deadline saved in an older version, that deadline still applies.

![Daily focus hours set to 08:00–22:30 in Settings](docs/daily-focus-hours.png)

</details>

<details>
<summary><strong>Editing the timeline and reading daily totals</strong></summary>

To log an activity that just ended, open **Add record** at the bottom of the timeline and select **NOW** beside the end time. The duration updates immediately. Select **Save** to add the record.

Use the date control to browse earlier days. Drag a record endpoint or edit its time fields. For **Focus**, choose a module and select the tasks you worked on that day. The module receives the full session time once. The timeline shows the linked tasks in plan order, followed by any removed tasks under their saved titles. Expand a record to see its links and remarks. **Break** accepts a remark. **Other** covers activities such as sleep and wash-up.

In History, expand a module's task count to see each task's status and when you marked it done. The module row shows actual focus against the day's budget.

![Writing used 45 of its 90 minutes. Two tasks are unfinished and Outline was marked done at 09:20.](docs/images/history-task-details.png)

Timers store exact timestamps. The timeline displays ranges and durations at minute boundaries, with seconds shown for intervals shorter than one minute. Reports sum elapsed time before formatting and assign overlapping time to the earlier interval. When a manual edit crosses a neighboring endpoint by less than a minute, it snaps to that endpoint. Larger or contained conflicts need a manual correction. Ending a timer before a full minute clears it. Older timer sessions under a minute remain in storage and are excluded from the timeline, totals, and overlap checks.

Gaps shorter than five minutes count toward an adjacent break or waking non-focus activity. The preceding activity takes priority when both qualify. If focus ends at 09:25 and a break starts at 09:27, the timeline shows the break beginning at 09:25. Opening its editor shows the recorded 09:27 start. Sleep keeps its recorded bedtime and wake time.

If focus ends at 10:25 and the next focus starts at 10:28, the timeline shows **10:25–10:28 · Unrecorded**. In history, **Gaps between records** shows the total duration and count of gaps between confirmed boundaries after automatic merging, including gaps under one minute. A running timer on that plan day supplies the last boundary at its start time, even after midnight. Expand the total and select an interval to focus its timeline row. On an editable historical day, open the row’s **Actions** to label the gap, log time, or merge it into an available neighbor. Escape closes the actions and returns focus to the button. Saving an entry updates the intervals and total. Locked days show the same intervals for review.

Select an activity button on an **Unrecorded** row to fill the whole gap. For a shared interval, choose **Select multiple**, select activities in order, then choose **Apply**. The pencil lets you add or remove activities on that record. Suggestions come from this vault's current and previous 14 plan days, with activities used around the same local time first. Change the fallback activities and their order in **Settings → OpenPomodoro → Day → Default gap labels**. Use **+** to split a gap or record a different activity.

Each record belongs to one plan day (`planDay`). Sleep belongs to its wake date and the first sleep ending that day appears at the top of the timeline, with a slot to fill when missing. Quick labels stay on the displayed plan day, including after a time-zone change. Other new activities belong to the plan active when they start. A legacy next-day deadline keeps that plan active after midnight until the deadline. Otherwise the calendar date applies. Reports count the whole session once.

</details>

## Data and backups

Back up `plugins/open-pomodoro/data.json` inside your vault's configuration directory before updating or uninstalling. It contains dated plans, default plans, settings, Later notes, and completed records. The active timer uses separate, vault-scoped storage on the current device.

- **Upgrades.** Existing plans, records, and active timers migrate on load. Plan folders populate the module list. Dated tasks stay with their day. Unscheduled open tasks and additional open tasks in the same dated module move to Later. Older records use saved deadlines to determine their plan day. Existing dated deadlines keep their original cutoff, including overnight deadlines. A new focus window starts empty. If the active plan has a saved deadline, the first window you set applies from the next planner day.
- **Module budgets.** Existing module targets become the starting budgets for dated and default plans, including targets above 1,440 minutes. Tasks retain their identity, order, status, links and saved completion times. Existing single-task records keep their assignment, including a focus already running on upgrade. Older records with only a module keep that attribution. History shows **time unavailable** for checked tasks without a saved completion mark.
- **Renames and removals.** Renaming a planned task updates its focus records and running timer for that day. Removing it preserves the last title, recorded time, and linked file. Renaming a vault file updates linked paths. Deleting the file keeps the recorded title visible.

## Install a development build

Use **Node.js 22.18 or later** and a test vault that you have opened in Obsidian Desktop. From the repository root, run the following commands.

```sh
npm ci
npm run build
npm run deploy -- "/path/to/test-vault"
```

Enable **OpenPomodoro** in **Settings → Community plugins**. For a custom vault configuration directory, pass its name as the second argument to the deploy command.

### Regression tests

| Command | Coverage |
| --- | --- |
| `npm test` | All unit tests, the build, and desktop layout checks |
| `npm run test:unit` | Planner model, device timer storage, and note index |
| `npm run test:layout` | Desktop layout and interaction in a temporary profile and vault |

The layout suite requires a graphical desktop session. For a nonstandard installation, set `OBSIDIAN_BINARY` to the Obsidian executable. The suite checks English and Chinese at widths of 360, 480, 640, 768, 1024, and 1512 CSS pixels. Across timer states, deadlines, and completed targets, it checks that the timer, plan, toolbar, chart, records list origin, and status bar stay within one CSS pixel of the ready layout. The records list can grow as entries are added.

To verify delayed-save focus for a release, download its `main.js`, `manifest.json`, and `styles.css` into one directory. Run the following from the repository root. The tests install those files in temporary vaults and exercise typing, selection, keyboard focus handoff, and switching between the main window and a popout. Record the release tag, Obsidian Desktop version, and results in [issue #26](https://github.com/daniellaah/OpenPomodoro/issues/26).

```sh
OPENPOMODORO_ASSET_DIR=/path/to/release-assets node --test --test-name-pattern='delayed Later|pending plan' tests/layout/stability.test.mjs
```

When changing activity labels or icons, keep their storage IDs in `src/activity-types.ts`. Set `offered` to `false` to retire an activity from the picker and keep its registry entry for historical display. Unrecognized activity IDs remain readable and editable.

### Prepare a release

1. Set the new version in `manifest.json` and run `npm version X.Y.Z --no-git-tag-version` with the same version to update `package.json` and `package-lock.json`. Run `npm test` on a desktop and merge the tested changes into `main`.
2. Tag that commit with the exact version (for example, `X.Y.Z`, without a `v` prefix) and push the tag. The **Draft release** workflow checks the version, runs unit tests, builds the plugin, and attests the three release files.
3. Once the workflow succeeds, open the draft on GitHub Releases. Review the notes and confirm that `main.js`, `manifest.json`, and `styles.css` are attached before choosing **Publish release**. To verify a downloaded file's provenance, run `gh attestation verify main.js --repo daniellaah/OpenPomodoro` with the appropriate filename.
4. After publication, open **Actions → Verify published release** for the tag. Each of the three jobs downloads its named attachment and verifies its digest against the build attestation for that tag, source commit, and release workflow. For the first attested release, record the tag, run link, and three results in [issue #17](https://github.com/daniellaah/OpenPomodoro/issues/17). When the [Obsidian scorecard](https://community.obsidian.md/plugins/open-pomodoro#scorecard) refreshes, check its attestation findings for the same version.

## License

The plugin and its original [tomato artwork](src/tomato.svg) are available under the [MIT License](LICENSE).
