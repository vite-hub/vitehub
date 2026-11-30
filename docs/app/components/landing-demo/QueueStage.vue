<script setup lang="ts">
// The queue scene of the queue landing demo: three routes hand jobs to the queue, and the consumer runs them. The
// frame comes from `queueFrame()`, a pure function of time, so this component only draws it.
import { QUEUE_JOBS, QUEUE_LANE, lanePaths } from "~/utils/landing-demo/queue";
import type { QueueFrame } from "~/utils/landing-demo/queue";
import type { QueueSpec } from "~/utils/landing-demo/types";

const props = defineProps<{ spec: QueueSpec; frame: QueueFrame }>();

const paths = computed(() => lanePaths(props.spec));
const reply = "200 OK · 12 ms";
const tail = (job: QueueFrame["jobs"][number]) =>
  job.state === "running" ? "spin" : job.state === "failed" ? "✕" : job.state === "done" && !job.leaving ? "✓" : "";
const routeParts = (path: string) => {
  const [method, ...rest] = path.split(" ");
  return rest.length ? { method, path: rest.join(" ") } : { method: "", path };
};
</script>

<template>
  <div class="vq" aria-hidden="true" data-motion="none">
    <div class="vq-heads">
      <div><span class="vq-lbl">Routes</span><span class="vq-nm"><span class="vq-full">{{ spec.heads.routes[0] }}</span><span class="vq-short">{{ spec.heads.routes[1] }}</span></span></div>
      <div><span class="vq-lbl">Queue</span><span class="vq-nm">{{ spec.heads.queue }}</span></div>
      <div><span class="vq-lbl">Consumer</span><span class="vq-nm">{{ spec.heads.consumer }}</span></div>
    </div>
    <div class="vq-lane">
      <svg :viewBox="`0 0 100 ${QUEUE_LANE.height}`" preserveAspectRatio="none">
        <path v-for="(d, index) in paths.routes" :key="index" :d="d" />
        <path :d="paths.consumer" />
        <path class="vq-tail-line" :d="paths.tail" />
        <path class="vq-loop" :class="{ 'is-on': frame.loop }" :d="paths.loop" />
      </svg>
      <template v-for="(route, index) in spec.routes" :key="route.path">
        <span class="vq-stop" :style="{ '--x': QUEUE_LANE.routeX, '--y': route.y }" />
        <span class="vq-route" :class="{ 'is-hot': frame.jobs[index]?.state === 'calling' }" :style="{ '--x': QUEUE_LANE.routeX, '--y': route.y }">
          <span v-if="routeParts(route.path).method" class="vq-m">{{ routeParts(route.path).method }} </span>{{ routeParts(route.path).path }}
          <small class="vq-ok" :class="{ 'is-on': frame.replied[index] }">{{ reply }}</small>
        </span>
      </template>
      <span class="vq-stop" :style="{ '--x': QUEUE_LANE.queueX, '--y': 0 }" />
      <span class="vq-stop" :style="{ '--x': QUEUE_LANE.consumerX, '--y': 0 }" />
      <span
        v-for="(job, index) in frame.jobs"
        :key="QUEUE_JOBS[index]!.name"
        class="vq-job"
        :class="[`is-${job.state}`, { 'is-open': job.open }]"
        :style="{ '--x': job.x.toFixed(3), '--y': job.y.toFixed(2), '--a': job.alpha.toFixed(3), '--dx': job.dx.toFixed(2) }"
      >
        <span class="vq-body">✉ <span class="vq-full">{{ QUEUE_JOBS[index]!.email }}</span><span class="vq-short">{{ QUEUE_JOBS[index]!.name }}</span><span class="vq-tail" :class="{ 'is-spin': tail(job) === 'spin' }">{{ tail(job) === "spin" ? "" : tail(job) }}</span></span>
      </span>
    </div>
    <div class="vq-det">
      <div />
      <div>
        <span class="vq-row is-err" :class="{ 'is-on': frame.retry }"><span class="vq-full">{{ frame.retry?.long }}</span><span class="vq-short">{{ frame.retry?.short }}</span></span>
        <span class="vq-row" :class="{ 'is-on': !frame.retry && frame.waiting > 0 }">{{ frame.waiting }} waiting</span>
      </div>
      <div><span class="vq-row is-ok" :class="{ 'is-on': frame.done > 0 }">{{ frame.done }} done</span></div>
    </div>
  </div>
</template>

<style scoped>
.vq {
  --qs: 0.6;
  position: relative;
  container-type: inline-size;
  color: var(--ui-text-highlighted);
}

.vq-heads,
.vq-det {
  display: grid;
  grid-template-columns: 36% 28% 36%;
  text-align: center;
}

.vq-heads {
  height: 41px;
}

.vq-lbl {
  font-size: 0.875rem;
  font-weight: 500;
  line-height: 1.2;
}

.vq-nm {
  display: block;
  margin-top: 4px;
  padding: 0 6px;
  overflow: hidden;
  color: var(--ui-text-muted);
  font: 12px var(--font-mono);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vq-lane {
  position: relative;
  height: 176px;
  margin-top: 12px;
}

.vq-lane svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
}

.vq-lane path {
  fill: none;
  stroke: var(--ui-border-accented);
  stroke-dasharray: 4 5;
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
}

.vq-lane path.vq-tail-line {
  mask-image: linear-gradient(to right, black, transparent);
}

.vq-lane path.vq-loop {
  stroke: var(--ui-error);
  opacity: 0;
  transition: opacity 300ms ease;
}

.vq-lane path.vq-loop.is-on {
  opacity: 0.45;
}

.vq-stop {
  position: absolute;
  top: 50%;
  left: 0;
  width: 7px;
  height: 7px;
  border-radius: 99px;
  background: var(--ui-text-dimmed);
  transform: translate(calc(var(--x) * 1cqi - 50%), calc(var(--y) * 1px - 50%));
}

.vq-route {
  position: absolute;
  top: 50%;
  right: calc(100% - var(--x) * 1cqi + 14px);
  font: 12px var(--font-mono);
  text-align: right;
  white-space: nowrap;
  border-radius: 4px;
  padding: 0 4px;
  transform: translateY(calc(var(--y) * 1px - 50%));
  transition: background-color 150ms ease;
}

/* The route that calls `sendQueue()` now, lit like its code line. */
.vq-route.is-hot {
  background: color-mix(in srgb, var(--ui-text-highlighted) 8%, transparent);
}

.vq-ok {
  display: block;
  margin-top: 3px;
  color: var(--vh-text-success);
  font-size: 11px;
  opacity: 0;
  transition: opacity 200ms ease-out;
}

.vq-ok.is-on {
  opacity: 1;
}

.vq-job {
  position: absolute;
  top: 50%;
  left: 0;
  display: flex;
  opacity: var(--a, 1);
  transform: translate(calc(var(--x) * 1cqi - 50% + var(--dx, 0) * 1px), calc(var(--y) * 1px - 50%));
  will-change: transform;
}

.vq-body {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 99px;
  background: var(--ui-text-highlighted);
  clip-path: inset(calc(50% - 5px) calc(50% - 5px) round 99px);
  color: transparent;
  font: 12px / 1 var(--font-mono);
  white-space: nowrap;
  transition: clip-path calc(550ms * var(--qs)) cubic-bezier(0.65, 0, 0.35, 1) calc(80ms * var(--qs)), color 120ms ease-out, background-color 200ms ease;
}

.vq-job.is-open {
  z-index: 1;
}

.vq-job.is-open .vq-body {
  clip-path: inset(0 round 99px);
  color: var(--ui-bg);
  transition: clip-path calc(650ms * var(--qs)) cubic-bezier(0.65, 0, 0.35, 1), color 200ms ease-out calc(350ms * var(--qs)), background-color 200ms ease;
}

.vq-job.is-failed .vq-body,
.vq-job.is-retrying .vq-body {
  background: var(--ui-error);
}

.vq-job.is-done .vq-body {
  background: var(--ui-success);
}

.vq-tail {
  display: inline-flex;
  width: 10px;
  justify-content: center;
}

.vq-tail:empty:not(.is-spin) {
  display: none;
}

.vq-tail.is-spin {
  height: 10px;
  border: 1.5px solid color-mix(in oklab, var(--ui-bg) 35%, transparent);
  border-top-color: var(--ui-bg);
  border-radius: 99px;
  animation: vq-spin 700ms linear infinite;
}

@keyframes vq-spin {
  to {
    transform: rotate(1turn);
  }
}

.vq-short {
  display: none;
}

.vq-det {
  min-height: 20px;
  margin-top: 4px;
}

.vq-det > div {
  display: grid;
  justify-items: center;
}

.vq-det > div > * {
  grid-area: 1 / 1;
}

.vq-row {
  color: var(--ui-text-muted);
  font: 12px var(--font-mono);
  font-variant-numeric: tabular-nums;
  opacity: 0;
  transition: opacity 200ms ease-out;
}

.vq-row.is-on {
  opacity: 1;
}

.vq-row.is-ok {
  color: var(--vh-text-success);
}

.vq-row.is-err {
  color: var(--vh-text-error);
}

@container (max-width: 520px) {
  .vq-full {
    display: none;
  }

  .vq-short {
    display: inline;
  }
}

@container (max-width: 420px) {
  .vq-heads > div:nth-child(odd) .vq-nm {
    display: none;
  }

  .vq-heads > div:nth-child(2) .vq-nm {
    margin: 4px -48px 0;
    padding: 0;
    overflow: visible;
    text-overflow: clip;
  }

  .vq-route {
    right: calc(100% - var(--x) * 1cqi + 6px);
    font-size: 11px;
  }

  .vq-route .vq-m {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .vq *,
  .vq *::before,
  .vq *::after {
    transition: none !important;
  }
}
</style>
