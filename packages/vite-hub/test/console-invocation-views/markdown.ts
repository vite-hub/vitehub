import { Markdown } from "@vite-hub/ui";
import { mount } from "@vue/test-utils";
import { expect, vi } from "vitest";

export async function loadMarkdown(): Promise<void> {
  const wrapper = mount(Markdown, { props: { value: "**Loaded**" } });
  await vi.waitFor(() => expect(wrapper.find("strong").text()).toBe("Loaded"), { timeout: 30_000 });
  wrapper.unmount();
}
