import { defineConfig, devices } from "@playwright/test";

// UI smoke tests run the frontend in a plain browser against the mock backend (src/lib/mock).
// WebKit is the engine closest to the macOS webview Tauri uses, but Playwright's WebKit builds
// need a recent macOS; on older systems run Chromium: `npm run e2e -- --project=chromium`.
const port = Number(process.env.E2E_PORT ?? 1450);
const viewport = { width: 1320, height: 860 };

export default defineConfig({
  testDir: "e2e",
  outputDir: "test-results",
  timeout: 30_000,
  fullyParallel: true,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${port}`,
    viewport: { width: 1320, height: 860 },
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport } },
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport } },
  ],
  webServer: {
    // --bypass-lock: Vite allows one dev server per project unless told otherwise, and
    // `npm run dev` or `tauri dev` may already be running.
    command: `npx vite --port ${port} --strictPort --bypass-lock`,
    url: `http://localhost:${port}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
