<script setup lang="ts">
import { CheckCircle2Icon } from "@lucide/vue"
import { FormHoneypot, formRoute, useFormAction } from "vite-hub/forms/vue"
import { t } from "vite-hub/i18n"
import { topics } from "~~/shared/feedback"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { NativeSelect } from "@/components/ui/native-select"
import { Textarea } from "@/components/ui/textarea"

const { submit, errors, sent, error, pending, clear } = useFormAction("feedback")
const topic = ref("question")
watch(sent, id => { if (id) topic.value = "question" })
const topicLabels = computed(() => ({ bug: t`Bug`, idea: t`Idea`, question: t`Question`, praise: t`Praise` }))
</script>

<template>
  <form method="post" :action="formRoute('feedback')" class="grid gap-4" novalidate @submit="submit">
    <FormHoneypot />
    <div class="grid gap-4 sm:grid-cols-2">
      <div class="grid gap-1.5">
        <Label for="feedback-name">{{ t`Name` }}</Label>
        <Input id="feedback-name" name="name" autocomplete="name" required :aria-invalid="errors.name ? true : undefined" aria-describedby="feedback-name-error" @input="clear('name')" />
        <p v-if="errors.name" id="feedback-name-error" class="text-xs text-vh-text-error">{{ errors.name }}</p>
      </div>
      <div class="grid gap-1.5">
        <Label for="feedback-email">{{ t`Email` }}</Label>
        <Input id="feedback-email" name="email" type="email" autocomplete="email" required :aria-invalid="errors.email ? true : undefined" aria-describedby="feedback-email-error" @input="clear('email')" />
        <p v-if="errors.email" id="feedback-email-error" class="text-xs text-vh-text-error">{{ errors.email }}</p>
      </div>
    </div>
    <div class="grid gap-1.5">
      <Label for="feedback-topic">{{ t`Topic` }}</Label>
      <NativeSelect id="feedback-topic" v-model="topic" name="topic">
        <option v-for="value in topics" :key="value" :value="value">{{ topicLabels[value] }}</option>
      </NativeSelect>
    </div>
    <div class="grid gap-1.5">
      <Label for="feedback-message">{{ t`Message` }}</Label>
      <Textarea id="feedback-message" name="message" required class="min-h-28" :placeholder="t`What works, what does not, and what you miss.`" :aria-invalid="errors.message ? true : undefined" aria-describedby="feedback-message-error" @input="clear('message')" />
      <p v-if="errors.message" id="feedback-message-error" class="text-xs text-vh-text-error">{{ errors.message }}</p>
    </div>
    <p v-if="error && !Object.keys(errors).length" role="alert" class="text-sm text-vh-text-error">{{ error.message }}</p>
    <div class="flex flex-wrap items-center gap-3">
      <Button type="submit" size="lg" :aria-busy="pending || undefined" :disabled="pending">{{ pending ? t`Sending` : t`Send feedback` }}</Button>
      <p role="status" class="flex items-center gap-1.5 text-sm text-vh-text-success">
        <template v-if="sent">
          <CheckCircle2Icon class="size-4" aria-hidden="true" />
          {{ t`Thanks. The team reads every message.` }}
        </template>
      </p>
    </div>
  </form>
</template>
