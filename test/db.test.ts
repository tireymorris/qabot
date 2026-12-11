import { describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore, extraVideos, openDb } from "../src/db.ts";

const setup = () => {
  const store = createStore(openDb(":memory:"));
  const repo = store.createRepo({ name: "demo", path: "/tmp", base_url: "http://localhost:3000" });
  return { store, repo };
};

describe("store", () => {
  it("upserts scripts by category and name, versioning code changes", () => {
    const { store, repo } = setup();
    const a = store.upsertScript(repo.id, { category: "auth", name: "login", description: "d", code: "v1" }, "gen");
    const b = store.upsertScript(repo.id, { category: "auth", name: "login", description: "d", code: "v2" }, "gen");
    expect(b.id).toBe(a.id);
    expect(b.code).toBe("v2");
    expect(store.countVersions(a.id)).toBe(2);
  });

  it("does not add a version when code is unchanged", () => {
    const { store, repo } = setup();
    const s = store.upsertScript(repo.id, { category: "x", name: "y", description: "", code: "same" }, "gen");
    store.updateScriptCode(s.id, "same", "manual edit");
    expect(store.countVersions(s.id)).toBe(1);
  });

  it("selects a folder including its subfolders but not lookalike prefixes", () => {
    const { store, repo } = setup();
    for (const category of ["auth", "auth/oauth", "authz", "cart"]) {
      store.upsertScript(repo.id, { category, name: "t", description: "", code: "" }, "gen");
    }
    expect(store.scriptsInCategory(repo.id, "auth").map((s) => s.category)).toEqual(["auth", "auth/oauth"]);
  });

  it("marks work left running by a previous process as interrupted", () => {
    const file = join(mkdtempSync(join(tmpdir(), "qabot-db-")), "q.sqlite");
    const store = createStore(openDb(file));
    const repo = store.createRepo({ name: "demo", path: "/tmp", base_url: "http://x" });
    const s = store.upsertScript(repo.id, { category: "a", name: "b", description: "", code: "" }, "gen");
    const batch = store.createBatch({ repo_id: repo.id, label: "l", workers: 1 });
    const run = store.createRun(batch.id, s.id);
    store.db.close();

    const reopened = createStore(openDb(file));
    expect(reopened.getRun(run.id)!.status).toBe("interrupted");
    expect(reopened.getBatch(batch.id)!.status).toBe("failed");
  });
  it("keeps a run's chat thread separate from the script's own thread", () => {
    const { store, repo } = setup();
    const s = store.upsertScript(repo.id, { category: "a", name: "b", description: "", code: "" }, "gen");
    const run = store.createRun(store.createBatch({ repo_id: repo.id, label: "l", workers: 1 }).id, s.id);
    store.addMessage({ script_id: s.id, role: "user", content: "script thread", job_id: null });
    store.addMessage({ script_id: s.id, role: "user", content: "run thread", job_id: null, run_id: run.id });
    expect(store.listMessages(s.id).map((m) => m.content)).toEqual(["script thread"]);
    expect(store.listMessages(s.id, run.id).map((m) => m.content)).toEqual(["run thread"]);
  });

  it("finds the latest run that has a video", () => {
    const { store, repo } = setup();
    const s = store.upsertScript(repo.id, { category: "a", name: "b", description: "", code: "" }, "gen");
    const batch = store.createBatch({ repo_id: repo.id, label: "l", workers: 1 });
    const withVideo = store.createRun(batch.id, s.id);
    store.updateRun(withVideo.id, { status: "passed", video_path: "/v.webm" });
    store.createRun(batch.id, s.id); // newer, still queued, no video
    expect(store.latestRunWithVideo(s.id)?.id).toBe(withVideo.id);
  });

  it("keeps a run's extra window recordings in order", () => {
    const { store, repo } = setup();
    const s = store.upsertScript(repo.id, { category: "a", name: "b", description: "", code: "" }, "gen");
    const batch = store.createBatch({ repo_id: repo.id, label: "l", workers: 1 });
    const run = store.createRun(batch.id, s.id);
    expect(extraVideos(store.getRun(run.id)!)).toEqual([]);
    const windows = [
      { path: "/w1.webm", offsetMs: 1200 },
      { path: "/w2.webm", offsetMs: null },
    ];
    store.updateRun(run.id, { status: "passed", video_path: "/v.webm", extra_video_paths: windows });
    expect(extraVideos(store.getRun(run.id)!)).toEqual(windows);
  });

  it("reads extra recordings stored as bare paths, with unknown start times", () => {
    expect(extraVideos({ extra_video_paths: JSON.stringify(["/w1.webm"]) })).toEqual([{ path: "/w1.webm", offsetMs: null }]);
  });
});
