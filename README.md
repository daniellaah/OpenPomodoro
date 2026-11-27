# OpenPomodoro

A desktop Obsidian plugin for planning work and tracking focused time. Tasks can link to any note in the vault. Focus sessions count toward the task's time. You mark the task complete when the work is done.

- Plan tasks for Today, a future date, or Later. Reorder them and add optional time estimates.
- Start a 25–60 minute focus timer from a task. Finish early after 15 minutes, or take a 5-minute break after focus. Three closely spaced focus sessions earn a 15-minute break.
- Review recent focus and break history. The status bar shows a running countdown across notes. Use the **OpenPomodoro: Enable system notifications** command to request background alerts on desktop.
- The planner day starts at 04:00 in America/Los_Angeles. Overdue open tasks remain in Today.

## Install a development build

Use Node.js 22.18 or newer and Obsidian Desktop.

```sh
npm ci
npm test
npm run build
npm run deploy -- "/path/to/test-vault"
```

Enable **OpenPomodoro** in **Settings → Community plugins** and open it from the timer ribbon icon or **OpenPomodoro: Open daily plan** in the command palette. For a vault with a renamed configuration directory, pass its directory name as the second argument to the deploy command.

Tasks, sessions, and the running timer live in the vault's plugin data file, normally `.obsidian/plugins/open-pomodoro/data.json`. Use one device as the writer. Back up that file to retain the planner's records. After quitting Obsidian, the plugin resolves elapsed timers at their saved deadline when the vault opens again.

This initial release starts with an empty plan. Importing Daily Plan history from Job Search Workbench is a later migration step.
