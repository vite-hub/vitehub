"use client";

import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "@ui-sdk/react/dialog";
import { ExternalLink, X } from "lucide-react";
import { useEffect, useState } from "react";
import { isImageUrl } from "../content.ts";

export interface MarkdownImageProps {
  src?: string;
  alt?: string;
  title?: string;
}

export default function MarkdownImage({ src = "", alt = "", title }: MarkdownImageProps) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  const label = alt || title || "Image";
  if (!isImageUrl(src)) return <span data-slot="markdown-image-unavailable">{label}</span>;
  return (
    <Dialog presentation="dialog">
      <DialogTrigger data-markdown-image="" aria-label={`Preview ${label}`} title={title || label}>
        {failed ? <span data-slot="markdown-image-unavailable">Image unavailable</span> : <img src={src} alt={label} loading="lazy" onError={() => setFailed(true)} />}
      </DialogTrigger>
      <DialogBackdrop data-markdown-image="" />
      <DialogContent data-markdown-image="" data-not-typeset="">
        <div data-slot="markdown-image-toolbar">
          <DialogTitle title={label}>{label}</DialogTitle>
          <a data-markdown-image-action="" href={src} target="_blank" rel="noreferrer" aria-label="Open original image"><ExternalLink aria-hidden="true" /></a>
          <DialogClose data-markdown-image-action="" aria-label="Close image preview"><X aria-hidden="true" /></DialogClose>
        </div>
        {failed ? <p data-slot="markdown-image-error" role="status">Image unavailable. The file may have been moved or deleted.</p> : <img data-slot="markdown-image-full" src={src} alt={label} onError={() => setFailed(true)} />}
      </DialogContent>
    </Dialog>
  );
}
