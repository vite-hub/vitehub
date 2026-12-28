import { describe, expect, it } from "vitest";
import { defineComponent, h } from "vue";
import { CommentThread } from "../src/components/comment-thread.ts";
import { CopyButton } from "../src/components/copy-button.ts";
import { createViteHubUI } from "../src/config.ts";
import { ViteHubButton, ViteHubTabs } from "../src/ui-sdk/components.ts";
import { commentAuthor as ana, makeCommentThread } from "./support/comments.ts";
import { renderSSR } from "./support/dom.ts";

const CustomIcon = defineComponent({
  props: { name: String },
  setup: props => () => h("span", { "data-custom-icon": props.name }),
});

const thread = makeCommentThread(1);

describe("the components of the parts", () => {
  it("renders the ui-sdk components", async () => {
    const html = await renderSSR(() => h(CommentThread, { thread, user: ana }));
    expect(html).toContain('aria-label="Resolve"');
    expect(html).toContain('data-slot="button"');
    expect(html).not.toContain("<ubutton");
  });

  it("ignores components that the app registers by Nuxt UI's names", async () => {
    const html = await renderSSR(
      () => h(CommentThread, { thread, user: ana }),
      (app) => app.component("UButton", defineComponent({ setup: () => () => h("button", { "data-app-button": "" }) })),
    );
    expect(html).toContain('data-slot="button"');
    expect(html).not.toContain("data-app-button");
  });
});

describe("ui-sdk icons", () => {
  it("uses the icon slot inside CopyButton", async () => {
    const html = await renderSSR(
      () => h(CopyButton, { value: "Copy this" }, { icon: () => h(CustomIcon, { name: "custom:copy" }) }),
      (app) => app.use(createViteHubUI()),
    );
    expect(html).toContain('data-custom-icon="custom:copy"');
    expect(html).not.toContain("lucide-copy");
  });

  it("draws leading, trailing, loading and tab icons with the iconComponent", async () => {
    const html = await renderSSR(
      () => h("div", [
        h(ViteHubButton, { icon: "custom:leading", trailingIcon: "custom:trailing" }),
        h(ViteHubButton, { loading: true }),
        h(ViteHubTabs, { items: [{ icon: "custom:tab", label: "Files", value: "files" }] }),
      ]),
      (app) => app.use(createViteHubUI({ iconComponent: CustomIcon })),
    );
    for (const name of ["custom:leading", "custom:trailing", "i-lucide-loader-circle", "custom:tab"]) {
      expect(html).toContain(`data-custom-icon="${name}"`);
    }
  });

  it("draws the iconComponent inside the parts", async () => {
    const html = await renderSSR(
      () => h(CommentThread, { thread, user: ana }),
      (app) => app.use(createViteHubUI({ iconComponent: CustomIcon })),
    );
    expect(html).toContain('data-custom-icon="i-lucide-check"');
    expect(html).not.toContain("<svg");
  });

  it("keeps bundled Lucide shapes without an iconComponent", async () => {
    const html = await renderSSR(() => h(CopyButton, { value: "Copy this" }), (app) => app.use(createViteHubUI()));
    expect(html).toContain("<svg");
    expect(html).toContain("<path");
  });
});
