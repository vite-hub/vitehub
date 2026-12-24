import { computed, h, onScopeDispose, shallowRef } from "vue";
import {
  createRenderRun,
  type RenderRunnerOptions,
  renderRunState,
  renderRunTabs,
  type WorkspaceRenderContext,
  type WorkspaceRenderResult,
} from "../../internal/workspace-render-core.ts";
import { WorkspaceIssues } from "../workspace-issues.ts";
import type { WorkspaceFiles, WorkspaceRun, WorkspaceRunner } from "../workspace.ts";

export type { RenderRunnerOptions, WorkspaceRenderContext, WorkspaceRenderResult };

/**
 * Runs the files of a `Workspace` through `fn` in the page, 200 ms after the last edit, and shows the HTML in an
 * Output tab and the problems in an Issues tab. `fn` gets the open example too, with its `assets`. A result for older
 * files never replaces a newer one, and a thrown error becomes an issue. The file of an issue opens in the editor on a
 * click. Every device can run it.
 */
export function render(fn: (files: WorkspaceFiles, context: WorkspaceRenderContext) => Promise<WorkspaceRenderResult>, options: RenderRunnerOptions = {}): WorkspaceRunner {
  function start({ example, files, show }: Parameters<WorkspaceRunner["start"]>[0]): WorkspaceRun {
    const core = createRenderRun({ changed: (next) => { state.value = next; }, example, files, fn, options });
    const state = shallowRef(core.state());
    const issues = computed(() => state.value.issues.length);
    onScopeDispose(core.connect());

    return {
      files: computed(() => state.value.files),
      setFiles: core.setFiles,
      keeps: () => true,
      open: core.open,
      tabs: computed(() => renderRunTabs(issues.value)),
      panel(tab) {
        if (tab === "output") {
          return h("iframe", {
            class: "vh-workspace-frame",
            ref: (element: unknown) => core.frame(element instanceof HTMLIFrameElement ? element : undefined),
            sandbox: "allow-scripts allow-popups",
            srcdoc: state.value.html,
            title: "Output",
          });
        }
        if (tab === "issues") return h("div", { class: "vh-workspace-scroll" }, h(WorkspaceIssues, { empty: "No issues.", issues: state.value.issues, onShow: show }));
        return undefined;
      },
      state: computed(() => renderRunState(state.value)),
    };
  }

  return { start };
}
