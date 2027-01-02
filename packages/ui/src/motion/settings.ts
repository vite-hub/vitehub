interface MotionSettings {
  query?: MediaQueryList;
  reduced?: boolean;
  slowFactor?: number;
  listeners: Set<() => void>;
}

const settingsKey = Symbol.for("vite-hub.motion.settings");

function sharedSettings(): MotionSettings {
  const shared: unknown = Reflect.get(globalThis, settingsKey);
  // SAFETY: only copies of this module write the key, with an object of this shape.
  if (shared) return shared as MotionSettings;
  const settings: MotionSettings = { listeners: new Set() };
  Reflect.set(globalThis, settingsKey, settings);
  return settings;
}

/**
 * The reduced motion and the slow factor that the page set last. A page can load more than one copy of the motion code:
 * the one in `@vite-hub/ui` and the one that the `motion` registry item installs. A copy with no setting of its own
 * follows these.
 */
export const motionSettings = sharedSettings();
