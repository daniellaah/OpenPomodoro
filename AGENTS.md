# OpenPomodoro development

Use Node.js 22.18 or later and install dependencies with `npm ci`. Run `npm run test:unit` and `npm run build`. For changes to desktop behavior, run `npm test` from a graphical session with Obsidian Desktop installed. The suite uses disposable vaults. Exercise the timer, planner and existing history when verifying upgrades.

The required CI check is `Unit tests and build`. See the [development and regression commands](README.md#regression-tests) and [contribution guide](CONTRIBUTING.md).

Work on a short-lived branch based on the intended PR target (normally `main`). Link the relevant issue and describe observable acceptance criteria. For a bug fix, add a regression case when practical.

Before merging, obtain independent review and passing checks for the latest PR head. Record the tested commit, commands, results and any manual acceptance steps. Recheck after new commits. Describe the upgrade impact on existing vaults.
