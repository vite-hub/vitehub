const fail = position => page => page.locator('[data-slot="avatar-image"]').nth(position).evaluate(image => image.dispatchEvent(new Event("error")));

export default [
  { name: "the first image fails, its fallback shows", run: fail(0) },
  { name: "the composed image fails, its fallback shows", run: fail(1) },
];
