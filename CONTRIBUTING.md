# Contributing to OpenPomodoro

## Report a problem or suggest a feature

- For a bug, include the OpenPomodoro, Obsidian, and operating system versions, steps to reproduce the problem, and what you expected and observed. [Open a bug report](https://github.com/daniellaah/OpenPomodoro/issues/new?template=bug_report.yml)
- For a feature request, describe what you are trying to do and give an example of the outcome you want. [Open a feature request](https://github.com/daniellaah/OpenPomodoro/issues/new?template=feature_request.yml)

## Verify a change

Build the plugin, enable it in an Obsidian Desktop test vault, and try the workflow you changed. The README lists the prerequisites and commands. [Install a development build](README.md#install-a-development-build)

Run the regression suite from a graphical desktop session. It covers the planner, timer storage, and interactions in a temporary vault. [Regression tests](README.md#regression-tests)

## Submit a pull request

Open a pull request against `main`. Describe the user-visible change, link a related issue if available, and record your verification results. If the change affects existing plans, records, settings, or timers, explain what happens on upgrade. [Pull request template](.github/pull_request_template.md)

<!-- obsidian-plugin-workflow -->
Orca-managed changes follow [the four-role workflow](docs/agent-workflow.md). See [AGENTS.md](AGENTS.md) for the local checks, CI and upgrade acceptance.
<!-- /obsidian-plugin-workflow -->
