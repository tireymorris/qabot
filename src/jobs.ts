import type { Subprocess } from "bun";
import { baseTools, editToolsFor, runClaude, type LogEntry } from "./claude.ts";
import type { Job, Repo, Run, Script, Store } from "./db.ts";
import { scriptPath, workDir, writePlaywrightConfig, writeScript } from "./runner/workspace.ts";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";

export type JobHooks = {
  onEntry(jobId: number, e: LogEntry): void;
  onDone(jobId: number): void;
};

const procs = new Map<number, Subprocess>();

export const trackProc = (jobId: number, p: Subprocess) => procs.set(jobId, p);
export const untrackProc = (jobId: number) => {
  procs.delete(jobId);
  cancelRequested.delete(jobId);
};
const cancelRequested = new Set<number>();
/** True if the job was cancelled. Claude exits cleanly on SIGTERM, so the exit code alone can't tell. */
export const wasKilled = (jobId: number) => cancelRequested.has(jobId) || Boolean(procs.get(jobId)?.signalCode);

export const SCRIPT_UPDATED = "Script updated.";

export function cancelJob(id: number): boolean {
  const p = procs.get(id);
  if (!p) return false;
  cancelRequested.add(id);
  p.kill("SIGTERM");
  return true;
}

export const isJobActive = (id: number) => procs.has(id);

export const SPEC_RULES = `Each spec file must:
- start with a single line comment: \`// flow: <one sentence describing the user flow>\`
- \`import { test, expect } from '@playwright/test';\`
- contain exactly one \`test(...)\`, independent of every other file (no shared state, no ordering)
- drive the main flow with the built-in \`page\` fixture, which is the main video; open a \`browser.newContext()\` only for an extra user the flow needs (e.g. a client alongside an advisor), which is recorded as its own video
- navigate with relative URLs such as \`page.goto('/')\`; baseURL is already configured
- prefer user-facing locators (getByRole, getByLabel, getByText, getByTestId) over CSS
- assert every observable outcome with \`expect\`; never use fixed sleeps or \`networkidle\`
- create every record it changes or asserts on, through the UI at the start of the test, with a unique name (e.g. including \`Date.now()\`), so it passes when run repeatedly or alongside other tests
- treat shared seeded data (accounts, the pages or containers records live in) as read-only, and never edit, delete or assert on records it didn't create`;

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
      store.finishJob(job.id, wasKilled(job.id) ? "cancelled" : res.ok ? "done" : "failed", res.result);
    })
    .catch((err) => {
      log({ kind: "error", text: String(err) });
      store.addMessage({ script_id: script.id, role: "assistant", content: `Error: ${err}`, job_id: job.id, run_id: runId });
      store.finishJob(job.id, "failed", String(err));
    })
    .finally(() => {
      untrackProc(job.id);
      hooks.onDone(job.id);
    });

  return job;
}

export function logger(store: Store, jobId: number, hooks: JobHooks) {
  return (e: LogEntry) => {
    store.appendJobLog(jobId, JSON.stringify(e) + "\n");
    hooks.onEntry(jobId, e);
  };
}

export function parseLog(log: string): LogEntry[] {
  return log
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as LogEntry)
    // Older logs ended with an API-equivalent dollar estimate, which read like a charge.
    .map((e) => (e.kind === "info" ? { ...e, text: e.text.replace(/ · \$\d+(\.\d+)?$/, "") } : e));
}
