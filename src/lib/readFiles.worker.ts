// Runs readFiles off the main thread so large logs do not freeze the page.
import { readFiles, type FileInput } from "./readFiles";

self.onmessage = (event: MessageEvent<{ id: number; files: FileInput[]; options?: Parameters<typeof readFiles>[1] }>) => {
  const { id, files, options } = event.data;
  self.postMessage({ id, results: readFiles(files, options) });
};
