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
