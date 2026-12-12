/* A comment draft follows its bound value and keeps a local value for hosts without v-model. */
import { computed, shallowRef } from "vue";

export function draftModel<T>(bound: () => T | undefined, start: T, update: (value: T) => void) {
  const local = shallowRef(start);
  return computed({
    get: () => bound() ?? local.value,
    set: (value: T) => {
      local.value = value;
      update(value);
    },
  });
}
