import { isolatedMaterialOperation } from './materials-isolate.js';
import { materialText } from './materials-policy.js';

export async function readMaterialText(name: string, bytes: Buffer): Promise<string | null> {
  const format = /\.(pdf|docx|pptx)$/i.exec(name)?.[1]?.toLowerCase();
  if (!format) return materialText(name, bytes);
  return isolatedMaterialOperation<string | null>('materials-extract-worker', { format, bytes }, null);
}
