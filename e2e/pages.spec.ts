import { expect, test } from "@playwright/test";

// Pages in the browser preview: the list, the dialog and the toolbar. The native webview that
// shows the page itself only exists inside the app.

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("thread-row").first()).toBeVisible();
});

test("the switch reaches Pages, which starts empty", async ({ page }) => {
  const tab = page.getByRole("tab", { name: "Pages" });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("Pin a web page")).toBeVisible();

  await page.keyboard.press("Meta+1");
  await expect(page.getByRole("tab", { name: "Mail" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Meta+3");
  await expect(tab).toHaveAttribute("aria-selected", "true");
});

test("adding, renaming and removing a page, kept across reloads", async ({ page }) => {
  await page.getByRole("tab", { name: "Pages" }).click();
  await page.getByRole("button", { name: "Add page" }).first().click();

  const dialog = page.getByRole("dialog", { name: "Add page" });
  await dialog.getByLabel("Address").fill("not a url");
  await dialog.getByRole("button", { name: "Add page" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Enter a web address");

  await dialog.getByLabel("Address").fill("claude.ai/artifact/example");
  await dialog.getByLabel("Name in the sidebar").fill("Job Applications");
  await dialog.getByRole("button", { name: "Add page" }).click();
  await expect(dialog).toHaveCount(0);

  const rows = page.getByTestId("page-row");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Job Applications");
  await expect(page.getByTestId("page-title")).toHaveText("Job Applications");
  await expect(page.getByTestId("page-host")).toContainText("https://claude.ai/artifact/example");

  // The list and the open page survive a restart.
  await page.reload();
  await page.getByRole("tab", { name: "Pages" }).click();
  await expect(page.getByTestId("page-title")).toHaveText("Job Applications");

  await rows.first().hover();
  await page.getByRole("button", { name: "Rename Job Applications" }).click();
  await page.getByLabel("Page name").fill("Jobs");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("page-title")).toHaveText("Jobs");

  await rows.first().hover();
  await page.getByRole("button", { name: "Remove Jobs" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(rows).toHaveCount(0);
  await expect(page.getByText("Pin a web page")).toBeVisible();
});
