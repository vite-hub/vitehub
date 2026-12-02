import type { DatabaseSeed } from "vite-hub/database"

const day = 24 * 60 * 60 * 1000

export default (async ({ db, schema }) => {
  const now = Date.now()
  const people = [
    { id: "c-ada", name: "Ada Park", email: "ada@acme.dev", company: "Acme" },
    { id: "c-luis", name: "Luis Ortega", email: "luis@northwind.io", company: "Northwind" },
    { id: "c-mei", name: "Mei Tanaka", email: "mei@fable.studio", company: "Fable Studio" },
    { id: "c-sam", name: "Sam Okafor", email: "sam@example.com", company: "" },
  ]
  await db.insert(schema.customers).values(people.map((person, index) => ({ ...person, createdAt: now - (30 - index) * day }))).onConflictDoNothing()
  const messages = [
    { customer: 0, topic: "bug", status: "open", message: "Exports to CSV drop the last row when the table has a filter." },
    { customer: 0, topic: "idea", status: "planned", message: "Let us pin a saved filter to the sidebar, so the support team opens it with one click." },
    { customer: 1, topic: "question", status: "open", message: "Can we invite contractors without giving them access to billing?" },
    { customer: 1, topic: "bug", status: "done", message: "The invite email links to the old domain after we changed it." },
    { customer: 2, topic: "praise", status: "done", message: "The new keyboard shortcuts saved our team an hour a day. Thank you." },
    { customer: 2, topic: "idea", status: "open", message: "A weekly digest of new feedback, by email, would help our managers." },
    { customer: 3, topic: "bug", status: "open", message: "Dark mode shows white flashes when I switch between pages." },
  ] as const
  await db.insert(schema.feedback).values(messages.map((item, index) => {
    const person = people[item.customer]!
    return { id: `f-${index + 1}`, customerId: person.id, name: person.name, email: person.email, message: item.message, topic: item.topic, status: item.status, createdAt: now - (messages.length - index) * day / 2 }
  })).onConflictDoNothing()
}) satisfies DatabaseSeed
