import { asc, sql } from "drizzle-orm"
import { defineChoices, toOptions } from "vite-hub/choices"
import { useDatabase } from "vite-hub/database"
import { typesafe } from "vite-hub/gateways"
import { statuses, topics } from "../../shared/feedback"
import { customers } from "../databases/default"

const totalOptions = 100

export const inboxFilters = defineChoices({
  name: "inbox-filters",
  gateway: typesafe(),
  limits: { totalOptions },
  groups: {
    status: { label: "Status", options: statuses.map(status => ({ value: status, label: status })) },
    topic: { label: "Topic", options: topics.map(topic => ({ value: topic, label: topic, aliases: [`${topic}s`] })) },
    customer: {
      label: "Customer",
      options: async ({ text }: { text: string }) => toOptions(
        await useDatabase().db.select({ id: customers.id, name: customers.name, company: customers.company }).from(customers)
          .where(sql`instr(lower(${text}), nullif(lower(trim(${customers.name})), '')) > 0 or instr(lower(${text}), nullif(lower(trim(${customers.company})), '')) > 0`)
          .orderBy(asc(customers.id)).limit(totalOptions - statuses.length - topics.length),
        { value: person => person.id, label: person => person.name, aliases: person => person.company ? [person.company] : [] },
      ),
    },
  },
})
