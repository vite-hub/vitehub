import { defineChoices, toOptions } from "vite-hub/choices"
import { useDatabase } from "vite-hub/database"
import { typesafe } from "vite-hub/gateways"
import { statuses, topics } from "../../shared/feedback"
import { customers } from "../databases/default"

export const inboxFilters = defineChoices({
  name: "inbox-filters",
  gateway: typesafe(),
  groups: {
    status: { label: "Status", options: statuses.map(status => ({ value: status, label: status })) },
    topic: { label: "Topic", options: topics.map(topic => ({ value: topic, label: topic, aliases: [`${topic}s`] })) },
    customer: {
      label: "Customer",
      options: async () => toOptions(
        await useDatabase().db.select({ id: customers.id, name: customers.name, company: customers.company }).from(customers).limit(500),
        { value: person => person.id, label: person => person.name, aliases: person => person.company ? [person.company] : [] },
      ),
    },
  },
})
