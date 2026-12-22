<script setup lang="ts">
import "../core/vitehub.css";
import "./pull-request-view.css";
import { ArrowLeft, Check, ChevronRight, CircleCheck, CircleDashed, CircleDot, CircleMinus, CircleX, ExternalLink, FileDiff, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, MessageSquare, Tag, Users } from "@lucide/vue";
import { computed, ref, useId } from "vue";
import { Avatar } from "../avatar/index.ts";
import { initials } from "../avatar-stack/initials.ts";
import { Badge, type BadgeTone } from "../badge/index.ts";
import { Button } from "../button/index.ts";
import { RelativeTime } from "../relative-time/index.ts";
import { Skeleton } from "../skeleton/index.ts";
import { Textarea } from "../textarea/index.ts";
import type { PullRequestViewCheckState, PullRequestViewEmits, PullRequestViewMergeState, PullRequestViewProps, PullRequestViewReviewEvent, PullRequestViewReviewState, PullRequestViewSlots, PullRequestViewState } from "./types.ts";

defineOptions({ name: "PullRequestView" });

const props = withDefaults(defineProps<PullRequestViewProps>(), {
  summary: undefined,
  defaultSummary: "",
  maxChecks: 5,
  pending: 0,
  reviewLabel: "Your review",
  summaryLabel: "Review summary",
  summaryPlaceholder: "Add a summary (optional)",
  approveLabel: "Approve",
  requestChangesLabel: "Request changes",
  commentLabel: "Comment",
});

const emit = defineEmits<PullRequestViewEmits>();
defineSlots<PullRequestViewSlots>();

const states: Record<"draft" | Exclude<PullRequestViewState, "unknown">, { label: string; tone: BadgeTone; icon: typeof GitPullRequest }> = {
  draft: { label: "Draft", tone: "neutral", icon: GitPullRequestDraft },
  open: { label: "Open", tone: "success", icon: GitPullRequest },
  merged: { label: "Merged", tone: "info", icon: GitMerge },
  closed: { label: "Closed", tone: "error", icon: GitPullRequestClosed },
};
const checkStates: Record<PullRequestViewCheckState, { label: string; icon: typeof CircleCheck }> = {
  success: { label: "Passed", icon: CircleCheck },
  failure: { label: "Failed", icon: CircleX },
  pending: { label: "Running", icon: CircleDot },
  neutral: { label: "Skipped", icon: CircleMinus },
  unknown: { label: "Unknown", icon: CircleDashed },
};
const reviewStates: Record<PullRequestViewReviewState, string> = {
  approved: "Approved",
  changes_requested: "Changes requested",
  commented: "Commented",
  pending: "Waiting",
  dismissed: "Dismissed",
  unknown: "",
};
const mergeStates: Record<PullRequestViewMergeState, string> = {
  clean: "Ready to merge",
  conflicts: "Has conflicts",
  blocked: "Merging is blocked",
  behind: "Behind the base branch",
};

const titleId = useId();
const reviewId = useId();
const checksId = useId();

const localSummary = ref(props.defaultSummary);
const text = computed({
  get: () => props.summary ?? localSummary.value,
  set: (value: string) => {
    if (props.summary === undefined) localSummary.value = value;
    emit("update:summary", value);
  },
});
const body = computed(() => text.value.trim());
const needsText = computed(() => !body.value && !props.pending);

function send(event: PullRequestViewReviewEvent) {
  emit("submit", { event, body: body.value });
  if (props.summary === undefined) localSummary.value = "";
}

const state = computed(() => {
  if (!props.pull || props.pull.state === "unknown") return undefined;
  return states[props.pull.isDraft && props.pull.state === "open" ? "draft" : props.pull.state];
});
const repo = computed(() => props.pull?.ref.repo && `${props.pull.ref.repo.owner}/${props.pull.ref.repo.name}`);
const number = computed(() => props.pull && (props.pull.ref.displayNumber ?? props.pull.ref.number));
const files = computed(() => props.pull?.stats?.changedFileCount);

const count = (total: number) => `${total} ${total === 1 ? "check" : "checks"}`;
const checksSummary = computed(() => {
  const list = props.checks ?? [];
  const failed = list.filter(check => check.state === "failure").length;
  const fromList = list.length
    ? { state: failed ? "failure" as const : list.some(check => check.state === "pending") ? "pending" as const : "success" as const, total: list.length, failed }
    : undefined;
  const summary = props.pull?.checks ?? fromList;
  if (!summary) return undefined;
  const label = {
    failure: summary.failed && summary.total ? `${summary.failed} of ${count(summary.total)} failed` : "Checks failed",
    pending: "Checks are running",
    success: summary.total ? `${count(summary.total)} passed` : "Checks passed",
    unknown: "Checks have no state yet",
  }[summary.state];
  return { ...summary, label, icon: checkStates[summary.state].icon };
});

const checksOpen = ref(false);
const allChecks = ref(false);
const shownChecks = computed(() => allChecks.value ? props.checks ?? [] : (props.checks ?? []).slice(0, props.maxChecks));
const hiddenChecks = computed(() => (props.checks?.length ?? 0) - props.maxChecks);
</script>

<template>
  <section
    data-slot="pull-request-view"
    :data-loading="loading ? '' : undefined"
    :aria-busy="loading ? 'true' : undefined"
    :aria-labelledby="pull && !loading ? titleId : undefined"
  >
    <form v-if="canReview" data-slot="pull-request-view-review" :aria-labelledby="reviewId" @submit.prevent>
      <p data-slot="pull-request-view-review-head">
        <strong :id="reviewId">{{ reviewLabel }}</strong>
        <slot name="review-note" />
      </p>
      <div data-slot="pull-request-view-summary">
        <Textarea v-model="text" rows="1" :aria-label="summaryLabel" :placeholder="summaryPlaceholder" :disabled="busy" />
      </div>
      <div data-slot="pull-request-view-actions">
        <Button size="sm" :disabled="busy || needsText" @click="send('comment')">
          <template #icon><MessageSquare aria-hidden="true" /></template>{{ commentLabel }}
        </Button>
        <Button size="sm" :disabled="busy || needsText" @click="send('request_changes')">
          <template #icon><CircleX aria-hidden="true" /></template>{{ requestChangesLabel }}
        </Button>
        <Button size="sm" variant="solid" :disabled="busy" @click="send('approve')">
          <template #icon><Check aria-hidden="true" /></template>{{ approveLabel }}
        </Button>
      </div>
    </form>

    <div data-slot="pull-request-view-body">
      <slot name="before" />

      <div v-if="loading" data-slot="pull-request-view-skeleton">
        <Skeleton v-for="line in 5" :key="line" />
      </div>

      <template v-else-if="pull">
        <header data-slot="pull-request-view-head">
          <div data-slot="pull-request-view-top">
            <span v-if="repo" data-slot="pull-request-view-repo">{{ repo }}</span>
            <a
              v-if="pull.url"
              data-slot="pull-request-view-number"
              :href="pull.url"
              target="_blank"
              rel="noopener"
              :aria-label="`Open pull request #${number} in a new tab`"
            >#{{ number }}<ExternalLink aria-hidden="true" /></a>
            <span v-else data-slot="pull-request-view-number">#{{ number }}</span>
            <span v-if="state" data-slot="pull-request-view-state">
              <Badge size="sm" :tone="state.tone"><template #icon><component :is="state.icon" aria-hidden="true" /></template>{{ state.label }}</Badge>
            </span>
          </div>
          <h2 :id="titleId" data-slot="pull-request-view-title">{{ pull.title }}</h2>
          <p v-if="pull.author" data-slot="pull-request-view-author">
            <Avatar size="xs" :src="pull.author.avatarUrl" :fallback="initials(pull.author.name ?? pull.author.login)" aria-hidden="true" />
            <span data-slot="pull-request-view-author-name">{{ pull.author.name ?? pull.author.login }}</span>
            <span v-if="pull.updatedAt" data-slot="pull-request-view-updated">updated <RelativeTime :at="pull.updatedAt" /></span>
          </p>
          <div v-if="pull.branches || files !== undefined" data-slot="pull-request-view-refs">
            <span v-if="pull.branches" data-slot="pull-request-view-branches" role="group" :aria-label="`${pull.branches.head.ref} into ${pull.branches.base.ref}`">
              <span data-slot="pull-request-view-branch">{{ pull.branches.base.ref }}</span>
              <ArrowLeft aria-hidden="true" />
              <span data-slot="pull-request-view-branch">{{ pull.branches.head.ref }}</span>
            </span>
            <button v-if="files !== undefined" type="button" data-slot="pull-request-view-stats" title="Open the diff" @click="emit('open', { target: 'diff' })">
              <FileDiff aria-hidden="true" />
              <span>{{ files }} {{ files === 1 ? "file" : "files" }}</span>
              <span v-if="pull.stats?.additions !== undefined" data-slot="pull-request-view-additions">+{{ pull.stats.additions }}</span>
              <span v-if="pull.stats?.deletions !== undefined" data-slot="pull-request-view-deletions">−{{ pull.stats.deletions }}</span>
            </button>
          </div>
        </header>

        <div v-if="checksSummary" data-slot="pull-request-view-checks" :data-checks="checksSummary.state">
          <button
            v-if="checks?.length"
            type="button"
            data-slot="pull-request-view-checks-toggle"
            :aria-expanded="checksOpen ? 'true' : 'false'"
            :aria-controls="checksId"
            @click="checksOpen = !checksOpen"
          >
            <component :is="checksSummary.icon" data-slot="pull-request-view-check-icon" :data-check="checksSummary.state" aria-hidden="true" />
            <span>{{ checksSummary.label }}</span>
            <ChevronRight data-slot="pull-request-view-checks-chevron" aria-hidden="true" />
          </button>
          <component
            :is="checksSummary.url ? 'a' : 'span'"
            v-else
            data-slot="pull-request-view-checks-summary"
            :href="checksSummary.url"
            :target="checksSummary.url ? '_blank' : undefined"
            :rel="checksSummary.url ? 'noopener' : undefined"
          >
            <component :is="checksSummary.icon" data-slot="pull-request-view-check-icon" :data-check="checksSummary.state" aria-hidden="true" />
            <span>{{ checksSummary.label }}</span>
          </component>
          <div v-if="checks?.length" :id="checksId" data-slot="pull-request-view-checks-list" :hidden="!checksOpen">
            <ul v-if="checksOpen">
              <li v-for="(check, index) in shownChecks" :key="`${index}:${check.name}`" data-slot="pull-request-view-check">
                <component :is="checkStates[check.state].icon" data-slot="pull-request-view-check-icon" :data-check="check.state" aria-hidden="true" />
                <a v-if="check.url" data-slot="pull-request-view-check-name" :href="check.url" target="_blank" rel="noopener">{{ check.name }}</a>
                <span v-else data-slot="pull-request-view-check-name">{{ check.name }}</span>
                <span data-slot="pull-request-view-check-state">{{ checkStates[check.state].label }}</span>
              </li>
            </ul>
            <button v-if="checksOpen && hiddenChecks > 0" type="button" data-slot="pull-request-view-checks-more" @click="allChecks = !allChecks">
              {{ allChecks ? "Show fewer" : `Show ${hiddenChecks} more` }}
            </button>
          </div>
        </div>

        <div v-if="$slots.description" data-slot="pull-request-view-description">
          <slot name="description" />
        </div>

        <dl v-if="pull.reviewers?.length || pull.labels?.length || mergeState" data-slot="pull-request-view-meta">
          <div v-if="pull.reviewers?.length" data-slot="pull-request-view-reviewers">
            <dt><Users aria-hidden="true" />Reviewers</dt>
            <dd>
              <ul>
                <li v-for="reviewer in pull.reviewers" :key="reviewer.actor.login" data-slot="pull-request-view-reviewer" :data-review="reviewer.state">
                  <Avatar size="xs" :src="reviewer.actor.avatarUrl" :fallback="initials(reviewer.actor.name ?? reviewer.actor.login)" aria-hidden="true" />
                  <span data-slot="pull-request-view-reviewer-name">{{ reviewer.actor.name ?? reviewer.actor.login }}</span>
                  <span v-if="reviewStates[reviewer.state]" data-slot="pull-request-view-reviewer-state">{{ reviewStates[reviewer.state] }}</span>
                </li>
              </ul>
            </dd>
          </div>
          <div v-if="pull.labels?.length" data-slot="pull-request-view-labels">
            <dt><Tag aria-hidden="true" />Labels</dt>
            <dd>
              <ul>
                <li
                  v-for="label in pull.labels"
                  :key="label.name"
                  data-slot="pull-request-view-label"
                  :title="label.description"
                  :style="label.colour ? { '--vh-label-color': `#${label.colour}` } : undefined"
                >{{ label.name }}</li>
              </ul>
            </dd>
          </div>
          <div v-if="mergeState" data-slot="pull-request-view-merge" :data-merge="mergeState">
            <dt><GitMerge aria-hidden="true" />Merge</dt>
            <dd>{{ mergeStates[mergeState] }}</dd>
          </div>
        </dl>
      </template>

      <slot />
    </div>
  </section>
</template>
