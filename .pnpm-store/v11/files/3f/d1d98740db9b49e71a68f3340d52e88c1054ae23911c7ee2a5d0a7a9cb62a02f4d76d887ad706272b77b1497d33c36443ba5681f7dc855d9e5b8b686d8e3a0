// src/foundation/popups/popup-modality.ts
import { modalityOf, trackModality } from "../kernel/modality.js";
function popupModality(core) {
  return (el) => trackModality(
    el,
    modalityOf(core.popup.opener()),
    () => core.rules?.modalityKeys ? core.rules.modalityKeys() : [core.triggerElement()]
  );
}
export {
  popupModality
};
