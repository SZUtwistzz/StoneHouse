// Parsing operates on in-memory bytes only, in a disposable worker terminated by the
// parent deadline. PDF.js gets no URL, credentials, script, image-rendering or font service.
import { parentPort, workerData } from 'node:worker_threads';
import { Buffer } from 'node:buffer';
import { DOMParser } from 'linkedom';
import { unzipSync } from 'fflate';
import { getDocumentProxy } from 'unpdf';

const textLimit = 96 * 1024;
globalThis.fetch = async () => {
  throw new Error('Local documents only');
};

async function pdfText(bytes: Uint8Array) {
  const pdf = await getDocumentProxy(bytes, {
    maxImageSize: 256 * 1024,
    disableFontFace: true,
    useSystemFonts: false,
    useWasm: false,
    useWorkerFetch: false,
    enableXfa: false,
    stopAtErrors: true,
    disableAutoFetch: true,
    disableRange: true,
    disableStream: true,
    verbosity: 0,
    cMapUrl: undefined,
    wasmUrl: undefined,
    standardFontDataUrl: undefined,
  });
  try {
    if (pdf.numPages > 60) return null;
    let text = '';
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const reader = page.streamTextContent().getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const item of value.items) {
          if (!('str' in item)) continue;
          text += item.str + (item.hasEOL ? '\n' : ' ');
          if (text.length > textLimit) {
            await reader.cancel();
            return null;
          }
        }
      }
      text += '\n';
      page.cleanup();
    }
    return text.trim() || null;
  } finally {
    await pdf.loadingTask.destroy();
  }
}

function officeText(bytes: Uint8Array, format: string) {
  let entries = 0;
  let total = 0;
  const selected = format === 'docx' ? /^word\/document\.xml$/ : /^ppt\/slides\/slide[1-9][0-9]?\.xml$/;
  const data = unzipSync(bytes, {
    filter: (file) => {
      if (++entries > 500) throw new Error('Entry limit');
      if (!selected.test(file.name)) return false;
      total += file.originalSize;
      if (total > 1536 * 1024 || file.originalSize > 1024 * 1024) throw new Error('Expansion limit');
      return true;
    },
  });
  let text = '';
  for (const name of Object.keys(data).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
    const xml = new TextDecoder('utf-8', { fatal: true }).decode(data[name]);
    if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) return null;
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    const paragraphs = doc.getElementsByTagName(format === 'docx' ? 'w:p' : 'a:p');
    for (const paragraph of paragraphs) {
      if (paragraph.closest('w\\:del')) continue;
      for (const node of paragraph.getElementsByTagName(format === 'docx' ? 'w:t' : 'a:t')) {
        if (node.closest('w\\:del') || node.closest('w\\:r')?.getElementsByTagName('w:vanish').length) continue;
        text += node.textContent;
        if (text.length > textLimit) return null;
      }
      text += '\n';
    }
  }
  return text.trim() || null;
}

try {
  const bytes = new Uint8Array(workerData.bytes);
  if (bytes.length > 8 * 1024 * 1024) throw new Error('Input limit');
  const text = workerData.format === 'pdf' ? await pdfText(bytes) : officeText(bytes, workerData.format);
  parentPort!.postMessage(text && Buffer.byteLength(text) <= textLimit ? text : null);
} catch {
  parentPort!.postMessage(null);
}
