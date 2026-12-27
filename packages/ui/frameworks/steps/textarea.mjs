export default [
  { name: "Tab to the notes", run: page => page.keyboard.press("Tab") },
  { name: "type two lines", run: page => page.keyboard.type("Fixed the build.\nAdded a test.") },
  { name: "Tab to the reason", run: page => page.keyboard.press("Tab") },
  { name: "type a reason", run: page => page.keyboard.type("Too slow") },
];
