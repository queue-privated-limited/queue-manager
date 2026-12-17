import {
  createHash,
  randomBytes,
  scrypt as scryptCb,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCb);
const KEY_LEN = 64;

/**
 * Hash a user password using Node's built-in scrypt with a random 16-byte salt.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = (await scrypt(password, salt, KEY_LEN)) as Buffer;
  return `${salt}:${derived.toString("hex")}`;
}

/**
 * A stored password no password matches (QM-195): a random salt and a random 64-byte key, in
 * `hashPassword`'s `salt:hash` shape. Matching it means finding a scrypt output equal to 512 random
 * bits, as hard as guessing a hashed random secret, but it costs no scrypt to make. Checking a
 * password against it still runs a full scrypt, so it answers no faster than a real hash.
 */
export function unusablePasswordHash(): string {
  return `${randomBytes(16).toString("hex")}:${randomBytes(KEY_LEN).toString("hex")}`;
}

/**
 * Verify a password against a stored `salt:hash` string in constant time.
 */
export async function verifyPassword(
  password: string,
  storedHash: string,
): Promise<boolean> {
  const [salt, hexKey] = storedHash.split(":");
  if (!salt || !hexKey) return false;

  const expected = Buffer.from(hexKey, "hex");
  const actual = (await scrypt(password, salt, KEY_LEN)) as Buffer;
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

/**
 * Generate a cryptographically random opaque token (for refresh & password reset).
 */
export function generateOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString("hex");
}

/**
 * SHA-256 hash for storing opaque tokens safely at rest.
 */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
