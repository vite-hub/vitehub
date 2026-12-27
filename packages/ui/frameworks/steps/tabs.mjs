export default [
  { name: "Tab to the list", run: page => page.keyboard.press("Tab") },
  { name: "ArrowRight selects the next tab", run: page => page.keyboard.press("ArrowRight") },
  { name: "End selects the last tab", run: page => page.keyboard.press("End") },
  { name: "ArrowRight wraps to the first", run: page => page.keyboard.press("ArrowRight") },
  { name: "click selects", run: page => page.click("text=Deploys") },
  { name: "Tab moves into the panel", run: page => page.keyboard.press("Tab") },
]
