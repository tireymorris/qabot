// Batch runs import `test` from here instead of `@playwright/test` (see recordExtraWindows).
import { test as base, type BrowserContext, type Page } from "@playwright/test";

export * from "@playwright/test";

/**
 * Playwright only films contexts it creates itself, so a window a spec opens with
 * `browser.newContext()` (e.g. a client alongside an advisor) is missing from the run.
 * While each test runs, this makes `browser.newContext()` record too, then saves each
 * of those pages as `video-window-<n>.webm` and attaches it like Playwright's own videos.
 * Each page's recording starts when the page opens, so a `qabot-window` attachment
 * records that moment relative to the main page's recording, for playing them in sync.
 */
export const test = base.extend<{ _qabotRecordExtraWindows: void }>({
  _qabotRecordExtraWindows: [
    // Depends on `page` so the main context exists before newContext is wrapped.
    async ({ browser, page: _page, video }, use, testInfo) => {
      const mode = typeof video === "string" ? video : video.mode;
      if (mode === "off") return use();
      const size = typeof video === "string" ? undefined : video.size;
      // The main page was opened just before this fixture, so its recording started about now.
      const start = Date.now();
      const original = browser.newContext;
      const recorded: { context: BrowserContext; pages: { page: Page; offsetMs: number }[] }[] = [];
      browser.newContext = async (options = {}) => {
        const context = await original.call(browser, {
          recordVideo: { dir: testInfo.outputPath("extra-windows"), size },
          ...options,
        });
        const entry = { context, pages: [] as { page: Page; offsetMs: number }[] };
        context.on("page", (page) => entry.pages.push({ page, offsetMs: Date.now() - start }));
        recorded.push(entry);
        return context;
      };
      try {
        await use();
      } finally {
        // The browser is shared by every test in the worker.
        browser.newContext = original;
      }
      let n = 0;
      for (const { context, pages } of recorded) {
        await context.close().catch(() => {});
        for (const { page, offsetMs } of pages) {
          const v = page.video();
          if (!v) continue;
          const path = testInfo.outputPath(`video-window-${++n}.webm`);
          try {
            await v.saveAs(path);
            await v.delete();
            testInfo.attachments.push({ name: "video", path, contentType: "video/webm" });
            testInfo.attachments.push({
              name: "qabot-window",
              contentType: "application/json",
              body: Buffer.from(JSON.stringify({ path, offsetMs })),
            });
          } catch {
            // The page never rendered a frame; nothing to keep.
          }
        }
      }
    },
    { auto: true },
  ],
});
