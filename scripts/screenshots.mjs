// Retakes the README screenshots in docs/screenshots from the mock data, in WebKit (the
// engine of the macOS app). Run with `npm run screenshots`; it starts its own Vite server.

import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { webkit } from "@playwright/test";

const PORT = 5287;
const APP = `http://localhost:${PORT}/`;
const OUT = new URL("../docs/screenshots/", import.meta.url).pathname;
const VIEWPORT = { width: 1440, height: 880 };

async function waitForServer() {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(APP)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("Vite did not start");
}

/** A screenshot of `locator` with some room around it, kept inside the page. */
async function shotAround(page, locator, file, pad = 20) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`nothing to capture for ${file}`);
  const x = Math.max(0, box.x - pad);
  const y = Math.max(0, box.y - pad);
  const clip = {
    x,
    y,
    width: Math.min(VIEWPORT.width - x, box.width + pad * 2),
    height: Math.min(VIEWPORT.height - y, box.height + pad * 2),
  };
  await page.screenshot({ path: OUT + file, clip });
}

async function freshPage(browser, colorScheme = "light") {
  const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 2, colorScheme });
  await page.goto(APP);
  await page.getByTestId("thread-row").first().waitFor();
  return page;
}

const row = (page, text) => page.getByTestId("thread-row").filter({ hasText: text }).first();
const settle = (page, ms = 400) => page.waitForTimeout(ms);
const mouseAway = (page) => page.mouse.move(VIEWPORT.width - 4, VIEWPORT.height - 4);

async function main() {
  await mkdir(OUT, { recursive: true });
  const vite = spawn("npx", ["vite", "--port", String(PORT), "--strictPort", "--bypass-lock"], { stdio: "ignore" });
  try {
    await waitForServer();
    const browser = await webkit.launch();

    // Mail: pinned shelf, unified inbox and an open conversation.
    let page = await freshPage(browser);
    await row(page, "Q1 roadmap review").click();
    await mouseAway(page);
    await settle(page, 700);
    await page.screenshot({ path: OUT + "mail.png" });

    // Right-click menu.
    await row(page, "Design review: new event editor").click({ button: "right" });
    const menu = page.getByTestId("thread-menu");
    await menu.waitFor();
    await settle(page);
    await shotAround(page, menu, "menu.png", 10);
    await page.keyboard.press("Escape");

    // Link preview while hovering a link.
    await row(page, "Local-first software is having a moment").click();
    const mail = page.frameLocator('iframe[title^="The Weekly Byte #142"]');
    await mail.getByRole("link", { name: "Read the full issue" }).hover();
    await page.getByTestId("link-preview").waitFor();
    await settle(page);
    await page.screenshot({ path: OUT + "link-preview.png", clip: { x: 600, y: 520, width: 840, height: 360 } });

    // Unsubscribe.
    await page.getByTestId("message").last().getByRole("button", { name: "Unsubscribe" }).click();
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor();
    await mouseAway(page);
    await settle(page);
    await shotAround(page, dialog, "unsubscribe.png", 28);
    await page.keyboard.press("Escape");

    // Address suggestions in the composer.
    await page.keyboard.press("c");
    const composer = page.getByTestId("composer");
    await composer.getByLabel("To", { exact: true }).fill("s");
    await page.getByTestId("address-suggestions").waitFor();
    await settle(page);
    const top = await composer.boundingBox();
    await page.screenshot({
      path: OUT + "autocomplete.png",
      clip: { x: top.x - 12, y: top.y - 12, width: top.width + 24, height: 520 },
    });

    // Undo send.
    await composer.getByLabel("To", { exact: true }).press("Enter");
    await composer.getByLabel("Subject").fill("Notes from today");
    await composer.getByTestId("send").click();
    const sending = page.getByTestId("sending-toast");
    await sending.waitFor();
    await settle(page, 2300);
    await shotAround(page, sending, "undo-send.png", 24);
    await sending.getByRole("button", { name: "Undo" }).click();
    await page.close();

    // Command palette.
    page = await freshPage(browser);
    await page.keyboard.press("Meta+k");
    await page.keyboard.type("go to");
    await settle(page);
    await page.screenshot({ path: OUT + "palette.png" });
    await page.close();

    // Calendar week, then an event with a video call.
    page = await freshPage(browser);
    await page.getByRole("tab", { name: "Calendar" }).click();
    await page.getByTestId("time-grid").waitFor();
    await mouseAway(page);
    await settle(page, 700);
    await page.screenshot({ path: OUT + "calendar.png" });
    await page.locator("[data-event-key]", { hasText: "Design review" }).first().click();
    const popover = page.getByTestId("event-popover");
    await popover.waitFor();
    await mouseAway(page);
    await settle(page);
    await shotAround(page, popover, "join.png", 24);
    await page.close();

    // MCP: the settings page, then an app asking before it creates a draft.
    page = await freshPage(browser);
    await page.getByRole("button", { name: "Settings (⌘,)" }).click();
    await page.getByRole("button", { name: "MCP", exact: true }).click();
    await page.getByTestId("mcp-settings").waitFor();
    await page.getByRole("switch", { name: "Enable MCP server" }).click();
    await page.getByTestId("mcp-status").getByText("Running").waitFor();
    await mouseAway(page);
    await settle(page, 600);
    await page.screenshot({ path: OUT + "mcp-settings.png", clip: { x: 460, y: 56, width: 760, height: 824 } });
    await page.evaluate(() => window.__snailMock.mcp.ask());
    const ask = page.getByTestId("mcp-ask");
    await ask.waitFor();
    await mouseAway(page);
    await settle(page);
    await shotAround(page, ask, "mcp-ask.png", 28);
    await page.close();

    // Dark mode.
    page = await freshPage(browser, "dark");
    await page.getByTestId("pinned-card").filter({ hasText: "Your flight to Lisbon" }).click();
    await mouseAway(page);
    await settle(page, 900);
    await page.screenshot({ path: OUT + "mail-dark.png" });
    await page.close();

    await browser.close();
  } finally {
    vite.kill();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
