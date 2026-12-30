export default [
  { name: "Tab to the first switch", run: page => page.keyboard.press("Tab") },
  { name: "Space turns it on", run: page => page.keyboard.press("Space") },
  { name: "Enter turns it off", run: page => page.keyboard.press("Enter") },
  { name: "Tab to the small switch", run: page => page.keyboard.press("Tab") },
  { name: "Space turns the small switch on", run: page => page.keyboard.press("Space") },
  { name: "Tab skips the disabled switch", run: page => page.keyboard.press("Tab") },
  { name: "Space turns the unlabelled switch on", run: page => page.keyboard.press("Space") },
  { name: "Shift+Tab goes back", run: page => page.keyboard.press("Shift+Tab") },
];
