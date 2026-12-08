# 🎭 qabot

Point qabot at a local repo and its running app. It asks your local `claude` install to map the
user flows in whatever part of the app you name, using the `/playwright-cli` skill, and saves
one Playwright test per flow in SQLite. You can then run the tests one at a time, in parallel,
or a whole folder at once, and revise any test by chatting with Claude (for example when
selectors change).

Built on [hyperwave](https://github.com/tireymorris/hyperwave): Bun + Hono + TSX on the
server, with only Tailwind and htmx (plus its SSE extension) on the client.

## Requirements

- [Bun](https://bun.sh/) and Node.js 20+ (the Playwright test runner runs on Node)
- [Claude Code](https://claude.com/claude-code) signed in (`claude` on your `PATH`)
- The `playwright-cli` skill: `bunx playwright-cli install --skills --global`

## Run

```sh
bun install
bunx playwright install chromium          # browsers for running tests
bunx playwright-cli install-browser       # browser for Claude's exploration
bun dev
```

Open <http://localhost:1234>, then add a repo: a name, the local checkout path, and the URL
where the app is running.

To try it on something small, run the bundled demo app (`bun examples/demo-app/server.ts`,
login `demo@example.com` / `secret`) and add `examples/demo-app` with
`http://localhost:4321`.

## How it works

| Feature | What happens |
|---|---|
| **Generate tests** | Runs in two phases. **Plan:** one `claude -p` session (read access to the repo) inventories every user flow in scope, including variants, roles, and error and empty states. It also sets up sign-in and test data once, then writes `plan.json`. The planner reads the code of your existing tests. Ones that already cover the requested area are listed as covered and not planned again, so generating again fills gaps. **Write:** the flows are split into slices, and parallel Claude workers each drive their flows with `playwright-cli`, write one spec per flow, and run each until it passes. The page shows coverage against the plan as specs are saved. If a run is stopped or some flows aren't written, **Write remaining flows** reuses the saved plan without planning again. |
| **Run** | Writes the chosen specs and a `playwright.config.ts` (with `baseURL` set to the app URL) into `.qabot/work/batch-<id>`, then runs `playwright test` with N workers. Set workers to 1 to run them one at a time. A small custom reporter streams each result to the page as it finishes. |
| **Recordings** | Every run records a 1280×720 video, plus a screenshot when it fails. The script page shows the latest recording. Each run row has a 🎬 **watch** link to that run's view, which shows the video, the failure, and the script. |
| **Tweak from a run** | The run view has its own chat, backed by a new Claude session for that run (separate from the script's chat). Claude gets the run's failure and screenshot. Its edits save to the script, and **Run again** checks the fix. |
| **Chat** | Each script has its own Claude session, kept going with `--resume`. Claude may edit only that script's file. The last failure is included in the prompt, and each edit is saved as a new version. |
| **Live updates** | Server-sent events through `htmx-ext-sse`. Job transcripts and run status are stored in SQLite, so a page reload replays them. |

Claude runs with `--allowedTools` limited to reading files, `playwright-cli`, `playwright test`,
and `Edit`/`Write` inside its own work directory. It cannot modify your repo.

## Configuration

| Env var | Default | |
|---|---|---|
| `PORT` | `1234` | |
| `QABOT_DATA_DIR` | `.qabot` | Where the SQLite database lives |
| `QABOT_CLAUDE_BIN` | `claude` | |
| `QABOT_MODEL` | Claude Code's default | Passed as `--model` |
| `QABOT_FLOWS_PER_WORKER` | `6` | Flows each test-writing worker gets |
| `QABOT_PARALLEL_WORKERS` | `3` | Workers running at once |

## Development

```sh
bun test
bun run typecheck
```
