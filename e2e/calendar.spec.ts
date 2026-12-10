import { expect, test, type Page } from "@playwright/test";

// Runs against the in-browser mock backend; fixtures are built relative to today.

const HOUR_PX = 48;

async function openCalendar(page: Page) {
  await page.goto("/");
  await page.getByRole("tab", { name: "Calendar" }).click();
  await expect(page.getByTestId("time-grid")).toBeVisible();
}

const columns = (page: Page) => page.locator("[data-testid^=day-column-]");
const eventBlock = (page: Page, text: string) => page.locator("[data-event-key]", { hasText: text });

/** Clicks empty time in the first day column at `hour`. */
async function clickSlot(page: Page, hour: number) {
  await page.getByTestId("time-grid-scroll").evaluate((el, top) => (el.scrollTop = top), (hour - 3) * HOUR_PX);
  const box = (await columns(page).first().boundingBox())!;
  await page.mouse.click(box.x + 40, box.y + hour * HOUR_PX + 10);
}

test("switches between views and periods", async ({ page }) => {
  await openCalendar(page);
  const view = page.getByTestId("calendar-view");
  await expect(view).toHaveAttribute("data-view", "week");
  await expect(columns(page)).toHaveCount(7);

  await page.keyboard.press("d");
  await expect(view).toHaveAttribute("data-view", "day");
  await expect(columns(page)).toHaveCount(1);

  await page.keyboard.press("x");
  await expect(columns(page)).toHaveCount(4);

  await page.getByTestId("view-switcher").click();
  await page.getByRole("menuitem", { name: /Month/ }).click();
  await expect(page.getByTestId("month-grid")).toBeVisible();

  await page.keyboard.press("a");
  await expect(page.getByTestId("schedule-view")).toBeVisible();

  await page.keyboard.press("w");
  await expect(columns(page)).toHaveCount(7);
  const title = page.getByTestId("range-title");
  const thisWeek = (await title.textContent())!;
  await page.getByRole("button", { name: "Next (J)" }).click();
  await expect(title).not.toHaveText(thisWeek);
  await page.getByRole("button", { name: "Today" }).click();
  await expect(title).toHaveText(thisWeek);
});

test("unchecking a calendar hides its events", async ({ page }) => {
  await openCalendar(page);
  const standup = eventBlock(page, "Daily stand-up");
  await expect(standup.first()).toBeVisible();

  const toggle = page.getByRole("checkbox", { name: "Show Team Northwind" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(standup).toHaveCount(0);

  await toggle.click();
  await expect(standup.first()).toBeVisible();
});

test("quick-create adds an event to the grid", async ({ page }) => {
  await openCalendar(page);
  await page.keyboard.press("d");
  await expect(columns(page)).toHaveCount(1);

  await clickSlot(page, 21);
  const quick = page.getByTestId("quick-create");
  await expect(quick).toBeVisible();
  await quick.getByLabel("Title").fill("Planning poker");
  await quick.getByRole("button", { name: "Save" }).click();

  await expect(quick).toBeHidden();
  await expect(eventBlock(page, "Planning poker")).toBeVisible();
});

test("the full editor validates and creates an event", async ({ page }) => {
  await openCalendar(page);
  await page.keyboard.press("c");
  const editor = page.getByTestId("event-editor");
  await expect(editor).toBeVisible();
  await editor.getByLabel("Title").fill("Roadmap review");

  // An end before the start is rejected.
  const start = Number(await editor.getByLabel("Start time").inputValue());
  await editor.getByLabel("End date").fill("2000-01-01");
  await expect(editor).toContainText("The end must be after the start.");
  await expect(editor.getByRole("button", { name: "Save" })).toBeDisabled();

  await editor.getByLabel("Start time").selectOption(String(start));
  await editor.getByLabel("End date").fill(await editor.getByLabel("Start date").inputValue());
  await editor.getByLabel("End time").selectOption(String(Math.min(start + 90, 23 * 60 + 45)));
  await expect(editor.getByRole("button", { name: "Save" })).toBeEnabled();
  await editor.getByRole("button", { name: "Save" }).click();

  await expect(editor).toBeHidden();
  await expect(eventBlock(page, "Roadmap review")).toBeVisible();
});

test("opening an event shows its details", async ({ page }) => {
  await openCalendar(page);
  await eventBlock(page, "Design review").first().click();
  const popover = page.getByTestId("event-popover");
  await expect(popover).toBeVisible();
  await expect(popover.getByRole("heading", { name: /Design review: onboarding flow/ })).toBeVisible();
  await expect(popover.getByRole("link", { name: "Join video call" })).toBeVisible();
  await expect(popover).toContainText("Room 4.2 Atlas");
  await expect(popover).toContainText("4 guests");

  await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();
});

test("replying to an invitation updates the answer", async ({ page }) => {
  await openCalendar(page);
  await page.keyboard.press("d");
  await page.keyboard.press("j"); // tomorrow
  await eventBlock(page, "Product sync").first().click();
  const popover = page.getByTestId("event-popover");
  const yes = popover.getByRole("button", { name: "Yes" });
  await expect(yes).toHaveAttribute("aria-pressed", "false");
  await yes.click();
  await expect(yes).toHaveAttribute("aria-pressed", "true");
});
