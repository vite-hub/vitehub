import { createUIMessageStream, createUIMessageStreamResponse } from "ai";
import { defineEventHandler, HTTPError, readValidatedBody } from "vite-hub/server";
import { createMessage, streamAgent } from "vite-hub/agent";
import { getRuntimeContext } from "vite-hub/runtime";
import { z } from "zod";
import { textMessage } from "../../shared/chat";
import assistant from "../agents/assistant";
import offline from "../agents/offline";
import { requireOwner } from "../utils/session";
import { activeChats, chatStore } from "../utils/store";

const requestSchema = z.object({
  id: z.uuid(),
  revision: z.number().int().nonnegative(),
  text: z.string().trim().min(1).max(2000),
}).strict();
let requests = 0;
let windowStart = Date.now();

export default defineEventHandler(async (event) => {
  const owner = await requireOwner(event);
  const { id, revision, text } = await readValidatedBody(event, requestSchema.parse);
  const store = chatStore();
  const thread = store.get(owner, id);
  if (!thread) throw new HTTPError({ status: 404 });
  if (thread.revision !== revision || activeChats.has(id)) {
    throw new HTTPError({ status: 409, message: "Chat changed. Reload its saved history." });
  }
  if (thread.messages.length >= 40) throw new HTTPError({ status: 409, message: "Start a new chat after 20 turns." });
  if (Date.now() - windowStart > 60_000) { requests = 0; windowStart = Date.now(); }
  if (activeChats.size >= 2 || ++requests > 20) throw new HTTPError({ status: 429, message: "Wait before sending another message." });
  const mode = process.env.CHAT_MODE || "offline";
  if (!["offline", "model"].includes(mode)) throw new HTTPError({ status: 503, message: "Invalid CHAT_MODE." });
  if (mode === "model" && !process.env.AI_GATEWAY_API_KEY && process.env.VITEHUB_MODELS !== "emulate") {
    throw new HTTPError({ status: 503, message: "Set AI_GATEWAY_API_KEY on the server." });
  }

  const user = textMessage("user", text);
  const reply = textMessage("assistant", "");
  const runtime = getRuntimeContext(event);
  // The request signal aborts when the client leaves before the reply ends.
  const signal = AbortSignal.any([runtime.request.signal, AbortSignal.timeout(60_000)]);
  activeChats.add(id);

  const stream = createUIMessageStream({
    async execute({ writer }) {
      try {
        const [error, output] = await streamAgent(mode === "model" ? assistant : offline, {
          messages: [...thread.messages, user].map(message => createMessage(message)),
          abortSignal: signal,
        }, { runtimeContext: runtime });
        if (error) throw error;
        writer.write({ type: "start", messageId: reply.id });
        writer.write({ type: "text-start", id: reply.id });
        let answer = "";
        for await (const part of output) {
          signal.throwIfAborted();
          if (part.type === "error") throw new Error("Agent failed.");
          if (part.type !== "text-delta") continue;
          answer += part.text;
          if (answer.length > 20_000) throw new Error("Reply exceeds the storage limit.");
          writer.write({ type: "text-delta", id: reply.id, delta: part.text });
        }
        await runtime.flushWaitUntil();
        signal.throwIfAborted();
        if (!answer.trim()) throw new Error("Agent returned no text.");
        reply.parts[0]!.text = answer;
        store.save(owner, id, revision, [...thread.messages, user, reply]);
        writer.write({ type: "text-end", id: reply.id });
        writer.write({ type: "finish", finishReason: "stop" });
      } finally {
        activeChats.delete(id);
        await runtime.flushWaitUntil();
      }
    },
    onError: () => "Reply not saved. Reload saved history before sending again.",
  });
  return createUIMessageStreamResponse({
    stream,
    headers: { "cache-control": "no-store", "x-accel-buffering": "no" },
  });
});
