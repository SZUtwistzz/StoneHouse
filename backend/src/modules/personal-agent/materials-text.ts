import { isolatedMaterialOperation } from './materials-isolate.js';
import { materialText } from './materials-policy.js';

export async function readMaterialText(name: string, bytes: Buffer, review = false): Promise<string | null> {
  const format = (review ? /\.(pdf|docx|pptx|xlsx)$/i : /\.(pdf|docx|pptx)$/i).exec(name)?.[1]?.toLowerCase();
  if (!format) return materialText(name, bytes);
  return isolatedMaterialOperation<string | null>('materials-extract-worker', { format, bytes, review }, null);
}
