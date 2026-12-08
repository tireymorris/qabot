import type { Subprocess } from "bun";
import { baseTools, editToolsFor, runClaude, type LogEntry } from "./claude.ts";
import type { Job, Repo, Run, Script, Store } from "./db.ts";
import {
  collectSpecs,
  resetDir,
  scriptPath,
  workDir,
  writePlaywrightConfig,
  writeScript,
} from "./runner/workspace.ts";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";

export type JobHooks = {
  onEntry(jobId: number, e: LogEntry): void;
  onDone(jobId: number): void;
};

const procs = new Map<number, Subprocess>();

export const SCRIPT_UPDATED = "Script updated.";

export function cancelJob(id: number): boolean {
  const p = procs.get(id);
  if (!p) return false;
  p.kill("SIGTERM");
  return true;
}

export const isJobActive = (id: number) => procs.has(id);

const SPEC_RULES = `Each spec file must:
- start with a single line comment: \`// flow: <one sentence describing the user flow>\`
- \`import { test, expect } from '@playwright/test';\`
- contain exactly one \`test(...)\`, independent of every other file (no shared state, no ordering)
- navigate with relative URLs such as \`page.goto('/')\`; baseURL is already configured
- prefer user-facing locators (getByRole, getByLabel, getByText, getByTestId) over CSS
- assert every observable outcome with \`expect\`; never use fixed sleeps or \`networkidle\``;

export function generatePrompt(repo: Repo, scope: string, outDir: string, config: string): string {
  return `Use the /playwright-cli skill to map and test a web application.

The app is running at ${repo.base_url}. Its source code is in ${repo.path} (read it to find routes, forms, links and other user flows).

Scope to cover: ${scope.trim() || "the entire app"}

Steps:
1. Read the relevant source and explore the live app with playwright-cli to map every user flow in scope: primary journeys, navigation, forms (valid and invalid input), empty states and error states.
2. Drive each flow live with playwright-cli to learn real, stable locators.
3. For each flow write one Playwright spec to ${outDir}/<category>/<kebab-case-flow-name>.spec.ts, where <category> is a short kebab-case feature group (e.g. auth, search, checkout). Nested folders are fine for sub-features.
4. Run each spec with \`playwright test --config ${config} <path-to-spec>\` and fix it until it passes. If it fails because the app is broken, keep the assertion and add a comment explaining the bug.

${SPEC_RULES}

Only create or edit files inside ${outDir}; do not modify the app. Close your playwright-cli browser when done.
Finish with a short bullet list of the flows you covered.`;
}

export function chatPrompt(opts: {
  repo: Repo;
  file: string;
  config: string;
  message: string;
  run: Run | null;
  lastError?: string | null;
  firstTurn: boolean;
}): string {
  const { repo, file, config, message, run, firstTurn } = opts;
  const context = firstTurn
    ? `You maintain a Playwright test for the web app running at ${repo.base_url} (source in ${repo.path}).
Use the /playwright-cli skill to inspect the live app whenever selectors or behaviour need checking.

The test lives at ${file}. Edit that file in place; it is the only file you may change.
Verify changes with \`playwright test --config ${config} ${file}\`.

${SPEC_RULES}

`
    : `The current version of the test is at ${file} (it may have been edited since your last turn; re-read it).\n\n`;
  let runContext = "";
  if (run && firstTurn) {
    runContext = `The user is watching the video of run #${run.id}, which ${run.status} in ${run.duration_ms ?? "?"}ms.\n`;
    if (run.screenshot_path) runContext += `A screenshot of the page when it failed is at ${run.screenshot_path}; read it.\n`;
    if (run.error) runContext += `The run failed with:\n\`\`\`\n${run.error}\n\`\`\`\n`;
    runContext += "\n";
  } else if (!run) {
    const failure = opts.lastError;
    if (failure) runContext = `Most recent run failed with:\n\`\`\`\n${failure}\n\`\`\`\n\n`;
  }
  return `${context}${runContext}Request: ${message}

When finished, reply briefly with what you changed (or why no change was needed).`;
}

/** Explore the app with Claude and save every spec it writes into the database. */
export function startGenerate(store: Store, repo: Repo, scope: string, hooks: JobHooks): Job {
  const job = store.createJob({ repo_id: repo.id, script_id: null, kind: "generate", prompt: scope });
  const dir = resetDir(`gen-${job.id}`);
  const outDir = `${dir}/specs`;
  workDir(`gen-${job.id}/specs`);
  const config = writePlaywrightConfig(outDir, repo);

  const log = logger(store, job.id, hooks);
  log({ kind: "info", text: `Mapping user flows in ${repo.name}: ${scope || "entire app"}` });

  runClaude(
    {
      cwd: dir,
      prompt: generatePrompt(repo, scope, outDir, config),
      addDirs: [repo.path],
      allowedTools: [...baseTools, ...editToolsFor(dir)],
      env: { PLAYWRIGHT_CLI_SESSION: `qabot-gen-${job.id}` },
    },
    log,
    (p) => procs.set(job.id, p),
  )
    .then((res) => {
      const specs = collectSpecs(outDir);
      for (const spec of specs) {
        store.upsertScript(repo.id, spec, `generated by job #${job.id}`);
      }
      log({ kind: "info", text: `Saved ${specs.length} script${specs.length === 1 ? "" : "s"}.` });
      const status = procs.get(job.id)?.signalCode ? "cancelled" : res.ok ? "done" : "failed";
      store.finishJob(job.id, status, res.result);
    })
    .catch((err) => {
      log({ kind: "error", text: String(err) });
      store.finishJob(job.id, "failed", String(err));
    })
    .finally(() => {
      procs.delete(job.id);
      hooks.onDone(job.id);
    });

  return job;
}

/**
 * Send one chat turn about a script; Claude edits the spec file, which is saved
 * back as a new version. With `run`, the turn belongs to that run's own thread
 * and Claude session (started from the run view) instead of the script's.
 */
export function startChat(
  store: Store,
  repo: Repo,
  script: Script,
  message: string,
  hooks: JobHooks,
  run: Run | null = null,
): Job {
  const job = store.createJob({ repo_id: repo.id, script_id: script.id, kind: "chat", prompt: message });
  const runId = run?.id ?? null;
  store.addMessage({ script_id: script.id, role: "user", content: message, job_id: job.id, run_id: runId });

  // Stable cwd per thread so `--resume` finds the same Claude session.
  const dir = workDir(run ? `run-${run.id}` : `script-${script.id}`);
  const file = scriptPath(dir, { category: "spec", name: "test" });
  writeScript(file, script.code);
  const config = writePlaywrightConfig(dir, repo);
  const sessionId = run ? run.claude_session_id : script.claude_session_id;
  const saveSession = (id: string | null) =>
    run ? store.setRunSession(run.id, id) : store.setScriptSession(script.id, id);
  const lastRun = store.recentRunsForScript(script.id, 1)[0];

  const log = logger(store, job.id, hooks);

  runClaude(
    {
      cwd: dir,
      prompt: chatPrompt({
        repo,
        file,
        config,
        message,
        run,
        lastError: lastRun && lastRun.status !== "passed" ? lastRun.error : null,
        firstTurn: !sessionId,
      }),
      addDirs: [repo.path, ...(run?.screenshot_path ? [dirname(run.screenshot_path)] : [])],
      allowedTools: [...baseTools, ...editToolsFor(dir)],
      resume: sessionId,
      env: { PLAYWRIGHT_CLI_SESSION: run ? `qabot-run-${run.id}` : `qabot-script-${script.id}` },
    },
    log,
    (p) => procs.set(job.id, p),
  )
    .then((res) => {
      if (res.ok && res.sessionId) saveSession(res.sessionId);
      else if (!res.ok && sessionId) saveSession(null);
      const code = readFileSync(file, "utf8");
      if (code !== script.code) {
        store.updateScriptCode(script.id, code, `chat: ${message.slice(0, 80)}`);
        log({ kind: "info", text: SCRIPT_UPDATED });
      }
      store.addMessage({ script_id: script.id, role: "assistant", content: res.result, job_id: job.id, run_id: runId });
      store.finishJob(job.id, res.ok ? "done" : "failed", res.result);
    })
    .catch((err) => {
      log({ kind: "error", text: String(err) });
      store.addMessage({ script_id: script.id, role: "assistant", content: `Error: ${err}`, job_id: job.id, run_id: runId });
      store.finishJob(job.id, "failed", String(err));
    })
    .finally(() => {
      procs.delete(job.id);
      hooks.onDone(job.id);
    });

  return job;
}

function logger(store: Store, jobId: number, hooks: JobHooks) {
  return (e: LogEntry) => {
    store.appendJobLog(jobId, JSON.stringify(e) + "\n");
    hooks.onEntry(jobId, e);
  };
}

export function parseLog(log: string): LogEntry[] {
  return log
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as LogEntry);
}
