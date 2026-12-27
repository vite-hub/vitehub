import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatAppStart, createChatApp } from "../registry/chat-app/demo.ts";
import { codeLineKind, isImageUrl } from "../registry/markdown/content.ts";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("chat app demo", () => {
  it("starts each app with its own sessions", () => {
    const first = chatAppStart();
    first.sessions = [];
    expect(chatAppStart().sessions.map((session) => session.id)).toEqual(["deploy", "release", "new"]);
    expect(createChatApp(chatAppStart()).selected().id).toBe("deploy");
  });

  it("adds the message, waits, then adds the reply to the session that sent it", () => {
    const view = chatAppStart();
    const app = createChatApp(view);
    app.select("new");
    view.input = "Hello";
    app.submit({ text: "Hello", files: [{ type: "file", mediaType: "text/plain", url: "data:text/plain,log" }] });
    expect(view).toMatchObject({ files: [], input: "", status: "submitted" });
    expect(app.selected().messages).toMatchObject([{ id: "new-user-1", role: "user", parts: [{ text: "Hello", type: "text" }, { type: "file" }] }]);

    app.submit({ text: "Again", files: [] });
    expect(app.selected().messages).toHaveLength(1);

    vi.advanceTimersByTime(600);
    expect(view.status).toBe("ready");
    expect(app.selected().messages.map((message) => message.id)).toEqual(["new-user-1", "new-reply-1"]);
    app.submit({ text: "", files: [] });
    expect(app.selected().messages.at(-1)).toMatchObject({ id: "new-user-2", parts: [] });
  });

  it("drops the pending reply on stop and on a change of session, and starts again after it", () => {
    const view = chatAppStart();
    const app = createChatApp(view);
    app.submit({ text: "One", files: [] });
    view.input = "draft";
    app.select("release");
    expect(view).toMatchObject({ input: "", selectedId: "release", status: "ready" });
    vi.advanceTimersByTime(600);
    expect(view.sessions[0]!.messages.map((message) => message.id)).toEqual(["deploy-1", "deploy-2", "deploy-user-1"]);

    app.submit({ text: "Two", files: [] });
    app.stop();
    app.submit({ text: "Three", files: [] });
    vi.advanceTimersByTime(600);
    expect(app.selected().messages.map((message) => message.id)).toEqual(["release-1", "release-2", "release-user-2", "release-user-3", "release-reply-3"]);
    expect(createChatApp(view).selected().id).toBe("release");
    view.selectedId = "gone";
    expect(app.selected().id).toBe("deploy");
  });
});

describe("markdown content rules", () => {
  it("reads the kind of a code line from its classes", () => {
    expect(codeLineKind(["line", "diff", "add"])).toBe("added");
    expect(codeLineKind(["line", "ck-ins"])).toBe("added");
    expect(codeLineKind(["line", "diff", "remove"])).toBe("removed");
    expect(codeLineKind(["line", "ck-del", "highlight"])).toBe("removed");
    expect(codeLineKind(["line", "highlight"])).toBe("highlighted");
    expect(codeLineKind(["line", "ck-mark"])).toBe("highlighted");
    expect(codeLineKind(["line", "add"])).toBeUndefined();
    expect(codeLineKind(["line"])).toBeUndefined();
  });

  it("shows only http, https, blob and image data URLs", () => {
    expect(["https://example.com/a.png", "http://example.com/a.png", "/a.png", "a.png", "blob:https://example.com/1", "data:image/png;base64,AAAA", "data:image/svg+xml,%3Csvg%3E"].filter(value => !isImageUrl(value))).toEqual([]);
    expect(["", "javascript:alert(1)", "data:text/html,<p>", "file:///etc/passwd", "ftp://example.com/a.png", "http://["].filter(isImageUrl)).toEqual([]);
  });
});
