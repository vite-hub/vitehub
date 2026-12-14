import { renderToString } from "@vue/server-renderer";
import { describe, expect, it } from "vitest";
import { createSSRApp, defineComponent, h } from "vue";
import { createViteHubUI } from "../src/config.ts";
import { nuxtIconComponent } from "../src/internal/nuxt-icon.ts";
import { ViteHubIcon } from "../src/ui-sdk/stand-ins.ts";

const named = (tag: string) => defineComponent({ props: { name: String }, setup: (props) => () => h("i", { "data-from": tag, "data-name": props.name }) });

async function renderIcon(before?: (app: ReturnType<typeof createSSRApp>) => void, after?: (app: ReturnType<typeof createSSRApp>) => void, name = "i-mingcute-add-line"): Promise<string> {
  const app = createSSRApp({ render: () => h(ViteHubIcon, { name }) });
  before?.(app);
  app.use(createViteHubUI({ iconComponent: nuxtIconComponent(app) }));
  after?.(app);
  return renderToString(app);
}

describe("the UIcon that the Nuxt plugin gives the parts", () => {
  it("is the Icon of @nuxt/icon, which draws app icon names, when the app has it", async () => {
    const html = await renderIcon((app) => app.component("Icon", named("nuxt-icon")), undefined, "i-lucide-plus");
    expect(html).toContain('data-from="nuxt-icon"');
    expect(html).toContain('data-name="i-lucide-plus"');
  });

  it.each(["i-mingcute-add-line", "i-mingcute-arrow-up-line"])("draws %s without asking bare Nuxt Icon for MingCute", async (name) => {
    const html = await renderIcon((app) => app.component("Icon", named("nuxt-icon")), undefined, name);
    expect(html).toContain('<svg fill="currentColor"');
    expect(html).toContain("<path d=");
    expect(html).not.toContain("data-from");
  });

  it("is a UIcon that the app registered, even one registered after the plugin ran", async () => {
    const html = await renderIcon((app) => app.component("Icon", named("nuxt-icon")), (app) => app.component("UIcon", named("app")));
    expect(html).toContain('data-from="app"');
    expect(html).not.toContain("nuxt-icon");
  });

  it("is the drawn Lucide icon when the app has no @nuxt/icon", async () => {
    const html = await renderIcon(undefined, undefined, "i-lucide-check");
    expect(html).toContain("<svg");
    expect(html).not.toContain("data-from");
  });
});
