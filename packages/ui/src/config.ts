import type { Plugin } from "vue";
import { vRing } from "./components/motion.ts";
import { createUIPlugin, type ViteHubUIOptions } from "./internal/config-base.ts";
import { setMotionPressMode } from "./motion/effects/press.ts";
import { installMotion } from "./motion/install.ts";

export {
  createViteHubUIWithDeferredMotion,
  useViteHubUIIconComponent,
  useViteHubUIIcons,
  useViteHubUIMotionEnabled,
  type MotionPressMode,
  type ViteHubUIIconOptions,
  type ViteHubUIMotionOptions,
  type ViteHubUIOptions,
} from "./internal/config-base.ts";

export function createViteHubUI(options: ViteHubUIOptions = {}): Plugin {
  return createUIPlugin(options, vRing, (app, press) => {
    if (press !== undefined) setMotionPressMode(press);
    app.onUnmount(installMotion());
  });
}
