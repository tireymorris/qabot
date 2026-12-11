import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { DATA_DIR } from "./paths.ts";

export type Repo = {
  id: number;
  name: string;
  path: string;
  base_url: string;
  created_at: string;
};

export type Script = {
  id: number;
  repo_id: number;
  category: string;
  name: string;
  description: string;
  code: string;
  claude_session_id: string | null;
  last_status: RunStatus | null;
  created_at: string;
  updated_at: string;
};

/** `generate` plans the flows; each `generate-part` is a worker writing specs for a slice of the plan. */
export type JobKind = "generate" | "generate-part" | "chat";
export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";
export type Job = {
  id: number;
  repo_id: number;
  script_id: number | null;
  kind: JobKind;
  prompt: string;
  status: JobStatus;
  log: string;
  result: string | null;
  parent_id: number | null;
  title: string | null;
  /** JSON `Plan` written by the planning phase of a `generate` job. */
  plan: string | null;
  created_at: string;
  finished_at: string | null;
};

export type BatchStatus = "running" | "done" | "failed" | "cancelled";
export type Batch = {
  id: number;
  repo_id: number;
  label: string;
  workers: number;
  status: BatchStatus;
  output: string;
  created_at: string;
  finished_at: string | null;
};

export type RunStatus =
  | "queued"
  | "running"
  | "passed"
  | "failed"
  | "timedOut"
  | "skipped"
  | "interrupted";
export type Run = {
  id: number;
  batch_id: number;
  script_id: number;
  status: RunStatus;
  duration_ms: number | null;
  error: string | null;
  video_path: string | null;
  /** JSON array of ExtraVideo: recordings of the run's other windows, e.g. a client alongside the advisor. */
  extra_video_paths: string | null;
  screenshot_path: string | null;
  /** Claude session for tweaking the script from this run's view; separate from the script's own chat. */
  claude_session_id: string | null;
  created_at: string;
};

export type Message = {
  id: number;
  script_id: number;
  role: "user" | "assistant";
  content: string;
  job_id: number | null;
  /** Set when the message belongs to a run's chat thread rather than the script's. */
  run_id: number | null;
  created_at: string;
};

export function openDb(file = `${DATA_DIR}/qabot.sqlite`): Database {
  if (file !== ":memory:") mkdirSync(DATA_DIR, { recursive: true });
  const db = new Database(file, { create: true, strict: true });
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS repos (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      path TEXT NOT NULL,
      base_url TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS scripts (
      id INTEGER PRIMARY KEY,
      repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      code TEXT NOT NULL,
      claude_session_id TEXT,
      last_status TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (repo_id, category, name)
    );
    CREATE TABLE IF NOT EXISTS script_versions (
      id INTEGER PRIMARY KEY,
      script_id INTEGER NOT NULL REFERENCES scripts(id) ON DELETE CASCADE,
      code TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS jobs (
      id INTEGER PRIMARY KEY,
      repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
      script_id INTEGER REFERENCES scripts(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      log TEXT NOT NULL DEFAULT '',
      result TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      finished_at TEXT
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY,
      script_id INTEGER NOT NULL REFERENCES scripts(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS batches (
      id INTEGER PRIMARY KEY,
      repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      workers INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      output TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      finished_at TEXT
    );
    CREATE TABLE IF NOT EXISTS runs (
      id INTEGER PRIMARY KEY,
      batch_id INTEGER NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
      script_id INTEGER NOT NULL REFERENCES scripts(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'queued',
      duration_ms INTEGER,
      error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  addColumn(db, "runs", "video_path", "TEXT");
  addColumn(db, "runs", "screenshot_path", "TEXT");
  addColumn(db, "runs", "extra_video_paths", "TEXT");
  addColumn(db, "runs", "claude_session_id", "TEXT");
  addColumn(db, "messages", "run_id", "INTEGER REFERENCES runs(id) ON DELETE CASCADE");
  addColumn(db, "jobs", "parent_id", "INTEGER REFERENCES jobs(id) ON DELETE CASCADE");
  addColumn(db, "jobs", "title", "TEXT");
  addColumn(db, "jobs", "plan", "TEXT");

  // Anything still marked running belongs to a previous process that is gone.
  db.exec(`
    UPDATE jobs SET status = 'failed', finished_at = datetime('now') WHERE status IN ('queued', 'running');
    UPDATE batches SET status = 'failed', finished_at = datetime('now') WHERE status = 'running';
    UPDATE runs SET status = 'interrupted' WHERE status IN ('queued', 'running');
  `);
  return db;
}

function addColumn(db: Database, table: string, column: string, type: string) {
  const exists = db
    .query<{ name: string }, []>(`PRAGMA table_info(${table})`)
    .all()
    .some((c) => c.name === column);
  if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}

/** A recording of a window the test opened itself, starting `offsetMs` into the main recording (null if unknown). */
export type ExtraVideo = { path: string; offsetMs: number | null };

/** Recordings of a run's extra windows, in window order. Early runs stored bare paths. */
export function extraVideos(run: Pick<Run, "extra_video_paths">): ExtraVideo[] {
  if (!run.extra_video_paths) return [];
  return (JSON.parse(run.extra_video_paths) as (string | ExtraVideo)[]).map((v) =>
    typeof v === "string" ? { path: v, offsetMs: null } : v,
  );
}

export function createStore(db: Database) {
  return {
    db,

    // repos
    listRepos: () =>
      db.query<Repo, []>("SELECT * FROM repos ORDER BY name").all(),
    getRepo: (id: number) =>
      db.query<Repo, [number]>("SELECT * FROM repos WHERE id = ?").get(id),
    createRepo: (r: Pick<Repo, "name" | "path" | "base_url">) =>
      db
        .query<Repo, [string, string, string]>(
          "INSERT INTO repos (name, path, base_url) VALUES (?, ?, ?) RETURNING *",
        )
        .get(r.name, r.path, r.base_url)!,
    updateRepo: (id: number, r: Pick<Repo, "name" | "path" | "base_url">) =>
      db
        .query(
          "UPDATE repos SET name = ?, path = ?, base_url = ? WHERE id = ?",
        )
        .run(r.name, r.path, r.base_url, id),
    deleteRepo: (id: number) =>
      db.query("DELETE FROM repos WHERE id = ?").run(id),

    // scripts
    listScripts: (repoId: number) =>
      db
        .query<Script, [number]>(
          "SELECT * FROM scripts WHERE repo_id = ? ORDER BY category, name",
        )
        .all(repoId),
    getScript: (id: number) =>
      db.query<Script, [number]>("SELECT * FROM scripts WHERE id = ?").get(id),
    getScripts: (ids: number[]) =>
      ids.length === 0
        ? []
        : db
            .query<Script, number[]>(
              `SELECT * FROM scripts WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY category, name`,
            )
            .all(...ids),
    scriptsInCategory: (repoId: number, category: string) =>
      db
        .query<Script, [number, string, string]>(
          "SELECT * FROM scripts WHERE repo_id = ? AND (category = ? OR category LIKE ? || '/%') ORDER BY category, name",
        )
        .all(repoId, category, category),

    /** Insert a script, or replace the code of the one with the same category/name. */
    upsertScript(
      repoId: number,
      s: Pick<Script, "category" | "name" | "description" | "code">,
      note: string,
    ): Script {
      const existing = db
        .query<Script, [number, string, string]>(
          "SELECT * FROM scripts WHERE repo_id = ? AND category = ? AND name = ?",
        )
        .get(repoId, s.category, s.name);
      if (existing) {
        this.updateScriptCode(existing.id, s.code, note, s.description);
        return this.getScript(existing.id)!;
      }
      const created = db
        .query<Script, [number, string, string, string, string]>(
          "INSERT INTO scripts (repo_id, category, name, description, code) VALUES (?, ?, ?, ?, ?) RETURNING *",
        )
        .get(repoId, s.category, s.name, s.description, s.code)!;
      this.addVersion(created.id, s.code, note);
      return created;
    },
    updateScriptCode(id: number, code: string, note: string, description?: string) {
      const current = this.getScript(id);
      if (!current) return;
      if (current.code === code && (description ?? current.description) === current.description) return;
      db.query(
        "UPDATE scripts SET code = ?, description = ?, updated_at = datetime('now') WHERE id = ?",
      ).run(code, description ?? current.description, id);
      if (current.code !== code) this.addVersion(id, code, note);
    },
    updateScriptMeta: (id: number, category: string, name: string) =>
      db
        .query(
          "UPDATE scripts SET category = ?, name = ?, updated_at = datetime('now') WHERE id = ?",
        )
        .run(category, name, id),
    setScriptSession: (id: number, sessionId: string | null) =>
      db
        .query("UPDATE scripts SET claude_session_id = ? WHERE id = ?")
        .run(sessionId, id),
    setScriptStatus: (id: number, status: RunStatus) =>
      db.query("UPDATE scripts SET last_status = ? WHERE id = ?").run(status, id),
    deleteScript: (id: number) =>
      db.query("DELETE FROM scripts WHERE id = ?").run(id),
    addVersion: (scriptId: number, code: string, note: string) =>
      db
        .query(
          "INSERT INTO script_versions (script_id, code, note) VALUES (?, ?, ?)",
        )
        .run(scriptId, code, note),
    countVersions: (scriptId: number) =>
      db
        .query<{ n: number }, [number]>(
          "SELECT count(*) AS n FROM script_versions WHERE script_id = ?",
        )
        .get(scriptId)!.n,

    // jobs
    createJob: (
      j: Pick<Job, "repo_id" | "script_id" | "kind" | "prompt"> &
        Partial<Pick<Job, "status" | "parent_id" | "title">>,
    ) =>
      db
        .query<Job, [number, number | null, string, string, string, number | null, string | null]>(
          "INSERT INTO jobs (repo_id, script_id, kind, prompt, status, parent_id, title) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *",
        )
        .get(j.repo_id, j.script_id, j.kind, j.prompt, j.status ?? "running", j.parent_id ?? null, j.title ?? null)!,
    listChildJobs: (parentId: number) =>
      db.query<Job, [number]>("SELECT * FROM jobs WHERE parent_id = ? ORDER BY id").all(parentId),
    setJobStatus: (id: number, status: JobStatus) =>
      db.query("UPDATE jobs SET status = ? WHERE id = ?").run(status, id),
    setJobPlan: (id: number, plan: string) =>
      db.query("UPDATE jobs SET plan = ? WHERE id = ?").run(plan, id),
    getJob: (id: number) =>
      db.query<Job, [number]>("SELECT * FROM jobs WHERE id = ?").get(id),
    listGenerateJobs: (repoId: number, limit = 10) =>
      db
        .query<Job, [number, number]>(
          "SELECT * FROM jobs WHERE repo_id = ? AND kind = 'generate' ORDER BY id DESC LIMIT ?",
        )
        .all(repoId, limit),
    appendJobLog: (id: number, text: string) =>
      db.query("UPDATE jobs SET log = log || ? WHERE id = ?").run(text, id),
    finishJob: (id: number, status: JobStatus, result: string | null) =>
      db
        .query(
          "UPDATE jobs SET status = ?, result = ?, finished_at = datetime('now') WHERE id = ?",
        )
        .run(status, result, id),

    // chat: a script's own thread (runId null) or a run's thread
    listMessages: (scriptId: number, runId: number | null = null) =>
      db
        .query<Message, [number, number | null]>(
          "SELECT * FROM messages WHERE script_id = ? AND run_id IS ? ORDER BY id",
        )
        .all(scriptId, runId),
    addMessage: (m: Pick<Message, "script_id" | "role" | "content" | "job_id"> & { run_id?: number | null }) =>
      db
        .query<Message, [number, string, string, number | null, number | null]>(
          "INSERT INTO messages (script_id, role, content, job_id, run_id) VALUES (?, ?, ?, ?, ?) RETURNING *",
        )
        .get(m.script_id, m.role, m.content, m.job_id, m.run_id ?? null)!,
    messagesForJob: (jobId: number) =>
      db
        .query<Message, [number]>("SELECT * FROM messages WHERE job_id = ? ORDER BY id")
        .all(jobId),
    setRunSession: (id: number, sessionId: string | null) =>
      db.query("UPDATE runs SET claude_session_id = ? WHERE id = ?").run(sessionId, id),

    // batches & runs
    createBatch: (b: Pick<Batch, "repo_id" | "label" | "workers">) =>
      db
        .query<Batch, [number, string, number]>(
          "INSERT INTO batches (repo_id, label, workers) VALUES (?, ?, ?) RETURNING *",
        )
        .get(b.repo_id, b.label, b.workers)!,
    getBatch: (id: number) =>
      db.query<Batch, [number]>("SELECT * FROM batches WHERE id = ?").get(id),
    listBatches: (repoId: number, limit = 15) =>
      db
        .query<Batch, [number, number]>(
          "SELECT * FROM batches WHERE repo_id = ? ORDER BY id DESC LIMIT ?",
        )
        .all(repoId, limit),
    appendBatchOutput: (id: number, text: string) =>
      db.query("UPDATE batches SET output = output || ? WHERE id = ?").run(text, id),
    finishBatch: (id: number, status: BatchStatus) =>
      db
        .query(
          "UPDATE batches SET status = ?, finished_at = datetime('now') WHERE id = ?",
        )
        .run(status, id),
    createRun: (batchId: number, scriptId: number) =>
      db
        .query<Run, [number, number]>(
          "INSERT INTO runs (batch_id, script_id) VALUES (?, ?) RETURNING *",
        )
        .get(batchId, scriptId)!,
    getRun: (id: number) =>
      db.query<Run, [number]>("SELECT * FROM runs WHERE id = ?").get(id),
    listRuns: (batchId: number) =>
      db
        .query<Run & { script_name: string; category: string }, [number]>(
          `SELECT runs.*, scripts.name AS script_name, scripts.category AS category
           FROM runs JOIN scripts ON scripts.id = runs.script_id
           WHERE batch_id = ? ORDER BY scripts.category, scripts.name`,
        )
        .all(batchId),
    recentRunsForScript: (scriptId: number, limit = 8) =>
      db
        .query<Run, [number, number]>(
          "SELECT * FROM runs WHERE script_id = ? ORDER BY id DESC LIMIT ?",
        )
        .all(scriptId, limit),
    latestRunWithVideo: (scriptId: number) =>
      db
        .query<Run, [number]>(
          "SELECT * FROM runs WHERE script_id = ? AND video_path IS NOT NULL ORDER BY id DESC LIMIT 1",
        )
        .get(scriptId),
    updateRun: (
      id: number,
      r: {
        status: RunStatus;
        duration_ms?: number | null;
        error?: string | null;
        video_path?: string | null;
        extra_video_paths?: ExtraVideo[];
        screenshot_path?: string | null;
      },
    ) =>
      db
        .query(
          "UPDATE runs SET status = ?, duration_ms = ?, error = ?, video_path = ?, extra_video_paths = ?, screenshot_path = ? WHERE id = ?",
        )
        .run(
          r.status,
          r.duration_ms ?? null,
          r.error ?? null,
          r.video_path ?? null,
          r.extra_video_paths?.length ? JSON.stringify(r.extra_video_paths) : null,
          r.screenshot_path ?? null,
          id,
        ),
  };
}

export type Store = ReturnType<typeof createStore>;
