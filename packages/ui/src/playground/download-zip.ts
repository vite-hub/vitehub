/* Saves project archives in the browser. ZIP encoding does not depend on the DOM. */
import { zipFiles } from "./zip.ts";

/** Saves `files` as `<folder>.zip`. */
export function downloadZip(files: Record<string, string | Uint8Array>, folder: string) {
  const url = URL.createObjectURL(new Blob([zipFiles(files, folder)], { type: "application/zip" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${folder}.zip`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
