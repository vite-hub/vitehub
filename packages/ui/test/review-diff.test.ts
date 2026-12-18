// @vitest-environment happy-dom

import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { h } from "vue";
import { ReviewDiff } from "../src/components/review-diff.ts";
import type { ReviewDiffFile } from "../src/components/review-diff.ts";

const big = `@@ -1,3 +1,3 @@\n${"-old\n".repeat(3)}${"+new\n".repeat(3)}`;
const files: ReviewDiffFile[] = [
  { path: "src/a.ts", status: "modified", patch: "@@ -1,2 +1,2 @@\n one\n-two\n+2\n@@ -10,2 +10,3 @@\n ten\n+eleven\n twelve" },
  { path: "src/big.ts", status: "modified", patch: big },
  { path: "logo.png", status: "added" },
];

function patches(wrapper: ReturnType<typeof mount>): string[] {
  return wrapper.findAllComponents({ name: "PatchDiff" }).map((diff) => diff.props("patch"));
}

describe("ReviewDiff", () => {
  it("lists each file as a disclosure and starts a large file closed", async () => {
    const wrapper = mount(ReviewDiff, { props: { files, collapseAbove: 5 }, attachTo: document.body });

    expect(wrapper.attributes("data-slot")).toBe("review-diff");
    expect(wrapper.find("h3").exists()).toBe(false);
    const headers = wrapper.findAll('[data-slot="review-diff-file-header"]');
    expect(headers.map((header) => [header.element.tagName, header.attributes("aria-expanded")])).toEqual([["BUTTON", "true"], ["BUTTON", "false"], ["DIV", undefined]]);
    expect(headers[0]!.text()).toBe("src/a.tsmodified+2−1");
    expect(headers[2]!.text()).toContain("No diff: the file is binary or too large.");
    expect(patches(wrapper)).toHaveLength(1);

    await headers[1]!.trigger("click");
    expect(headers[1]!.attributes("aria-expanded")).toBe("true");
    expect(wrapper.find(`#${CSS.escape(headers[1]!.attributes("aria-controls")!)}`).exists()).toBe(true);
    expect(patches(wrapper)).toHaveLength(2);
    await headers[0]!.trigger("click");
    expect(headers[0]!.attributes("aria-expanded")).toBe("false");
    expect(patches(wrapper)).toHaveLength(1);
    wrapper.unmount();
  });

  it("shows the groups in order, then every hunk that no group cites", () => {
    const groups = [
      { id: "first", title: "First", summary: "Why it comes first.", files: [{ path: "src/a.ts", hunks: [1] }, { path: "missing.ts" }, { path: "src/a.ts", hunks: [1, 9] }] },
      { id: "second", title: "Second", files: [{ path: "src/a.ts" }] },
    ];
    const wrapper = mount(ReviewDiff, { props: { files, groups, otherLabel: "The rest" } });

    expect(wrapper.findAll("section h3").map((heading) => heading.text())).toEqual(["First", "Second", "The rest"]);
    expect(wrapper.find('[data-slot="review-diff-group-summary"]').text()).toBe("Why it comes first.");
    const shown = wrapper.findAll('[data-slot="review-diff-group"]').map((group) => group.findAll('[data-slot="review-diff-file-path"]').map((path) => path.text()));
    expect(shown).toEqual([["src/a.ts"], ["src/a.ts"], ["src/big.ts", "logo.png"]]);
    const hunks = patches(wrapper).flatMap((patch) => patch.match(/^@@ .* @@/gm) ?? []);
    expect(hunks.sort()).toEqual(["@@ -1,2 +1,2 @@", "@@ -1,3 +1,3 @@", "@@ -10,2 +10,3 @@"]);
    wrapper.unmount();
  });

  it("renders the header slots", () => {
    const wrapper = mount(ReviewDiff, {
      props: { files, groups: [{ id: "g", title: "Group", files: [{ path: "src/a.ts" }] }] },
      slots: {
        "file-header": ({ file, additions, deletions }) => `${file.path} ${additions}/${deletions}`,
        "group-header": ({ group }) => h("em", `${group.id}!`),
      },
    });

    expect(wrapper.find("h3").html()).toContain("<em>g!</em>");
    expect(wrapper.find('button[data-slot="review-diff-file-header"]').text()).toBe("src/a.ts 2/1");
    expect(wrapper.find('[data-slot="review-diff-chevron"] svg').exists()).toBe(true);
    wrapper.unmount();
  });

  it("renders a comment on its line through the annotation slot", async () => {
    const annotations = { "src/a.ts": [{ side: "additions" as const, lineNumber: 11, metadata: "Why eleven?" }] };
    const groups = [{ id: "g", title: "Group", files: [{ path: "src/a.ts", hunks: [0] }] }];
    const wrapper = mount(ReviewDiff, {
      props: { files: files.slice(0, 1), groups, annotations },
      slots: { annotation: ({ file, annotation }) => h("p", { "data-comment": "" }, `${file.path}: ${String(annotation.metadata)}`) },
      attachTo: document.body,
    });

    await vi.waitFor(() => expect(wrapper.findAll("[data-comment]")).toHaveLength(1));
    const comment = wrapper.get("[data-comment]");
    expect(comment.text()).toBe("src/a.ts: Why eleven?");
    const host = comment.element.closest("diffs-container")!;
    expect(comment.element.closest("[slot]")!.getAttribute("slot")).toBe("annotation-additions-11");
    expect(host.shadowRoot!.textContent).toContain("eleven");
    expect(host.closest('[data-slot="review-diff-group"]')!.querySelector("h3")!.textContent).toBe("Other changes");
    wrapper.unmount();
  });

  it("selects the lines of the gutter button for a new comment", async () => {
    const plain = mount(ReviewDiff, { props: { files } });
    expect(plain.findComponent({ name: "PatchDiff" }).props("options").enableGutterUtility).toBeUndefined();
    expect(plain.findComponent({ name: "PatchDiff" }).props("selectedLines")).toBeUndefined();
    plain.unmount();

    const wrapper = mount(ReviewDiff, { props: { files, selectedLines: {} } });
    const diff = wrapper.findComponent({ name: "PatchDiff" });
    expect(diff.props("options").enableGutterUtility).toBe(true);
    const range = { start: 10, end: 11, side: "additions" as const };
    diff.props("options").onGutterUtilityClick(range);
    expect(wrapper.emitted("update:selectedLines")).toEqual([[{ "src/a.ts": range }]]);
    expect(diff.props("selectedLines")).toBeNull();
    await wrapper.setProps({ selectedLines: { "src/a.ts": range } });
    expect(diff.props("selectedLines")).toEqual(range);
    wrapper.unmount();
  });
});
