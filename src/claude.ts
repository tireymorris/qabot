import type { Subprocess } from "bun";
import { childPath } from "./paths.ts";
import { eachLine } from "./runner/lines.ts";

export type LogEntry = { kind: "text" | "tool" | "error" | "info"; text: string };

export type ClaudeOptions = {
  cwd: string;
  prompt: string;
  addDirs: string[];
  allowedTools: string[];
  resume?: string | null;
  env?: Record<string, string>;
};

export type ClaudeResult = { ok: boolean; result: string; sessionId: string | null };

const CLAUDE_BIN = process.env.QABOT_CLAUDE_BIN ?? "claude";
const MODEL = process.env.QABOT_MODEL;

/** Shared by every job: the playwright tools, plus read access for source discovery. */
export const baseTools = [
  "Skill",
  "Read",
  "Glob",
  "Grep",
  "Bash(playwright-cli:*)",
  "Bash(playwright test:*)",
  "Bash(ls:*)",
  "Bash(cat:*)",
];

/** Edit/Write limited to one absolute directory (`//` marks an absolute path in permission rules). */
export const editToolsFor = (dir: string) => [`Edit(/${dir}/**)`, `Write(/${dir}/**)`];

export function runClaude(
  opts: ClaudeOptions,
  onEntry: (e: LogEntry) => void,
  onProc?: (p: Subprocess) => void,
): Promise<ClaudeResult> {
  const args = [
    CLAUDE_BIN,
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--allowedTools",
    opts.allowedTools.join(","),
  ];
  for (const d of opts.addDirs) args.push("--add-dir", d);
  if (opts.resume) args.push("--resume", opts.resume);
  if (MODEL) args.push("--model", MODEL);

  const proc = Bun.spawn(args, {
    cwd: opts.cwd,
    env: { ...process.env, PATH: childPath(), ...opts.env },
    stdin: new Blob([opts.prompt]),
    stdout: "pipe",
    stderr: "pipe",
  });
  onProc?.(proc);

  let sessionId: string | null = opts.resume ?? null;
  let result: string | null = null;
  let isError = false;
  const stderr: string[] = [];

  const handle = (line: string) => {
    if (!line.trim()) return;
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      onEntry({ kind: "info", text: line });
      return;
    }
    if (msg.session_id) sessionId = msg.session_id;
    if (msg.type === "system" && msg.subtype === "init") {
      onEntry({ kind: "info", text: `claude session ${msg.session_id} · ${msg.model ?? ""}` });
    } else if (msg.type === "assistant") {
      for (const block of msg.message?.content ?? []) {
        if (block.type === "text" && block.text.trim()) onEntry({ kind: "text", text: block.text.trim() });
        if (block.type === "tool_use") onEntry({ kind: "tool", text: describeTool(block.name, block.input) });
      }
    } else if (msg.type === "user") {
      for (const block of msg.message?.content ?? []) {
        if (block.type === "tool_result" && block.is_error) {
          onEntry({ kind: "error", text: truncate(toolResultText(block.content), 600) });
        }
      }
    } else if (msg.type === "result") {
      result = typeof msg.result === "string" ? msg.result : "";
      isError = Boolean(msg.is_error) || msg.subtype !== "success";
      onEntry({ kind: "info", text: describeResult(msg) });
    }
  };

  return (async () => {
    const streams = Promise.all([
      eachLine(proc.stdout, handle),
      eachLine(proc.stderr, (l) => {
        if (l.trim()) stderr.push(l);
      }),
    ]);
    const code = await proc.exited;
    // Claude may leave a background process (e.g. a dev server it started) holding
    // our pipes open, so finish when Claude exits rather than when the pipes close.
    await Promise.race([streams, Bun.sleep(2_000)]);
    if (stderr.length) onEntry({ kind: "error", text: truncate(stderr.join("\n"), 2000) });
    const ok = code === 0 && result !== null && !isError;
    return {
      ok,
      result: result ?? (stderr.join("\n") || `claude exited with code ${code}`),
      sessionId,
    };
  })();
}

/** "finished in 5m 43s · 42 turns · 1.2M tokens in (1.1M cached) · 35k out" */
export function describeResult(msg: {
  duration_ms?: number;
  num_turns?: number;
  usage?: {
    input_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
    output_tokens?: number;
  };
}): string {
  const parts = [`finished in ${formatSeconds(Math.round((msg.duration_ms ?? 0) / 1000))}`];
  if (msg.num_turns) parts.push(`${msg.num_turns} turn${msg.num_turns === 1 ? "" : "s"}`);
  const u = msg.usage;
  if (u) {
    const cached = u.cache_read_input_tokens ?? 0;
    const input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + cached;
    parts.push(`${compact(input)} tokens in${cached ? ` (${compact(cached)} cached)` : ""}`);
    parts.push(`${compact(u.output_tokens ?? 0)} out`);
  }
  return parts.join(" · ");
}

const formatSeconds = (s: number) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`);

const compact = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);

function describeTool(name: string, input: any): string {
  if (!input) return name;
  if (name === "Bash") return `$ ${input.command}`;
  if (input.file_path) return `${name} ${input.file_path}`;
  if (input.pattern) return `${name} ${input.pattern}${input.path ? ` in ${input.path}` : ""}`;
  if (name === "Skill") return `Skill ${input.skill ?? input.command ?? ""}`;
  return `${name} ${truncate(JSON.stringify(input), 200)}`;
}

function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c: any) => c.text ?? "").join("\n");
  return JSON.stringify(content);
}

const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
