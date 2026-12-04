const press = key => page => page.keyboard.press(key);

const tabTo = (role, name) => async (page) => {
  const target = page.getByRole(role, name ? { name, exact: true } : undefined);
  if (await target.count() !== 1 || !await target.evaluate(element => element === document.activeElement)) await page.keyboard.press("Tab");
};

const announced = page => page.waitForFunction(() => [...document.querySelectorAll("[aria-live]")]
  .some(element => element.textContent?.includes("File saved")), undefined, { timeout: 2000 }).catch(() => {});

async function show(page) {
  await page.getByRole("button", { name: "Show toast" }).click();
  await announced(page);
  await page.waitForTimeout(150);
  await announced(page);
}

async function swipe(page) {
  const box = await page.getByRole("listitem").getByText("File saved", { exact: true }).boundingBox();
  if (!box) throw new Error("The toast is not on screen.");
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 150, y, { steps: 10 });
  await page.mouse.up();
}

export default [
  { name: "Tab to Show toast", run: press("Tab") },
  { name: "Show", run: show },
  { name: "F8 focuses the region", run: press("F8") },
  { name: "Tab to the toast", run: tabTo("listitem") },
  { name: "Tab to Undo", run: tabTo("button", "Undo") },
  { name: "Tab to Dismiss", run: tabTo("button", "Dismiss") },
  { name: "Enter dismisses", run: press("Enter") },
  { name: "Show again", run: show },
  { name: "Click Dismiss", run: page => page.getByRole("button", { name: "Dismiss" }).click() },
  { name: "Show for Escape", run: show },
  { name: "Escape in the toast closes", run: async (page) => {
    await page.keyboard.press("F8");
    await tabTo("listitem")(page);
    await page.keyboard.press("Escape");
  } },
  { name: "Show for swipe", run: show },
  { name: "Swipe right closes", run: swipe },
];
