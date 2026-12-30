export default [
  { name: "Tab to the selected plan", run: page => page.keyboard.press("Tab") },
  { name: "ArrowDown selects the next plan", run: page => page.keyboard.press("ArrowDown") },
  { name: "End selects the last plan", run: page => page.keyboard.press("End") },
  { name: "ArrowDown wraps to the first plan", run: page => page.keyboard.press("ArrowDown") },
  { name: "Home stays on the first plan", run: page => page.keyboard.press("Home") },
  { name: "ArrowUp wraps to the last plan", run: page => page.keyboard.press("ArrowUp") },
  { name: "Tab to the frequency", run: page => page.keyboard.press("Tab") },
  { name: "ArrowRight selects the next frequency", run: page => page.keyboard.press("ArrowRight") },
  { name: "ArrowLeft goes back", run: page => page.keyboard.press("ArrowLeft") },
  { name: "Tab to the plan cards", run: page => page.keyboard.press("Tab") },
  { name: "Space keeps the focused card", run: page => page.keyboard.press("Space") },
  { name: "ArrowDown selects the next card", run: page => page.keyboard.press("ArrowDown") },
];
