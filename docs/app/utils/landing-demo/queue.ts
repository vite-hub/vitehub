// The queue scene: a port of the queue hero figure (app/utils/hero-figure/scenes/queue.ts) with the same plan and job
// logic. Times are multiplied by `spec.scale`, so the scene ends inside 6 s, and it rests on the still frame of the
// original (the last job done) instead of looping. The request times are loop 0 of the original seeded plan.
// Everything here is a pure function of time, so the server renders the final frame and the player only moves `t`.
import type { QueueSpec } from "./types";

type Point = [number, number];
type Curve = [Point, Point, Point, Point];

const ease = (u: number) => {
  const v = Math.min(Math.max(u, 0), 1);
  return v < 0.5 ? 4 * v * v * v : 1 - (-2 * v + 2) ** 3 / 2;
};
const easeIn = (u: number) => Math.min(Math.max(u, 0), 1) ** 3;
const clamp = (u: number) => Math.min(Math.max(u, 0), 1);

/** The x positions in percent of the lane, and its height in px. */
export const QUEUE_LANE = { routeX: 33, queueX: 50, consumerX: 83.333, exitX: 100, height: 176, loop: 46 } as const;
const { routeX: RX, queueX: QX, consumerX: CX, exitX: EXIT, height: LANE, loop: LOOP } = QUEUE_LANE;
const GAP = 18;
const REQUESTS = [600, 1750, 2950];

export const QUEUE_JOBS = [
  { email: "ada@example.com", name: "ada", route: 0, fails: false },
  { email: "ben@example.com", name: "ben", route: 1, fails: true },
  { email: "cy@example.com", name: "cy", route: 2, fails: false },
] as const;
type Job = (typeof QUEUE_JOBS)[number] & { req: number };

interface Visit { job: Job; entry: number; ready: number; attempt: number; start: number; fail?: number; back?: number; done?: number }

export type JobState = "hidden" | "calling" | "moving" | "waiting" | "running" | "failed" | "retrying" | "done" | "gone";

export interface JobFrame { state: JobState; x: number; y: number; dx: number; alpha: number; open: boolean; leaving: boolean; loop: boolean }

export interface QueueFrame {
  jobs: JobFrame[];
  /** The `200 OK` under each route. */
  replied: boolean[];
  loop: boolean;
  /** The note under the queue: a retry countdown, the final note, or nothing. */
  retry: { long: string; short: string } | null;
  waiting: number;
  done: number;
  /** Excerpt lines that are lit. */
  lines: number[];
}

const bezier = ([p0, p1, p2, p3]: Curve, u: number): Point => {
  const v = 1 - u;
  const c = (i: 0 | 1) => v * v * v * p0[i] + 3 * v * v * u * p1[i] + 3 * v * u * u * p2[i] + u * u * u * p3[i];
  return [c(0), c(1)];
};
const toQueue = (y: number): Curve => [[RX, y], [RX + 11, y], [QX - 11, 0], [QX, 0]];
const loopBack: Curve = [[CX, 0], [CX - 2, LOOP * 1.35], [QX - 4, LOOP * 1.35], [QX, 0]];
const line = (a: Point, b: Point): Curve => [a, a, b, b];

/** SVG path data for a curve in the lane's 100 x 176 box. */
export function lanePath(curve: Curve): string {
  const p = ([x, y]: Point) => `${x} ${LANE / 2 + y}`;
  return `M${p(curve[0])} C ${p(curve[1])}, ${p(curve[2])}, ${p(curve[3])}`;
}
export const lanePaths = (spec: QueueSpec) => ({
  routes: spec.routes.map((route) => lanePath(toQueue(route.y))),
  consumer: lanePath(line([QX, 0], [CX, 0])),
  tail: lanePath(line([CX, 0], [EXIT, 0])),
  loop: lanePath(loopBack),
});

export type QueuePlan = ReturnType<typeof queuePlan>;

export function queuePlan(spec: QueueSpec) {
  const k = (ms: number) => Math.round(ms * spec.scale);
  const T = { call: k(300), travel: k(900), move: k(700), run: k(1000), show: k(700), failShow: k(500), back: k(1400), retry: k(2000), leave: k(900), advance: k(500) };
  const jobs: Job[] = QUEUE_JOBS.map((job, index) => ({ ...job, req: k(REQUESTS[index] ?? 0) }));
  const visits: Visit[] = [];
  const pending: Omit<Visit, "start">[] = jobs.map((job) => ({ job, entry: job.req + T.call + T.travel, ready: job.req + T.call + T.travel, attempt: 1 }));
  let free = 0;
  for (;;) {
    pending.sort((x, y) => Math.max(x.ready, free) - Math.max(y.ready, free) || x.entry - y.entry);
    const next = pending.shift();
    if (!next) break;
    const visit: Visit = { ...next, start: Math.max(next.ready, next.entry, free) };
    visits.push(visit);
    const end = visit.start + T.move + T.run;
    if (visit.job.fails && visit.attempt === 1) {
      visit.fail = end;
      visit.back = end + T.failShow;
      free = visit.back;
      pending.push({ job: visit.job, entry: visit.back + T.back, ready: visit.back + T.retry, attempt: 2 });
    }
    else {
      visit.done = end;
      free = end + T.show + k(400);
    }
  }
  const retry = visits.filter((visit) => visit.job.fails)[1];
  return { end: (visits.at(-1)?.done ?? 0) + k(400), jobs, visits, retry, T };
}

function queuedAhead(plan: QueuePlan, visit: Visit, t: number): number {
  let ahead = 0;
  for (const other of plan.visits) if (other !== visit && other.entry < visit.entry) ahead += 1 - ease(clamp((t - other.start) / plan.T.advance));
  return ahead;
}

function jobAt(spec: QueueSpec, plan: QueuePlan, job: Job, t: number): JobFrame {
  const { T } = plan;
  const y = spec.routes[job.route]?.y ?? 0;
  const consumer: Point = [CX, 0];
  const frame = (state: JobState, [x, py]: Point, extra: Partial<JobFrame> = {}): JobFrame => ({ state, x, y: py, dx: 0, alpha: 1, open: false, leaving: false, loop: false, ...extra });
  const [first, second] = plan.visits.filter((visit) => visit.job === job);
  if (t < job.req || !first) return frame("hidden", [RX, y], { alpha: 0 });
  if (t < job.req + T.call) return frame("calling", [RX, y]);
  const arrive = (visit: Visit, curve: Curve, from: number, length: number, state: JobState) => {
    const u = ease((t - from) / length);
    return frame(state, bezier(curve, u), { dx: -GAP * queuedAhead(plan, visit, t) * u });
  };
  const wait = (visit: Visit, state: JobState) => frame(state, [QX, 0], { dx: -GAP * queuedAhead(plan, visit, t) });
  const go = (visit: Visit) => frame("moving", bezier(line([QX, 0], consumer), ease((t - visit.start) / T.move)));
  if (t < first.entry) return arrive(first, toQueue(y), job.req + T.call, T.travel, "moving");
  if (t < first.start) return wait(first, "waiting");
  if (t < first.start + T.move) return go(first);
  let visit = first;
  if (second && first.fail !== undefined && first.back !== undefined) {
    if (t < first.fail) return frame("running", consumer, { open: true });
    if (t < first.back) return frame("failed", consumer, { open: true });
    if (t < second.entry) return { ...arrive(second, loopBack, first.back, T.back, "retrying"), loop: true };
    if (t < second.start) return wait(second, t < second.ready ? "retrying" : "waiting");
    if (t < second.start + T.move) return go(second);
    visit = second;
  }
  const done = visit.done ?? 0;
  if (t < done) return frame("running", consumer, { open: true });
  if (t < done + T.show) return frame("done", consumer, { open: true });
  if (t < done + T.show + T.leave) {
    const u = (t - done - T.show) / T.leave;
    return frame("done", bezier(line(consumer, [EXIT, 0]), easeIn(u)), { alpha: Math.max(0, 1 - Math.max(0, (u - 0.2) / 0.5)), leaving: true });
  }
  return frame("gone", [EXIT, 0], { alpha: 0 });
}

/** The scene at `t` ms. At or after `plan.end` it is the final frame. */
export function queueFrame(spec: QueueSpec, plan: QueuePlan, time: number): QueueFrame {
  const final = time >= plan.end;
  const t = Math.min(time, plan.end);
  const jobs = plan.jobs.map((job) => jobAt(spec, plan, job, t));
  const retrying = jobs.some((job) => job.state === "retrying");
  const retryIn = retrying && plan.retry ? Math.max(1, Math.ceil((plan.retry.ready - t) / 1000 / spec.scale)) : null;
  const retry = final
    ? { long: spec.finalNote[0], short: spec.finalNote[1] }
    : retryIn === null ? null : { long: `Retry in ${retryIn}s`, short: `Retry in ${retryIn}s` };
  const lines = final ? spec.finalLines
    : jobs.some((job) => job.state === "calling") ? spec.callLines
    : jobs.some((job) => job.state === "running") ? spec.runLines
    : jobs.some((job) => job.state === "failed" || job.state === "retrying") ? spec.retryLines
    : [];
  return {
    jobs,
    replied: plan.jobs.map((job) => t >= job.req + plan.T.call),
    loop: final ? Boolean(plan.retry) : jobs.some((job) => job.loop),
    retry,
    waiting: retryIn === null ? plan.visits.filter((visit) => t >= visit.entry && t < visit.start).length : 0,
    done: plan.visits.filter((visit) => visit.done !== undefined && t >= visit.done).length,
    lines,
  };
}
