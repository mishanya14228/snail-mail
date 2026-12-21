import { expect, test, type Page } from "@playwright/test";

// Settings › MCP and the approval prompt, against the mock backend (src/lib/mock/mcp.ts).

async function openMcp(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Settings (⌘,)" }).click();
  await page.getByRole("button", { name: "MCP", exact: true }).click();
  await expect(page.getByTestId("mcp-settings")).toBeVisible();
}

const tool = (page: Page, id: string) => page.locator(`[data-tool="${id}"]`);

test("turn the server on, set tool levels and copy the setup", async ({ page }) => {
  await openMcp(page);
  const status = page.getByTestId("mcp-status");
  await expect(status).toContainText("Off");

  await page.getByRole("switch", { name: "Enable MCP server" }).click();
  await expect(status).toContainText("Running · 1 app connected");
  await expect(status).toContainText("Claude Code");

  // Defaults: reading is allowed, changes ask, sending is off.
  await expect(tool(page, "search_mail").getByRole("radio", { name: "Allow" })).toHaveAttribute("aria-checked", "true");
  await expect(tool(page, "trash_threads").getByRole("radio", { name: "Ask" })).toHaveAttribute("aria-checked", "true");
  await expect(tool(page, "send_message").getByRole("radio", { name: "Off" })).toHaveAttribute("aria-checked", "true");

  await tool(page, "send_message").getByRole("radio", { name: "Allow" }).click();
  await expect(page.getByTestId("mcp-send-warning")).toBeVisible();
  await page.getByRole("button", { name: "Reset to defaults" }).click();
  await expect(page.getByTestId("mcp-send-warning")).toHaveCount(0);

  // Hiding an account is saved and stays after leaving the tab.
  await page.getByRole("switch", { name: "Share alex.morgan@fastmail.example" }).click();
  await page.getByRole("button", { name: "General", exact: true }).click();
  await page.getByRole("button", { name: "MCP", exact: true }).click();
  await expect(page.getByRole("switch", { name: "Share alex.morgan@fastmail.example" })).toHaveAttribute(
    "aria-checked",
    "false",
  );

  const snippet = page.getByTestId("mcp-snippet");
  await expect(snippet).toHaveText(
    "claude mcp add --scope user snail -- /Applications/Snail.app/Contents/MacOS/snail mcp",
  );
  await page.getByRole("tab", { name: "Claude Desktop" }).click();
  await expect(snippet).toContainText('"command": "/Applications/Snail.app/Contents/MacOS/snail"');

  await expect(page.getByTestId("mcp-activity")).toContainText("Blocked · tool is off");
});

test("an Ask tool waits for the user's answer", async ({ page }) => {
  await openMcp(page);
  await page.getByRole("switch", { name: "Enable MCP server" }).click();

  await page.evaluate(() => (window as unknown as { __snailMock: { mcp: { ask: () => void } } }).__snailMock.mcp.ask());
  const dialog = page.getByTestId("mcp-ask");
  await expect(dialog).toContainText("Claude Code wants to create a draft");
  await expect(dialog).toContainText("Lena Fischer <lena.fischer@acme-corp.example>");
  await expect(dialog).toContainText("switch the test tenant on Thursday");

  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Allow" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(tool(page, "create_draft").getByRole("radio", { name: "Allow" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(page.getByTestId("mcp-activity")).toContainText("Asked · allowed");

  // Escape declines.
  await page.evaluate(() => (window as unknown as { __snailMock: { mcp: { ask: () => void } } }).__snailMock.mcp.ask());
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("mcp-activity").getByText("Denied").first()).toBeVisible();
  // Settings stayed open: Escape went to the prompt only.
  await expect(page.getByTestId("mcp-settings")).toBeVisible();
});
