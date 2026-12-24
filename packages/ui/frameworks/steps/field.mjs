export default [
  { name: "a click on the first label focuses its input", run: page => page.locator('[data-slot="field-label"]').first().click() },
  { name: "type a project name", run: page => page.keyboard.type("my-app") },
  { name: "Tab to the invalid domain", run: page => page.keyboard.press("Tab") },
  { name: "type a domain", run: page => page.keyboard.type(".example.com") },
  { name: "Tab leaves the field", run: page => page.keyboard.press("Tab") },
];
