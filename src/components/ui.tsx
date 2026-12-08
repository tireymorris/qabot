import type { Child } from "hono/jsx";
import type { LogEntry } from "../claude.ts";

export const btn =
  "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50";
export const btnPrimary = `${btn} bg-indigo-600 text-white hover:bg-indigo-500`;
export const btnSecondary = `${btn} border border-zinc-300 bg-white text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800`;
export const btnDanger = `${btn} text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950`;
export const btnGhost = `${btn} px-2 py-1 text-zinc-600 hover:bg-zinc-200 dark:text-zinc-400 dark:hover:bg-zinc-800`;
export const input =
  "w-full rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-sm shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 dark:border-zinc-700 dark:bg-zinc-900";
export const label = "mb-1 block text-xs font-semibold uppercase tracking-wide text-zinc-500";
export const card =
  "rounded-lg border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900";

const statusStyles: Record<string, string> = {
  passed: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  done: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  failed: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  timedOut: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  running: "animate-pulse bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300",
  queued: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
  skipped: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  interrupted: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  cancelled: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
};

/** `fixed` gives every status the same width so text after it lines up in lists. */
export function Badge({ status, fixed }: { status: string; fixed?: boolean }) {
  return (
    <span
      class={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium ${fixed ? "w-24 justify-center" : ""} ${statusStyles[status] ?? statusStyles.queued}`}
    >
      {status}
    </span>
  );
}

const dotStyles: Record<string, string> = {
  passed: "bg-emerald-500",
  failed: "bg-red-500",
  timedOut: "bg-red-500",
  running: "animate-pulse bg-sky-500",
  queued: "bg-zinc-400",
  skipped: "bg-amber-500",
  interrupted: "bg-amber-500",
};

export function Dot({ status }: { status: string | null }) {
  return (
    <span
      title={status ?? "never run"}
      class={`inline-block size-2 shrink-0 rounded-full ${status ? (dotStyles[status] ?? "bg-zinc-400") : "border border-zinc-400 bg-transparent"}`}
    />
  );
}

const logStyles: Record<LogEntry["kind"], string> = {
  text: "whitespace-pre-wrap text-zinc-800 dark:text-zinc-200",
  tool: "truncate font-mono text-xs text-indigo-700 dark:text-indigo-300",
  error: "whitespace-pre-wrap font-mono text-xs text-red-600 dark:text-red-400",
  info: "text-xs italic text-zinc-500",
};

export function LogLine({ entry }: { entry: LogEntry }) {
  return <div class={`py-0.5 ${logStyles[entry.kind]}`}>{entry.text}</div>;
}

/** Scroll container that stays pinned to the bottom as children are appended (no JS). */
export function Pinned({ class: cls, children }: { class?: string; children: Child }) {
  return <div class={`flex flex-col-reverse overflow-y-auto ${cls ?? ""}`}>{children}</div>;
}

export function formatDuration(ms: number | null): string {
  if (ms == null) return "";
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

export function when(sqliteTime: string): string {
  return new Date(`${sqliteTime.replace(" ", "T")}Z`).toLocaleString();
}
