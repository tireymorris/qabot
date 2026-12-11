import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { baseTools, editToolsFor, runClaude, type LogEntry } from "./claude.ts";
import type { Job, Repo, Store } from "./db.ts";
import { SPEC_RULES, cancelJob, logger, trackProc, untrackProc, wasKilled, type JobHooks } from "./jobs.ts";
import {
  cleanCategory,
  collectSpecs,
  resetDir,
  scriptPath,
  slug,
  workDir,
  writePlaywrightConfig,
  writeScript,
  type FoundSpec,
} from "./runner/workspace.ts";

/**
 * Test generation in two phases, so coverage doesn't depend on how far one
 * session gets before it wraps up:
 *
 * 1. Plan: one Claude session inventories every user flow in scope, works out
 *    auth and test data once, and writes plan.json.
 * 2. Write: the flows are split into slices, and parallel Claude sessions each
 *    write and verify the specs for one slice.
 */

export type PlannedFlow = { category: string; name: string; description: string; steps: string[] };
/** `covered` lists existing scripts ("category/name") that already cover part of the requested area. */
export type Plan = { setup: string; flows: PlannedFlow[]; covered: string[] };

export type GenerateHooks = JobHooks & {
  /** A worker job logged something; `parentId` is the generate job it belongs to. */
  onWorkerEntry(parentId: number, workerId: number, e: LogEntry): void;
  /** The plan was saved and workers were created. */
  onPlanned(parentId: number): void;
  /** A worker started or finished, or scripts were saved. */
  onProgress(parentId: number): void;
};

const FLOWS_PER_WORKER = Number(process.env.QABOT_FLOWS_PER_WORKER) || 6;
const PARALLEL_WORKERS = Number(process.env.QABOT_PARALLEL_WORKERS) || 3;

const cancelled = new Set<number>();

const NO_START =
  "Never start, stop or restart the app or other long-running processes; if the app stops responding, stop and say so.";

/** Fail fast if the app isn't up, rather than letting Claude try to start it. */
export async function checkReachable(url: string): Promise<string | null> {
  try {
    await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5_000) });
    return null;
  } catch (err) {
    return `${url} isn't responding (${err instanceof Error ? err.message : err}). Start the app, then generate again.`;
  }
}

export function parsePlan(raw: string, existing: Set<string> = new Set()): Plan {
  const data = JSON.parse(raw);
  if (!data || !Array.isArray(data.flows)) throw new Error("plan.json must have a flows array");
  const seen = new Set<string>();
  const flows: PlannedFlow[] = [];
  for (const f of data.flows) {
    if (!f || typeof f.name !== "string") continue;
    const flow = {
      category: cleanCategory(String(f.category ?? "")),
      name: slug(f.name) || "flow",
      description: String(f.description ?? ""),
      steps: Array.isArray(f.steps) ? f.steps.map(String) : [],
    };
    const key = `${flow.category}/${flow.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    flows.push(flow);
  }
  const covered = (Array.isArray(data.covered) ? data.covered : [])
    .map((c: unknown) => {
      const [name, ...category] = String(c).split("/").reverse();
      return `${cleanCategory(category.reverse().join("/"))}/${slug(name ?? "")}`;
    })
    .filter((key: string) => existing.has(key) && !seen.has(key));
  if (flows.length === 0 && covered.length === 0) throw new Error("plan.json lists no flows");
  return { setup: String(data.setup ?? ""), flows, covered: [...new Set<string>(covered)] };
}

/**
 * Workers sometimes write a spec to the wrong folder (e.g. todos/ instead of todos/add/),
 * which would save it under a category the plan doesn't know, so coverage would keep
 * reporting the flow as missing. File such a spec under the planned flow its name identifies.
 */
export function fileUnderPlan(specs: FoundSpec[], flows: PlannedFlow[]): FoundSpec[] {
  return specs.map((s) => {
    if (flows.some((f) => f.category === s.category && f.name === s.name)) return s;
    const byName = flows.filter((f) => f.name === s.name);
    return byName.length === 1 ? { ...s, category: byName[0]!.category } : s;
  });
}

/** Split flows into worker slices, keeping each category together where possible. */
export function sliceFlows(flows: PlannedFlow[], perWorker = FLOWS_PER_WORKER): PlannedFlow[][] {
  const byCategory = new Map<string, PlannedFlow[]>();
  for (const f of flows) byCategory.set(f.category, [...(byCategory.get(f.category) ?? []), f]);
  const slices: PlannedFlow[][] = [];
  for (const group of byCategory.values()) {
    for (let i = 0; i < group.length; i += perWorker) slices.push(group.slice(i, i + perWorker));
  }
  return slices;
}

export const readPlan = (job: Job): Plan | null => {
  if (!job.plan) return null;
  const plan = JSON.parse(job.plan) as Plan;
  return { ...plan, covered: plan.covered ?? [] };
};

export function planPrompt(repo: Repo, scope: string, planFile: string, existingDir: string | null): string {
  return `Use the /playwright-cli skill to inventory the user flows of a web application.

The app is running at ${repo.base_url}. Its source code is in ${repo.path}. ${NO_START}

Scope: ${scope.trim() || "the entire app"}

This is the planning phase only. Do not write tests. Other Claude sessions will write one Playwright test per flow in parallel, working only from your inventory, so the inventory decides the coverage.

1. Enumerate the scope systematically from the source: every route and controller action, page, component, form, modal, and setting. Cover every variant that exists in the code, such as legacy and new versions, feature flags, roles and permissions. Don't sample. List each distinct user-facing flow, including validation errors, empty states, permission denials and edge cases. A large feature should produce dozens of flows.
2. Work out how a test reaches each flow: sign-in, test accounts, and test data. Confirm sign-in works on the live app with playwright-cli. Tests run repeatedly and in parallel, so each test creates the records it changes or checks. Set up once, now, only the shared things tests can't create for themselves (accounts, and the pages or containers their records live in), preferably with the project's own seeds, fixtures or factories, with fixed identifiers. Tests treat these as read-only. Don't seed per-flow records for tests to edit; work out how a test creates them through the UI instead. Never modify the app's source code.
${
    existingDir
      ? `3. Existing tests for this app are in ${existingDir}, one file per test at <category>/<name>.spec.ts. Read the ones that touch the requested area. A flow counts as covered only if an existing test actually exercises it and asserts its outcome. Don't plan covered flows again; list those tests in "covered". Plan everything they miss.
4.`
      : "3."
  } Write ${planFile} as JSON:
{
  "setup": "Everything a test writer needs and can't see in the code: base URLs and paths, credentials, fixed tokens/ids of the shared seeded records, how to sign in, how a test creates its own records through the UI, how to re-create the shared data if it is missing, and pitfalls you found (modals to dismiss, slow pages)",
  "flows": [
    {
      "category": "kebab-case feature path, e.g. builder/branding or legacy/checkout",
      "name": "kebab-case-flow-name",
      "description": "one sentence: who does what and what they should see",
      "steps": ["concrete user step", "expected visible outcome", "..."]
    }
  ],
  "covered": ["<category>/<name> of each existing test that already covers a flow in the requested area"]
}
"flows" lists only flows that still need a test; it may be empty if existing tests already cover everything.

Close your playwright-cli browser when done, then reply with the number of flows per category.`;
}

export function writerPrompt(repo: Repo, plan: Plan, flows: PlannedFlow[], outDir: string, config: string): string {
  return `Use the /playwright-cli skill to write Playwright tests for a web application.

The app is running at ${repo.base_url}. Its source code is in ${repo.path}. ${NO_START}

You are one of several sessions writing tests in parallel. A planning session already mapped the flows and prepared the shared test data; each test creates its own records. Write a test for each of these flows and nothing else:

${JSON.stringify(flows, null, 2)}

Setup notes from the planner (already done; only redo setup if the data is missing):
${plan.setup || "(none)"}

For each flow:
1. Drive it live with playwright-cli to learn real, stable locators.
2. Write ${outDir}/<category>/<name>.spec.ts, using the flow's category and name exactly.
3. Run it with \`playwright test --config ${config} <path-to-spec>\` and fix it until it passes. If it fails because the app is broken, keep the assertion and add a comment explaining the bug.

${SPEC_RULES}

Only create or edit files inside ${outDir}; never modify the app's source code. If a flow can't be reached, skip it and say why. Close your playwright-cli browser when done, then reply with a short list of the flows you wrote and any you skipped.`;
}

/** Start a generate job: plan, then fan out writer workers. */
export function startGenerate(store: Store, repo: Repo, scope: string, hooks: GenerateHooks): Job {
  const job = store.createJob({ repo_id: repo.id, script_id: null, kind: "generate", prompt: scope });
  const dir = resetDir(`gen-${job.id}`);
  const planFile = join(dir, "plan.json");
  const log = logger(store, job.id, hooks);
  log({ kind: "info", text: `Planning user flows in ${repo.name}: ${scope || "entire app"}` });

  // Give the planner the real code of existing tests so it can judge coverage, not just names.
  const scripts = store.listScripts(repo.id);
  const existingDir = scripts.length ? workDir(`gen-${job.id}/existing`) : null;
  if (existingDir) for (const s of scripts) writeScript(scriptPath(existingDir, s), s.code);
  const existingKeys = new Set(scripts.map((s) => `${s.category}/${s.name}`));

  const finish = (status: Job["status"], result: string) => {
    store.finishJob(job.id, status, result);
    cancelled.delete(job.id);
    hooks.onDone(job.id);
  };

  runClaude(
    {
      cwd: dir,
      prompt: planPrompt(repo, scope, planFile, existingDir),
      addDirs: [repo.path],
      allowedTools: [...baseTools, ...editToolsFor(dir)],
      env: { PLAYWRIGHT_CLI_SESSION: `qabot-plan-${job.id}` },
    },
    log,
    (p) => trackProc(job.id, p),
  )
    .then(async (res) => {
      const killed = wasKilled(job.id);
      untrackProc(job.id);
      if (killed || cancelled.has(job.id)) return finish("cancelled", "Cancelled while planning.");
      if (!existsSync(planFile)) return finish("failed", `Planning ended without writing plan.json.\n\n${res.result}`);
      let plan: Plan;
      try {
        plan = parsePlan(readFileSync(planFile, "utf8"), existingKeys);
      } catch (err) {
        return finish("failed", `plan.json was invalid: ${err}`);
      }
      await writeFlows(store, repo, job, plan, hooks, finish);
    })
    .catch((err) => {
      untrackProc(job.id);
      log({ kind: "error", text: String(err) });
      finish("failed", String(err));
    });

  return job;
}

/**
 * Start a generate job that skips planning: it reuses `source`'s plan and
 * writes only the flows that still have no saved test.
 */
export function startWriteRemaining(store: Store, repo: Repo, source: Job, hooks: GenerateHooks): Job | null {
  const plan = readPlan(source);
  if (!plan) return null;
  const have = new Set(store.listScripts(repo.id).map((s) => `${s.category}/${s.name}`));
  const remaining = plan.flows.filter((f) => !have.has(`${f.category}/${f.name}`));
  if (remaining.length === 0) return null;
  const done = plan.flows.filter((f) => have.has(`${f.category}/${f.name}`)).map((f) => `${f.category}/${f.name}`);
  const job = store.createJob({ repo_id: repo.id, script_id: null, kind: "generate", prompt: source.prompt });
  resetDir(`gen-${job.id}`);
  const log = logger(store, job.id, hooks);
  log({ kind: "info", text: `Reusing the plan from job #${source.id}; writing the ${remaining.length} flows that still have no test.` });
  const finish = (status: Job["status"], result: string) => {
    store.finishJob(job.id, status, result);
    cancelled.delete(job.id);
    hooks.onDone(job.id);
  };
  writeFlows(store, repo, job, { ...plan, flows: remaining, covered: [...plan.covered, ...done] }, hooks, finish).catch(
    (err) => {
      log({ kind: "error", text: String(err) });
      finish("failed", String(err));
    },
  );
  return job;
}

/** Save the plan on `job`, then write its flows with parallel workers. */
async function writeFlows(
  store: Store,
  repo: Repo,
  job: Job,
  plan: Plan,
  hooks: GenerateHooks,
  finish: (status: Job["status"], result: string) => void,
) {
  const log = logger(store, job.id, hooks);
  store.setJobPlan(job.id, JSON.stringify(plan));
  const slices = sliceFlows(plan.flows);
  log({
    kind: "info",
    text:
      `${plan.covered.length} flow${plan.covered.length === 1 ? " is" : "s are"} already covered by existing tests; ${plan.flows.length} new to write.` +
      (slices.length ? ` Writing them with ${slices.length} workers, ${PARALLEL_WORKERS} at a time.` : ""),
  });
  const workers = slices.map((flows, i) =>
    store.createJob({
      repo_id: repo.id,
      script_id: null,
      kind: "generate-part",
      prompt: JSON.stringify(flows),
      status: "queued",
      parent_id: job.id,
      title: `Worker ${i + 1}: ${[...new Set(flows.map((f) => f.category))].join(", ")} (${flows.length})`,
    }),
  );
  hooks.onPlanned(job.id);

  await pool(workers, PARALLEL_WORKERS, (w) => runWorker(store, repo, plan, job.id, w, hooks));

  const results = store.listChildJobs(job.id);
  const written = countCovered(store, repo.id, plan);
  const summary = `${written} of ${plan.flows.length} new flows have a saved test; ${plan.covered.length} were already covered.`;
  log({ kind: "info", text: summary });
  if (cancelled.has(job.id)) return finish("cancelled", summary);
  finish(results.every((w) => w.status === "done") ? "done" : "failed", summary);
}

async function runWorker(store: Store, repo: Repo, plan: Plan, parentId: number, worker: Job, hooks: GenerateHooks) {
  if (cancelled.has(parentId)) {
    store.finishJob(worker.id, "cancelled", null);
    hooks.onProgress(parentId);
    return;
  }
  const flows = JSON.parse(worker.prompt) as PlannedFlow[];
  const dir = resetDir(`gen-${parentId}/worker-${worker.id}`);
  const outDir = workDir(`gen-${parentId}/worker-${worker.id}/specs`);
  const config = writePlaywrightConfig(outDir, repo);
  store.setJobStatus(worker.id, "running");
  hooks.onProgress(parentId);

  const log = logger(store, worker.id, {
    onEntry: (id, e) => hooks.onWorkerEntry(parentId, id, e),
    onDone: () => {},
  });

  try {
    const res = await runClaude(
      {
        cwd: dir,
        prompt: writerPrompt(repo, plan, flows, outDir, config),
        addDirs: [repo.path],
        allowedTools: [...baseTools, ...editToolsFor(dir)],
        env: { PLAYWRIGHT_CLI_SESSION: `qabot-worker-${worker.id}` },
      },
      log,
      (p) => trackProc(worker.id, p),
    );
    const specs = fileUnderPlan(collectSpecs(outDir), flows);
    for (const spec of specs) store.upsertScript(repo.id, spec, `generated by job #${parentId}`);
    log({ kind: "info", text: `Saved ${specs.length} of ${flows.length} scripts.` });
    store.finishJob(worker.id, wasKilled(worker.id) ? "cancelled" : res.ok ? "done" : "failed", res.result);
  } catch (err) {
    log({ kind: "error", text: String(err) });
    store.finishJob(worker.id, "failed", String(err));
  } finally {
    untrackProc(worker.id);
    hooks.onProgress(parentId);
  }
}

/** Stop planning, cancel queued workers and kill running ones. */
export function cancelGenerate(store: Store, jobId: number) {
  cancelled.add(jobId);
  cancelJob(jobId);
  for (const w of store.listChildJobs(jobId)) {
    if (w.status === "queued") store.finishJob(w.id, "cancelled", null);
    if (w.status === "running") cancelJob(w.id);
  }
}

export function countCovered(store: Store, repoId: number, plan: Plan): number {
  const have = new Set(store.listScripts(repoId).map((s) => `${s.category}/${s.name}`));
  return plan.flows.filter((f) => have.has(`${f.category}/${f.name}`)).length;
}

async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  const lane = async () => {
    while (next < items.length) await fn(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, lane));
}
