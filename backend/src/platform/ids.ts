import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'; // Crockford base32, lowercase

let lastTime = 0;
let lastRandom: Buffer = Buffer.alloc(10);

/**
 * Prefixed, lexicographically sortable ID (ULID layout: 48-bit ms timestamp + 80-bit randomness,
 * monotonic within the same millisecond). Example: `asg_01jd3q8x6m2t9v...`.
 */
export function newId(prefix: string, now = Date.now()): string {
  let rand: Buffer;
  if (now === lastTime) {
    rand = Buffer.from(lastRandom);
    for (let i = rand.length - 1; i >= 0; i--) {
      rand[i] = (rand[i]! + 1) & 0xff;
      if (rand[i] !== 0) break;
    }
  } else {
    rand = randomBytes(10);
  }
  lastTime = now;
  lastRandom = rand;

  let time = '';
  let t = now;
  for (let i = 0; i < 10; i++) {
    time = ALPHABET[t % 32]! + time;
    t = Math.floor(t / 32);
  }
  let bits = 0n;
  for (const b of rand) bits = (bits << 8n) | BigInt(b);
  let r = '';
  for (let i = 0; i < 16; i++) {
    r = ALPHABET[Number(bits & 31n)]! + r;
    bits >>= 5n;
  }
  return `${prefix}_${time}${r}`;
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}
