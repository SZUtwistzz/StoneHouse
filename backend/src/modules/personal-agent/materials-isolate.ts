import { Worker } from 'node:worker_threads';
import { AppError } from '../../platform/errors.js';

// Bound total concurrent WASM heaps and document parsers for the personal-agent process.
let active = 0;
export async function isolatedMaterialOperation<T>(
  module: 'materials-worker' | 'materials-extract-worker',
  workerData: unknown,
  fallback: T,
): Promise<T> {
  if (active >= 2) throw new AppError(503, 'SCRIPT_BUSY', '材料运行位正在使用', { retryable: true });
  active++;
  let worker: Worker | undefined;
  try {
    const extension = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
    worker = new Worker(new URL('./' + module + extension, import.meta.url), {
      workerData,
      execArgv: [],
      env: {},
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 144, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
    });
    worker.stdout.resume();
    worker.stderr.resume();
    const current = worker;
    return await new Promise<T>((resolve) => {
      const timeout = setTimeout(() => resolve(fallback), 6000);
      current.once('message', (value: T) => {
        clearTimeout(timeout);
        resolve(value);
      });
      current.once('error', () => {
        clearTimeout(timeout);
        resolve(fallback);
      });
      current.once('exit', () => {
        clearTimeout(timeout);
        resolve(fallback);
      });
    });
  } finally {
    try {
      await worker?.terminate();
    } finally {
      active--;
    }
  }
}
