import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";

export const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const secret = (prefix: string) =>
  prefix + randomBytes(32).toString("base64url");
// Sealed values written by this version carry a "v1:" prefix (the colon is
// outside the base64 alphabet, so the prefix is unambiguous). Values sealed
// before versioning have no prefix and are opened with the current key
// first, then any previous keys supplied for rotation.
const SEAL_PREFIX = "v1:";
export class Vault {
  private readonly keys: Buffer[];
  constructor(current: Buffer, previous: Buffer[] = []) {
    if (current.length !== 32 || previous.some((key) => key.length !== 32))
      throw new Error("Master key must be 32 bytes");
    this.keys = [current, ...previous];
  }
  seal(value: unknown): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.keys[0]!, iv);
    const body = Buffer.concat([
      cipher.update(JSON.stringify(value)),
      cipher.final(),
    ]);
    return (
      SEAL_PREFIX +
      Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64")
    );
  }
  open<T>(value: string): T {
    const encoded = value.startsWith(SEAL_PREFIX)
      ? value.slice(SEAL_PREFIX.length)
      : value;
    const data = Buffer.from(encoded, "base64");
    let lastError: unknown;
    for (const key of this.keys) {
      try {
        const cipher = createDecipheriv(
          "aes-256-gcm",
          key,
          data.subarray(0, 12),
        );
        cipher.setAuthTag(data.subarray(12, 28));
        return JSON.parse(
          Buffer.concat([
            cipher.update(data.subarray(28)),
            cipher.final(),
          ]).toString(),
        ) as T;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError;
  }
  // Keyed integrity digest (HMAC-SHA256 hex) under the current key. Used for
  // per-record audit integrity so a tampered payload is detectable without
  // the master key ever leaving this process.
  hmac(value: string): string {
    return createHmac("sha256", this.keys[0]!).update(value).digest("hex");
  }
  hmacEquals(value: string, expectedHex: string): boolean {
    const actual = Buffer.from(this.hmac(value), "hex");
    const expected = Buffer.from(expectedHex, "hex");
    return (
      actual.length === expected.length && timingSafeEqual(actual, expected)
    );
  }
}
export function passwordHash(password: string): string {
  const salt = randomBytes(16).toString("hex");
  return salt + ":" + scryptSync(password, salt, 64).toString("hex");
}
export function passwordMatches(password: string, stored: string): boolean {
  const [salt, digest] = stored.split(":");
  if (!salt || !digest) return false;
  return timingSafeEqual(
    scryptSync(password, salt, 64),
    Buffer.from(digest, "hex"),
  );
}
