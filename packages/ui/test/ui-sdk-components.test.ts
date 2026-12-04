import type { CommentThread as CommentThreadModel } from "@vite-hub/comments/client";
import { renderToString } from "@vue/server-renderer";
import { describe, expect, it } from "vitest";
import { createSSRApp, defineComponent, h } from "vue";
import { CommentThread } from "../src/components/comment-thread.ts";
import { CopyButton } from "../src/components/copy-button.ts";
import { createViteHubUI } from "../src/config.ts";
import { ViteHubButton, ViteHubTabs } from "../src/ui-sdk/components.ts";

const CustomIcon = defineComponent({
  props: { name: String },
  setup: props => () => h("span", { "data-custom-icon": props.name }),
});

const ana = { id: "ana", name: "Ana Ruiz" };
const thread: CommentThreadModel = {
  anchor: { kind: "page" },
  author: ana,
  createdAt: 1_000,
  id: "thread-1",
  messages: [{ attachments: [], author: ana, body: "Comment", createdAt: 1_000, id: "message-1", mentions: [], threadId: "thread-1" }],
  n: 1,
  scope: "site",
  status: "open",
  subject: { id: "/pricing", kind: "page" },
  updatedAt: 1_000,
};

describe("the components of the parts", () => {
  it("renders the ui-sdk components", async () => {
    const html = await renderToString(createSSRApp({ render: () => h(CommentThread, { thread, user: ana }) }));
    expect(html).toContain('aria-label="Resolve"');
    expect(html).toContain('data-slot="button"');
    expect(html).not.toContain("<ubutton");
  });

  it("ignores components that the app registers by Nuxt UI's names", async () => {
    const app = createSSRApp({ render: () => h(CommentThread, { thread, user: ana }) });
    app.component("UButton", defineComponent({ setup: () => () => h("button", { "data-app-button": "" }) }));
    const html = await renderToString(app);
    expect(html).toContain('data-slot="button"');
    expect(html).not.toContain("data-app-button");
  });
});

describe("ui-sdk icons", () => {
  it("uses the icon slot inside CopyButton", async () => {
    const app = createSSRApp({ render: () => h(CopyButton, { value: "Copy this" }, { icon: () => h(CustomIcon, { name: "custom:copy" }) }) });
    app.use(createViteHubUI());
    const html = await renderToString(app);
    expect(html).toContain('data-custom-icon="custom:copy"');
    expect(html).not.toContain("lucide-copy");
  });

  it("draws leading, trailing, loading and tab icons with the iconComponent", async () => {
    const app = createSSRApp({ render: () => h("div", [
      h(ViteHubButton, { icon: "custom:leading", trailingIcon: "custom:trailing" }),
      h(ViteHubButton, { loading: true }),
      h(ViteHubTabs, { items: [{ icon: "custom:tab", label: "Files", value: "files" }] }),
    ]) });
    app.use(createViteHubUI({ iconComponent: CustomIcon }));
    const html = await renderToString(app);
    for (const name of ["custom:leading", "custom:trailing", "i-lucide-loader-circle", "custom:tab"]) {
      expect(html).toContain(`data-custom-icon="${name}"`);
    }
  });

  it("draws the iconComponent inside the parts", async () => {
    const app = createSSRApp({ render: () => h(CommentThread, { thread, user: ana }) });
    app.use(createViteHubUI({ iconComponent: CustomIcon }));
    const html = await renderToString(app);
    expect(html).toContain('data-custom-icon="i-lucide-check"');
    expect(html).not.toContain("<svg");
  });

  it("keeps bundled Lucide shapes without an iconComponent", async () => {
    const app = createSSRApp({ render: () => h(CopyButton, { value: "Copy this" }) });
    app.use(createViteHubUI());
    const html = await renderToString(app);
    expect(html).toContain("<svg");
    expect(html).toContain("<path");
  });
});
