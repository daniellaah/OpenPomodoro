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

A new vault starts with an empty plan. Add folders under **Settings → OpenPomodoro → Task modules**. Use **+ Add module** for a configured folder or a named **Other** module. **Browse all vault folders** also adds a newly chosen folder to your module list. Expand a module and choose **+ Add task** to enter text or pick a file or subfolder inside its folder. Each task starts with the default session length. Click a target and press Enter or leave the field to apply it. Escape cancels. A module with tasks shows their combined target. Removing its last task retains that total.

![An expanded Writing module with task targets in a narrow Daily Plan pane.](docs/images/daily-plan-tasks.png)

Check a task when its work is complete. Completed tasks move below open tasks. A module moves down when all its tasks are checked, or when a positive target is reached on a module without tasks. Drag a handle or focus it and use the arrow keys to reorder within either group. Each row menu offers removal. **Undo removal** restores the latest removal until another plan change.

Choose **Save as default plan** from the plan header menu to reuse the modules, order and targets on future days. New days start without tasks. You can also edit the template under **Settings → OpenPomodoro → Default plan**. Save an empty default to clear the template.

Today’s **Planned** time adds up the remaining targets of unfinished tasks and modules without tasks. A running focus counts toward its assigned target. With **Daily focus hours** set, the header also shows how much of the window is left and warns when the plan exceeds it.

Drag a **Later** note onto a module or open the note’s menu and choose **Move to module…**. The new text task follows the module’s unfinished tasks and starts with the default session length. **Undo move** in the plan restores the note.

**Start** uses the first unfinished module with a positive target and its first unfinished task. **Change** picks a module or task for one session, including completed work and zero-minute modules.

A turn adds up the focus recorded by the timer while a module is first. When that total plus the planned length of the session just recorded would exceed 90 minutes, the plan moves the module behind the other eligible modules. Three 25-minute sessions use a turn. Breaks preserve it, and manual records still count toward the daily totals.

</details>

<details>
<summary><strong>Focus sessions, breaks, and daily focus hours</strong></summary>

The timer shows the next module, task and session length. File and folder tasks link their item automatically. Use **+ Link** to include another item, or **Link task** for a folder session without a planned task. While focusing, type a thought in **Later** and press Enter to save it.

![The timer previews the next planned task and its linked note before starting a 25-minute session.](docs/images/plan-driven-timer.png)

When recording brings a task to its target, the break panel offers **Mark done**, **Extend** and **Not now**. Starting another focus session leaves the task as it is.
Once you have focused for 15 minutes, you can finish early and keep the elapsed time. At the bell, you can record overtime or take a break. By default, three consecutive Pomodoros earn a 15-minute break. A rest shorter than 10 minutes keeps the long break due.

Set **Daily focus hours** under **Settings → OpenPomodoro → Day**. Choose a start and a later end on the same calendar date, such as 08:00–22:30. The window repeats daily. Before it opens you can plan, log activities and take breaks. During the window, only focus sessions that fit before the end can start. Moving the start later leaves running timers alone. Moving the end earlier can settle a running timer. At the end the plan and its records become read-only. Saving or clearing the window takes effect today and on later days. Extending the window after it ends reopens today if the new end is still ahead. **Clear** reopens today without a time limit. Both keep existing records. If today has a per-day deadline saved in an older version, that deadline still applies.

![Daily focus hours set to 08:00–22:30 in Settings](docs/daily-focus-hours.png)

</details>

<details>
<summary><strong>Editing the timeline and reading daily totals</strong></summary>

To log an activity that just ended, open **Add record** at the bottom of the timeline and select **NOW** beside the end time. The duration updates immediately. Select **Save** to add the record.

Use the date control to browse earlier days. Drag a record endpoint or edit its time fields. For **Focus**, choose a module and optionally one of its tasks for the record's plan day. **No task** keeps the time on the module. Removed assignments retain their last title. Expand a focus row to see tasks and remarks. You can attach links and record several tasks in one session. The session counts once. **Break** accepts a remark. **Other** covers activities such as sleep and wash-up.

Timers store exact timestamps. The timeline displays ranges and durations at minute boundaries, with seconds shown for intervals shorter than one minute. Reports sum elapsed time before formatting and assign overlapping time to the earlier interval. When a manual edit crosses a neighboring endpoint by less than a minute, it snaps to that endpoint. Larger or contained conflicts need a manual correction. Ending a timer before a full minute clears it. Older timer sessions under a minute remain in storage and are excluded from the timeline, totals, and overlap checks.

Gaps shorter than five minutes count toward an adjacent break or waking non-focus activity. The preceding activity takes priority when both qualify. If focus ends at 09:25 and a break starts at 09:27, the timeline shows the break beginning at 09:25. Opening its editor shows the recorded 09:27 start. Sleep keeps its recorded bedtime and wake time.

If focus ends at 10:25 and the next focus starts at 10:28, the timeline shows **10:25–10:28 · Unrecorded**. In history, **Gaps between records** shows the total duration and count of gaps between confirmed boundaries after automatic merging, including gaps under one minute. A running timer on that plan day supplies the last boundary at its start time, even after midnight. Expand the total and select an interval to focus its timeline row. On an editable historical day, open the row’s **Actions** to label the gap, log time, or merge it into an available neighbor. Escape closes the actions and returns focus to the button. Saving an entry updates the intervals and total. Locked days show the same intervals for review.

Select an activity button on an **Unrecorded** row to fill the whole gap. For a shared interval, choose **Select multiple**, select activities in order, then choose **Apply**. The pencil lets you add or remove activities on that record. Suggestions come from this vault's current and previous 14 plan days, with activities used around the same local time first. Change the fallback activities and their order in **Settings → OpenPomodoro → Day → Default gap labels**. Use **+** to split a gap or record a different activity.

Each record belongs to one plan day (`planDay`). Sleep belongs to its wake date and the first sleep ending that day appears at the top of the timeline, with a slot to fill when missing. Quick labels stay on the displayed plan day, including after a time-zone change. Other new activities belong to the plan active when they start. A legacy next-day deadline keeps that plan active after midnight until the deadline. Otherwise the calendar date applies. Reports count the whole session once.

</details>

## Data and backups

Back up `plugins/open-pomodoro/data.json` inside your vault's configuration directory before updating or uninstalling. It contains dated plans, default plans, settings, Later notes, and completed records. The active timer uses separate, vault-scoped storage on the current device.

- **Upgrades.** Existing plans, records, and active timers migrate on load. Plan folders populate the module list. Dated tasks stay with their day. Unscheduled open tasks and additional open tasks in the same dated module move to Later. Older records use saved deadlines to determine their plan day. Existing dated deadlines keep their original cutoff, including overnight deadlines. A new focus window starts empty. If the active plan has a saved deadline, the first window you set applies from the next planner day.
- **Two-level plans.** A saved folder row with a path or task text becomes a module with one task at the old target and completion state. Only records with that path as their primary or additional session file count toward the migrated task. Plain folders and named **Other** rows keep their targets without tasks. Existing links, module totals, counts and timeline intervals are preserved.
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
