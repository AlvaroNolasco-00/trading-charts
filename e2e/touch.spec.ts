import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures.ts";
import { waitForTerminal } from "./support/app.ts";

test.use({ viewport: { width: 412, height: 839 }, hasTouch: true, isMobile: true });

const chartMenu = (page: Page) => page.getByText("Reset chart view");

/** Hold a finger on the chart, firing the contextmenu Android sends on long press. */
async function longPress(page: Page, x: number, y: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await page.waitForTimeout(500);
  await page.evaluate(
    ([px, py]) =>
      document
        .elementFromPoint(px!, py!)!
        .dispatchEvent(
          new PointerEvent("contextmenu", { bubbles: true, cancelable: true, clientX: px!, clientY: py! }),
        ),
    [x, y],
  );
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

test("a long press places the crosshair and the menu button acts on its price", async ({ page, hl }) => {
  await hl.open();
  await waitForTerminal(page);
  const menuButton = page.getByRole("button", { name: "Chart menu" });

  await menuButton.tap();
  await expect(chartMenu(page)).toBeVisible();
  await expect(page.getByText(/^Copy price/)).toHaveCount(0);
  await page.keyboard.press("Escape");

  await longPress(page, 220, 420);
  await expect(chartMenu(page)).toHaveCount(0);

  await menuButton.tap();
  await expect(chartMenu(page)).toBeVisible();
  await expect(page.getByText(/^Copy price/)).toBeVisible();
});

/** A rectangle that covers the whole chart, so every touch lands on a drawing. */
const DRAWING = {
  id: "cover",
  type: "rectangle",
  price: 1,
  price2: 10_000_000,
  time: 1_000_000_000,
  time2: 2_500_000_000,
  color: "#2196F3",
};
const DRAWINGS_KEY = "hl:anon:oc_drawings_BTC";

const seedDrawing = (page: Page) =>
  page.addInitScript(([key, value]) => localStorage.setItem(key!, value!), [
    DRAWINGS_KEY,
    JSON.stringify([DRAWING]),
  ]);
const savedDrawing = (page: Page) =>
  page.evaluate((key) => JSON.parse(localStorage.getItem(key)!)[0], DRAWINGS_KEY);
const drawingToolbar = (page: Page) => page.getByTitle("Lock", { exact: true });

/** The time axis as an image: it only changes when the chart scrolls or zooms. */
const timeAxis = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLCanvasElement>(".tv-lightweight-charts tr:last-child canvas")]
      .map((c) => c.toDataURL())
      .join(),
  );

async function swipe(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const at = (i: number) => ({
    x: from[0] + ((to[0] - from[0]) * i) / 10,
    y: from[1] + ((to[1] - from[1]) * i) / 10,
  });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at(0)] });
  for (let i = 1; i <= 10; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [at(i)] });
    await page.waitForTimeout(16);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

test("swiping over a drawing pans the chart; a tap selects it and then it can be moved", async ({ page, hl }) => {
  await seedDrawing(page);
  await hl.open();
  await waitForTerminal(page);
  await page.waitForTimeout(1500);

  const before = await timeAxis(page);
  await swipe(page, [150, 420], [270, 420]);
  await expect.poll(() => timeAxis(page)).not.toBe(before);
  await expect(drawingToolbar(page)).toHaveCount(0);
  expect(await savedDrawing(page)).toEqual(DRAWING);

  // Holding still is the crosshair gesture, on a drawing too.
  await longPress(page, 220, 420);
  await expect(drawingToolbar(page)).toHaveCount(0);
  await page.touchscreen.tap(220, 420); // dismisses the crosshair and selects
  await expect(drawingToolbar(page)).toBeVisible();

  await swipe(page, [150, 420], [270, 420]);
  await expect.poll(async () => (await savedDrawing(page)).time).not.toBe(DRAWING.time);
  await expect(drawingToolbar(page)).toBeVisible();
});
