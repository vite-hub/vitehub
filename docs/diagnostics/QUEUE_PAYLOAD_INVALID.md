---
description: "Fix QUEUE_PAYLOAD_INVALID in ViteHub. A Queue send returns this error when the payload does not match the schema of the Queue Definition."
seo.title: "QUEUE_PAYLOAD_INVALID: The payload does not match the Queue schema"
---

`useQueue(name).send()` or `useQueue(name).sendBatch()` returns `QUEUE_PAYLOAD_INVALID`. The payload does not match the `schema` of the Queue Definition, so ViteHub sends nothing.

## Why it happens

A Queue Definition can set `schema` to a Standard Schema, such as a Valibot or Zod schema. Each send checks the payload against it before the job leaves the app. In `sendBatch()`, one bad payload stops the whole batch. `error.data` has `queue` and `issues`, a list of `{ path, message }` for each problem.

## Fix it

```ts [server/api/signup.post.ts] fragment
const [error] = await useQueue('welcome-email').send({ email: body.email })
if (error?.code === 'QUEUE_PAYLOAD_INVALID') {
  console.log(error.data.issues)
}
```

Send a payload that the `schema` accepts, or change the `schema`. The job receives the value that the schema returns, so a schema that trims or converts a field changes the payload that `run` gets.

## Related

- [Check the payload](/docs/queue/server-api#check-the-payload)
- [Queue limits and errors](/docs/queue/limits-and-errors)
