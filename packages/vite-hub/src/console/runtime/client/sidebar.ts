import { computed, ref } from "vue"
import type { ConsoleMenuItem } from "../components/console-overlay"

/** The browser keeps the person's choice: `open` shows the labels, `closed` keeps the icon rail. */
export const consoleSidebarStorageKey = "vitehub-console:sidebar"

const drawerQuery = "(max-width: 47.999rem)"

function readOpen(): boolean {
  try {
    return globalThis.localStorage?.getItem(consoleSidebarStorageKey) === "open"
  }
  catch {
    return false
  }
}

interface ConsoleMediaQuery {
  readonly matches: boolean
  addEventListener(type: "change", listener: () => void): void
}

const pinned = ref(readOpen())
const drawer = ref(false)
const secondary = ref(0)
const besideSecondary = ref(false)

const matchMedia: unknown = Reflect.get(globalThis, "matchMedia")
// SAFETY: `matchMedia` is the browser function, which returns a MediaQueryList with these members.
const media = typeof matchMedia === "function" ? (matchMedia as (query: string) => ConsoleMediaQuery).call(globalThis, drawerQuery) : undefined
const narrow = ref(media?.matches ?? false)
media?.addEventListener("change", () => {
  narrow.value = media.matches
  drawer.value = false
})

/**
 * The sidebar shows its labels: pinned open on a wide screen, or open as a drawer on a narrow one. Beside the sidebar of
 * a page, it keeps the icon rail until the person opens it.
 */
export const consoleSidebarOpen = computed(() => narrow.value ? drawer.value : secondary.value ? besideSecondary.value : pinned.value)

/** The sidebar covers the page instead of moving it, on a narrow screen. */
export const consoleSidebarDrawer = computed(() => narrow.value)

/**
 * Open or close the sidebar. A wide screen keeps the choice for the next visit. Beside the sidebar of a page, the choice
 * lasts until that sidebar leaves.
 */
export function setConsoleSidebarOpen(open: boolean): void {
  if (narrow.value) {
    drawer.value = open
    return
  }
  if (secondary.value) {
    besideSecondary.value = open
    return
  }
  pinned.value = open
  try {
    globalThis.localStorage?.setItem(consoleSidebarStorageKey, open ? "open" : "closed")
  }
  catch {
    // Storage may be disabled or full; keep the sidebar preference in memory.
  }
}

/**
 * A page with its own sidebar calls it while that sidebar shows, so the two do not take the page together. The Console
 * sidebar goes to its icon rail and the stored choice stays for the other pages. Call the returned function when the
 * sidebar of the page leaves.
 */
export function holdConsoleSidebarRail(): () => void {
  secondary.value++
  return () => {
    secondary.value--
    if (!secondary.value) besideSecondary.value = false
  }
}

export function toggleConsoleSidebar(): void {
  setConsoleSidebarOpen(!consoleSidebarOpen.value)
}

/** A drawer closes after a page change, so the page that opened is not covered. */
export function closeConsoleSidebarDrawer(): void {
  drawer.value = false
}

/**
 * The "Add primitive" item of the sidebar sets it. The dialog that lists the primitives to add binds to it.
 */
export const consoleAddPrimitiveOpen = ref(false)

/** The Docs row of the user menu. It opens the Console docs in a new tab. */
export const consoleDocsItem: ConsoleMenuItem = {
  icon: "i-lucide-book-open",
  label: "Docs",
  to: "https://vitehub.dev/docs/console/get-started#link-a-deployed-app",
  target: "_blank",
  trailingIcon: "i-lucide-arrow-up-right",
}

/** Each request to open the search palette, from the Search row of the sidebar. The palette of the page watches it. */
export const consoleSearchRequests = ref(0)

export function openConsoleSearch(): void {
  consoleSearchRequests.value++
}
