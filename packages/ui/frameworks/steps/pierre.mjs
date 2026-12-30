export function rendered(slot, inside = "[data-line]") {
  return page => page.waitForFunction(([host, part]) => [...document.querySelectorAll(`[data-slot="${host}"]`)].every(element => element.shadowRoot?.querySelector(part)) && document.querySelector(`[data-slot="${host}"]`), [slot, inside], { timeout: 20_000 })
}

export const tabs = [1, 2].map(turn => ({ name: `Tab ${turn}`, run: page => page.keyboard.press("Tab") }))
