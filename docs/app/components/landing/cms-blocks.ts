import * as m from "markshape";

export const Pricing = m.block("pricing", {
  description: "A table of plans with Plan, Price and Limits columns, then a closing note.",
  props: { featured: m.optional(m.string()) },
  fragments: {
    plans: m.table({ plan: m.text(), price: m.text(), limits: m.text() }),
    body: m.richText(),
  },
});

export const Changelog = m.block("changelog", {
  description: "One release per line as Date: what changed.",
  fragments: {
    releases: m.pipe(m.list(m.entry({ date: m.text(), notes: m.richText() })), m.minLength(1)),
    body: m.richText(),
  },
});

export const Features = m.block("features", {
  description: "Up to four feature bullets, then a closing line.",
  fragments: {
    items: m.pipe(m.list(), m.minLength(1), m.maxLength(4)),
    body: m.richText(),
  },
});
