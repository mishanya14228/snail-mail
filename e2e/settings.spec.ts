import { expect, test, type Page } from "@playwright/test";

// Runs against the in-memory mock backend (src/lib/mock/accounts.ts); every page load starts fresh.

async function openSettings(page: Page, tab?: "Accounts" | "General") {
  await page.goto("/");
  await page.getByRole("button", { name: "Settings (⌘,)" }).click();
  if (tab) await page.getByRole("button", { name: tab, exact: true }).click();
}

const accountItem = (page: Page, email: string) => page.getByTestId("account-item").filter({ hasText: email });

test("Google: set up the OAuth client, cancel a sign-in, then sign in", async ({ page }) => {
  await openSettings(page, "Accounts");
  await page.getByTestId("add-account-button").click();
  await page.getByTestId("add-google").click();

  // No client yet: the setup panel comes first, and the backend rejects a malformed ID.
  const setup = page.getByTestId("google-client-setup");
  await expect(setup).toContainText("Desktop app");
  await page.getByTestId("google-client-id").fill("not-a-client-id");
  await setup.getByRole("button", { name: "Save client" }).click();
  await expect(setup.getByRole("alert")).toContainText("apps.googleusercontent.com");

  await page.getByTestId("google-client-id").fill("1234-abc.apps.googleusercontent.com");
  await page.getByTestId("google-client-secret").fill("GOCSPX-test");
  await setup.getByRole("button", { name: "Save client" }).click();

  // Cancelling leaves no error behind.
  await page.getByTestId("google-sign-in-button").click();
  const waiting = page.getByTestId("google-waiting");
  await expect(waiting).toContainText("Finish signing in in your browser");
  await waiting.getByRole("button", { name: "Cancel" }).click();
  await expect(waiting).toHaveCount(0);
  await expect(page.getByTestId("google-error")).toHaveCount(0);
  await expect(page.getByTestId("google-sign-in-button")).toBeVisible();

  await page.getByTestId("google-sign-in-button").click();
  await expect(page.getByTestId("google-waiting")).toBeVisible();
  // The mock browser round trip takes ~1.5 s; then the new account is listed and expanded.
  const added = accountItem(page, "sam.lee@example-workspace.dev");
  await expect(added).toBeVisible({ timeout: 5_000 });
  await expect(added.getByTestId("account-details")).toBeVisible();
  await expect(added.getByRole("switch", { name: "Show calendars" })).toHaveAttribute("aria-checked", "true");

  // The client can be changed later.
  await expect(page.getByTestId("google-client-group")).toContainText("1234-abc");
});

test("IMAP: detect servers, test the connection and add the account", async ({ page }) => {
  await openSettings(page, "Accounts");
  await page.getByTestId("add-account-button").click();
  await page.getByTestId("add-imap").click();

  await page.getByTestId("imap-email").fill("jo@fastmail.com");
  await page.getByTestId("imap-name").fill("Jo Park");
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page.getByTestId("imap-source")).toContainText("Mozilla");
  await expect(page.getByLabel("IMAP server")).toHaveValue("imap.fastmail.com");
  await expect(page.getByLabel("SMTP port")).toHaveValue("587");
  await expect(page.getByLabel("SMTP security")).toHaveValue("starttls");

  // Switching security moves a default port along with it.
  await page.getByLabel("SMTP security").selectOption("tls");
  await expect(page.getByLabel("SMTP port")).toHaveValue("465");

  await page.getByTestId("imap-password").fill("wrong");
  await page.getByRole("button", { name: "Test connection" }).click();
  const result = page.getByTestId("imap-test-result");
  await expect(result).toContainText("IMAP: Authentication failed");

  await page.getByTestId("imap-password").fill("app-password-1");
  await page.getByRole("button", { name: "Test connection" }).click();
  await expect(result).toContainText("IMAP: connected and signed in");
  await expect(result).toContainText("SMTP: connected and signed in");

  await page.getByRole("button", { name: "Add account" }).click();
  const added = accountItem(page, "jo@fastmail.com");
  await expect(added).toBeVisible();
  await expect(added).toContainText("Jo Park");
  await expect(added.getByTestId("account-details")).toContainText("imap.fastmail.com:993");
});

test("IMAP: a Google-hosted address suggests Google sign-in", async ({ page }) => {
  await openSettings(page, "Accounts");
  await page.getByTestId("add-account-button").click();
  await page.getByTestId("add-imap").click();
  await page.getByTestId("imap-email").fill("someone@gmail.com");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Use Google sign-in" }).click();
  await expect(page.getByTestId("google-client-setup")).toBeVisible();
});

test("settings changes stick", async ({ page }) => {
  await openSettings(page, "General");
  const reminders = page.getByRole("switch", { name: "Event reminders" });
  await expect(reminders).toHaveAttribute("aria-checked", "true");
  await reminders.click();
  await expect(reminders).toHaveAttribute("aria-checked", "false");

  await page.getByRole("radio", { name: "Sunday" }).click();
  await page.locator("#poll-minutes").selectOption("15");
  await expect(page.locator("#mail-sound")).toHaveValue("default");
  await page.locator("#mail-sound").selectOption("Glass");
  await page.getByRole("button", { name: "Play mail sound" }).click();

  // Leave and come back: the values come from the backend again.
  await page.getByRole("button", { name: "Accounts", exact: true }).click();
  await page.getByRole("button", { name: "General", exact: true }).click();
  await expect(page.getByRole("switch", { name: "Event reminders" })).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("radio", { name: "Sunday" })).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("#poll-minutes")).toHaveValue("15");
  await expect(page.locator("#mail-sound")).toHaveValue("Glass");

  // Per-account toggle.
  await page.getByRole("button", { name: "Accounts", exact: true }).click();
  const work = accountItem(page, "alex@northwind.dev");
  await work.getByTestId("account-toggle").click();
  const notify = work.getByRole("switch", { name: "Notify about new mail" });
  await notify.click();
  await expect(notify).toHaveAttribute("aria-checked", "false");

  // Download all mail: on by default with its progress, and can be turned off.
  const fullSync = work.getByRole("switch", { name: "Download all mail" });
  await expect(fullSync).toHaveAttribute("aria-checked", "true");
  await expect(work.getByTestId("mail-download-status")).toHaveText("All mail is on this Mac.");
  await fullSync.click();
  await expect(fullSync).toHaveAttribute("aria-checked", "false");
  await expect(work.getByTestId("account-details")).toContainText("older ones load as you scroll");
});

test("removing accounts, down to the empty state", async ({ page }) => {
  await openSettings(page, "Accounts");
  const personal = accountItem(page, "alex.morgan@fastmail.example");
  await personal.getByTestId("account-toggle").click();
  await personal.getByTestId("remove-account").click();

  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Nothing changes on the server");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(personal).toBeVisible();

  await personal.getByTestId("remove-account").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove account" }).click();
  await expect(personal).toHaveCount(0);

  const work = accountItem(page, "alex@northwind.dev");
  await work.getByTestId("account-toggle").click();
  await work.getByTestId("remove-account").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove account" }).click();

  // With no accounts left, the tab offers to add one, and Mail says so too.
  await expect(page.getByRole("heading", { name: "Add your first account" })).toBeVisible();
  await page.keyboard.press("Escape");
  const empty = page.getByTestId("no-accounts");
  await expect(empty).toContainText("Your mail will appear here");
  await empty.getByTestId("no-accounts-add").click();
  await expect(page.getByTestId("add-google")).toBeVisible();
});
