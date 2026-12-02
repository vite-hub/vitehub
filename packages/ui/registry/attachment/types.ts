export type AttachmentStatus = "idle" | "uploading" | "processing" | "error" | "done";
export type AttachmentSize = "xs" | "sm" | "md";
export type AttachmentOrientation = "horizontal" | "vertical";
export type AttachmentMediaKind = "icon" | "image";

export interface AttachmentProps {
  status?: AttachmentStatus;
  size?: AttachmentSize;
  orientation?: AttachmentOrientation;
}

export interface AttachmentSlots {
  default?: () => unknown;
}

export interface AttachmentMediaProps {
  kind?: AttachmentMediaKind;
}

export interface AttachmentMediaSlots {
  default?: () => unknown;
}

export interface AttachmentActionProps {
  label?: string;
  disabled?: boolean;
}

export interface AttachmentActionSlots {
  default?: () => unknown;
}

export interface AttachmentTriggerSlots {
  default?: () => unknown;
  render?: (scope: { props: Record<string, unknown>; children: () => unknown }) => unknown;
}
