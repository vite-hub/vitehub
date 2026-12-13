import { ref, watch } from "vue";

const wordWrap = ref(true);
try {
  wordWrap.value = globalThis.localStorage?.getItem("vitehub.console.wordWrap") !== "false";
} catch {
  // Storage may be disabled; fall back to the default word wrap setting.
}
watch(wordWrap, value => {
  try {
    globalThis.localStorage?.setItem("vitehub.console.wordWrap", String(value));
  } catch {
    // Storage may be disabled or full; keep the word wrap toggle in memory.
  }
});

/** Shared by file and trace previews, including open inspector panes. */
export function useConsoleWordWrap() { return wordWrap; }
