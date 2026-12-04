import { forceReducedMotion, installMotion, setMotionSlowFactor, shake } from "../../../src/motion.ts";

installMotion();

const spot = document.querySelector<HTMLElement>("[data-test=spot]")!;

Object.assign(window, {
  setSlow: (factor: number) => setMotionSlowFactor(factor),
  setReduced: (value: boolean | undefined) => forceReducedMotion(value),
  shakeBox: () => shake(document.querySelector<HTMLElement>("[data-test=box]")!),
  openBubble: () => {
    const bubble = document.createElement("div");
    bubble.className = "bubble";
    bubble.dataset.test = "bubble";
    bubble.setAttribute("data-motion-appear", ".pin");
    bubble.append(Object.assign(document.createElement("span"), { textContent: "A new comment" }));
    spot.append(bubble);
  },
  closeBubble: () => spot.querySelector("[data-test=bubble]")?.remove(),
  chevronAngle: (selector: string) => {
    const chevron = document.querySelector<HTMLElement>(selector)!;
    const rotate = getComputedStyle(chevron).rotate;
    return { inline: chevron.style.rotate, angle: rotate === "none" ? 0 : Number.parseFloat(rotate.split(" ").at(-1)!) };
  },
  pressControl: (selector: string) => {
    const control = document.querySelector<HTMLElement>(selector)!;
    const init = { bubbles: true, composed: true, isPrimary: true, pointerId: 1, pointerType: "mouse", button: 0 };
    control.dispatchEvent(new PointerEvent("pointerdown", { ...init, buttons: 1 }));
    control.dispatchEvent(new PointerEvent("pointerup", init));
    control.click();
  },
  leaveMark: () => document.querySelector("[data-test=mark]")!.setAttribute("data-leaving", "true"),
  showMark: () => document.querySelector("[data-test=mark]")!.removeAttribute("data-leaving"),
});

for (const button of document.querySelectorAll<HTMLElement>("[data-test=disclosure], [data-test=off-disclosure]")) {
  button.addEventListener("click", () => button.setAttribute("aria-expanded", String(button.getAttribute("aria-expanded") !== "true")));
}

Object.assign(window, { ready: true });
