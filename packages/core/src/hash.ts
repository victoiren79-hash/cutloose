import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** sha256 hex digest of UTF-8 text or bytes. */
export function sha256Hex(data: string | Uint8Array): string {
  const h = createHash("sha256");
  h.update(data);
  return h.digest("hex");
}

/** Content-addressed reference: "sha256:<hex>". */
export function sha256Ref(data: string | Uint8Array): string {
  return `sha256:${sha256Hex(data)}`;
}

export function sha256OfBuffer(buf: Buffer): string {
  return `sha256:${createHash("sha256").update(buf).digest("hex")}`;
}

export function hmacSha256Hex(secret: string, data: string): string {
  return createHmac("sha256", secret).update(data).digest("hex");
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/** Legacy helper kept for callers that want raw bytes. */
export function randomHex(bytes = 16): string {
  return randomBytes(bytes).toString("hex");
}
