import { expect, test, type Page } from "@playwright/test";

// Runs against the in-memory mock backend (src/lib/mock/mail.ts); every page load starts fresh.

const row = (page: Page, text: string) => page.getByTestId("thread-row").filter({ hasText: text }).first();

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("thread-row").first()).toBeVisible();
});

test("opening a conversation shows its body", async ({ page }) => {
  // Acme is pinned in the mock data, so it sits on the shelf above the list.
  await page.getByTestId("pinned-card").filter({ hasText: "Acme rollout" }).click();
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

test("pinning moves a conversation onto the pinned shelf", async ({ page }) => {
  await row(page, "Calendar sync drops events").click();
  await page.keyboard.press("p");

  const card = page
    .getByTestId("pinned-shelf")
    .getByTestId("pinned-card")
    .filter({ hasText: "Calendar sync drops events" });
  await expect(card).toBeVisible();
  await expect(page.getByTestId("thread-row").filter({ hasText: "Calendar sync drops events" })).toHaveCount(0);
  // The card opens the conversation like a row does.
  await card.click();
  await expect(page.getByTestId("thread-subject")).toContainText("Calendar sync drops events");

  await page.getByTestId("mailbox-pins").click();
  await expect(page.getByTestId("mailbox-title")).toHaveText("Pins");
  await expect(page.getByTestId("pinned-shelf")).toHaveCount(0);
  await expect(row(page, "Calendar sync drops events")).toBeVisible();
});

test("a mouse wheel over the pinned shelf scrolls it sideways", async ({ page }) => {
  for (const subject of ["Calendar sync drops events", "Dinner Saturday", "Weekly Byte"]) {
    await row(page, subject).first().click();
    await page.keyboard.press("p");
  }
  const strip = page.getByTestId("pinned-card").first().locator("..");
  const scrollLeft = () => strip.evaluate((el) => el.scrollLeft);
  await strip.hover();
  // The open pin was scrolled into view; wheeling up brings the shelf back to its start.
  await page.mouse.wheel(0, -1000);
  await expect.poll(scrollLeft).toBe(0);
  await page.mouse.wheel(0, 300);
  await expect.poll(scrollLeft).toBeGreaterThan(100);
});

test("the open conversation unfolds with actions, and the list filters", async ({ page }) => {
  const open = row(page, "Design review: new event editor");
  await open.click();
  await expect(page.getByTestId("thread-subject")).toHaveText("Design review: new event editor");
  const details = open.getByTestId("thread-row-details");
  await expect(details).toBeVisible();
  // Only the open row unfolds.
  await expect(page.getByTestId("thread-row-details")).toHaveCount(1);

  await details.getByRole("button", { name: /Reply/ }).click();
  const composer = page.getByTestId("composer");
  await expect(composer.getByLabel("Subject")).toHaveValue(/Design review: new event editor/);
  await page.keyboard.press("Escape");

  await details.getByRole("button", { name: /Delete/ }).click();
  await expect(row(page, "Design review: new event editor")).toHaveCount(0);
  await expect(page.getByTestId("toast")).toContainText("Moved to Trash");

  // Unread hides read conversations (the open one stays while it is shown).
  const read = row(page, "Photos from the weekend");
  await expect(read).toBeVisible();
  await page.getByRole("tab", { name: "Unread" }).click();
  await expect(read).toHaveCount(0);
  await expect(
    page.locator('[data-testid="thread-row"][aria-selected="false"]:not(:has([aria-label="Unread"]))'),
  ).toHaveCount(0);
  await page.getByRole("tab", { name: "All" }).click();
  await expect(read).toBeVisible();

  // The account menu keeps one account's conversations; "All accounts" shows them all again.
  const menu = page.getByTestId("account-filter");
  await expect(menu).toHaveText(/All accounts/);
  await menu.click();
  await page.getByRole("menuitemradio", { name: "northwind.dev" }).click();
  await expect(menu).toHaveText(/northwind\.dev/);
  await expect(read).toHaveCount(0);
  await expect(row(page, "Calendar sync drops events")).toBeVisible();
  await menu.click();
  await page.getByRole("menuitemradio", { name: "All accounts" }).click();
  await expect(read).toBeVisible();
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

  // It waits, with Undo, before it leaves.
  await expect(composer).toHaveCount(0);
  const sending = page.getByTestId("sending-toast");
  await expect(sending).toContainText("Sending to sam@example.com in");
  await sending.getByRole("button", { name: "Undo" }).click();
  await expect(composer).toBeVisible();
  await expect(composer.getByLabel("Subject")).toHaveValue("Snail e2e hello");

  await page.clock.install();
  await composer.getByTestId("send").click();
  await expect(sending).toBeVisible();
  await page.clock.runFor(11_000);
  await expect(sending).toHaveCount(0);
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

test("search scope narrows results to the sender, or the sender and subject", async ({ page }) => {
  const search = page.getByRole("textbox", { name: "Search mail" });
  const scopes = page.getByRole("tablist", { name: "Search in" });

  // Priya sends the roadmap thread; Figma's comment only mentions her in the body.
  await search.fill("priya");
  await search.press("Enter");
  await expect(scopes.getByRole("tab", { name: "Everywhere" })).toHaveAttribute("aria-selected", "true");
  await expect(row(page, "Design review: new event editor")).toBeVisible();

  await scopes.getByRole("tab", { name: "Sender", exact: true }).click();
  await expect(row(page, "Q1 roadmap review — draft for Thursday")).toBeVisible();
  await expect(row(page, "Design review: new event editor")).toHaveCount(0);

  // Jonas sends the checklist; Figma's notice has him only in the subject.
  await search.fill("jonas");
  await search.press("Enter");
  await expect(scopes.getByRole("tab", { name: "Sender", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(row(page, "Billing migration: cutover checklist")).toBeVisible();
  await expect(row(page, "Jonas shared")).toHaveCount(0);

  await scopes.getByRole("tab", { name: "Sender or subject" }).click();
  await expect(row(page, "Jonas shared")).toBeVisible();
  await expect(row(page, "Billing migration: cutover checklist")).toBeVisible();
});

test("clicking the sender narrows the list to their mail and keeps the conversation open", async ({ page }) => {
  await row(page, "Q1 roadmap review — draft for Thursday").click();
  await expect(page.getByTestId("thread-subject")).toHaveText("Q1 roadmap review — draft for Thursday");

  // The newest message is Priya's.
  await page.getByTestId("sender-name").filter({ hasText: "Priya Shah" }).last().click();
  await expect(page.getByTestId("sender-filter")).toContainText("Priya Shah");
  await expect(page.getByTestId("sender-status")).toContainText("priya@northwind.dev");
  await expect(page.getByTestId("mailbox-title")).toHaveText("Inbox");
  await expect(row(page, "Q1 roadmap review — draft for Thursday")).toBeVisible();
  await expect(row(page, "Design review: new event editor")).toHaveCount(0);
  await expect(page.getByTestId("thread-subject")).toHaveText("Q1 roadmap review — draft for Thursday");

  await page.getByRole("button", { name: "Show all" }).click();
  await expect(page.getByTestId("sender-filter")).toHaveCount(0);
  await expect(row(page, "Design review: new event editor")).toBeVisible();
  await expect(page.getByTestId("thread-subject")).toHaveText("Q1 roadmap review — draft for Thursday");
});

test("the recipient line opens every address of the message", async ({ page }) => {
  await row(page, "Q1 roadmap review — draft for Thursday").click();
  const toggle = page.getByTestId("recipients-toggle").last();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const details = page.getByTestId("recipient-details");
  await expect(details).toContainText("priya@northwind.dev");
  await expect(details).toContainText("To");
  await expect(details).toContainText("Date");
  await expect(details.getByText("you", { exact: true })).toBeVisible();

  await details.getByRole("button", { name: "All mail from sender" }).click();
  await expect(page.getByTestId("sender-filter")).toContainText("Priya Shah");

  await toggle.click();
  await expect(details).toHaveCount(0);
});

test("account groups in the sidebar start collapsed and remember being opened", async ({ page }) => {
  const group = page.getByRole("button", { name: "alex@northwind.dev" });
  await expect(group).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: "Receipts" })).toHaveCount(0);

  await group.click();
  await expect(group).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("button", { name: "Receipts" })).toBeVisible();

  // The choice outlives the sidebar being rebuilt, here by a reload.
  await page.reload();
  await expect(page.getByRole("button", { name: "alex@northwind.dev" })).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("button", { name: "alex.morgan@fastmail.example" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});

test("loading images keeps the message at its height while slow images arrive", async ({ page }) => {
  // A 1×1 PNG, served three seconds late, so the frame's load event waits on it.
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64",
  );
  await page.route("https://images.weeklybyte.news/**", async (route) => {
    await new Promise((r) => setTimeout(r, 3000));
    await route.fulfill({ contentType: "image/png", body: png });
  });

  await row(page, "The Weekly Byte #142").click();
  const frame = page.getByTestId("message-body").last().locator("iframe");
  await expect.poll(() => frame.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(400);
  const before = await frame.evaluate((el) => el.getBoundingClientRect().height);

  await page.getByTestId("remote-banner").getByRole("button", { name: "Load images" }).click();
  // Sample the height while the images hang: it must never collapse.
  const heights: number[] = [];
  for (let i = 0; i < 20; i++) {
    heights.push(await frame.evaluate((el) => el.getBoundingClientRect().height));
    await page.waitForTimeout(100);
  }
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(before - 1);
  await expect(page.getByTestId("remote-banner")).toHaveCount(0, { timeout: 6000 });
});

test("saves a message or the whole conversation as .eml", async ({ page }) => {
  await page.getByTestId("pinned-card").filter({ hasText: "Acme rollout" }).click();
  await expect(page.getByTestId("thread-subject")).toHaveText("Acme rollout: SSO configuration");
  const toast = page.getByTestId("toast");

  // One message, from its hover actions: named by date and subject.
  const last = page.getByTestId("message").last();
  await last.locator("header").hover();
  await last.getByRole("button", { name: "Save as .eml" }).click();
  await expect(toast).toContainText(/^Saved “\d{4}-\d\d-\d\d .*SSO configuration\.eml”/);

  // The toolbar saves every message of a longer conversation into a folder.
  await row(page, "Dinner Saturday?").click();
  await expect(page.getByTestId("thread-subject")).toHaveText("Dinner Saturday?");
  await page.getByRole("button", { name: "Save conversation as .eml (3 files)" }).click();
  await expect(toast).toContainText("Saved 3 messages to “Downloads”");
});

test("right-click opens Snail's menu with the folders inline", async ({ page }) => {
  const weekly = row(page, "The Weekly Byte #142");
  // The sender's domain has a logo, so it replaces the initials.
  await expect(weekly.getByTestId("avatar-logo")).toBeVisible();

  await weekly.click({ button: "right" });
  const menu = page.getByTestId("thread-menu");
  await expect(menu).toBeVisible();
  for (const item of ["Done", "Pin", "Trash", "Mark as read", "Save as .eml…", "Reply", "Reply all", "Forward"])
    await expect(menu.getByRole("menuitem", { name: item, exact: false }).first()).toBeVisible();
  // Only this account's folders, and not the Inbox it is already in.
  const folders = menu.getByTestId("thread-menu-folders");
  await expect(folders.getByRole("menuitem", { name: "Travel" })).toBeVisible();
  await expect(folders.getByRole("menuitem", { name: "Clients" })).toHaveCount(0);
  await expect(folders.getByRole("menuitem", { name: "Inbox" })).toHaveCount(0);

  await folders.getByRole("menuitem", { name: "Travel" }).click();
  await expect(menu).toBeHidden();
  await expect(row(page, "The Weekly Byte #142")).toHaveCount(0);
  await expect(page.getByTestId("toast")).toBeVisible();
});

test("the menu acts on the whole selection when right-clicked inside it", async ({ page }) => {
  await row(page, "Design review: new event editor").click();
  await row(page, "Calendar sync drops events").click({ modifiers: ["Meta"] });
  await expect(page.getByTestId("bulk-bar")).toContainText("2 selected");

  await row(page, "Calendar sync drops events").click({ button: "right" });
  const menu = page.getByTestId("thread-menu");
  await expect(menu).toContainText("2 conversations");
  await expect(menu.getByRole("menuitem", { name: "Save 2 as .eml…" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Reply" })).toHaveCount(0);

  await menu.getByRole("menuitem", { name: /^Pin\b/ }).click();
  const shelf = page.getByTestId("pinned-shelf");
  await expect(shelf).toContainText("Design review: new event editor");
  await expect(shelf).toContainText("Calendar sync drops events");
});

test("hovering a link in an email shows where it goes", async ({ page }) => {
  await row(page, "Local-first software is having a moment").click();
  const mail = page.frameLocator('iframe[title^="The Weekly Byte #142"]');
  const preview = page.getByTestId("link-preview");
  await expect(preview).toHaveCount(0);

  await mail.getByRole("link", { name: "Read the full issue" }).hover();
  await expect(preview).toContainText("https://weeklybyte.news/142");
  await expect(preview.locator(".font-semibold")).toHaveText("weeklybyte.news");

  await mail.getByRole("link", { name: "Unsubscribe" }).hover();
  await expect(preview).toContainText("weeklybyte.news/unsubscribe");

  // Leaving the email hides it.
  await page.getByTestId("thread-subject").hover();
  await expect(preview).toHaveCount(0);
});

test("shortcuts work on a Russian keyboard layout", async ({ page }) => {
  await row(page, "Calendar sync drops events").click();
  // On the Russian layout the key labelled P types "з".
  await page.evaluate(() =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "з", code: "KeyP", bubbles: true })),
  );
  await expect(
    page.getByTestId("pinned-shelf").getByTestId("pinned-card").filter({ hasText: "Calendar sync drops events" }),
  ).toBeVisible();
});

test("the To field suggests people you wrote to, and adds one with the keyboard", async ({ page }) => {
  await page.keyboard.press("c");
  const composer = page.getByTestId("composer");
  const to = composer.getByLabel("To", { exact: true });
  await to.fill("ja");
  const list = page.getByTestId("address-suggestions");
  await expect(list.getByRole("option").first()).toContainText("Jamie Rivera");
  await expect(list).not.toContainText("Weekly Byte");

  // Escape closes the list and keeps the composer and the text.
  await to.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(composer).toBeVisible();
  await expect(to).toHaveValue("ja");

  await to.press("m");
  await expect(list.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await to.press("Enter");
  await expect(list).toHaveCount(0);
  await expect(composer).toContainText("Jamie Rivera");
  await expect(to).toHaveValue("");
});

test("unsubscribes from a newsletter after confirming", async ({ page }) => {
  await row(page, "Local-first software is having a moment").click();
  const message = page.getByTestId("message").last();
  await message.getByRole("button", { name: "Unsubscribe" }).click();

  const dialog = page.getByRole("alertdialog", { name: "Unsubscribe from Weekly Byte?" });
  await expect(dialog).toContainText("weeklybyte.news");
  await expect(dialog).toContainText("Nothing opens in your browser");
  await dialog.getByRole("button", { name: "Unsubscribe" }).click();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("toast")).toContainText("Unsubscribed from Weekly Byte");
  await expect(message.getByTestId("unsubscribed")).toBeVisible();
  await expect(message.getByRole("button", { name: "Unsubscribe" })).toHaveCount(0);
});
