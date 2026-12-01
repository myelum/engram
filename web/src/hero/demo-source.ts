/** The demo file in the hero and the git blob hash engram stores for it. */

/** The demo file as it was when the test passed. */
export const ORIGINAL = [
  "/// Retries an upload with backoff.",
  "pub fn retry_upload(attempts: u32, request_id: &str) -> bool {",
  "    for attempt in 0..attempts {",
  "        if send(request_id, attempt) { return true; }",
  "    }",
  "    false",
  "}",
  "fn send(_id: &str, attempt: u32) -> bool { attempt > 1 }",
].join("\n");

/** The demo's edit: it caps the retry loop. */
export const INSERT = ".min(5)";
/** Where the edit goes in the original. */
export const INSERT_AT = ORIGINAL.indexOf("0..attempts") + "0..attempts".length;
/** The demo file after the edit. */
export const CHANGED = ORIGINAL.slice(0, INSERT_AT) + INSERT + ORIGINAL.slice(INSERT_AT);

const ROUND_KEYS = [0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xca62c1d6] as const;

function mix(i: number, b: number, c: number, d: number): number {
  if (i < 20) return (b & c) | (~b & d);
  if (i >= 40 && i < 60) return (b & c) | (b & d) | (c & d);
  return b ^ c ^ d;
}

/** SHA-1 as git uses it for blobs; not a security hash. */
function sha1(bytes: Uint8Array): string {
  const length = bytes.length;
  const blocks = ((length + 8) >> 6) + 1;
  const words = new Uint32Array(blocks * 16);
  const w = new Uint32Array(80);
  const at = (list: Uint32Array, i: number): number => list[i] ?? 0;
  for (let i = 0; i < length; i++) {
    words[i >> 2] = at(words, i >> 2) | ((bytes[i] ?? 0) << (24 - (i % 4) * 8));
  }
  words[length >> 2] = at(words, length >> 2) | (0x80 << (24 - (length % 4) * 8));
  words[blocks * 16 - 1] = length * 8;
  const state = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]);
  for (let block = 0; block < blocks; block++) {
    for (let i = 0; i < 16; i++) w[i] = at(words, block * 16 + i);
    for (let i = 16; i < 80; i++) {
      const n = at(w, i - 3) ^ at(w, i - 8) ^ at(w, i - 14) ^ at(w, i - 16);
      w[i] = (n << 1) | (n >>> 31);
    }
    let [a, b, c, d, e] = [at(state, 0), at(state, 1), at(state, 2), at(state, 3), at(state, 4)];
    for (let i = 0; i < 80; i++) {
      const key = ROUND_KEYS[Math.floor(i / 20)] ?? 0;
      const next = (((a << 5) | (a >>> 27)) + mix(i, b, c, d) + e + key + at(w, i)) >>> 0;
      e = d;
      d = c;
      c = ((b << 30) | (b >>> 2)) >>> 0;
      b = a;
      a = next;
    }
    [a, b, c, d, e].forEach((v, i) => {
      state[i] = at(state, i) + v;
    });
  }
  return Array.from(state, (v) => v.toString(16).padStart(8, "0")).join("");
}

/** `git hash-object` of a text file. */
export function blobHash(text: string): string {
  const encoder = new TextEncoder();
  const body = encoder.encode(text);
  const head = encoder.encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  return sha1(all);
}

/** Blob hash of the file as it was when the test passed. */
export const THEN_HASH = blobHash(`${ORIGINAL}\n`);
/** Blob hash of the file after the edit. */
export const CHANGED_HASH = blobHash(`${CHANGED}\n`);
