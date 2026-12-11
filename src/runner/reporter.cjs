// Playwright reporter that emits one machine-readable line per test event so
// qabot can update run rows live while the batch is still going.
const PREFIX = "@@QABOT@@";

const emit = (payload) => process.stdout.write(`${PREFIX}${JSON.stringify(payload)}\n`);

const stripAnsi = (s) => (s ?? "").replace(/\u001b\[[0-9;]*m/g, "");

class QabotReporter {
  printsToStdio() {
    return false;
  }

  onTestBegin(test) {
    emit({ type: "begin", file: test.location.file });
  }

  onTestEnd(test, result) {
    const error = result.errors.length
      ? result.errors
          .map((e) => stripAnsi([e.message, e.snippet].filter(Boolean).join("\n\n")))
          .join("\n\n---\n\n")
      : null;
    const attachment = (name) => result.attachments.find((a) => a.name === name && a.path)?.path ?? null;
    // A test that opens extra pages gets one video per page (video.webm,
    // video-1.webm, video-window-1.webm, …), attached in no useful order.
    // video.webm is the `page` fixture's, i.e. the main flow.
    const videos = result.attachments.filter((a) => a.name === "video" && a.path).map((a) => a.path);
    const video = videos.find((p) => /[\\/]video\.webm$/.test(p)) ?? videos[0] ?? null;
    // Extra windows' start times (see src/runner/fixtures.ts), keyed by video path.
    const offsets = new Map(
      result.attachments
        .filter((a) => a.name === "qabot-window" && a.body)
        .map((a) => JSON.parse(a.body.toString()))
        .map((w) => [w.path, w.offsetMs]),
    );
    const extraVideos = videos
      .filter((p) => p !== video)
      .sort()
      .map((path) => ({ path, offsetMs: offsets.get(path) ?? null }));
    emit({
      type: "end",
      file: test.location.file,
      status: result.status,
      duration: result.duration,
      error,
      video,
      extraVideos,
      screenshot: attachment("screenshot"),
    });
  }
}

module.exports = QabotReporter;
