// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { h } from "vue";
import { PullRequestView } from "../src/components/pull-request-view.ts";
import type { PullRequestViewCheck, PullRequestViewThread } from "../src/components/pull-request-view.ts";

const pull: PullRequestViewThread = {
  ref: { number: "128", repo: { owner: "acme", name: "calendar" } },
  title: "Fix the month range so it ends on the last day",
  state: "open",
  isDraft: false,
  author: { login: "leo", name: "Leo Park" },
  url: "https://example.com/acme/calendar/pull/128",
  updatedAt: "2026-12-18T09:00:00Z",
  branches: { head: { ref: "fix/month-range" }, base: { ref: "main" } },
  labels: [{ name: "bug", colour: "d73a4a" }, { name: "calendar" }],
  reviewers: [
    { actor: { login: "mira", name: "Mira Chen" }, state: "approved" },
    { actor: { login: "platform" }, state: "pending", isTeam: true },
  ],
  checks: { state: "failure", total: 8, failed: 1 },
  stats: { additions: 12, deletions: 3, changedFileCount: 1 },
};

const checks: PullRequestViewCheck[] = [
  { name: "lint", state: "failure", url: "https://example.com/checks/1" },
  ...Array.from({ length: 7 }, (_, index): PullRequestViewCheck => ({ name: `test ${index + 1}`, state: "success" })),
];

const slot = (name: string) => `[data-slot="pull-request-view-${name}"]`;

describe("PullRequestView", () => {
  it("shows the pull request: title, number, state, author, branches, counts, labels, reviewers and merge state", () => {
    const wrapper = mount(PullRequestView, { props: { pull, checks, mergeState: "blocked" }, slots: { description: () => h("p", "Rendered by the app") } });

    expect(wrapper.attributes("data-slot")).toBe("pull-request-view");
    expect(wrapper.get("h2").text()).toBe(pull.title);
    const link = wrapper.get(slot("number"));
    expect(link.text()).toBe("#128");
    expect(link.attributes("href")).toBe(pull.url);
    expect(link.attributes("aria-label")).toBe("Open pull request #128 in a new tab");
    expect(wrapper.get(slot("repo")).text()).toBe("acme/calendar");
    expect(wrapper.get(slot("state")).text()).toBe("Open");
    expect(wrapper.get(slot("author-name")).text()).toBe("Leo Park");
    expect(wrapper.get(`${slot("author")} time`).attributes("datetime")).toBe("2026-12-18T09:00:00Z");
    expect(wrapper.findAll(slot("branch")).map(branch => branch.text())).toEqual(["main", "fix/month-range"]);
    expect(wrapper.get(slot("branches")).attributes("aria-label")).toBe("fix/month-range into main");
    expect(wrapper.get(slot("stats")).text()).toBe("1 file+12−3");
    expect(wrapper.get(slot("description")).text()).toBe("Rendered by the app");
    expect(wrapper.findAll(slot("label")).map(label => [label.text(), label.attributes("style")])).toEqual([["bug", "--vh-label-color: #d73a4a;"], ["calendar", undefined]]);
    expect(wrapper.findAll(slot("reviewer")).map(reviewer => [reviewer.get(slot("reviewer-name")).text(), reviewer.get(slot("reviewer-state")).text()])).toEqual([["Mira Chen", "Approved"], ["platform", "Waiting"]]);
    expect(wrapper.get(`${slot("merge")} dd`).text()).toBe("Merging is blocked");
    expect(wrapper.find(slot("review")).exists()).toBe(false);
  });

  it("summarizes the checks, lists each one with its state and link, and folds a long list", async () => {
    const wrapper = mount(PullRequestView, { props: { pull, checks, maxChecks: 3 } });

    const toggle = wrapper.get(slot("checks-toggle"));
    expect(toggle.text()).toBe("1 of 8 checks failed");
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(wrapper.find(slot("check")).exists()).toBe(false);

    await toggle.trigger("click");
    expect(toggle.attributes("aria-expanded")).toBe("true");
    const rows = wrapper.findAll(slot("check"));
    expect(rows.map(row => row.text())).toEqual(["lintFailed", "test 1Passed", "test 2Passed"]);
    expect(rows[0]!.get("a").attributes("href")).toBe("https://example.com/checks/1");
    expect(rows[1]!.find("a").exists()).toBe(false);

    const more = wrapper.get(slot("checks-more"));
    expect(more.text()).toBe("Show 5 more");
    await more.trigger("click");
    expect(wrapper.findAll(slot("check"))).toHaveLength(8);
    expect(wrapper.get(slot("checks-more")).text()).toBe("Show fewer");
  });

  it("puts the review box on top and emits the verdict with the summary", async () => {
    const wrapper = mount(PullRequestView, { props: { pull, canReview: true }, slots: { "review-note": () => "sends 2 comments" } });

    const form = wrapper.get("form");
    expect(wrapper.element.firstElementChild).toBe(form.element);
    expect(wrapper.find(`#${CSS.escape(form.attributes("aria-labelledby")!)}`).text()).toBe("Your review");
    expect(form.text()).toContain("sends 2 comments");
    const [comment, request, approve] = form.findAll("button");
    expect([comment!.text(), request!.text(), approve!.text()]).toEqual(["Comment", "Request changes", "Approve"]);
    expect([comment!.attributes("disabled"), request!.attributes("disabled"), approve!.attributes("disabled")]).toEqual(["", "", undefined]);

    const field = form.get("textarea");
    expect(field.attributes("aria-label")).toBe("Review summary");
    await field.setValue("  Reads well.  ");
    await request!.trigger("click");
    await approve!.trigger("click");
    expect(wrapper.emitted("submit")).toEqual([[{ event: "request_changes", body: "Reads well." }], [{ event: "approve", body: "" }]]);
    expect(field.element.value).toBe("");
  });

  it("lets pending comments stand in for a summary, keeps a controlled summary, and locks the form while busy", async () => {
    const wrapper = mount(PullRequestView, { props: { pull, canReview: true, pending: 2, summary: "Kept" } });
    const [comment] = wrapper.findAll("form button");
    await comment!.trigger("click");
    expect(wrapper.emitted("submit")).toEqual([[{ event: "comment", body: "Kept" }]]);
    expect(wrapper.get("textarea").element.value).toBe("Kept");

    await wrapper.get("textarea").setValue("Changed");
    expect(wrapper.emitted("update:summary")).toEqual([["Changed"]]);

    await wrapper.setProps({ busy: true });
    expect(wrapper.findAll("form button").every(button => button.attributes("disabled") === "")).toBe(true);
  });

  it("opens the diff from the counts", async () => {
    const wrapper = mount(PullRequestView, { props: { pull } });
    await wrapper.get(slot("stats")).trigger("click");
    expect(wrapper.emitted("open")).toEqual([[{ target: "diff" }]]);
  });

  it("renders partial data without empty rows", () => {
    const wrapper = mount(PullRequestView, { props: { pull: { ref: { number: "7" }, title: "t".repeat(300), state: "merged" } } });

    expect(wrapper.get(slot("state")).text()).toBe("Merged");
    expect(wrapper.get(slot("number")).element.tagName).toBe("SPAN");
    for (const part of ["repo", "author", "branches", "stats", "checks", "description", "reviewers", "labels", "merge"]) expect(wrapper.find(slot(part)).exists(), part).toBe(false);
    expect(wrapper.get("h2").text()).toHaveLength(300);
  });

  it("shows the display number of a forge such as Tangled", () => {
    const wrapper = mount(PullRequestView, { props: { pull: { ref: { number: "at://did:plc:a/sh.tangled.repo.pull/3k", displayNumber: "12" }, title: "t", state: "open" } } });
    expect(wrapper.get(slot("number")).text()).toBe("#12");
  });

  it("names a draft and a check summary with no list", () => {
    const wrapper = mount(PullRequestView, { props: { pull: { ...pull, isDraft: true, checks: { state: "pending", url: "https://example.com/checks" } } } });
    expect(wrapper.get(slot("state")).text()).toBe("Draft");
    const summary = wrapper.get(slot("checks-summary"));
    expect(summary.text()).toBe("Checks are running");
    expect(summary.attributes("href")).toBe("https://example.com/checks");
    expect(wrapper.find(slot("checks-toggle")).exists()).toBe(false);
  });

  it("shows a skeleton while it loads", () => {
    const wrapper = mount(PullRequestView, { props: { loading: true } });
    expect(wrapper.attributes("aria-busy")).toBe("true");
    expect(wrapper.findAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
    expect(wrapper.find("h2").exists()).toBe(false);
  });
});
