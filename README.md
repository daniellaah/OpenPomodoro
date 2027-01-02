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

1. **Open Daily Plan.** Click the timer ribbon icon or run **OpenPomodoro: Open daily plan** from the command palette. Click **Add module** in the empty plan.
2. **Set a target.** Open a folder such as **Writing** and choose **Use this folder as module**, or choose **Other** to enter a name. Enter the planned minutes and click **Add module**.
3. **Start focusing.** Choose **Start 25 min** to focus on the first unfinished item in your plan. The status bar shows the countdown while you work in other notes. When the timer rings, choose **Record & rest**. Your plan updates and the session appears on the timeline.

> [!NOTE]
> A running timer resumes on the same device after a restart. Completed sessions and saved plans live in the vault. Use one device at a time for planning.

## Daily planning and records

| In Daily Plan | What you can do |
| --- | --- |
| Plan | Set a focus target for each folder or standalone task. |
| Timer | Choose a 25–60 minute session and optionally link a file or subfolder to it. |
| Timeline | Review focus and breaks, fill gaps, and compare today with your plan and your best 7 days in the past 30. |
| Daily reflection | Write or preview Markdown at the bottom of today’s plan or any past day, even without time records. |
| Later | Capture thoughts while focusing. Move a note into today’s plan, mark it done, or remove it. |

<details>
<summary><strong>Daily reflection</strong></summary>

Daily reflections open in read-only mode at the bottom of the selected day. Select **Edit** to write Markdown. The editor expands with your text, and the eye button toggles a formatted preview. Choose **Save** to update the reflection or **Cancel** to discard the draft. You can edit a past day even if its time records are locked or it has no records.

OpenPomodoro saves each date’s Markdown in the plugin’s `data.json` alongside your time records. Opening a date does not create an entry. Change **OpenPomodoro → Daily reflection → Default text** to customize the starting text or leave it blank. Changing this setting never replaces a saved reflection, including one you cleared.

![Daily reflection preview at the end of the timeline](docs/images/daily-reflection.png)

[See the editor](docs/images/daily-reflection-editing.png) or [the same reflection in a narrow dark pane](docs/images/daily-reflection-narrow.png).

Switching dates or closing the pane keeps your unfinished draft on this device. Return to the same date and select **Edit** to resume. If a save fails, choose **Save** again. If a synchronized version has changed, use **Copy draft & reload** to copy your text before reviewing the saved version.

</details>

<details>
<summary><strong>Tasks, targets, and default plans</strong></summary>

Choose **Edit plan** in the header. Search folders by name or path, choose **+ Custom module** to enter a name, or use **Browse modules** in the footer to browse from the vault root. The root shows the current vault name and keeps the path `/`, even if you rename the vault. Each level shows only its immediate subfolders. Open a folder to go deeper or click an earlier folder in the path to go back. Choose **Use this folder as module** at the top, then set a budget from 0 to 1,440 whole minutes. You can still browse inside a folder that's already in the plan.

The note command adds the note’s immediate parent folder to today’s plan. On a folder, the context menu adds that folder. A missing folder stays visible with its budget and checklist. The timer skips it until the folder returns at the same path.

At the vault root, the picker also offers **History** suggestions and **Other**. Select a suggestion to reuse a name with a fresh budget and an empty checklist. To remove a suggestion, hover over its row and click **×** on the right. Past plans and focus records stay intact. Adding the name again through **Other** makes it available for future plans.

Use the regular view to check off work, open notes and start focus. Choose **Edit plan** to open a draft. The summary shows the total and each module’s share of the plan. Use the row buttons to add, rename or remove items. **Apply** confirms a single name change in the draft.

Choose **Save today’s plan** in the footer to save all changes together. **Cancel** discards the whole draft. The timer follows the saved plan until you save. Finish editing before changing days or moving a Later note into the plan. Drafts are temporary. Save before closing the view or reaching the daily cutoff.

![Daily Plan in the regular view with focus buttons.](docs/images/plan-execute.png)

![Today’s draft with sliders and editable minute targets.](docs/images/plan-edit.png)

In **Edit plan**, drag a slider or type directly into a module’s minutes field. Enter moves to the next minutes field, Shift+Enter goes back, and Esc restores the value you started editing. Tab and Shift+Tab reach all row controls. The footer previews the total and today’s progress updates as you type. Enter a whole number from 0 to 1,440. Use the pencil to rename a custom module. Folder names follow the vault. A zero-minute module stays in the plan and becomes eligible for focus when it has time budgeted and work left.

The trash button removes a row and its children from the plan. While editing, choose **Undo** within seven seconds or press Cmd+Z on macOS or Ctrl+Z on Windows and Linux to put the row back where it was. The countdown pauses while you hover over the prompt or focus it.

In **Edit plan**, click **+** on a module, or Tab to **Add task** and press Enter. The module opens with a task field above its checklist. Type a task name and click **Add** to close the field, or press Enter to add the task and keep typing. Leaving the row or folding the module closes the input. Choose **Add task** again in the same view to resume an unfinished draft. Esc closes suggestions first. Press Esc with the list closed to discard the draft. Plain text stays unlinked.

Daily Plan uses the width of its Obsidian pane. Widen the pane to give the checklist more room beside the timer. Task and subtask titles stay on one line. Hover over text to see the title or over a link to see its path. Scroll sideways within a long title or use Tab to reach later links. In narrow panes, similar filenames can show a chapter number and distinguishing words. Focus the checkbox or link to read the full title. The subtask count stays next to the task title. In narrow panes, the row buttons move below the title.

Tasks and subtasks share one editor. Type `[[` or use the link icon to search notes and folders. Type a name to match the file or folder itself. For example, `[[edu` finds `educative` without listing every lesson inside. Include a slash to search paths, as in `[[ch02/`. Exact names come first, followed by prefixes and then other matches. Pick a path with ↑/↓ and Enter. [See an example search for `edu`](docs/images/reference-search.png).

To link to a heading, type `[[README#`. If several notes have the same name, highlight the right path with ↑/↓ before typing `#`. The list shows heading levels from H1 to H6. Type part of a heading to filter, then press Enter or click a result. Clicking the saved link opens that section. [See the heading picker](docs/images/task-headings.png).

Use `[[##` to search headings across the vault. In a subtask, `[[#` searches the parent task’s linked notes when available. To change the section of an existing link, click it in the editor and type `#` in the replacement field.

Keep typing after the reference and insert as many as needed, then press Enter to add the task to the draft. Backspace removes a reference as a unit. The × turns it back into text. In **Edit plan**, click the pencil on a task or subtask to edit it in place. Leaving an edit keeps a draft in this view. Reopen the editor to continue or choose **Discard draft**. Drafts are temporary and do not survive closing the view.

![A task with a course folder and a note above a lesson with two references.](docs/images/task-references.png)

**From folder** shows notes and subfolders. Adding a subtask under a linked folder opens its contents immediately. If the parent mentions several folders, use **All sources** or switch to a named folder. A parent with only notes starts beside those notes. Without a parent reference, start in the module folder or vault root.

Check a folder to add it as a task. Use its arrow to browse inside, then go back without losing the selection. **Select all** applies to the visible filter. **Add** includes checked items across filters and sources. The parent and references already on this checklist are disabled. Each batch is a snapshot, so creating files later leaves the plan unchanged. **Browse folders…** opens the full picker.

![Directory sources and batch selection in a course task.](docs/images/task-directory.png)

To add a sentence around every selected item, expand **Customize task format**. Enter the text before and after the fixed reference, then check the preview. The last five used formats are available on this device for this vault. Closing the format section before adding keeps the original names.

![Preview the same wording around selected lesson notes.](docs/images/task-formats.png)

Use a short display name by typing a vertical bar after the search text (for example, `[[ch07|Chapter 7`) before selecting a result. You can also click the reference in the editor to change or clear its display name. If a file disappears, click the dashed reference in an editable task, search for the replacement, select it, then save. This updates that reference only. Earlier plans and other occurrences stay unchanged.

In the full picker, press Enter on a note to select it. To add a folder as one task, open it and choose **Use this folder as task** beside its path. You can select the folder and individual notes together. Press Cmd+Enter on macOS or Ctrl+Enter on Windows and Linux to add the selection. Choose **Single selection** before selecting anything to add one file or folder immediately.

Check a task to move it to the bottom of the checklist. Completed titles are dimmed and struck through. **Done** appears on the right, followed by the completion time when available. Uncheck one to put it after the other unfinished tasks. Click a folder reference to reveal it in File explorer. Click a note to open it, or Cmd-click or Ctrl-click for a new tab. In **Edit plan**, drag the handle or use the arrow keys to reorder it. The trash button removes the task from the plan. To move a **Later** note into the checklist, drag it onto the module or choose **Move to module…**.

![The plus button on Writing opens a task field and From folder above its checklist.](docs/images/daily-plan-tasks.png)

In **Edit plan**, click **+** on a task to add lessons or steps. Click **+** on a subtask to insert another subtask immediately below it. Clicking **Add** closes the editor and keeps the list open, including when you add subtasks from a folder or history. Press Enter to add a subtask and keep typing, or Shift+Enter for another line. Paste a Markdown checklist directly, or use **Paste checklist** in the task’s add-subtask field for a larger editor. Checked lines count as completed now. Click the **2/4** count to expand or collapse the list. Exit **Edit plan** to check individual lessons. Check the parent to finish all remaining subtasks, or uncheck it to reopen all of them. A dash means some subtasks are complete.

In **Today's plan**, use **Expand all** to see every checklist, including subtasks completed on earlier days. Open or close individual modules and tasks independently, or choose **Collapse all**. Clicking elsewhere and moving keyboard focus leave the lists open. Click **+** on the same task to resume a new subtask draft in this view.

The header counts tasks and subtasks separately. **Unfinished only** hides completed work without changing the totals or focus targets. **Edit plan** clears the filter. On wide panes, progress sits above the timer beside the plan. Long checklists scroll with the page. In the editor each long checklist scrolls separately.

![Three expanded modules with task and subtask counts, progress and the timer.](docs/images/expanded-plan.png)

Use the pencil to rename a subtask, drag its handle or use the arrow keys to reorder it, and use the trash button to remove it. Removing the last subtask leaves an ordinary task with its current completion state. Subtasks stay in course order and have no independent time budget. You can link individual lessons, their parent or both to a focus session.

![Two linked lessons remain visible after adding them from a chapter folder.](docs/images/course-plan.png)

Today's plan progress counts focus up to each planned module’s target, including its running session. The ring and bar show the share of planned time completed. Each module shows its remaining or extra minutes. Actual focus below the bar includes all focus time, with one tomato per finished Pomodoro. Hover over or focus the chart icon beside actual focus to compare it with the past seven days’ average at the same clock time. A module with a focus target finishes when its recorded minutes reach the target and every task is checked. With an empty checklist, reaching the target is enough. A running focus stays with its module until settlement. Raising a finished module’s target above its recorded time or reopening a task returns the module to the back of the runnable queue if it has a positive budget.

**Start** uses the first runnable module by default. To choose a different module for one session, open the module menu in the timer heading. You can choose a module that has already met its budget and completed all its tasks. After the session, the timer follows the plan again. After at least 90 minutes of recorded timer focus on its turn, that module moves behind the other runnable modules. Three 25-minute sessions leave it first. The fourth moves it to the back. Breaks preserve the turn.

Open **Default plan** beside **Today's plan** to review the module order, total time and each module’s share of the day. Choose **Edit plan** to make changes. An empty default opens directly in the editor.

![Saved default plan showing each module’s duration and share.](docs/images/plan-default-preview.png)

Search all vault folders by name or path, or add a custom name. Drag the handles or use their arrow keys to reorder modules. Adjust the sliders or type exact minutes. **Import from today** replaces the draft with today’s modules, order and budgets, leaving checklists and focus records behind. **Save** applies your changes to new days and returns to the preview. **Cancel** returns to the saved default. If you have unsaved changes, canceling or switching to **Today's plan** asks before discarding them.

![Default plan with the same allocation controls.](docs/images/plan-default-editor.png)

To reapply saved defaults, save or cancel any pending edits. In **Today's plan**, choose **Edit plan** and then **Regenerate from default**. Confirm to apply the module order and targets immediately. **Cancel** leaves the plan unchanged. Regeneration preserves open and completed tasks, subtasks, focus records and the running timer. Modules outside the default with tasks or focus remain at zero minutes. Empty extras are removed. The button is disabled until the default contains at least one module.

![Confirming regeneration of today's plan](docs/images/regenerate-plan.png)

Enable **Carry over unfinished tasks** under **Day** to bring open checklist items into the next plan day. New vaults start with this enabled. Upgrades keep your existing setting. Enabling it starts with today's list. If you skip days, the next open plan gets the tasks once. Checking or removing a task stops it from continuing. Earlier plans, focus time and session links stay on their original dates.

For a chapter with subtasks, the next plan keeps the cumulative count and hides earlier completions. Expand the count and choose **Show … completed earlier** to see them. Each day keeps its own progress. The **Day** setting applies to all unfinished tasks, including those individually excluded in older versions.

Carried tasks use today's module budgets. A module outside the default plan returns with zero minutes. Give it a budget to make it runnable. Saving a default keeps today’s plan intact, including automatically carried tasks and their current budgets.

To repeat a task you finished yesterday, choose **Edit plan** and click **+** on the module. If it has past tasks, choose **From history**. Check items and choose **Add**. On a task, **From history** shows only lessons from the same chapter. Choose **Search history…** for the full picker. Select several tasks or a whole day's results and click **Add to today** (Cmd+Enter or Ctrl+Enter). The list shows the last seven days. Search all dates by title or path, or choose **Show older tasks**. Repeated titles and file paths appear once with their latest date. Today's tasks and unavailable paths are disabled. Each selection creates a fresh unchecked task and retains its file or folder link. Repeated subtasks start unchecked, even if the original lesson was completed.

![Two tasks selected in the Writing module's history](docs/images/task-history.png)

For a single task, click a suggestion or use the arrow keys and Enter. Up to ten suggestions open below the task field, or above it if there is more room there and the list would be cut off. The list can extend beyond the plan without moving the checklist. Typing filters suggestions. Enter without a selection still adds your text. Escape dismisses suggestions first, then discards the draft.

</details>

<details>
<summary><strong>Focus sessions, breaks, and daily focus hours</strong></summary>

The timer shows the next module and session length. Use the play button on a task or lesson to start with it selected. Use **Change focus tasks** in the timer heading to revise the selection. During focus, enter a thought in **Later** under the dial and press Enter to save it.

![The timer offers a 25-minute focus for Writing, with 4 hours and 10 minutes left in its budget.](docs/images/plan-driven-timer.png)

When you record a focus, the timer saves the interval and starts the break. Review the tasks you worked on and choose **Confirm**, even if you have no tasks to link. The round starts with any tasks linked during focus. Search by name, alias or path. Use **+** to link a task and **×** to unlink it. Removing all links keeps the time on the module.

Linking a task leaves its completion status unchanged. Check a linked task to mark it complete, or [uncheck it to reopen it and keep the link](docs/images/reopen-lesson.png). Use the [parent checkbox](docs/images/chapter-checks.png) to complete or reopen all subtasks, including those hidden by search or a collapsed list. The round automatically links any subtasks whose status you change. You can still adjust each subtask individually. Removing a link discards any pending change to that task’s checkbox. You can add notes for individual tasks or the whole round. **Confirm** saves the links, checks and notes together.

Escape and clicks outside the dialog leave it open. If you quit before confirming, the draft reopens on this device when the vault loads. If the plan day has locked, confirm to keep the saved interval and its original links.

![Saving a lesson link, a completion choice and notes for the round.](docs/images/round-tree.png)

Once you have focused for 15 minutes, you can finish early and keep the elapsed time. At the bell, you can record overtime or take a break. By default, three consecutive Pomodoros earn a 15-minute break. A rest shorter than 10 minutes keeps the long break due.

Set **Daily focus hours** under **Settings → OpenPomodoro → Day**. Choose **Same day** for a schedule such as 08:00–23:00, or **Next day** for a regular overnight schedule such as 10:00–02:00. A same-day end must be later than the start and before 23:59. An overnight end can reach the next start. Valid edits save automatically and repeat from today onward. Clear both times to remove the recurring limit. An existing one-off deadline stays in effect for its plan.

Before the window opens you can plan, log activities and take breaks. Only focus sessions that fit before the deadline can start. Moving the start later leaves running timers alone. Moving the end earlier can settle a running timer. At the deadline the plan and its records become read-only.

For one late night, choose **Extend deadline** on the timer when there is too little time left to start a focus session or after the usual cutoff. Choose a single time and check the date before confirming. For example, selecting 03:00 after a 23:00 deadline keeps the same plan active through midnight until 03:00. The next plan still ends at 23:00. You can extend again up to the next focus start or choose **Finish early** to lock the plan. A settled timer stays recorded.

Before the next focus window opens, you can also extend the previous evening's plan if the new morning has no saved edits or records and the previous plan did not already end overnight or finish early. With carry-over enabled, an untouched automatic copy is replaced by the final unfinished checklist at rollover.

<img src="docs/images/extend-deadline.png" alt="Choosing 03:00 and checking the date for one late night" width="390">

![Daily focus hours set to 08:00–22:30 in Settings](docs/daily-focus-hours.png)

</details>

<details>
<summary><strong>Editing the timeline and reading daily totals</strong></summary>

The dashed line on today's chart shows the average cumulative focus of your best 7 days in the previous 30 plan days. OpenPomodoro ranks days by total focus, favoring more recent days in a tie. It uses those same 7 days at every clock time. If fewer than 7 days have focus, the remaining days count as zero. With no focus in the previous 30 days, the line stays hidden.

Hover over the chart or use the arrow keys to compare today with both averages at the selected time. The lead or deficit is relative to the best 7 days. The tooltip also shows the average for the most recent 7 days, including days without focus.

Move into a focus popover to open a linked note by name. Pin it to keep the selected time in place while moving across the chart. With the chart focused, use the arrow keys to select a focus session, Tab to reach the pin and note links, and Escape to dismiss the popover. Clicking the chart itself still locates the record.

To log an activity that just ended, open **Add record** at the bottom of the timeline and select **NOW** beside the end time. The duration updates immediately. Select **Save** to add the record.

Use the date control to browse earlier days. Choose the edit button on a record to change its time fields. For **Focus**, choose a module. Under **Session tasks**, expand **Link from daily plan** to find the same tasks offered when recording a timer. Select a task’s name to open its linked file or folder.

Switching away from a module and back in the same editor restores its task selection and notes for that plan day. If you change dates or records with unsaved changes, choose whether to save, discard or keep editing.

Use the **pencil** to write or view a task note. A dot marks a task with a note. Press Enter or Escape in the note field to collapse it and keep the draft. **Session note** applies to the whole interval. Choose **×** to unlink a task from this session. **Undo** restores the last removed task in its original position with its note.

![Session tasks with a pencil and a remove button on each row. The first pencil has a dot indicating a note.](docs/images/session-tasks.png)

Choose **From folder** (or **From vault** for a module without a folder) to link a task file. A unique direct match in this module is reused. When a file appears alongside other references in one title or matches multiple tasks, choose a planned task, a session-only link or a supporting reference. A new file stays with this session unless you choose **Also add to** the dated plan and save. This adds an unchecked task to that day. You can also explicitly restore a removed task this way. Use **References** for supporting files, folders or URLs that should not count as tasks.

The module receives the full session time once, even if you link multiple tasks or none. The number beside a focus heading counts only explicit links. Lessons follow the chapter title in that day's plan, even when only the lesson is linked. A parent heading counts only when separately linked. Expand the record to see tasks in plan order, followed by unplanned or removed tasks under their saved titles. References and remarks also appear in the expanded record. **Break** accepts a remark. **Other** covers activities such as sleep and wash-up.

![A 25-minute focus record with two linked lessons under one chapter.](docs/images/record-lesson-timeline.png)

Use **Locate in daily plan** beside a linked task to return to its saved plan when the task still exists.

In History, the seven bars show the daily focus totals. Select a day to compare its focus with its saved plan budget and the previous day's recorded focus. **0m** means the day has activity with no focus, and **—** means it has no records. Use the arrows beside the date range to browse another seven days.

**Plan & tasks** opens the saved daily plan. Switch to **Timeline** to inspect or correct a record and review the module breakdown. Dates without a saved plan open on their records. Locked dates remain available for review. In the breakdown, expand a module’s counts to see task completion times. Plans with lessons show separate parent and subtask totals. Select the module name to review the recorded chapters, lessons and notes, open a linked file or folder, or choose **View record** to jump to the original timeline entry.

![Seven days of focus above the selected day's 1h 40m of focus, its 2h plan, and the time spent on writing, reading and development.](docs/images/history-trends.png)

Timers store exact timestamps. The timeline displays ranges and durations at minute boundaries, with seconds shown for intervals shorter than one minute. Reports sum elapsed time before formatting and assign overlapping time to the earlier interval. When a manual edit crosses a neighboring endpoint by less than a minute, it snaps to that endpoint. Larger or contained conflicts need a manual correction. Ending a timer before a full minute clears it. Older timer sessions under a minute remain in storage and are excluded from the timeline, totals, and overlap checks.

Gaps shorter than five minutes count toward an adjacent break or waking non-focus activity. The preceding activity takes priority when both qualify. If focus ends at 09:25 and a break starts at 09:27, the timeline shows the break beginning at 09:25. Opening its editor shows the recorded 09:27 start. Sleep keeps its recorded bedtime and wake time.

If focus ends at 10:25 and the next focus starts at 10:28, the timeline shows **10:25–10:28 · Unrecorded**. In history, **Gaps between records** shows the total duration and count of gaps between confirmed boundaries after automatic merging, including gaps under one minute. A running timer on that plan day supplies the last boundary at its start time, even after midnight. Expand the total and select an interval to focus its timeline row. On an editable historical day, open the row’s **Actions** to label the gap, log time, or merge it into an available neighbor. Escape closes the actions and returns focus to the button. Saving an entry updates the intervals and total. Locked days show the same intervals for review.

Between two focus sessions, choose **Break** on the gap row to record the entire interval as a break. The next focus session can still be running. Use the pencil on the new row to edit or delete the break.

To fill short gaps automatically, enable **Settings → OpenPomodoro → Timeline → Automatically record short breaks** (off by default). When a focus timer is recorded, an empty interval shorter than 15 minutes after the preceding focus on the same plan day becomes a break. A gap of exactly 15 minutes stays open. Existing activities and historical gaps are preserved.

Open **+** on an **Unrecorded** row, select one or more activity labels, then choose **Save** to record the whole gap. Select a label again to remove it. With a label focused, Space toggles it and Enter saves the selection. The pencil lets you add or remove activities on that record. Add, remove, or reorder activities in **Settings → OpenPomodoro → Timeline → Default gap labels**. The timeline buttons and gap editor show those activities in the same order. Choose **Other…** to enter notes or adjust the time. If you remove all labels, **+** opens the editor directly. Existing records keep their saved activities.

Each record belongs to one plan day (`planDay`). Sleep belongs to its wake date and the first sleep ending that day appears at the top of the timeline, with a slot to fill when missing. Quick labels stay on the displayed plan day, including after a time-zone change. Other new activities belong to the plan active when they start. An overnight deadline keeps its plan active after midnight until the deadline. Otherwise the calendar date applies. Reports count the whole session once.

</details>

## Data and backups

Back up `plugins/open-pomodoro/data.json` inside your vault's configuration directory before updating or uninstalling. It contains dated plans, default plans, settings, Later notes, and completed records. The active timer uses separate, vault-scoped storage on the current device.

- **Subtasks.** Existing tasks stay unchanged until you add subtasks. The carry setting is preserved. Upgrade all devices that edit the vault before using subtasks, since older versions cannot maintain their progress.
- **Session task links.** Existing checklists, completion times, and record links are retained. Editing a record no longer adds missing tasks to the plan automatically. Tasks previously added to a plan stay there until you remove them.
- **Version 10 focus history.** Finish running timers before switching devices to the new plugin. Close the vault and back up its plugin data. Run `node scripts/repair-focus-tasks.mjs /path/to/data.json` to preview the conversion. Supply a new output path as the second argument to produce version 11 data. Install the updated plugin on devices sharing the vault before replacing the original with the converted file. The converter preserves session times, plans, comments and references. It matches task files by full vault path within the recorded module and day.
- **Folder modules.** Existing daily and default plans now use their saved paths directly. Modules hidden by the old settings list reappear automatically. The next regular plan save drops the obsolete list. Budgets, checklist items, carry preferences, and recorded sessions stay intact.
- **Earlier upgrades.** Dated tasks stay with their day. Unscheduled open tasks and additional open tasks in the same dated module move to Later. Older records use saved deadlines to determine their plan day. Existing dated deadlines keep their original cutoff, including overnight deadlines. A new focus window starts empty. If the active plan has a saved deadline, the first window you set applies from the next planner day.
- **Module budgets.** Existing module targets become the starting budgets for dated and default plans, including targets above 1,440 minutes. Tasks retain their identity, order, status, links and saved completion times. Existing single-task records keep their assignment, including a focus already running on upgrade. Older records with only a module keep that attribution. History shows **time unavailable** for checked tasks without a saved completion mark.
- **Chart comparison.** The chart calculates the best 7 of the past 30 days from existing records. The summary and chart tooltips retain the recent 7-day average. Both comparisons use local clock time. A saved wake-alignment preference stays in `data.json` but no longer shifts the comparison.
- **Renames and removals.** Renaming a task or subtask updates its linked records and running timer for that plan day. OpenPomodoro also refreshes outdated titles when loading existing records. Session times and notes stay intact. Removing a task or changing which files or folders it references preserves the original links and last title in past records. When Obsidian reports a file or folder rename to OpenPomodoro, the plugin updates linked paths in saved plans and focus records, including paths inside a renamed parent folder. Changes made while the plugin is disabled can leave old paths in place. Deleting a file keeps the recorded title visible.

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
