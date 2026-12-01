// Parsing operates on in-memory bytes only, in a disposable worker terminated by the
// parent deadline. PDF.js gets no URL, credentials, script, image-rendering or font service.
import { parentPort, workerData } from 'node:worker_threads';
import { Buffer } from 'node:buffer';
import { DOMParser } from 'linkedom';
import { unzipSync } from 'fflate';
import { getDocumentProxy } from 'unpdf';

const textLimit = workerData.review ? 2 * 1024 * 1024 : 96 * 1024;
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
  // Spreadsheet and presentation structure determines which parts are actually shown.
  const selected =
    format === 'docx'
      ? /^word\/document\.xml$/
      : format === 'xlsx'
        ? /^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[\w.-]+\.xml)$/
        : /^ppt\/(?:presentation\.xml|_rels\/presentation\.xml\.rels|slides\/[\w.-]+\.xml)$/;
  const data = unzipSync(bytes, {
    filter: (file) => {
      if (++entries > 500) throw new Error('Entry limit');
      const packagePart = workerData.review && ['[Content_Types].xml', '_rels/.rels'].includes(file.name);
      if (!packagePart && !selected.test(file.name)) return false;
      total += file.originalSize;
      if (total > 1536 * 1024 || file.originalSize > 1024 * 1024) throw new Error('Expansion limit');
      return true;
    },
  });
  function document(path: string, root: string) {
    const part = data[path];
    if (!part) throw new Error('Missing document part');
    const xml = new TextDecoder('utf-8', { fatal: true }).decode(part);
    if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new Error('Unsupported document');
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    if (doc.documentElement?.tagName !== root) throw new Error('Invalid document part');
    return doc;
  }
  if (workerData.review) {
    const [main, contentType] =
      format === 'docx'
        ? ['word/document.xml', 'wordprocessingml.document']
        : format === 'xlsx'
          ? ['xl/workbook.xml', 'spreadsheetml.sheet']
          : ['ppt/presentation.xml', 'presentationml.presentation'];
    const declared = Array.from(document('[Content_Types].xml', 'Types').getElementsByTagName('Override')).some(
      (part) =>
        part.getAttribute('PartName') === '/' + main &&
        part.getAttribute('ContentType') ===
          'application/vnd.openxmlformats-officedocument.' + contentType + '.main+xml',
    );
    const linked = Array.from(document('_rels/.rels', 'Relationships').getElementsByTagName('Relationship')).some(
      (rel) =>
        rel.getAttribute('Type')?.endsWith('/officeDocument') &&
        rel.getAttribute('TargetMode') !== 'External' &&
        rel.getAttribute('Target')?.replace(/^\//, '') === main,
    );
    if (!declared || !linked) return null;
  }
  function parts(manifestPath: string, root: string, tag: string, dir: 'xl' | 'ppt', folder: 'worksheets' | 'slides') {
    const manifest = document(dir + '/' + manifestPath, root);
    const rels = document(dir + '/_rels/' + manifestPath + '.rels', 'Relationships');
    const targets = new Map(
      Array.from(rels.getElementsByTagName('Relationship'))
        .filter((rel) => rel.getAttribute('TargetMode') !== 'External')
        .map((rel) => [rel.getAttribute('Id'), rel.getAttribute('Target')]),
    );
    return Array.from(manifest.getElementsByTagName(tag))
      .filter((item) => !['hidden', 'veryHidden'].includes(item.getAttribute('state') ?? ''))
      .map((item) => {
        const raw = targets.get(item.getAttribute('r:id'));
        if (!raw) throw new Error('Missing relationship');
        const path = raw.startsWith('/') ? raw.slice(1) : dir + '/' + raw;
        if (!path.startsWith(dir + '/' + folder + '/') || !selected.test(path))
          throw new Error('Unsupported document part');
        return { path, name: item.getAttribute('name') ?? '' };
      });
  }
  let text = '';
  function append(value: string) {
    text += value;
    if (text.length > textLimit) throw new Error('Text limit');
  }
  function richText(node: { getElementsByTagName(name: string): ArrayLike<{ textContent: string | null }> }) {
    return Array.from(node.getElementsByTagName('t'), (t) => t.textContent ?? '').join('');
  }
  if (format === 'xlsx') {
    let cellCount = 0;
    const shared = data['xl/sharedStrings.xml']
      ? Array.from(document('xl/sharedStrings.xml', 'sst').getElementsByTagName('si')).map((si) => richText(si))
      : [];
    for (const { path, name } of parts('workbook.xml', 'workbook', 'sheet', 'xl', 'worksheets')) {
      const sheet = document(path, 'worksheet');
      const hidden = Array.from(sheet.getElementsByTagName('col'))
        .filter((col) => col.getAttribute('hidden') === '1')
        .map((col) => ({
          min: Number(col.getAttribute('min')),
          max: Number(col.getAttribute('max')),
        }));
      append('工作表 ' + name + '\n');
      for (const row of sheet.getElementsByTagName('row')) {
        if (row.getAttribute('hidden') === '1') continue;
        for (const cell of row.getElementsByTagName('c')) {
          const coordinate = cell.getAttribute('r') ?? '';
          if (hidden.length) {
            const letters = /^[A-Z]+/.exec(coordinate)?.[0];
            if (!letters) throw new Error('Missing cell coordinate');
            const column = Array.from(letters).reduce((value, ch) => value * 26 + ch.charCodeAt(0) - 64, 0);
            if (hidden.some((range) => column >= range.min && column <= range.max)) continue;
          }
          let value = cell.getElementsByTagName('v')[0]?.textContent ?? '';
          const type = cell.getAttribute('t');
          const formula = cell.getElementsByTagName('f')[0];
          if (type === 's') {
            if (!/^\d+$/.test(value) || shared[Number(value)] === undefined)
              throw new Error('Invalid string reference');
            value = shared[Number(value)]!;
          } else if (type === 'inlineStr') value = richText(cell);
          if (formula && !value) throw new Error('Uncalculated formula');
          if (value) {
            append(coordinate + '=' + value + (formula ? '（公式缓存值）' : '') + '\t');
            cellCount++;
          }
        }
        append('\n');
      }
    }
    if (!cellCount) return null;
  } else {
    const files =
      format === 'docx'
        ? ['word/document.xml']
        : !workerData.review
          ? Object.keys(data)
              .filter((path) => path.startsWith('ppt/slides/'))
              .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
          : parts('presentation.xml', 'p:presentation', 'p:sldId', 'ppt', 'slides').map((p) => p.path);
    for (const path of files) {
      const doc = document(path, format === 'docx' ? 'w:document' : 'p:sld');
      if (doc.documentElement.getAttribute('show') === '0') continue;
      const paragraphs = doc.getElementsByTagName(format === 'docx' ? 'w:p' : 'a:p');
      for (const paragraph of paragraphs) {
        if (paragraph.closest('w\\:del')) continue;
        for (const node of paragraph.getElementsByTagName(format === 'docx' ? 'w:t' : 'a:t')) {
          if (node.closest('w\\:del') || node.closest('w\\:r')?.getElementsByTagName('w:vanish').length) continue;
          append(node.textContent ?? '');
        }
        append('\n');
      }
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
