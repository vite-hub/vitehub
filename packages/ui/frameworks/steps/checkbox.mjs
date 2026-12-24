export default [
  { name: "Tab to the terms", run: page => page.keyboard.press("Tab") },
  { name: "Space checks the terms", run: page => page.keyboard.press("Space") },
  { name: "Tab to the migrations", run: page => page.keyboard.press("Tab") },
  { name: "Space unchecks the migrations", run: page => page.keyboard.press("Space") },
  { name: "Tab to the regions", run: page => page.keyboard.press("Tab") },
  { name: "Space checks the indeterminate box", run: page => page.keyboard.press("Space") },
  { name: "Space unchecks it", run: page => page.keyboard.press("Space") },
  { name: "Tab skips the disabled box", run: page => page.keyboard.press("Tab") },
];
