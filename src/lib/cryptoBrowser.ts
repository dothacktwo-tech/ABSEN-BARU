import scryptPkg from 'scrypt-js';

const encoder = new TextEncoder();

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

// Compatible bit-for-bit with Node.js crypto.scryptSync(password, salt, 64) (N=16384, r=8, p=1)
export async function hashPasswordBrowser(password: string): Promise<string> {
  const saltBytes = new Uint8Array(16);
  window.crypto.getRandomValues(saltBytes);
  const salt = bytesToHex(saltBytes);
  const derived = await scryptPkg.scrypt(
    encoder.encode(password),
    encoder.encode(salt),
    16384,
    8,
    1,
    64
  );
  return `${salt}:${bytesToHex(derived)}`;
}

export async function verifyPasswordBrowser(password: string, storedHash: string): Promise<boolean> {
  if (!storedHash) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const expected = hexToBytes(expectedHex);
  if (!expected || expected.length !== 64) return false;
  const derived = await scryptPkg.scrypt(
    encoder.encode(password),
    encoder.encode(salt),
    16384,
    8,
    1,
    64
  );
  return constantTimeEqual(derived, expected);
}
