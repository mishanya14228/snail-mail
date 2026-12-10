import { expect, test, type Page } from "@playwright/test";

// Runs against the in-memory mock backend (src/lib/mock/mail.ts); every page load starts fresh.

const row = (page: Page, text: string) => page.getByTestId("thread-row").filter({ hasText: text }).first();

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("thread-row").first()).toBeVisible();
});

test("opening a conversation shows its body", async ({ page }) => {
  await row(page, "Acme rollout").click();
  await expect(page.getByTestId("thread-subject")).toHaveText("Acme rollout: SSO configuration");
  const body = page.getByTestId("message-body").last().frameLocator("iframe");
  await expect(body.getByText("finished the SAML setup")).toBeVisible();
});

test("E marks done and Undo restores", async ({ page }) => {
  await row(page, "Design review: new event editor").click();
  await expect(page.getByTestId("thread-subject")).toHaveText("Design review: new event editor");

  await page.keyboard.press("e");
  await expect(row(page, "Design review: new event editor")).toHaveCount(0);
  const toast = page.getByTestId("toast");
  await expect(toast).toContainText("Marked as done");
  // Selection moved on to the next conversation.
  await expect(page.getByTestId("thread-subject")).not.toHaveText("Design review: new event editor");

  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(row(page, "Design review: new event editor")).toBeVisible();
});

test("pinning moves a conversation into Pinned", async ({ page }) => {
  const github = row(page, "Calendar sync drops events");
  await github.click();
  await page.keyboard.press("d");

  const pinnedHeader = page.getByTestId("section-header").filter({ hasText: /pinned/i });
  const todayHeader = page.getByTestId("section-header").filter({ hasText: /today/i });
  await expect(github).toContainText("Calendar sync drops events");
  await expect
    .poll(async () => {
      const [r, p, t] = await Promise.all([github.boundingBox(), pinnedHeader.boundingBox(), todayHeader.boundingBox()]);
      return !!r && !!p && !!t && r.y > p.y && r.y < t.y;
    })
    .toBe(true);

  await page.getByTestId("mailbox-pins").click();
  await expect(page.getByTestId("mailbox-title")).toHaveText("Pins");
  await expect(row(page, "Calendar sync drops events")).toBeVisible();
});

test("compose and send a message", async ({ page }) => {
  await page.keyboard.press("c");
  const composer = page.getByTestId("composer");
  await expect(composer).toBeVisible();

  await composer.getByLabel("To", { exact: true }).fill("sam@example.com");
  await composer.getByLabel("To", { exact: true }).press("Enter");
  await composer.getByLabel("Subject").fill("Snail e2e hello");
  await composer.getByLabel("Message body").click();
  await page.keyboard.type("Sent from the end-to-end test.");
  await composer.getByTestId("send").click();

  await expect(composer).toHaveCount(0);
  await expect(page.getByTestId("toast")).toContainText("Message sent");

  await page.getByTestId("mailbox-sent").click();
  await expect(page.getByTestId("mailbox-title")).toHaveText("Sent");
  await expect(row(page, "Snail e2e hello")).toBeVisible();
});

test("⌘K palette runs Go to Sent", async ({ page }) => {
  await page.keyboard.press("Meta+k");
  const input = page.locator("[cmdk-input]");
  await expect(input).toBeVisible();
  await input.fill("go to sent");
  await page.keyboard.press("Enter");
  await expect(input).toHaveCount(0);
  await expect(page.getByTestId("mailbox-title")).toHaveText("Sent");
});
