export const placed = (page, slot) => page.locator(`[data-slot="${slot}"]:not([hidden])`).evaluate(async (popup) => {
  for (let style = "", still = 0; still < 2;) {
    await new Promise(resolve => requestAnimationFrame(resolve));
    const next = popup.getAttribute("style");
    still = next === style ? still + 1 : 0;
    style = next;
  }
});
