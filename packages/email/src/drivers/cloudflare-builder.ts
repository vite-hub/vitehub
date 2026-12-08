import { emailProviderError } from "../provider.ts";
import { addresses, addressValue } from "./shared.ts";

import type { EmailAddress, EmailAddressList, EmailMessage } from "../types.ts";

type CloudflareMailbox = string | { email: string; name: string };

export type CloudflareEmailAttachment =
  | { content: Uint8Array; disposition: "attachment"; filename: string; type: string }
  | { content: Uint8Array; contentId: string; disposition: "inline"; filename: string; type: string };

export interface CloudflareEmailBuilder {
  attachments?: CloudflareEmailAttachment[];
  bcc?: CloudflareMailbox[];
  cc?: CloudflareMailbox[];
  from: CloudflareMailbox;
  headers?: Record<string, string>;
  html?: string;
  replyTo?: CloudflareMailbox;
  subject: string;
  text?: string;
  to?: CloudflareMailbox[];
}

function mailbox(input: EmailAddress): CloudflareMailbox {
  const { email, name } = addressValue(input);
  return name === undefined ? email : { email, name };
}

function mailboxes(input: EmailAddressList | undefined): CloudflareMailbox[] | undefined {
  const list = input === undefined ? [] : addresses(input);
  return list.length > 0 ? list.map(mailbox) : undefined;
}

function attachment(value: NonNullable<EmailMessage["attachments"]>[number]): CloudflareEmailAttachment {
  const content =
    typeof value.content === "string" ? new TextEncoder().encode(value.content) : value.content;
  const type = value.contentType ?? "application/octet-stream";
  if (value.disposition !== "inline") {
    return { content, disposition: "attachment", filename: value.filename, type };
  }
  if (!value.cid) {
    throw emailProviderError(
      "cloudflare",
      "INVALID_OPTIONS",
      "An inline attachment needs a cid.",
    );
  }
  return { content, contentId: value.cid, disposition: "inline", filename: value.filename, type };
}

export function cloudflareBuilder(message: EmailMessage): CloudflareEmailBuilder {
  const to = mailboxes(message.to);
  const cc = mailboxes(message.cc);
  const bcc = mailboxes(message.bcc);
  const replyTo = mailboxes(message.replyTo)?.[0];
  if (!to) {
    throw emailProviderError("cloudflare", "INVALID_OPTIONS", "to must contain at least one recipient.");
  }
  return {
    ...(message.attachments?.length ? { attachments: message.attachments.map(attachment) } : {}),
    ...(bcc ? { bcc } : {}),
    ...(cc ? { cc } : {}),
    from: mailbox(addresses(message.from)[0]!),
    ...(message.headers ? { headers: message.headers } : {}),
    ...(message.html !== undefined ? { html: message.html } : {}),
    ...(replyTo ? { replyTo } : {}),
    subject: message.subject,
    ...(message.text !== undefined ? { text: message.text } : {}),
    to,
  };
}
