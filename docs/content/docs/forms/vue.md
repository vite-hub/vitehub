---
title: Forms in Vue
description: Render forms from a Valibot schema with AutoForm, connect custom markup with useFormAction() or Formisch, and add FormHoneypot.
navigation.title: Vue
navigation.order: 10
navigation.kind: Guides
icon: i-lucide-panels-top-left
---

Render a form from a schema, wire your own `<form>`, or connect Formisch in a Vue or Nuxt app. `vite-hub/forms/vue` needs only `vue`; only `vite-hub/forms/formisch` needs `@formisch/vue`. Nuxt auto-imports `useFormAction()`, and auto-imports `useFormSubmit()` when `@formisch/vue` is installed. To post without Vue, see [Send a form from any client](/docs/forms/client).

| Tool | Use it when |
| --- | --- |
| `AutoForm` | The schema draws the form for you. |
| `useFormAction()` | You write your own `<form>` markup. |
| `useFormSubmit()` | You build the form with Formisch (`@formisch/vue`). |

## `AutoForm`

`AutoForm` draws a complete form from a Valibot `v.object()` schema. Other schema shapes throw [`FORMS_AUTOFORM_SCHEMA_INVALID`](/docs/forms/diagnostics/forms_autoform_schema_invalid).

```vue [app/components/ContactForm.vue] fragment
<script setup lang="ts">
import { AutoForm } from 'vite-hub/forms/vue'
import { ContactSchema } from '../../shared/schemas'
</script>

<template>
  <AutoForm name="contact" :schema="ContactSchema" submit-label="Send message" @sent="id => track(id)">
    <template #sent>Thanks. I answer in a day.</template>
  </AutoForm>
</template>
```

`AutoForm` validates in the browser before posting, re-validates on edit after the first submit, adds `<FormHoneypot />`, focuses the first invalid control, and resets on success.

### Controls from the schema

| Valibot schema | Control |
| --- | --- |
| `v.string()` | text input |
| `v.pipe(v.string(), v.email())` | email input |
| `v.pipe(v.string(), v.url())` | url input |
| String with `maxLength > 200` or long-text name | textarea |
| `v.number()` | number input |
| `v.boolean()` | checkbox |
| `v.picklist()`, `v.enum()` | select |

`v.title()` sets the label, `v.description()` sets help text, and optional wrappers clear `required`. Both textarea detection and the Console message excerpt recognize these field names: `message`, `feedback`, `details`, `description`, `comment`, `body`, `text`, `notes`, `note`, and `workflow`.

### Props, slots, and events

**Props**

| Prop | Default | Purpose |
| --- | --- | --- |
| `name` | required | Matches `server/forms/<name>.ts`. |
| `schema` | required | Valibot `v.object()` schema shared with the server. |
| `base` | `'/'` | App base path when not at root. |
| `submit-label` | `'Send'` | Submit button text. |
| `sent-message` | `'Thanks. Your message was sent.'` | Success text when `#sent` is not provided. |
| `error-message` | `'The message was not sent. Check the form and try again.'` | Status text after a non-JS `<name>.error` redirect. |
| `result` | none | The `form` query after a non-JS redirect, such as `'contact.sent'`. Other forms are ignored. |
| `honeypot` | `'website'` | Honeypot field name, or `false` to omit it. |
| `anchor` | none | Selected page text, sent as `_anchor`. |

**Slots**

| Slot | Purpose |
| --- | --- |
| `#sent` | Replaces `sent-message` after the form succeeds. |

**Events**

| Event | Payload | Purpose |
| --- | --- | --- |
| `@sent` | `(id: string \| true, data: object)` | Emits the string submission `id`, or `true` when there is no string `id`, and the answer of the route. |

### Work without JavaScript

`AutoForm` posts to `formRoute(name, base)` even before hydration or without JavaScript. The server redirects back with `?form=<name>.sent` or `?form=<name>.error`. Pass that query as `:result` so server-rendered pages show the status immediately; on mount, `AutoForm` reads the query if `:result` is unset and removes `form` from the URL:

```vue [app/pages/contact.vue] fragment
<script setup lang="ts">
const route = useRoute()
const result = computed(() => typeof route.query.form === 'string' ? route.query.form : undefined)
</script>

<template>
  <AutoForm name="contact" :schema="ContactSchema" :result="result" />
</template>
```

### Style it

`AutoForm` renders plain HTML with `data-*` hooks so your app owns the styles. Keep inputs at `1rem` to prevent iOS focus zoom, and buttons at least `2.75rem` tall:

```css fragment
[data-vitehub-form] [data-field] { display: grid; gap: 0.25rem; }
[data-vitehub-form] :is(input, select, textarea) { font-size: 1rem; }
[data-vitehub-form] button { min-height: 2.75rem; }
[data-vitehub-form] button[aria-busy] { opacity: 0.6; cursor: progress; }
[data-vitehub-form] [data-error] { color: crimson; }
```

## `useFormAction()`

Use `useFormAction(name, options?)` for your own `<form>` markup. It sends `FormData` by control `name`, stores `400` field errors in `errors`, focuses the first invalid control after render, and resets on success. `options` accepts the options of [`submitForm()`](/docs/forms/client#options).

For an array field, such as a checkbox group or a `<select multiple>`, give the controls the same `name`. Forms decodes one value to `[value]` and no values to `[]` for a required array. For controls that share a name, `errors[name]` shows the first item error, and `error.issues` keeps the item indexes.

With [ui-sdk](https://ui-sdk.dev), bind `:invalid` to `errors.<field>` and call `clear('<field>')` on edit:

```vue [app/components/ContactForm.vue] fragment
<script setup lang="ts">
import { Field, FieldError, FieldLabel } from '@ui-sdk/vue/field'
import { Input } from '@ui-sdk/vue/input'
import { FormHoneypot, useFormAction } from 'vite-hub/forms/vue'

const { attrs, errors, sent, error, pending, clear } = useFormAction('contact')
</script>

<template>
  <form v-bind="attrs">
    <FormHoneypot />
    <Field name="email" :invalid="errors.email ? true : undefined">
      <FieldLabel>Email</FieldLabel>
      <Input type="email" required @value-change="clear('email')" />
      <FieldError v-if="errors.email" match>{{ errors.email }}</FieldError>
    </Field>
    <p v-if="error && !Object.keys(errors).length" role="alert">{{ error.message }}</p>
    <button :aria-busy="pending || undefined">Send</button>
    <p role="status">{{ sent ? 'Thanks.' : '' }}</p>
  </form>
</template>
```

`attrs` holds `method="post"`, the `action` of the form route, and `onSubmit`. With `method` and `action`, the form posts before hydration or without JavaScript. To set the attributes yourself, bind `submit` to `@submit` and use `formRoute('contact')` for the `action`.

| Returns | Purpose |
| --- | --- |
| `submit(event)` | `@submit` handler. Ignores repeat submits while `pending` is `true`. |
| `errors` | Ref of server field errors keyed by control `name`. |
| `sent` | Ref holding the submission `id`, or `true` when the response has no `id`. |
| `data` | Ref holding the answer of the last success: the `id` and the object that [`onSubmit`](/docs/forms/configure#send-data-back-to-the-page) returned. Pass `typeof` the Definition to type it: `useFormAction<typeof scan>('scan')`. |
| `error` | Ref holding the last failure. Read `error.message` for form-wide errors. |
| `pending` | Ref set to `true` while sending. |
| `clear(name?)` | Clears one field's error, or all field errors. |

## `FormHoneypot`

`<FormHoneypot />` draws the hidden trap input that `defineForm()` checks, named `website` by default. `AutoForm` includes it. Add it to custom forms, and pass `name` if `defineForm()` uses another `honeypot` name.

Native `<form>` posts send it by `name`. When posting an object with `submitForm()`, such as from Nuxt UI `UForm`, bind `v-model` and include the value:

```vue [app/components/ContactForm.vue] fragment
<script setup lang="ts">
import type { FormSubmitEvent } from '@nuxt/ui'
import { submitForm } from 'vite-hub/forms/client'
import { FormHoneypot } from 'vite-hub/forms/vue'

const state = reactive({ email: '', message: '' })
const website = ref('')

async function onSubmit(event: FormSubmitEvent<ContactInput>) {
  const [error] = await submitForm('contact', { ...event.data, website: website.value })
  if (!error) state.message = ''
}
</script>

<template>
  <UForm :schema="ContactSchema" :state="state" @submit="onSubmit">
    <FormHoneypot v-model="website" />
  </UForm>
</template>
```

## Formisch: `useFormSubmit()`

For [Formisch](https://formisch.dev), install `@formisch/vue` and use `useFormSubmit(name, form, options?)` from `vite-hub/forms/formisch`:

```bash pm [terminal]
pnpm add @formisch/vue
```

```vue [app/components/FeedbackForm.vue] fragment
<script setup lang="ts">
import { Field, Form, useForm } from '@formisch/vue'
import { useFormSubmit } from 'vite-hub/forms/formisch'

const form = useForm({ schema: FeedbackSchema })
const { send, sent } = useFormSubmit('feedback', form)
</script>

<template>
  <Form :of="form" @submit="() => send()">
    <Field v-slot="field" :of="form" :path="['message']">
      <label for="feedback-message">Message</label>
      <textarea
        id="feedback-message"
        v-model="field.input"
        v-bind="field.props"
        :aria-invalid="field.errors ? 'true' : undefined"
        :aria-describedby="field.errors ? 'feedback-message-error' : undefined"
      />
      <p v-if="field.errors" id="feedback-message-error" role="alert">{{ field.errors[0] }}</p>
    </Field>
    <p v-if="form.errors" role="alert">{{ form.errors[0] }}</p>
    <button>Send</button>
    <p role="status">{{ sent ? 'Thanks.' : '' }}</p>
  </Form>
</template>
```

`useFormSubmit()` returns `{ send, sent, data, error }`. Pass fields outside the Formisch schema, such as a honeypot, to `send({ website: website.value })`. On `400`, it sets field and form errors on the Formisch store and focuses the first invalid field. On success, it resets the form.
