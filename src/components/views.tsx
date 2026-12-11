import type { Child } from "hono/jsx";
import { extraVideos, type Batch, type Job, type Message, type Repo, type Run, type Script } from "../db.ts";
import type { Plan } from "../generate.ts";
import { parseLog } from "../jobs.ts";
import Layout from "./Layout.tsx";
import {
  Badge,
  Dot,
  LogLine,
  Pinned,
  btnDanger,
  btnGhost,
  btnPrimary,
  btnSecondary,
  card,
  formatDuration,
  input,
  label,
  when,
} from "./ui.tsx";

// ---------------------------------------------------------------------------
// Page shells

export function Shell({
  repo,
  repos,
  scripts,
  children,
}: {
  repo: Repo;
  repos: Repo[];
  scripts: Script[];
  children: Child;
}) {
  return (
    <Layout title={`qabot · ${repo.name}`}>
      <div class="flex h-full flex-col">
        <header class="flex items-center gap-4 border-b border-zinc-200 bg-white px-4 py-2 dark:border-zinc-800 dark:bg-zinc-900">
          <a href={`/repos/${repo.id}`} class="text-lg font-bold">
            🎭 qabot
          </a>
          <nav class="flex items-center gap-1 overflow-x-auto">
            {repos.map((r) => (
              <a
                href={`/repos/${r.id}`}
                class={`rounded-md px-2.5 py-1 text-sm ${r.id === repo.id ? "bg-indigo-100 font-semibold text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200" : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"}`}
              >
                {r.name}
              </a>
            ))}
            <a href="/repos/new" class={btnGhost}>
              + repo
            </a>
          </nav>
          <span class="ml-auto truncate font-mono text-xs text-zinc-500">
            {repo.path} → {repo.base_url}
          </span>
        </header>
        <div class="flex min-h-0 flex-1">
          <aside class="flex w-80 shrink-0 flex-col gap-4 overflow-y-auto border-r border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
            <GenerateForm repo={repo} />
            <ScriptSearch />
            <VideoPlayerScript />
            <ScriptTree repo={repo} scripts={scripts} />
          </aside>
          <main id="main" class="min-w-0 flex-1 overflow-y-auto p-6">
            {children}
          </main>
        </div>
      </div>
    </Layout>
  );
}

/** `repo` is the one being edited (absent when adding); `values` refills the fields after a rejected submit. */
export function RepoForm({
  repo,
  values = repo,
  error,
}: {
  repo?: Repo;
  values?: Pick<Repo, "name" | "path" | "base_url">;
  error?: string;
}) {
  const action = repo ? `/repos/${repo.id}` : "/repos";
  return (
    <form hx-post={action} hx-swap="outerHTML" class="flex flex-col gap-3">
      {error && (
        <p class="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
          {error}
        </p>
      )}
      <div>
        <label class={label} for="name">Name</label>
        <input class={input} id="name" name="name" required value={values?.name} placeholder="storefront" />
      </div>
      <div>
        <label class={label} for="path">Local repo path</label>
        <input class={`${input} font-mono`} id="path" name="path" required value={values?.path} placeholder="/Users/me/code/storefront" />
      </div>
      <div>
        <label class={label} for="base_url">Running app URL</label>
        <input class={`${input} font-mono`} id="base_url" name="base_url" type="url" required value={values?.base_url} placeholder="http://localhost:3000" />
      </div>
      <div class="flex gap-2">
        <button class={btnPrimary}>{repo ? "Save" : "Add repo"}</button>
      </div>
    </form>
  );
}

export function NewRepoPage({ repos }: { repos: Repo[] }) {
  return (
    <Layout title="qabot · add repo">
      <main class="mx-auto flex max-w-lg flex-col gap-6 px-6 py-16">
        <div>
          <h1 class="text-3xl font-bold">🎭 qabot</h1>
          <p class="mt-2 text-zinc-600 dark:text-zinc-400">
            Point qabot at a local repo and its running app. Claude maps the user flows with
            playwright-cli and saves a Playwright test for each one.
          </p>
        </div>
        <div class={`${card} p-5`}>
          <RepoForm />
        </div>
        {repos.length > 0 && (
          <ul class="flex flex-col gap-1 text-sm">
            {repos.map((r) => (
              <li>
                <a class="text-indigo-600 hover:underline dark:text-indigo-400" href={`/repos/${r.id}`}>
                  {r.name}
                </a>
              </li>
            ))}
          </ul>
        )}
      </main>
    </Layout>
  );
}

// ---------------------------------------------------------------------------
// Sidebar

function GenerateForm({ repo }: { repo: Repo }) {
  return (
    <form hx-post={`/repos/${repo.id}/generate`} hx-target="#main" class="flex flex-col gap-2">
      <label class={label} for="scope">Map user flows</label>
      <textarea
        id="scope"
        name="scope"
        rows={3}
        class={input}
        placeholder="Which part of the app? e.g. “sign up and login”, “/settings”, or leave blank for everything"
      ></textarea>
      <button class={btnPrimary}>✨ Generate tests</button>
    </form>
  );
}

export function groupByCategory(scripts: Script[]): [string, Script[]][] {
  const groups = new Map<string, Script[]>();
  for (const s of scripts) {
    const list = groups.get(s.category) ?? [];
    list.push(s);
    groups.set(s.category, list);
  }
  return [...groups.entries()];
}

const PASSING_OR_IN_FLIGHT = new Set<Script["last_status"]>(["passed", "queued", "running"]);

/** Scripts that aren't currently passing, including never-run ones; in-flight runs are skipped. */
export function notPassingScripts(scripts: Script[]): Script[] {
  return scripts.filter((s) => !PASSING_OR_IN_FLIGHT.has(s.last_status));
}

/** Case-insensitive subsequence match: every query character appears in order in the text. */
export function fuzzyMatch(query: string, text: string): boolean {
  const q = query.toLowerCase().replace(/\s+/g, "");
  const t = text.toLowerCase();
  let i = 0;
  for (let j = 0; j < t.length && i < q.length; j++) {
    if (t[j] === q[i]) i++;
  }
  return i === q.length;
}

// Lives outside #tree so the query survives tree refreshes; re-applied after every htmx swap.
const scriptSearchJs = `
(() => {
  const fuzzyMatch = ${fuzzyMatch.toString()};
  const apply = () => {
    const box = document.getElementById("script-search");
    const tree = document.getElementById("tree");
    if (!box || !tree) return;
    const q = box.value.trim();
    for (const folder of tree.querySelectorAll("details[data-category]")) {
      let shown = 0;
      for (const li of folder.querySelectorAll("li[data-search]")) {
        const match = !q || fuzzyMatch(q, li.dataset.search);
        li.hidden = !match;
        if (match) shown++;
      }
      folder.hidden = shown === 0;
      if (q && shown) folder.open = true;
    }
  };
  document.addEventListener("input", (e) => { if (e.target.id === "script-search") apply(); });
  document.addEventListener("keydown", (e) => {
    if (e.target.id === "script-search" && e.key === "Escape") { e.target.value = ""; apply(); }
  });
  document.addEventListener("htmx:afterSettle", apply);
})();
`;

function ScriptSearch() {
  return (
    <div>
      <input
        id="script-search"
        type="search"
        placeholder="Search scripts…"
        autocomplete="off"
        class={input}
      />
      <script dangerouslySetInnerHTML={{ __html: scriptSearchJs }} />
    </div>
  );
}

/**
 * `selected` and `workers` carry the form's current values through a refresh (the tree
 * re-renders whenever a run changes status), so ticks and the worker count aren't lost.
 */
export function ScriptTree({
  repo,
  scripts,
  selected = new Set(),
  workers = 4,
}: {
  repo: Repo;
  scripts: Script[];
  selected?: Set<number>;
  workers?: number;
}) {
  const groups = groupByCategory(scripts);
  const notPassingCount = notPassingScripts(scripts).length;
  return (
    <form
      id="tree"
      hx-get={`/repos/${repo.id}/tree`}
      hx-trigger="tree-changed from:body"
      hx-swap="outerHTML"
      hx-disinherit="*"
      class="flex flex-col gap-3"
    >
      <div class="flex items-center justify-between">
        <span class={label}>Scripts ({scripts.length})</span>
        <label class="flex items-center gap-1 text-xs text-zinc-500" title="Parallel workers">
          workers
          <input
            type="number"
            name="workers"
            min="1"
            max="16"
            value={String(workers)}
            class="w-12 rounded border border-zinc-300 bg-white px-1 py-0.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
          />
        </label>
      </div>
      {scripts.length === 0 ? (
        <p class="text-sm text-zinc-500">No scripts yet. Describe a part of the app above and generate.</p>
      ) : (
        <>
          <div class="flex gap-2">
            <button
              class={`${btnSecondary} flex-1 justify-center`}
              hx-post={`/repos/${repo.id}/run`}
              hx-target="#main"
              hx-include="closest form"
            >
              ▶ Run selected
            </button>
            <button
              class={`${btnSecondary} flex-1 justify-center`}
              hx-post={`/repos/${repo.id}/run`}
              hx-target="#main"
              hx-include="closest form"
              hx-vals='{"all":"1"}'
            >
              ▶▶ Run all
            </button>
            {notPassingCount > 0 && (
              <button
                class={`${btnSecondary} flex-1 justify-center`}
                hx-post={`/repos/${repo.id}/run`}
                hx-target="#main"
                hx-include="closest form"
                hx-vals='{"notPassing":"1"}'
                title="Run every script that isn't currently passing, including never-run scripts"
              >
                ↻ Run not passing ({notPassingCount})
              </button>
            )}
          </div>
          {groups.map(([category, list]) => (
            <details open class="group" data-category={category}>
              <summary class="flex cursor-pointer list-none items-center gap-1 rounded px-1 py-1 text-sm font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800">
                <span class="text-zinc-400 transition group-open:rotate-90">▸</span>
                <span class="truncate">📁 {category}</span>
                <span class="text-xs font-normal text-zinc-400">{list.length}</span>
                <button
                  class="ml-auto rounded px-1.5 text-xs font-normal text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950"
                  title={`Run every script in ${category}`}
                  hx-post={`/repos/${repo.id}/run`}
                  hx-target="#main"
                  hx-include="closest form"
                  hx-vals={JSON.stringify({ category })}
                >
                  ▶ run folder
                </button>
              </summary>
              <ul class="ml-3 border-l border-zinc-200 pl-2 dark:border-zinc-800">
                {list.map((s) => (
                  <li class="flex items-center gap-2 py-0.5" data-search={`${category} ${s.name}`}>
                    <input
                      type="checkbox"
                      name="script_id"
                      value={String(s.id)}
                      checked={selected.has(s.id)}
                      class="accent-indigo-600"
                    />
                    <Dot status={s.last_status} />
                    <a
                      href={`/scripts/${s.id}`}
                      hx-get={`/scripts/${s.id}`}
                      hx-target="#main"
                      hx-push-url="true"
                      class="truncate text-sm hover:text-indigo-600 dark:hover:text-indigo-400"
                      title={s.description}
                    >
                      {s.name}
                    </a>
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </>
      )}
    </form>
  );
}

// ---------------------------------------------------------------------------
// Dashboard

export function Dashboard({ repo, jobs, batches }: { repo: Repo; jobs: Job[]; batches: Batch[] }) {
  return (
    <div class="mx-auto flex max-w-4xl flex-col gap-6">
      <section class={`${card} p-5`}>
        <h2 class="mb-3 text-lg font-semibold">Test runs</h2>
        {batches.length === 0 ? (
          <p class="text-sm text-zinc-500">No runs yet.</p>
        ) : (
          <ul class="divide-y divide-zinc-100 dark:divide-zinc-800">
            {batches.map((b) => (
              <li>
                <a
                  href={`/batches/${b.id}`}
                  hx-get={`/batches/${b.id}`}
                  hx-target="#main"
                  hx-push-url="true"
                  class="flex items-center gap-3 py-2 text-sm hover:text-indigo-600"
                >
                  <Badge status={b.status} />
                  <span class="truncate">{b.label}</span>
                  <span class="ml-auto shrink-0 text-xs text-zinc-500">
                    {b.workers} worker{b.workers === 1 ? "" : "s"} · {when(b.created_at)}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section class={`${card} p-5`}>
        <h2 class="mb-3 text-lg font-semibold">Flow mapping jobs</h2>
        {jobs.length === 0 ? (
          <p class="text-sm text-zinc-500">Nothing generated yet. Use “Generate tests” in the sidebar.</p>
        ) : (
          <ul class="divide-y divide-zinc-100 dark:divide-zinc-800">
            {jobs.map((j) => (
              <li>
                <a
                  href={`/jobs/${j.id}`}
                  hx-get={`/jobs/${j.id}`}
                  hx-target="#main"
                  hx-push-url="true"
                  class="flex items-center gap-3 py-2 text-sm hover:text-indigo-600"
                >
                  <Badge status={j.status} />
                  <span class="truncate">{j.prompt || "entire app"}</span>
                  <span class="ml-auto shrink-0 text-xs text-zinc-500">{when(j.created_at)}</span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
      <details class={`${card} p-5`}>
        <summary class="cursor-pointer text-lg font-semibold">Repo settings</summary>
        <div class="mt-4 flex flex-col gap-4">
          <RepoForm repo={repo} />
          <button
            class={`${btnDanger} self-start`}
            hx-post={`/repos/${repo.id}/delete`}
            hx-confirm={`Delete ${repo.name} and all of its scripts?`}
          >
            Delete repo
          </button>
        </div>
      </details>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Generation job

export type GenerateView = { job: Job; plan: Plan | null; workers: Job[]; scripts: Script[] };

/**
 * A generate job: planning transcript, coverage of the plan, and one log per
 * worker. While running, everything streams over one SSE connection (browsers
 * allow only a few per host): `log` for the planner, `log-<workerId>` for
 * workers, `progress` to refresh coverage, `planned`/`done` to re-render.
 */
export function JobPanel({ job, plan, workers, scripts }: GenerateView) {
  const running = job.status === "running";
  const live = (event: string) => (running ? { "sse-swap": event, "hx-swap": "beforeend" } : {});
  const logBox = `${card} px-4 py-3 text-sm`;
  return (
    <div class="mx-auto flex max-w-5xl flex-col gap-4" id={`job-${job.id}`}>
      <div class="flex items-center gap-3">
        <h2 class="text-xl font-semibold">Generating tests</h2>
        <Badge status={job.status} />
        <span class="text-sm text-zinc-500">{running ? (plan ? "writing tests" : "planning") : ""}</span>
        {running && (
          <button class={`${btnSecondary} ml-auto`} hx-post={`/jobs/${job.id}/cancel`} hx-swap="none">
            Stop
          </button>
        )}
      </div>
      <p class="text-sm text-zinc-600 dark:text-zinc-400">Scope: {job.prompt || "entire app"}</p>
      {!running && job.result && (
        <div class={`${card} flex items-center gap-3 px-4 py-3 text-sm`}>
          <span>{job.result}</span>
          {plan && plan.flows.some((f) => !scripts.some((s) => s.category === f.category && s.name === f.name)) && (
            <button
              class={`${btnPrimary} ml-auto shrink-0`}
              hx-post={`/jobs/${job.id}/write-remaining`}
              hx-target="#main"
              title="Reuse this plan without planning again"
            >
              Write remaining flows
            </button>
          )}
        </div>
      )}
      <div {...(running ? { "sse-connect": `/jobs/${job.id}/events` } : {})} class="flex flex-col gap-4">
        {plan && <Coverage job={job} plan={plan} workers={workers} scripts={scripts} />}
        <details open={!plan} class="flex flex-col gap-2">
          <summary class={`${label} cursor-pointer`}>Planner</summary>
          <Pinned class={`${logBox} mt-2 max-h-[50vh]`}>
            <div {...live("log")}>{!running && parseLog(job.log).map((e) => <LogLine entry={e} />)}</div>
          </Pinned>
        </details>
        {workers.map((w) => (
          <details open={w.status === "running"}>
            <summary class={`${label} flex cursor-pointer items-center gap-2`}>
              <Badge status={w.status} /> <span class="normal-case">{w.title}</span>
            </summary>
            <Pinned class={`${logBox} mt-2 max-h-80`}>
              <div {...live(`log-${w.id}`)}>{!running && parseLog(w.log).map((e) => <LogLine entry={e} />)}</div>
            </Pinned>
          </details>
        ))}
        {running && (
          <div
            hx-get={`/jobs/${job.id}`}
            hx-trigger="sse:planned, sse:done"
            hx-target={`#job-${job.id}`}
            hx-swap="outerHTML"
          ></div>
        )}
      </div>
    </div>
  );
}

/** The plan as a checklist: which flows have a saved test, which are pending, which a worker didn't write. */
export function Coverage({ job, plan, workers, scripts }: { job: Job; plan: Plan; workers: Job[]; scripts: Script[] }) {
  const byKey = new Map(scripts.map((s) => [`${s.category}/${s.name}`, s]));
  const workerFor = new Map<string, Job>();
  for (const w of workers) {
    for (const f of JSON.parse(w.prompt) as { category: string; name: string }[]) workerFor.set(`${f.category}/${f.name}`, w);
  }
  const groups = new Map<string, Plan["flows"]>();
  for (const f of plan.flows) groups.set(f.category, [...(groups.get(f.category) ?? []), f]);
  const written = plan.flows.filter((f) => byKey.has(`${f.category}/${f.name}`)).length;
  const existing = plan.covered.map((key) => byKey.get(key)).filter((s): s is Script => Boolean(s));
  const total = plan.flows.length + existing.length;
  const pct = total ? Math.round(((written + existing.length) / total) * 100) : 100;
  return (
    <section
      id={`coverage-${job.id}`}
      hx-get={`/jobs/${job.id}/coverage`}
      hx-trigger="sse:progress"
      hx-swap="outerHTML"
      hx-disinherit="*"
      class={`${card} flex flex-col gap-3 p-4`}
    >
      <div class="flex items-center gap-3">
        <h3 class="font-semibold">Coverage</h3>
        <span class="text-sm text-zinc-500">
          {written} of {plan.flows.length} new flow{plan.flows.length === 1 ? "" : "s"} written
          {existing.length > 0 && ` · ${existing.length} already covered by existing tests`}
        </span>
        <div class="ml-auto h-2 w-40 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
          <div class="h-full bg-emerald-500" style={`width: ${pct}%`}></div>
        </div>
      </div>
      {existing.length > 0 && (
        <details class="rounded-md bg-zinc-50 px-3 py-2 dark:bg-zinc-950">
          <summary class="cursor-pointer text-sm text-zinc-600 dark:text-zinc-400">
            ✓ {existing.length} flow{existing.length === 1 ? "" : "s"} in this area already had tests
          </summary>
          <ul class="mt-2 grid grid-cols-1 gap-x-6 md:grid-cols-2">
            {existing.map((script) => (
              <li class="flex items-center gap-2 py-0.5 text-sm" title={script.description}>
                <Dot status={script.last_status} />
                <a
                  href={`/scripts/${script.id}`}
                  hx-get={`/scripts/${script.id}`}
                  hx-target="#main"
                  hx-push-url="true"
                  class="truncate hover:text-indigo-600"
                >
                  <span class="text-zinc-500">{script.category}/</span>
                  {script.name}
                </a>
              </li>
            ))}
          </ul>
        </details>
      )}
      <div class="grid grid-cols-1 gap-x-6 gap-y-3 md:grid-cols-2">
        {[...groups.entries()].map(([category, flows]) => (
          <div>
            <p class="font-mono text-xs font-semibold text-zinc-500">{category}/</p>
            <ul>
              {flows.map((f) => {
                const key = `${f.category}/${f.name}`;
                const script = byKey.get(key);
                const worker = workerFor.get(key);
                const missed = !script && worker && !["queued", "running"].includes(worker.status);
                return (
                  <li class="flex items-center gap-2 py-0.5 text-sm" title={f.description}>
                    {script ? (
                      <Dot status={script.last_status} />
                    ) : (
                      <span class={`text-xs ${missed ? "text-red-500" : "text-zinc-400"}`}>{missed ? "✗" : "…"}</span>
                    )}
                    {script ? (
                      <a
                        href={`/scripts/${script.id}`}
                        hx-get={`/scripts/${script.id}`}
                        hx-target="#main"
                        hx-push-url="true"
                        class="truncate hover:text-indigo-600"
                      >
                        {f.name}
                      </a>
                    ) : (
                      <span class={`truncate ${missed ? "text-red-600 dark:text-red-400" : "text-zinc-500"}`}>
                        {f.name}
                        {missed && " (not written)"}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

/** Streams a job's Claude transcript; when it finishes, swaps in `doneUrl` (default: the job panel). */
export function JobLog({ job, class: cls, doneUrl, doneTarget }: { job: Job; class?: string; doneUrl?: string; doneTarget?: string }) {
  const entries = parseLog(job.log);
  const box = `${card} px-4 py-3 text-sm ${cls ?? ""}`;
  if (job.status !== "running") {
    return (
      <Pinned class={box}>
        <div>
          {entries.map((e) => (
            <LogLine entry={e} />
          ))}
        </div>
      </Pinned>
    );
  }
  return (
    <div sse-connect={`/jobs/${job.id}/events`} class="contents">
      <Pinned class={box}>
        <div sse-swap="log" hx-swap="beforeend"></div>
      </Pinned>
      <div
        hx-get={doneUrl ?? `/jobs/${job.id}`}
        hx-trigger="sse:done"
        hx-target={doneTarget ?? `#job-${job.id}`}
        hx-swap="outerHTML"
      ></div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Script detail + chat

/** The scripts either side of `id` in sidebar order, and its 1-based position. */
export function scriptNeighbors(scripts: Script[], id: number) {
  const i = scripts.findIndex((s) => s.id === id);
  return {
    prev: i > 0 ? scripts[i - 1]! : null,
    next: i >= 0 && i < scripts.length - 1 ? scripts[i + 1]! : null,
    position: i + 1,
    total: scripts.length,
  };
}

type Neighbors = ReturnType<typeof scriptNeighbors>;

function NeighborLink({ script, dir }: { script: Script | null; dir: "prev" | "next" }) {
  const text = dir === "prev" ? "← Previous" : "Next →";
  if (!script) return <span class={`${btnGhost} pointer-events-none opacity-40`}>{text}</span>;
  return (
    <a
      href={`/scripts/${script.id}`}
      hx-get={`/scripts/${script.id}`}
      hx-target="#main"
      hx-push-url="true"
      class={`${btnGhost} min-w-0`}
      title={`${script.category}/${script.name}`}
    >
      {text}
    </a>
  );
}

function ScriptNav({ neighbors }: { neighbors: Neighbors }) {
  return (
    <nav class="flex items-center gap-2 text-sm">
      <NeighborLink script={neighbors.prev} dir="prev" />
      <span class="text-xs text-zinc-500">
        {neighbors.position} / {neighbors.total}
      </span>
      <NeighborLink script={neighbors.next} dir="next" />
    </nav>
  );
}

export function ScriptPanel({
  script,
  neighbors,
  runs,
  messages,
  categories,
  pendingJob,
  versions,
  latestVideo,
}: {
  script: Script;
  neighbors: Neighbors;
  runs: Run[];
  messages: Message[];
  categories: string[];
  pendingJob: Job | null;
  versions: number;
  latestVideo: Run | null;
}) {
  return (
    <div class="grid h-full grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_26rem]">
      <div class="flex min-w-0 flex-col gap-4">
        <ScriptNav neighbors={neighbors} />
        <div class="flex items-start gap-3">
          <div class="min-w-0">
            <p class="font-mono text-xs text-zinc-500">{script.category}/</p>
            <h2 class="truncate text-xl font-semibold">{script.name}</h2>
            {script.description && <p class="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{script.description}</p>}
          </div>
          <div class="ml-auto flex shrink-0 gap-2">
            <button
              class={btnPrimary}
              hx-post={`/repos/${script.repo_id}/run`}
              hx-vals={JSON.stringify({ script_id: String(script.id), workers: "1" })}
              hx-target="#main"
            >
              ▶ Run
            </button>
            <button
              class={btnDanger}
              hx-post={`/scripts/${script.id}/delete`}
              hx-confirm={`Delete ${script.name}?`}
              hx-target="#main"
            >
              Delete
            </button>
          </div>
        </div>
        {latestVideo && <LatestVideo run={latestVideo} />}
        <ScriptEditor script={script} categories={categories} versions={versions} />
        <RunHistory runs={runs} />
      </div>
      <ChatPanel
        action={chatAction(script.id, null)}
        messages={messages}
        pendingJob={pendingJob}
        title="Revise with Claude"
        hint="e.g. “the checkout button is now labelled Pay”, “selectors changed, re-check the page”, “also assert the toast”"
      />
    </div>
  );
}

export function ScriptEditor({
  script,
  categories,
  versions,
  notice,
}: {
  script: Script;
  categories: string[];
  versions: number;
  notice?: string;
}) {
  return (
    <div
      id="script-editor"
      hx-get={`/scripts/${script.id}/editor`}
      hx-trigger={`script-changed-${script.id} from:body`}
      hx-swap="outerHTML"
      hx-disinherit="*"
    >
    <form
      hx-post={`/scripts/${script.id}`}
      hx-target="#script-editor"
      hx-swap="outerHTML"
      class={`${card} flex flex-col gap-3 p-4`}
    >
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class={label} for="category">Folder</label>
          <input class={`${input} font-mono`} id="category" name="category" value={script.category} list="categories" required />
          <datalist id="categories">
            {categories.map((c) => (
              <option value={c} />
            ))}
          </datalist>
        </div>
        <div>
          <label class={label} for="sname">Name</label>
          <input class={`${input} font-mono`} id="sname" name="name" value={script.name} required />
        </div>
      </div>
      <textarea
        name="code"
        spellcheck={false}
        rows={24}
        class={`${input} resize-y font-mono text-xs leading-relaxed`}
      >
        {script.code}
      </textarea>
      <div class="flex items-center gap-3">
        <button class={btnSecondary}>Save</button>
        <span class="text-xs text-zinc-500">
          {versions} version{versions === 1 ? "" : "s"} · updated {when(script.updated_at)}
        </span>
        {notice && <span class="text-xs font-medium text-emerald-600 dark:text-emerald-400">{notice}</span>}
      </div>
    </form>
    </div>
  );
}

export function RunRow({ run }: { run: Run & { script_name?: string; category?: string } }) {
  const detail = run.error;
  return (
    <li id={`run-row-${run.id}`} class="py-1.5">
      <details class="group" open={false}>
        <summary class={`flex list-none items-center gap-3 text-sm ${detail ? "cursor-pointer" : ""}`}>
          <Badge status={run.status} fixed />
          {run.script_name !== undefined ? (
            <a
              href={`/scripts/${run.script_id}`}
              hx-get={`/scripts/${run.script_id}`}
              hx-target="#main"
              hx-push-url="true"
              class="truncate hover:text-indigo-600"
            >
              <span class="text-zinc-500">{run.category}/</span>
              {run.script_name}
            </a>
          ) : (
            <span class="text-zinc-500">run #{run.id}</span>
          )}
          <span class="ml-auto flex shrink-0 items-center gap-2 text-xs text-zinc-500">
            {formatDuration(run.duration_ms)}
            {detail && <span class="text-zinc-400 group-open:hidden">details ▾</span>}
            {isFinished(run.status) && (
              <a
                href={`/runs/${run.id}`}
                hx-get={`/runs/${run.id}`}
                hx-target="#main"
                hx-push-url="true"
                class="rounded px-1.5 py-0.5 font-medium text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950"
              >
                {run.video_path ? "🎬 watch" : "open"}
              </a>
            )}
          </span>
        </summary>
        {detail && (
          <pre class="mt-2 max-h-80 overflow-auto rounded-md bg-zinc-950 p-3 font-mono text-xs text-red-300">
            {detail}
          </pre>
        )}
      </details>
    </li>
  );
}

function RunHistory({ runs }: { runs: Run[] }) {
  return (
    <section class={`${card} p-4`}>
      <h3 class={label}>Recent runs</h3>
      {runs.length === 0 ? (
        <p class="text-sm text-zinc-500">Not run yet.</p>
      ) : (
        <ul class="divide-y divide-zinc-100 dark:divide-zinc-800">
          {runs.map((r) => (
            <RunRow run={r} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** Where a chat thread posts: the script's own thread, or a run's separate thread. */
export const chatAction = (scriptId: number, runId: number | null) =>
  runId ? `/runs/${runId}/chat` : `/scripts/${scriptId}/chat`;

export function ChatPanel({
  action,
  messages,
  pendingJob,
  title,
  hint,
}: {
  action: string;
  messages: Message[];
  pendingJob: Job | null;
  title: string;
  hint: string;
}) {
  return (
    <section class={`${card} flex min-h-[32rem] flex-col xl:sticky xl:top-0 xl:h-[calc(100vh-7rem)]`}>
      <header class="border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
        <h3 class="font-semibold">{title}</h3>
        <p class="text-xs text-zinc-500">{hint}</p>
      </header>
      <Pinned class="min-h-0 flex-1 px-4 py-3">
        <div id="chat-messages" class="flex flex-col gap-3">
          {messages.map((m) => (
            <ChatMessage message={m} />
          ))}
          {pendingJob && <PendingReply job={pendingJob} />}
        </div>
      </Pinned>
      <ChatForm action={action} disabled={Boolean(pendingJob)} />
    </section>
  );
}

export function ChatMessage({ message }: { message: Message }) {
  const mine = message.role === "user";
  return (
    <div
      class={`max-w-[90%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm ${mine ? "self-end bg-indigo-600 text-white" : "self-start bg-zinc-100 dark:bg-zinc-800"}`}
    >
      {message.content}
    </div>
  );
}

export function PendingReply({ job }: { job: Job }) {
  return (
    <div id={`pending-${job.id}`} class="flex flex-col gap-1 self-stretch">
      <JobLog
        job={job}
        class="max-h-64 bg-zinc-50 text-xs dark:bg-zinc-950"
        doneUrl={`/jobs/${job.id}/reply`}
        doneTarget={`#pending-${job.id}`}
      />
      <button class={`${btnGhost} self-start text-xs`} hx-post={`/jobs/${job.id}/cancel`} hx-swap="none">
        Stop
      </button>
    </div>
  );
}

export function ChatForm({ action, disabled, oob }: { action: string; disabled: boolean; oob?: boolean }) {
  return (
    <form
      id="chat-form"
      hx-swap-oob={oob ? "true" : undefined}
      hx-post={action}
      hx-target="#chat-messages"
      hx-swap="beforeend"
      class="flex gap-2 border-t border-zinc-200 p-3 dark:border-zinc-800"
    >
      <textarea
        name="message"
        rows={2}
        required
        disabled={disabled}
        class={`${input} resize-none`}
        placeholder={disabled ? "Claude is working…" : "Ask Claude to change this test"}
      ></textarea>
      <button class={btnPrimary} disabled={disabled}>
        Send
      </button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Run view: video of the run plus a separate Claude thread for tweaking the test

const isFinished = (status: string) => !["queued", "running"].includes(status);

const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/**
 * The main window's recording, plus one per extra window the test opened (e.g. a client).
 * With extra windows it is one player on the main recording's timeline (see videoPlayerJs):
 * the big slot shows whichever window most recently opened and is still open, and the
 * others follow along as thumbnails that can be clicked into the big slot.
 */
function Video({ run }: { run: Run }) {
  const extras = extraVideos(run);
  if (extras.length === 0) {
    return (
      <video
        controls
        autoplay
        muted
        preload="auto"
        src={`/runs/${run.id}/video`}
        class="aspect-video w-full rounded-lg bg-black"
      ></video>
    );
  }
  const windows = [
    { src: `/runs/${run.id}/video`, offsetMs: 0 as number | null, label: "Main window" },
    ...extras.map((e, i) => ({
      src: `/runs/${run.id}/video/${i + 1}`,
      offsetMs: e.offsetMs,
      label: `Window ${i + 2}${e.offsetMs == null ? "" : ` · opens at ${clock(e.offsetMs)}`}`,
    })),
  ];
  return (
    <div data-player class="grid grid-cols-4 gap-2">
      {windows.map((w, i) => (
        <figure
          data-window
          data-offset={w.offsetMs == null ? "" : String(w.offsetMs)}
          class="relative col-span-1 cursor-pointer [&.is-active]:order-first [&.is-active]:col-span-4 [&.is-active]:cursor-auto"
          title={w.label}
        >
          <video
            muted
            autoplay={i === 0}
            controls={i === 0}
            preload="auto"
            src={w.src}
            class="aspect-video w-full rounded-lg bg-black"
          ></video>
          <figcaption class="pointer-events-none absolute left-2 top-2 rounded bg-black/60 px-1.5 py-0.5 text-xs text-white">
            {w.label}
          </figcaption>
        </figure>
      ))}
    </div>
  );
}

// Plays a run's windows on the main recording's timeline. The big ("is-active") video drives;
// the rest seek and play along. When a window's recording starts or ends, the big slot swaps
// to whichever window most recently opened and is still open, else back to the main window.
const videoPlayerJs = `
(() => {
  const init = (root) => {
    if (root.dataset.ready) return;
    root.dataset.ready = "1";
    const wins = [...root.querySelectorAll("[data-window]")].map((el) => ({
      el,
      v: el.querySelector("video"),
      offset: el.dataset.offset === "" ? null : Number(el.dataset.offset) / 1000,
    }));
    const main = wins[0];
    let active = main;
    let auto = main;
    const now = () => active.v.currentTime + (active.offset ?? 0);
    const covering = (t) => {
      let pick = main;
      for (const w of wins.slice(1)) {
        if (w.offset != null && t >= w.offset && t < w.offset + (w.v.duration || 0)) pick = w;
      }
      return pick;
    };
    const show = (w) => {
      active = w;
      for (const x of wins) {
        x.el.classList.toggle("is-active", x === w);
        x.v.controls = x === w;
      }
    };
    // Move the big slot to w at the current moment, carrying over whether it was playing.
    const handoff = (w, play = !active.v.paused) => {
      const t = now();
      show(w);
      if (w.offset != null) w.v.currentTime = Math.min(Math.max(t - w.offset, 0), w.v.duration || 0);
      if (play) w.v.play().catch(() => {});
    };
    const follow = () => {
      const t = now();
      const playing = !active.v.paused;
      for (const w of wins) {
        if (w === active || w.offset == null) continue;
        const local = t - w.offset;
        const dur = w.v.duration || 0;
        const target = Math.min(Math.max(local, 0), dur);
        if (Math.abs(w.v.currentTime - target) > 0.3) w.v.currentTime = target;
        if (playing && local >= 0 && local < dur) w.v.play().catch(() => {});
        else w.v.pause();
      }
    };
    const tick = () => {
      const want = covering(now());
      if (want !== auto) {
        auto = want;
        handoff(want);
      }
      follow();
    };
    for (const w of wins) {
      for (const ev of ["timeupdate", "seeked", "play", "pause"]) {
        w.v.addEventListener(ev, () => w === active && tick());
      }
      // A window closing mid-run hands the big slot back without stopping playback.
      w.v.addEventListener("ended", () => {
        if (w !== active) return;
        const next = covering(now());
        if (next === w) return;
        auto = next;
        handoff(next, true);
      });
      w.el.addEventListener("click", () => {
        if (w !== active) handoff(w);
      });
    }
    show(main);
  };
  document.addEventListener("htmx:load", (e) => {
    const elt = e.detail.elt;
    if (elt.matches?.("[data-player]")) init(elt);
    elt.querySelectorAll?.("[data-player]").forEach(init);
  });
})();
`;

function VideoPlayerScript() {
  return <script dangerouslySetInnerHTML={{ __html: videoPlayerJs }} />;
}

function LatestVideo({ run }: { run: Run }) {
  return (
    <section class={`${card} flex flex-col gap-2 p-4`}>
      <div class="flex items-center gap-2">
        <h3 class={label}>Latest recording</h3>
        <Badge status={run.status} />
        <span class="text-xs text-zinc-500">{when(run.created_at)}</span>
        <a
          href={`/runs/${run.id}`}
          hx-get={`/runs/${run.id}`}
          hx-target="#main"
          hx-push-url="true"
          class="ml-auto text-sm font-medium text-indigo-600 hover:underline dark:text-indigo-400"
        >
          Open run & tweak →
        </a>
      </div>
      <Video run={run} />
    </section>
  );
}

export function RunPanel({
  run,
  script,
  categories,
  versions,
  messages,
  pendingJob,
}: {
  run: Run;
  script: Script;
  categories: string[];
  versions: number;
  messages: Message[];
  pendingJob: Job | null;
}) {
  return (
    <div class="grid h-full grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_26rem]">
      <div class="flex min-w-0 flex-col gap-4">
        <div class="flex items-start gap-3">
          <div class="min-w-0">
            <a
              href={`/scripts/${script.id}`}
              hx-get={`/scripts/${script.id}`}
              hx-target="#main"
              hx-push-url="true"
              class="font-mono text-xs text-zinc-500 hover:text-indigo-600"
            >
              ← {script.category}/{script.name}
            </a>
            <h2 class="flex items-center gap-2 text-xl font-semibold">
              Run #{run.id} <Badge status={run.status} />
            </h2>
            <p class="mt-1 text-sm text-zinc-500">
              {formatDuration(run.duration_ms)} · {when(run.created_at)} ·{" "}
              <a
                href={`/batches/${run.batch_id}`}
                hx-get={`/batches/${run.batch_id}`}
                hx-target="#main"
                hx-push-url="true"
                class="hover:text-indigo-600"
              >
                batch #{run.batch_id}
              </a>
            </p>
          </div>
          <button
            class={`${btnPrimary} ml-auto shrink-0`}
            hx-post={`/repos/${script.repo_id}/run`}
            hx-vals={JSON.stringify({ script_id: String(script.id), workers: "1" })}
            hx-target="#main"
          >
            ▶ Run again
          </button>
        </div>
        {run.video_path ? (
          <Video run={run} />
        ) : (
          <p class={`${card} p-4 text-sm text-zinc-500`}>No video was recorded for this run.</p>
        )}
        {run.error && (
          <details open class={`${card} p-4`}>
            <summary class={`${label} cursor-pointer`}>Failure</summary>
            <pre class="mt-2 max-h-80 overflow-auto rounded-md bg-zinc-950 p-3 font-mono text-xs text-red-300">
              {run.error}
            </pre>
          </details>
        )}
        <details class="group" open={false}>
          <summary class={`${label} cursor-pointer`}>
            Script <span class="font-normal normal-case">(edits here or from the chat update the saved script)</span>
          </summary>
          <div class="mt-2">
            <ScriptEditor script={script} categories={categories} versions={versions} />
          </div>
        </details>
      </div>
      <ChatPanel
        action={chatAction(script.id, run.id)}
        messages={messages}
        pendingJob={pendingJob}
        title="Tweak this test with Claude"
        hint="A separate Claude session that starts from this run’s failure and screenshot. e.g. “it clicked too early, wait for the list”, “assert the toast instead”"
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Batch run

export function BatchPanel({ batch, runs }: { batch: Batch; runs: (Run & { script_name: string; category: string })[] }) {
  const running = batch.status === "running";
  const counts = runs.reduce<Record<string, number>>((acc, r) => {
    acc[r.status] = (acc[r.status] ?? 0) + 1;
    return acc;
  }, {});
  return (
    <div id={`batch-${batch.id}`} class="mx-auto flex max-w-4xl flex-col gap-4">
      <div class="flex items-center gap-3">
        <h2 class="truncate text-xl font-semibold">{batch.label}</h2>
        <Badge status={batch.status} />
        <span class="text-sm text-zinc-500">
          {batch.workers} worker{batch.workers === 1 ? "" : "s"}
        </span>
        {running ? (
          <button class={`${btnSecondary} ml-auto`} hx-post={`/batches/${batch.id}/cancel`} hx-swap="none">
            Stop
          </button>
        ) : (
          <button
            class={`${btnSecondary} ml-auto`}
            hx-post={`/batches/${batch.id}/rerun`}
            hx-target="#main"
          >
            ↻ Re-run
          </button>
        )}
      </div>
      {!running && (
        <p class="flex gap-3 text-sm">
          {Object.entries(counts).map(([status, n]) => (
            <span class="flex items-center gap-1">
              <Badge status={status} /> {n}
            </span>
          ))}
        </p>
      )}
      <div {...(running ? { "sse-connect": `/batches/${batch.id}/events` } : {})} class="flex flex-col gap-4">
        <section class={`${card} p-4`}>
          <ul class="divide-y divide-zinc-100 dark:divide-zinc-800">
            {runs.map((r) => (
              <RunRow run={r} />
            ))}
          </ul>
        </section>
        <details class={`${card} p-4`} open={running}>
          <summary class={`${label} cursor-pointer`}>Playwright output</summary>
          <Pinned class="mt-2 max-h-96 rounded-md bg-zinc-950 p-3">
            <pre class="font-mono text-xs text-zinc-200" {...(running ? { "sse-swap": "output", "hx-swap": "beforeend" } : {})}>
              {running ? "" : batch.output}
            </pre>
          </Pinned>
        </details>
        {running && (
          <>
            <div sse-swap="run" hx-swap="none"></div>
            <div
              hx-get={`/batches/${batch.id}`}
              hx-trigger="sse:done"
              hx-target={`#batch-${batch.id}`}
              hx-swap="outerHTML"
            ></div>
          </>
        )}
      </div>
    </div>
  );
}

export function NotFound({ what }: { what: string }) {
  return <p class="text-zinc-500">{what} not found.</p>;
}
