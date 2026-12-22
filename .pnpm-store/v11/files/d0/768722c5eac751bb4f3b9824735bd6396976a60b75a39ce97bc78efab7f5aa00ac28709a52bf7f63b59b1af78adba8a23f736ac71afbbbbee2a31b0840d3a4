// src/components/dialog/alert-dialog.ts
import { createPopupController } from "../../foundation/popups/popup.js";
import { isControllerAttached } from "../../foundation/kernel/controller.js";
import {
  overlays as sharedOverlays
} from "../../page/overlays/overlays.js";
import { defineDialog } from "./dialog-primitive.js";
function createAlertDialogController() {
  return createPopupController();
}
function createConfirm({
  overlays = sharedOverlays
} = {}) {
  const controller = createAlertDialogController();
  let previous = Promise.resolve();
  let unanswered = 0;
  let hosted = false;
  const own = () => isControllerAttached(controller) && !hosted;
  const ask = (payload, signal) => new Promise((resolve) => {
    let opened = false;
    const withdraw = () => {
      if (!opened) {
        hosted = false;
        overlays.unmount(id);
        resolve(false);
      }
    };
    const id = overlays.mount("confirm", {
      controller,
      payload,
      // Once, even when a framework runs the host's effect twice, like React's StrictMode.
      open: () => {
        if (opened) {
          return;
        }
        opened = true;
        controller.open({ payload, signal }).then(({ returnValue }) => resolve(returnValue === "confirm"));
      },
      done: () => {
        signal?.removeEventListener("abort", withdraw);
        hosted = false;
        overlays.unmount(id);
        if (!opened) {
          resolve(false);
        }
      }
    });
    hosted = true;
    signal?.addEventListener("abort", withdraw, { once: true });
  });
  const answer = (payload, signal) => {
    if (signal?.aborted) {
      return Promise.resolve(false);
    }
    return own() ? controller.open({ payload, signal }).then(({ returnValue }) => returnValue === "confirm") : ask(payload, signal);
  };
  const withdrawable = (asked, signal) => new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const withdraw = () => resolve(false);
    signal.addEventListener("abort", withdraw, { once: true });
    asked.then((answered) => {
      signal.removeEventListener("abort", withdraw);
      resolve(answered);
    });
  });
  const confirm2 = (payload, {
    signal
  } = {}) => {
    const asked = !unanswered && own() ? answer(payload, signal) : previous.then(() => answer(payload, signal));
    unanswered++;
    asked.then(() => unanswered--);
    previous = asked;
    return signal ? withdrawable(asked, signal) : asked;
  };
  return Object.assign(confirm2, {
    /** The alert dialog's controller. Pass it as the `controller` option of your own alert dialog. */
    controller
  });
}
var confirm = /* @__PURE__ */ createConfirm();
var alertDialogPrimitive = /* @__PURE__ */ defineDialog(
  "alert-dialog",
  true,
  {
    onOpenChange: "callback",
    onPayloadChange: "callback",
    controller: "value"
  }
);
var alertDialog = alertDialogPrimitive;
export {
  alertDialog,
  confirm,
  createAlertDialogController,
  createConfirm
};
