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
  await expect(popover.getByRole("link", { name: "Join Google Meet" })).toBeVisible();
  await expect(popover.getByRole("button", { name: "Copy link" })).toBeVisible();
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

test("searches event titles and lists matches like the schedule", async ({ page }) => {
  await openCalendar(page);
  await page.keyboard.press("/");
  const input = page.getByTestId("event-search-input");
  await expect(input).toBeFocused();
  const results = page.getByTestId("event-search");
  await expect(results).toContainText("Type to search event titles.");

  // Case is ignored; titles that only mention the word elsewhere do not match.
  await input.fill("SYNC");
  await expect(page.getByTestId("event-search-count")).toHaveText(/^2 events with “SYNC” in the title/);
  await expect(results.locator("mark")).toHaveText(["sync", "sync"]);
  await expect(page.getByTestId("event-search-upcoming")).toContainText("Product sync");

  // A past event sits under Past.
  await input.fill("quarterly");
  await expect(page.getByTestId("event-search-past")).toContainText("Quarterly review");
  await expect(page.getByTestId("event-search-upcoming")).toHaveCount(0);

  // A result opens the event popover.
  await results.locator("[data-event-key]", { hasText: "Quarterly review" }).click();
  const popover = page.getByTestId("event-popover");
  await expect(popover.getByRole("heading", { name: /Quarterly review/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);

  await input.fill("no such meeting");
  await expect(results).toContainText("No events with “no such meeting” in the title");

  // Escape leaves search and brings the week back.
  await input.press("Escape");
  await expect(results).toHaveCount(0);
  await expect(page.getByTestId("time-grid")).toBeVisible();

  // The toolbar button opens it again with an empty field.
  await page.getByRole("button", { name: "Search events (/)" }).click();
  await expect(input).toHaveValue("");
});

test("the schedule loads earlier days when scrolled up, and Today goes back", async ({ page }) => {
  await openCalendar(page);
  await page.keyboard.press("a");
  const list = page.getByTestId("schedule-view");
  await expect(list).toBeVisible();
  const key = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const today = page.getByTestId(`schedule-day-${key(new Date())}`);
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);

  // Earlier days are loaded above, but the list still opens on today.
  await expect(page.getByTestId(`schedule-day-${key(yesterday)}`)).toBeAttached();
  const topOf = async () => (await today.boundingBox())!.y - (await list.boundingBox())!.y;
  await expect.poll(topOf).toBeLessThan(40);
  await expect(page.getByText("Retro")).not.toBeInViewport();

  await list.evaluate((el) => el.scrollBy(0, -300));
  await expect(page.getByText("Retro")).toBeInViewport();
  // Keep scrolling: a month further back arrives without the view jumping to it.
  await list.evaluate((el) => (el.scrollTop = 0));
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(200);

  await page.getByRole("button", { name: "Today" }).click();
  await expect.poll(topOf).toBeLessThan(40);
});

test("the schedule renders only the days in view", async ({ page }) => {
  await openCalendar(page);
  await page.keyboard.press("a");
  const list = page.getByTestId("schedule-view");
  await expect(list).toBeVisible();
  const rendered = page.locator("[data-day]");
  await expect.poll(() => rendered.count()).toBeGreaterThan(3);
  // Two months of daily stand-ups ahead and behind, yet only a screenful (plus overscan) is in the page.
  await expect.poll(() => rendered.count()).toBeLessThan(30);

  // Far down the list, Today brings today back even though it is no longer rendered.
  for (let i = 0; i < 8; i++) await list.evaluate((el) => el.scrollBy(0, 2500));
  const key = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const today = page.locator(`[data-day="${key(new Date())}"]`);
  await expect(today).toHaveCount(0);
  await page.getByRole("button", { name: "Today" }).click();
  await expect.poll(async () => (await today.boundingBox())!.y - (await list.boundingBox())!.y).toBeLessThan(40);
});

test("scrolling up goes past a year, then stops at a year with no events", async ({ page }) => {
  await openCalendar(page);
  await page.keyboard.press("a");
  const list = page.getByTestId("schedule-view");
  const top = page.getByTestId("schedule-top");
  await expect(list).toBeVisible();
  for (let i = 0; i < 60 && !(await top.getByRole("button", { name: "Load earlier" }).isVisible()); i++) {
    await list.evaluate((el) => (el.scrollTop = 0));
    await page.waitForTimeout(100);
  }
  await expect(top).toContainText("No events before");
  // The mock's holidays go back further than a year.
  const earliest = await page.locator("[data-day]").first().getAttribute("data-day");
  const yearAgo = new Date();
  yearAgo.setFullYear(yearAgo.getFullYear() - 1);
  expect(new Date(earliest!).getTime()).toBeLessThan(yearAgo.getTime());
});
