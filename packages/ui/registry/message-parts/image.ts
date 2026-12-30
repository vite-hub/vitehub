import type { MessagePartsSlots } from "./types.ts";

export function imageOf({ image, mediaType, part }: Parameters<NonNullable<MessagePartsSlots["file"]>>[0]): string | undefined {
  if (image) return image;
  const url = "url" in part ? part.url : undefined;
  if (typeof url === "string" && url && !URL.canParse(url) && (mediaType === "image" || mediaType.startsWith("image/"))) return url;
  return undefined;
}
