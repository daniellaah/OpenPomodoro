# Timeline readability acceptance (#59)

All records and screenshots below are fictional. The baseline is `c52381ba515237aceb2d316a4e545c6bed9a117b` on `main`.

The fixture uses UTC on November 28, 2026 at 15:00, with a two-hour daily goal:

| Record | Interval |
| --- | --- |
| Last night's sleep | Previous day 23:00–06:30 |
| First focus | 08:00–08:25 |
| Second focus | 09:00–09:35 |
| Personal-best day (November 27) | Sleep 00:00–05:30; focus 08:00–11:00 |

Today's completed focus totals **60 minutes (1h)**. Its unrecorded intervals are **06:30–08:00** and **08:25–09:00**.

## Reproduce

Use Node 22, install dependencies with `npm ci`, and run `npm test` for the complete unit, build and graphical Obsidian suite. The focused acceptance cases are in `tests/layout/stability.test.mjs` and run in both English and Chinese:

```sh
npm run build
node --test --test-name-pattern='timeline prioritizes' tests/layout/stability.test.mjs
```

For a baseline-to-candidate upgrade run, first build the baseline revision in a separate checkout and preserve its three `dist` assets. Point `OPENPOMODORO_BASELINE_ASSETS` at that directory and optionally set `OPENPOMODORO_EVIDENCE_DIR` to an output directory before running the focused command. Each test saves the fixture with the baseline plugin, disables it, installs the candidate assets into the **same disposable vault**, and reopens the plugin without replacing the fixture. It compares records, focus total, displayed sleep/focus/unrecorded ranges, chart paths and markers, and the exact saved JSON bytes. No migration or rewrite is expected.

For Orca-dispatched desktop runs, use the installed host executor and its shared desktop lock and per-instance idle admission. The commands above do not independently acquire those host protections.

## Evidence

The baseline run fails at the new missing-disclosure assertion. Both English and Chinese candidate cases pass against the same fictional vault saved by the baseline plugin.

| Check | Observed result |
| --- | --- |
| Default view | 1h completed focus is the largest legend value beside its solid line swatch; the 2h goal, 1h left and personal-best key remain visible. |
| Disclosure and alignment | Enter opens the button, Tab reaches the existing named alignment control, and Space closes the button. The automated select API changes the saved option to By clock; both fictional series then begin focusing at 08:00. Closing the details keeps both chart paths unchanged, and reopening preserves the saved choice. |
| Sleep and duplicates | The activity row shows Previous day 23:00–06:30. The sleep legend is gone; the disclosed wake value is exactly 1h 30m, without a clock range. Chart markers, arrows and descriptions match the baseline. |
| Unrecorded rows | 08:25–09:00 remains visible. Up extends the first focus to 09:00; down extends the second focus back to 08:25; add saves a 35-minute other record within the original gap. The fixture is restored between actions. |
| Upgrade | Stored JSON bytes, records, 60-minute focus total, sleep/focus/unrecorded ranges and chart geometry match before and after replacing the plugin assets. No migration or data rewrite occurs. |

**Native keyboard acceptance:** A separate dedicated-vault run uses system CGEvent key-down/key-up pairs addressed only to the test application's PID. Before sending input, it checks event-posting permission, the launched process/profile, the foreground PID through NSWorkspace, and the native test-window title through application-specific accessibility queries. It sends Enter to expand, Tab to reach the existing select, Space/Up/Enter to choose By clock, and Shift+Tab/Enter to collapse. The observed select value and saved setting both become `clock`; both fictional focus curves start at 08:00, and the paths remain unchanged when the details close. Trusted key events are recorded and no pointer input occurs during the path. No DOM assignment, select API or synthetic DOM event performs this native acceptance path.

The ordinary automated regression still uses CDP to verify keyboard disclosure/navigation and the select API to verify saved alignment behavior. The native system-keyboard run independently covers the complete keyboard-only path. [Public-safe native observations](timeline-keyboard-acceptance.json) summarize the fixture and before/after results; exact-head host verification and native execution records are linked in the PR.

### Before

![Baseline fictional timeline](timeline-readability-before.png)

### Default view

![Focus-first fictional timeline](timeline-readability-after.png)

### Comparison and wake details

![Fictional details with By clock selected](timeline-readability-details.png)
