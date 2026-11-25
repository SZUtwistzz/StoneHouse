import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

export async function askHidden(question: string): Promise<string> {
  let muted = false;
  const out = new Writable({ write(chunk, _encoding, done) { if (!muted) process.stdout.write(chunk); done(); } });
  const rl = createInterface({ input: process.stdin, output: out, terminal: true });
  return new Promise((resolve, reject) => {
    rl.once('SIGINT', () => { rl.close(); reject(new Error('已取消。')); });
    rl.question(question, answer => { rl.close(); process.stdout.write('\n'); resolve(answer); });
    muted = true;
  });
}
