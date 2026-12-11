import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { Hono, type Context } from "hono";
import type { Child } from "hono/jsx";
import { logger } from "hono/logger";
import { streamSSE } from "hono/streaming";
import { bus, type BusEvent } from "./bus.ts";
import { LogLine } from "./components/ui.tsx";
import {
  BatchPanel,
  ChatForm,
  ChatMessage,
  Coverage,
  Dashboard,
  JobPanel,
  NewRepoPage,
  NotFound,
  PendingReply,
  RepoForm,
  RunPanel,
  RunRow,
  ScriptEditor,
  chatAction,
  notPassingScripts,
  ScriptPanel,
  scriptNeighbors,
  ScriptTree,
  Shell,
} from "./components/views.tsx";
import { createStore, extraVideos, openDb, type Job, type Repo, type Run, type Script, type Store } from "./db.ts";
import { cancelGenerate, checkReachable, readPlan, startGenerate, startWriteRemaining, type GenerateHooks } from "./generate.ts";
import { SCRIPT_UPDATED, cancelJob, parseLog, startChat, type JobHooks } from "./jobs.ts";
import { ROOT } from "./paths.ts";
import { cancelBatch, startBatch, type BatchHooks } from "./runner/playwright.ts";
import { cleanCategory, slug } from "./runner/workspace.ts";

/**
 * Render synchronous components to a string immediately, so a DB write and the
 * matching bus publish happen in the same tick (the SSE snapshot relies on it).
 */
const render = (node: Child): string => {
  const out = node!.toString();
  if (typeof out !== "string") throw new Error("render() needs a synchronous component");
  return out;
};

export function createApp(store: Store) {
  const app = new Hono();

  const jobHooks: JobHooks = {
    onEntry: (id, e) => bus.publish(`job:${id}`, "log", render(<LogLine entry={e} />)),
    onDone: (id) => bus.publish(`job:${id}`, "done", "done"),
  };

  const generateHooks: GenerateHooks = {
    ...jobHooks,
    onWorkerEntry: (parentId, workerId, e) =>
      bus.publish(`job:${parentId}`, `log-${workerId}`, render(<LogLine entry={e} />)),
    onPlanned: (id) => bus.publish(`job:${id}`, "planned", "planned"),
    onProgress: (id) => bus.publish(`job:${id}`, "progress", "progress"),
  };

  const generateView = (job: Job) => ({
    job,
    plan: readPlan(job),
    workers: store.listChildJobs(job.id),
    scripts: store.listScripts(job.repo_id),
  });

  const batchHooks: BatchHooks = {
    onOutput: (id, text) => bus.publish(`batch:${id}`, "output", escapeHtml(text)),
    onRun: (runId) => {
      const run = store.getRun(runId)!;
      const row = store.listRuns(run.batch_id).find((r) => r.id === runId)!;
      bus.publish(`batch:${run.batch_id}`, "run", oobRow(row));
    },
    onDone: (id) => bus.publish(`batch:${id}`, "done", "done"),
  };

  const oobRow = (row: Parameters<typeof RunRow>[0]["run"]) =>
    render(<RunRow run={row} />).replace("<li ", '<li hx-swap-oob="true" ');

  /** Full page when navigated to directly; just the panel for htmx swaps into #main. */
  const page = (c: Context, repo: Repo, panel: Child) =>
    c.req.header("HX-Request") && !c.req.header("HX-History-Restore-Request")
      ? c.html(<>{panel}</>)
      : c.html(
          <Shell repo={repo} repos={store.listRepos()} scripts={store.listScripts(repo.id)}>
            {panel}
          </Shell>,
        );

  const id = (c: Context, name = "id") => Number(c.req.param(name));

  const categoriesOf = (repoId: number) => [...new Set(store.listScripts(repoId).map((s) => s.category))];

  /** The chat job still running in a thread, if any. */
  const pendingIn = (messages: { job_id: number | null }[]) =>
    messages
      .map((m) => m.job_id)
      .filter((j): j is number => j != null)
      .map((j) => store.getJob(j))
      .find((j) => j?.status === "running") ?? null;

  const scriptPanel = (script: Script) => {
    const messages = store.listMessages(script.id);
    return (
      <ScriptPanel
        script={script}
        neighbors={scriptNeighbors(store.listScripts(script.repo_id), script.id)}
        runs={store.recentRunsForScript(script.id)}
        messages={messages}
        categories={categoriesOf(script.repo_id)}
        pendingJob={pendingIn(messages)}
        versions={store.countVersions(script.id)}
        latestVideo={store.latestRunWithVideo(script.id) ?? null}
      />
    );
  };

  const PUBLIC = resolve(ROOT, "public");
  app.get("/:dir{styles|vendor}/:file{[\\w.-]+}", async (c) => {
    const file = Bun.file(resolve(PUBLIC, c.req.param("dir"), c.req.param("file")));
    if (!(await file.exists())) return c.notFound();
    return new Response(file, { headers: { "Cache-Control": "no-cache" } });
  });
  app.use("*", logger());

  // --- repos -----------------------------------------------------------------

  app.get("/", (c) => {
    const first = store.listRepos()[0];
    return first ? c.redirect(`/repos/${first.id}`) : c.redirect("/repos/new");
  });

  app.get("/repos/new", (c) => c.html(<NewRepoPage repos={store.listRepos()} />));

  const readRepoForm = async (c: Context) => {
    const f = await c.req.parseBody();
    const repo = {
      name: String(f.name ?? "").trim(),
      path: resolve(String(f.path ?? "").trim().replace(/^~(?=\/)/, process.env.HOME ?? "~")),
      base_url: String(f.base_url ?? "").trim().replace(/\/+$/, ""),
    };
    let error: string | undefined;
    if (!repo.name) error = "Name is required.";
    else if (!existsSync(repo.path) || !statSync(repo.path).isDirectory()) error = `${repo.path} is not a directory.`;
    else if (!/^https?:\/\//.test(repo.base_url)) error = "App URL must start with http:// or https://";
    return { repo, error };
  };

  app.post("/repos", async (c) => {
    const { repo, error } = await readRepoForm(c);
    if (error) return c.html(<RepoForm values={repo} error={error} />);
    const created = store.createRepo(repo);
    c.header("HX-Redirect", `/repos/${created.id}`);
    return c.body(null, 201);
  });

  app.get("/repos/:id", (c) => {
    const repo = store.getRepo(id(c));
    if (!repo) return c.redirect("/");
    return page(
      c,
      repo,
      <Dashboard repo={repo} jobs={store.listGenerateJobs(repo.id)} batches={store.listBatches(repo.id)} />,
    );
  });

  app.post("/repos/:id", async (c) => {
    const existing = store.getRepo(id(c));
    if (!existing) return c.notFound();
    const { repo, error } = await readRepoForm(c);
    if (error) return c.html(<RepoForm repo={existing} values={repo} error={error} />);
    store.updateRepo(existing.id, repo);
    c.header("HX-Redirect", `/repos/${existing.id}`);
    return c.body(null, 200);
  });

  app.post("/repos/:id/delete", (c) => {
    store.deleteRepo(id(c));
    c.header("HX-Redirect", "/");
    return c.body(null, 200);
  });

  app.get("/repos/:id/tree", (c) => {
    const repo = store.getRepo(id(c));
    if (!repo) return c.notFound();
    // hx-get on the tree form sends its current values; keep them in the refreshed tree.
    const workers = Math.max(1, Math.min(16, Math.floor(Number(c.req.query("workers"))) || 4));
    const selected = new Set(c.req.queries("script_id")?.map(Number) ?? []);
    return c.html(<ScriptTree repo={repo} scripts={store.listScripts(repo.id)} selected={selected} workers={workers} />);
  });

  // --- generation ------------------------------------------------------------

  app.post("/repos/:id/generate", async (c) => {
    const repo = store.getRepo(id(c));
    if (!repo) return c.notFound();
    const f = await c.req.parseBody();
    const unreachable = await checkReachable(repo.base_url);
    if (unreachable) {
      return c.html(
        <p class="mx-auto max-w-3xl rounded-md bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
          {unreachable}
        </p>,
      );
    }
    const job = startGenerate(store, repo, String(f.scope ?? ""), generateHooks);
    c.header("HX-Push-Url", `/jobs/${job.id}`);
    return c.html(<JobPanel {...generateView(job)} />);
  });

  app.get("/jobs/:id", (c) => {
    const job = store.getJob(id(c));
    if (!job) return c.notFound();
    const repo = store.getRepo(job.repo_id)!;
    if (job.kind === "chat" && job.script_id) return c.redirect(`/scripts/${job.script_id}`);
    if (job.kind === "generate-part" && job.parent_id) return c.redirect(`/jobs/${job.parent_id}`);
    // Generation may have added scripts; refresh the sidebar.
    c.header("HX-Trigger", "tree-changed");
    return page(c, repo, <JobPanel {...generateView(job)} />);
  });

  app.post("/jobs/:id/write-remaining", async (c) => {
    const source = store.getJob(id(c));
    if (!source || source.kind !== "generate") return c.notFound();
    const repo = store.getRepo(source.repo_id)!;
    const unreachable = await checkReachable(repo.base_url);
    if (unreachable) return c.html(<p class="text-sm text-red-600">{unreachable}</p>);
    const job = startWriteRemaining(store, repo, source, generateHooks);
    if (!job) return c.html(<JobPanel {...generateView(source)} />);
    c.header("HX-Push-Url", `/jobs/${job.id}`);
    // Re-read: the plan and workers were saved after `job` was created.
    return c.html(<JobPanel {...generateView(store.getJob(job.id)!)} />);
  });

  app.get("/jobs/:id/coverage", (c) => {
    const job = store.getJob(id(c));
    const view = job && generateView(job);
    if (!view?.plan) return c.notFound();
    c.header("HX-Trigger", "tree-changed");
    return c.html(<Coverage {...view} plan={view.plan} />);
  });

  app.post("/jobs/:id/cancel", (c) => {
    const job = store.getJob(id(c));
    if (job?.kind === "generate") cancelGenerate(store, job.id);
    else if (job) cancelJob(job.id);
    return c.body(null, 204);
  });

  app.get("/jobs/:id/events", (c) => {
    const jobId = id(c);
    return sse(c, `job:${jobId}`, () => {
      const job = store.getJob(jobId);
      if (!job) return { events: [], finished: true };
      const logEvent = (event: string, log: string) => {
        const lines = parseLog(log).map((e) => render(<LogLine entry={e} />));
        return lines.length ? [{ event, data: lines.join("") }] : [];
      };
      return {
        events: [
          ...logEvent("log", job.log),
          ...store.listChildJobs(job.id).flatMap((w) => logEvent(`log-${w.id}`, w.log)),
        ],
        finished: job.status !== "running",
      };
    });
  });

  // --- scripts & chat ----------------------------------------------------------

  app.get("/scripts/:id", (c) => {
    const script = store.getScript(id(c));
    if (!script) return c.html(<NotFound what="Script" />, 404);
    return page(c, store.getRepo(script.repo_id)!, scriptPanel(script));
  });

  const editor = (script: Script, notice?: string) => (
    <ScriptEditor
      script={script}
      categories={[...new Set(store.listScripts(script.repo_id).map((s) => s.category))]}
      versions={store.countVersions(script.id)}
      notice={notice}
    />
  );

  app.get("/scripts/:id/editor", (c) => {
    const script = store.getScript(id(c));
    if (!script) return c.notFound();
    return c.html(editor(script, "Updated by Claude"));
  });

  app.post("/scripts/:id", async (c) => {
    const script = store.getScript(id(c));
    if (!script) return c.notFound();
    const f = await c.req.parseBody();
    const category = cleanCategory(String(f.category ?? script.category));
    const name = slug(String(f.name ?? script.name)) || script.name;
    const code = String(f.code ?? script.code).replace(/\r\n/g, "\n");
    try {
      store.updateScriptMeta(script.id, category, name);
    } catch {
      // Re-show what was submitted so the edits aren't lost; nothing was saved.
      return c.html(editor({ ...script, category, name, code }, `A script named ${category}/${name} already exists.`));
    }
    store.updateScriptCode(script.id, code, "manual edit");
    c.header("HX-Trigger", "tree-changed");
    return c.html(editor(store.getScript(script.id)!, "Saved"));
  });

  app.post("/scripts/:id/delete", (c) => {
    const script = store.getScript(id(c));
    if (!script) return c.notFound();
    store.deleteScript(script.id);
    c.header("HX-Trigger", "tree-changed");
    c.header("HX-Push-Url", `/repos/${script.repo_id}`);
    const repo = store.getRepo(script.repo_id)!;
    return c.html(
      <Dashboard repo={repo} jobs={store.listGenerateJobs(repo.id)} batches={store.listBatches(repo.id)} />,
    );
  });

  const sendChat = async (c: Context, script: Script, run: Run | null) => {
    const message = String((await c.req.parseBody()).message ?? "").trim();
    if (!message) return c.body(null, 204);
    const job = startChat(store, store.getRepo(script.repo_id)!, script, message, jobHooks, run);
    const userMessage = store.messagesForJob(job.id)[0]!;
    return c.html(
      <>
        <ChatMessage message={userMessage} />
        <PendingReply job={job} />
        <ChatForm action={chatAction(script.id, run?.id ?? null)} disabled oob />
      </>,
    );
  };

  app.post("/scripts/:id/chat", async (c) => {
    const script = store.getScript(id(c));
    if (!script) return c.notFound();
    return sendChat(c, script, null);
  });

  app.post("/runs/:id/chat", async (c) => {
    const run = store.getRun(id(c));
    const script = run && store.getScript(run.script_id);
    if (!run || !script) return c.notFound();
    return sendChat(c, script, run);
  });

  /** Replaces a pending chat bubble once Claude replies. */
  app.get("/jobs/:id/reply", (c) => {
    const job = store.getJob(id(c));
    if (!job?.script_id) return c.notFound();
    const script = store.getScript(job.script_id)!;
    const thread = store.messagesForJob(job.id);
    const reply = thread.findLast((m) => m.role === "assistant");
    const runId = thread[0]?.run_id ?? null;
    // Only reload the editor when Claude actually changed the file.
    if (parseLog(job.log).some((e) => e.text === SCRIPT_UPDATED)) {
      c.header("HX-Trigger", `script-changed-${script.id}`);
    }
    return c.html(
      <>
        <details class="self-stretch text-xs text-zinc-500">
          <summary class="cursor-pointer">Claude’s steps</summary>
          <div class="mt-1 max-h-64 overflow-y-auto rounded-md bg-zinc-50 px-3 py-2 dark:bg-zinc-950">
            {parseLog(job.log).map((e) => (
              <LogLine entry={e} />
            ))}
          </div>
        </details>
        {reply && <ChatMessage message={reply} />}
        <ChatForm action={chatAction(script.id, runId)} disabled={false} oob />
      </>,
    );
  });

  // --- runs --------------------------------------------------------------------

  app.get("/runs/:id", (c) => {
    const run = store.getRun(id(c));
    const script = run && store.getScript(run.script_id);
    if (!run || !script) return c.html(<NotFound what="Run" />, 404);
    const messages = store.listMessages(script.id, run.id);
    return page(
      c,
      store.getRepo(script.repo_id)!,
      <RunPanel
        run={run}
        script={script}
        categories={categoriesOf(script.repo_id)}
        versions={store.countVersions(script.id)}
        messages={messages}
        pendingJob={pendingIn(messages)}
      />,
    );
  });

  app.get("/runs/:id/video", (c) => streamVideo(c, store.getRun(id(c))?.video_path));

  /** Extra windows' recordings, numbered from 1 in the order the run view lists them. */
  app.get("/runs/:id/video/:n", (c) => {
    const run = store.getRun(id(c));
    return streamVideo(c, run && extraVideos(run)[Number(c.req.param("n")) - 1]?.path);
  });

  /** Streams a recording, honouring Range so the player can seek. */
  async function streamVideo(c: Context, path: string | null | undefined) {
    if (!path) return c.notFound();
    const file = Bun.file(path);
    if (!(await file.exists())) return c.notFound();
    const size = file.size;
    const headers: Record<string, string> = { "Content-Type": "video/webm", "Accept-Ranges": "bytes" };
    const range = c.req.header("Range")?.match(/^bytes=(\d*)-(\d*)$/);
    if (!range) return new Response(file, { headers: { ...headers, "Content-Length": String(size) } });
    let start = range[1] ? Number(range[1]) : size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : size - 1;
    start = Math.max(0, start);
    end = Math.min(end, size - 1);
    if (start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    return new Response(file.slice(start, end + 1), {
      status: 206,
      headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) },
    });
  }

  app.post("/repos/:id/run", async (c) => {
    const repo = store.getRepo(id(c));
    if (!repo) return c.notFound();
    const f = await c.req.parseBody({ all: true });
    const workers = Number(f.workers ?? 1) || 1;
    let scripts: Script[];
    let label: string;
    if (f.all) {
      scripts = store.listScripts(repo.id);
      label = "All scripts";
    } else if (f.notPassing) {
      scripts = notPassingScripts(store.listScripts(repo.id));
      label = "Not passing scripts";
    } else if (typeof f.category === "string" && f.category) {
      scripts = store.scriptsInCategory(repo.id, f.category);
      label = `Folder ${f.category}`;
    } else {
      const ids = [f.script_id].flat().filter(Boolean).map(Number);
      scripts = store.getScripts(ids).filter((s) => s.repo_id === repo.id);
      label = scripts.length === 1 ? `${scripts[0]!.category}/${scripts[0]!.name}` : `${scripts.length} selected scripts`;
    }
    if (scripts.length === 0) {
      return c.html(<p class="text-zinc-500">{f.notPassing ? "Every script is passing." : "Select at least one script to run."}</p>);
    }
    const batch = startBatch(store, repo, scripts, { label, workers }, batchHooks);
    c.header("HX-Push-Url", `/batches/${batch.id}`);
    c.header("HX-Trigger", "tree-changed");
    return c.html(<BatchPanel batch={batch} runs={store.listRuns(batch.id)} />);
  });

  app.get("/batches/:id", (c) => {
    const batch = store.getBatch(id(c));
    if (!batch) return c.notFound();
    if (batch.status !== "running") c.header("HX-Trigger", "tree-changed");
    return page(c, store.getRepo(batch.repo_id)!, <BatchPanel batch={batch} runs={store.listRuns(batch.id)} />);
  });

  app.post("/batches/:id/cancel", (c) => {
    cancelBatch(id(c));
    return c.body(null, 204);
  });

  app.post("/batches/:id/rerun", (c) => {
    const old = store.getBatch(id(c));
    if (!old) return c.notFound();
    const repo = store.getRepo(old.repo_id)!;
    const scripts = store.getScripts(store.listRuns(old.id).map((r) => r.script_id));
    const batch = startBatch(store, repo, scripts, { label: old.label, workers: old.workers }, batchHooks);
    c.header("HX-Push-Url", `/batches/${batch.id}`);
    c.header("HX-Trigger", "tree-changed");
    return c.html(<BatchPanel batch={batch} runs={store.listRuns(batch.id)} />);
  });

  app.get("/batches/:id/events", (c) => {
    const batchId = id(c);
    return sse(c, `batch:${batchId}`, () => {
      const batch = store.getBatch(batchId);
      if (!batch) return { events: [], finished: true };
      const rows = store.listRuns(batchId).map(oobRow);
      return {
        events: [
          ...(batch.output ? [{ event: "output", data: escapeHtml(batch.output) }] : []),
          ...(rows.length ? [{ event: "run", data: rows.join("") }] : []),
        ],
        finished: batch.status !== "running",
      };
    });
  });

  return app;
}

/**
 * Stream a bus topic as SSE: first a snapshot of persisted state, then live
 * events, then `done` once the work has finished. Subscribing and taking the
 * snapshot happen in one synchronous step, so events are neither lost nor
 * duplicated.
 */
function sse(
  c: Context,
  topic: string,
  snapshot: () => { events: BusEvent[]; finished: boolean },
) {
  return streamSSE(c, async (stream) => {
    const pending: BusEvent[] = [];
    let wake = () => {};
    let closed = false;
    const unsubscribe = bus.subscribe(topic, (e) => {
      pending.push(e);
      wake();
    });
    const snap = snapshot();
    pending.unshift(...snap.events);
    if (snap.finished) pending.push({ event: "done", data: "done" });
    stream.onAbort(() => {
      closed = true;
      wake();
    });

    const keepalive = setInterval(() => {
      pending.push({ event: "ping", data: "" });
      wake();
    }, 15_000);
    try {
      while (!closed) {
        while (pending.length) {
          const e = pending.shift()!;
          await stream.writeSSE(e);
          if (e.event === "done") {
            // Give the client time to swap the panel (which closes the EventSource).
            await new Promise((r) => setTimeout(r, 5_000));
            return;
          }
        }
        await new Promise<void>((r) => (wake = r));
      }
    } finally {
      clearInterval(keepalive);
      unsubscribe();
    }
  });
}

function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const store = createStore(openDb());
const app = createApp(store);

export default {
  port: Number(process.env.PORT) || 1234,
  idleTimeout: 255,
  fetch: app.fetch,
};
