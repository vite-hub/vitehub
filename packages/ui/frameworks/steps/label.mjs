export default [
  { name: "a click on the label focuses its input", run: page => page.locator('[data-slot="label"]').click() },
  { name: "type an email", run: page => page.keyboard.type("you@example.com") },
];
