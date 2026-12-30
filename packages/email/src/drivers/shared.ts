import { bytesToBase64 as encodeBase64 } from "@vite-hub/internal/base64";
import { emailProviderError } from "../provider.ts";

import type { EmailAddress, EmailAddressList, EmailMessage } from "../types.ts";

function isAddressArray(input: EmailAddressList): input is readonly EmailAddress[] {
  return Array.isArray(input);
}

export function addresses(input: EmailAddressList): EmailAddress[] {
  try {
    return isAddressArray(input) ? [...input] : [input];
  } catch {
    return [{ email: "" }];
  }
}

export function addressValue(input: EmailAddress): { email: string; name?: string } {
  if (typeof input !== "string") {
    try {
      if (typeof input !== "object" || input === null) return { email: "" };
      const email = Reflect.get(input, "email");
      const name = Reflect.get(input, "name");
      if (typeof email !== "string" || (name !== undefined && typeof name !== "string")) return { email: "" };
      return name === undefined ? { email: email.trim() } : { email: email.trim(), name };
    } catch {
      return { email: "" };
    }
  }
  const match = /^\s*(.*?)\s*<([^<>]+)>\s*$/.exec(input);
  if (!match) return { email: input.trim() };
  const phrase = match[1]!;
  const name =
    phrase.startsWith('"') && phrase.endsWith('"')
      ? phrase.slice(1, -1).replace(/\\(.)/g, "$1")
      : phrase;
  return { email: match[2]!.trim(), ...(name ? { name } : {}) };
}

export function validateAddresses(driver: string, message: EmailMessage): void {
  const fields = [message.from, message.to, message.cc, message.bcc, message.replyTo];
  if (
    fields.some(
      (field) =>
        field !== undefined && addresses(field).some((value) => !addressValue(value).email),
    )
  ) {
    throw emailProviderError(driver, "INVALID_OPTIONS", "email addresses cannot be empty.");
  }
}

export function formatAddress(input: EmailAddress): string {
  const address = addressValue(input);
  return address.name
    ? `"${address.name.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}" <${address.email}>`
    : address.email;
}

export function addressList(input: EmailAddressList | undefined): string[] | undefined {
  return input === undefined ? undefined : addresses(input).map(formatAddress);
}

export function bytesToBase64(value: Uint8Array): string {
  const Buffer = (
    // SAFETY: this optional global is available in Node and omitted in web runtimes.
    globalThis as typeof globalThis & {
      Buffer?: {
        from(value: Uint8Array): { toString: (encoding: string) => string };
        from(value: ArrayBufferLike, byteOffset: number, length: number): { toString: (encoding: string) => string };
      };
    }
  ).Buffer;
  if (Buffer) {
    const bytes = typeof SharedArrayBuffer !== "undefined" && value.buffer instanceof SharedArrayBuffer
      ? Buffer.from(value)
      : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    return bytes.toString("base64");
  }
  if (Reflect.has(value, "toBase64")) return encodeBase64(value);
  const chunks: string[] = [];
  let chunk: number[] = [];
  for (const byte of value) {
    chunk.push(byte);
    if (chunk.length === 12_288) {
      chunks.push(btoa(String.fromCharCode(...chunk)));
      chunk = [];
    }
  }
  if (chunk.length) chunks.push(btoa(String.fromCharCode(...chunk)));
  return chunks.join("");
}

export function stringToBase64(value: string): string {
  return bytesToBase64(new TextEncoder().encode(value));
}

export function requiredOption(driver: string, value: unknown, name: string): asserts value {
  if (!value) throw emailProviderError(driver, "NOT_CONFIGURED", `${name} is required.`);
}

export function validateAttachments(driver: string, message: EmailMessage): void {
  if (message.attachments?.some((value) => value.filename.trim() === "")) {
    throw emailProviderError(driver, "INVALID_OPTIONS", "attachment filenames cannot be empty.");
  }
  if (
    message.attachments?.some(
      (value) => value.contentType !== undefined && value.contentType.trim() === "",
    )
  ) {
    throw emailProviderError(
      driver,
      "INVALID_OPTIONS",
      "attachment content types cannot be empty.",
    );
  }
}

function headerValues(headers: Record<string, string>, name: string): string[] {
  const normalizedName = name.toLowerCase();
  return Object.entries(headers)
    .filter(([header]) => header.toLowerCase() === normalizedName)
    .map(([, value]) => value);
}

function hasListUnsubscribeTarget(value: string, target: string): boolean {
  return value.match(/<[^<>]*>/g)?.includes(`<${target}>`) === true;
}

const unsubscribeApplied = new WeakSet<EmailMessage>();

export function applyUnsubscribe(message: EmailMessage, driver = "email"): EmailMessage {
  if (!message.unsubscribe || unsubscribeApplied.has(message)) return message;
  const headers = { ...message.headers };
  const { oneClick } = message.unsubscribe;
  const mailto = message.unsubscribe.mailto?.trim();
  const url = message.unsubscribe.url?.trim();
  const oneClickEnabled = oneClick ?? Boolean(url);
  let normalizedUrl: string | undefined;
  if (mailto !== undefined && (/\p{Cc}/u.test(mailto) || !/^[^@\s<>,]+@[^@\s<>,]+$/.test(mailto))) {
    throw emailProviderError(
      driver,
      "INVALID_OPTIONS",
      "unsubscribe requires a valid mailto address.",
    );
  }
  if (url !== undefined) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch (cause) {
      throw emailProviderError(driver, "INVALID_OPTIONS", "unsubscribe requires a valid URL.", { cause });
    }
    if (!oneClickEnabled || parsedUrl.protocol === "https:") normalizedUrl = parsedUrl.href;
  }
  if (oneClickEnabled && !normalizedUrl) {
    throw emailProviderError(driver, "INVALID_OPTIONS", "one-click unsubscribe requires a valid HTTPS URL.");
  }
  const values = [
    normalizedUrl ? `<${normalizedUrl}>` : undefined,
    mailto ? `<mailto:${mailto}>` : undefined,
  ].filter((value) => value !== undefined);
  const listUnsubscribeValues = headerValues(headers, "list-unsubscribe");
  const listUnsubscribePostValues = headerValues(headers, "list-unsubscribe-post");
  if (listUnsubscribeValues.length > 1 || listUnsubscribePostValues.length > 1) {
    throw emailProviderError(
      driver,
      "INVALID_OPTIONS",
      "unsubscribe headers cannot be repeated with case-variant names.",
    );
  }
  const existingListUnsubscribe = listUnsubscribeValues[0];
  const existingListUnsubscribePost = listUnsubscribePostValues[0];
  const missingTarget =
    existingListUnsubscribe !== undefined &&
    [normalizedUrl, mailto ? `mailto:${mailto}` : undefined]
      .filter((target) => target !== undefined)
      .some((target) => !hasListUnsubscribeTarget(existingListUnsubscribe, target));
  if (missingTarget) {
    throw emailProviderError(
      driver,
      "INVALID_OPTIONS",
      "List-Unsubscribe must contain every configured unsubscribe target.",
    );
  }
  if (values.length > 0 && existingListUnsubscribe === undefined)
    headers["List-Unsubscribe"] = values.join(", ");
  if (oneClickEnabled && normalizedUrl && existingListUnsubscribePost === undefined)
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  const listUnsubscribePost = existingListUnsubscribePost ?? headers["List-Unsubscribe-Post"];
  if (listUnsubscribePost !== undefined) {
    const listUnsubscribe = existingListUnsubscribe ?? headers["List-Unsubscribe"];
    const targets = listUnsubscribe?.match(/<([^<>]*)>/g)?.map((target) => target.slice(1, -1));
    const webTargets = targets?.flatMap((target) => {
      try {
        const parsed = new URL(target);
        return parsed.protocol === "http:" || parsed.protocol === "https:" ? [parsed] : [];
      } catch {
        return [];
      }
    });
    if (
      listUnsubscribePost.trim().toLowerCase() !== "list-unsubscribe=one-click" ||
      webTargets?.length !== 1 ||
      webTargets[0]?.protocol !== "https:"
    ) {
      throw emailProviderError(
        driver,
        "INVALID_OPTIONS",
        "List-Unsubscribe-Post requires exactly one HTTPS List-Unsubscribe target.",
      );
    }
  }
  const applied = { ...message, ...(Object.keys(headers).length > 0 ? { headers } : {}) };
  unsubscribeApplied.add(applied);
  return applied;
}
