// src/foundation/kernel/input-source.ts
import { sourceOf, trackInput } from "./modality.js";
import { changeFrom, commitFrom } from "./change.js";
import {
  createDetails,
  resolveSource,
  withSource
} from "./details.js";
var changeSource = (reason, event) => resolveSource(reason, event && (() => sourceOf(event)));
function inputSource() {
  trackInput();
  return changeSource;
}
function createChange(context, source = inputSource()) {
  return changeFrom(context, source);
}
function createCommit(context, source = inputSource()) {
  return commitFrom(context, source);
}
function dispatch(context, name, value, details) {
  const callbackDetails = createDetails(
    details,
    details.source ?? changeSource(details.reason, details.event)
  );
  const callback = context.options()[name];
  if (typeof callback === "function") {
    withSource(
      callbackDetails.source,
      () => callback(
        value,
        callbackDetails
      )
    );
  }
  return callbackDetails.canceled;
}
export {
  changeSource,
  createChange,
  createCommit,
  dispatch,
  inputSource
};
