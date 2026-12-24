export default [
  { name: "Tab to the project name", run: page => page.keyboard.press("Tab") },
  { name: "type a name", run: page => page.keyboard.type("my-app") },
  { name: "Tab to the search", run: page => page.keyboard.press("Tab") },
  { name: "type in the search", run: page => page.keyboard.type("logs") },
  { name: "Tab to the domain", run: page => page.keyboard.press("Tab") },
  { name: "add to the default value", run: page => page.keyboard.type(".es") },
  { name: "Tab skips the disabled region", run: page => page.keyboard.press("Tab") },
];
