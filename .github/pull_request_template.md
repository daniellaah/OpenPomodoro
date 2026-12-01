## Changes

<!-- Describe the change and its user-visible effect. Link a related issue if available. -->

## Verification

<!-- List commands or manual checks and their results. Include screenshots for visible changes. -->

For Orca-managed PRs, the project manager links all three results for the same head before merging. Later PR comments may supply the links.

- Head SHA:
- Independent Claude Code review (PASS):
- Local full `npm test` (unit, build and desktop) and issue-specific acceptance. For a new issue explicitly opting into `Verification: scoped` before independent scope approval, record the selected group, commands and results instead. Previously approved issues keep their full acceptance:
- GitHub CI (Unit tests and build):

## Upgrade impact

<!-- If this affects saved plans, records, settings, or timers, describe what happens to existing data. Otherwise enter N/A. -->
