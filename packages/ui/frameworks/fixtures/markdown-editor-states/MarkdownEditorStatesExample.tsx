import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { useEffect, useState } from "react";
import { MarkdownEditor } from "../../.generated/react/components/vitehub/markdown-editor/index.ts";

const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const failing = async () => {
  throw new Error("Upload refused");
};
const succeeding = async () => pixel;

export function MarkdownEditorStatesExample() {
  const [own, setOwn] = useState("# Hello\n\nWorld\n");
  const [moved, setMoved] = useState("First\n\nSecond\n");
  const [refused, setRefused] = useState<string[]>([]);
  const [local, setLocal] = useState<string[]>([]);
  const [given, setGiven] = useState<Editor>();
  const [givenShown, setGivenShown] = useState(true);
  const [givenLog, setGivenLog] = useState<string[]>([]);
  const [uploaded, setUploaded] = useState("");
  const [uploadLog, setUploadLog] = useState<string[]>([]);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    const created = new Editor({ extensions: [StarterKit], content: "<p>Given</p>" });
    (window as unknown as { givenEditor?: Editor }).givenEditor = created;
    setGiven(created);
    return () => created.destroy();
  }, []);

  return (
    <div data-slot="example-markdown-editor-states" style={{ maxWidth: "36rem" }}>
      <div data-slot="example-own">
        <MarkdownEditor value={own} onValueChange={setOwn} />
        <button type="button" data-slot="example-set" onClick={() => setOwn("# From parent\n")}>Set from parent</button>
        <output data-slot="example-own-value">{JSON.stringify(own)}</output>
      </div>
      <div data-slot="example-refused">
        <MarkdownEditor value={"Fixed\n"} onValueChange={next => setRefused(list => [...list, next])} />
        <output data-slot="example-refused-log">{JSON.stringify(refused)}</output>
      </div>
      <div data-slot="example-defaults">
        <MarkdownEditor defaultValue="Draft" onValueChange={next => setLocal(list => [...list, next])} />
        <output data-slot="example-defaults-log">{JSON.stringify(local)}</output>
      </div>
      <div data-slot="example-drag">
        <MarkdownEditor value={moved} onValueChange={setMoved} />
        <output data-slot="example-drag-value">{JSON.stringify(moved)}</output>
      </div>
      <div data-slot="example-given">
        {given && givenShown ? <MarkdownEditor editor={given} onValueChange={next => setGivenLog(list => [...list, next])} /> : null}
        <button type="button" data-slot="example-hide" onClick={() => setGivenShown(false)}>Hide</button>
        <output data-slot="example-given-log">{JSON.stringify(givenLog)}</output>
      </div>
      <div data-slot="example-upload">
        <MarkdownEditor value={uploaded} onValueChange={setUploaded} upload={working ? succeeding : failing} onError={event => setUploadLog(list => [...list, (event.error as Error).message])} />
        <button type="button" data-slot="example-working" onClick={() => setWorking(true)}>Use a working upload</button>
        <output data-slot="example-upload-value">{JSON.stringify(uploaded)}</output>
        <output data-slot="example-upload-log">{JSON.stringify(uploadLog)}</output>
      </div>
    </div>
  );
}
