import type { Subprocess } from "bun";
import type { Batch, ExtraVideo, Repo, RunStatus, Script, Store } from "../db.ts";
import { BIN_DIR, childPath } from "../paths.ts";
import { eachLine, stripAnsi } from "./lines.ts";
import { resetDir, scriptPath, withQabotFixtures, writePlaywrightConfig, writeScript } from "./workspace.ts";

const PREFIX = "@@QABOT@@";
const procs = new Map<number, Subprocess>();

export type BatchHooks = {
  onOutput(batchId: number, text: string): void;
  onRun(runId: number): void;
  onDone(batchId: number): void;
};

type ReporterEvent =
  | { type: "begin"; file: string }
  | {
      type: "end";
      file: string;
      status: RunStatus;
      duration: number;
      error: string | null;
      video: string | null;
      extraVideos?: ExtraVideo[];
      screenshot: string | null;
    };

/**
 * Run `scripts` as one Playwright invocation. `workers` = 1 runs them one at a
 * time; higher values run that many files in parallel.
 */
export function startBatch(
  store: Store,
  repo: Repo,
  scripts: Script[],
  opts: { label: string; workers: number },
  hooks: BatchHooks,
): Batch {
  const workers = Math.max(1, Math.min(16, Math.floor(opts.workers) || 1));
  const batch = store.createBatch({ repo_id: repo.id, label: opts.label, workers });
  const dir = resetDir(`batch-${batch.id}`);
  const config = writePlaywrightConfig(dir, repo, { workers, reporter: true, video: true });

  const runByFile = new Map<string, number>();
  for (const s of scripts) {
    const path = scriptPath(dir, s);
    writeScript(path, withQabotFixtures(s.code));
    runByFile.set(path, store.createRun(batch.id, s.id).id);
  }

  const proc = Bun.spawn([`${BIN_DIR}/playwright`, "test", "--config", config], {
    cwd: dir,
    env: { ...process.env, PATH: childPath(), FORCE_COLOR: "0", CI: "1", PLAYWRIGHT_HTML_OPEN: "never" },
    stdout: "pipe",
    stderr: "pipe",
  });
  procs.set(batch.id, proc);

  const output = (text: string) => {
    store.appendBatchOutput(batch.id, text);
    hooks.onOutput(batch.id, text);
  };

  const handle = (line: string) => {
    if (!line.startsWith(PREFIX)) {
      output(stripAnsi(line) + "\n");
      return;
    }
    const e = JSON.parse(line.slice(PREFIX.length)) as ReporterEvent;
    const runId = runByFile.get(e.file);
    if (!runId) return;
    if (e.type === "begin") {
      store.updateRun(runId, { status: "running" });
    } else {
      store.updateRun(runId, {
        status: e.status,
        duration_ms: e.duration,
        error: e.error,
        video_path: e.video,
        extra_video_paths: e.extraVideos ?? [],
        screenshot_path: e.screenshot,
      });
      store.setScriptStatus(store.getRun(runId)!.script_id, e.status);
    }
    hooks.onRun(runId);
  };

  (async () => {
    await Promise.all([eachLine(proc.stdout, handle), eachLine(proc.stderr, handle)]);
    const code = await proc.exited;
    procs.delete(batch.id);
    const cancelled = proc.signalCode != null;
    // Anything the reporter never reported on (compile errors, cancellation) is interrupted.
    for (const run of store.listRuns(batch.id)) {
      if (run.status === "queued" || run.status === "running") {
        store.updateRun(run.id, { status: "interrupted", error: cancelled ? "Cancelled" : "Did not run; see batch output" });
        store.setScriptStatus(run.script_id, "interrupted");
        hooks.onRun(run.id);
      }
    }
    store.finishBatch(batch.id, cancelled ? "cancelled" : code === 0 ? "done" : "failed");
    hooks.onDone(batch.id);
  })().catch((err) => {
    output(`qabot: ${err}\n`);
    store.finishBatch(batch.id, "failed");
    hooks.onDone(batch.id);
  });

  return batch;
}

export function cancelBatch(id: number): boolean {
  const proc = procs.get(id);
  if (!proc) return false;
  proc.kill("SIGTERM");
  return true;
}

export const isBatchActive = (id: number) => procs.has(id);
