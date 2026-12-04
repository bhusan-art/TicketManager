/*
 * The cryptography behind end-to-end encrypted chat, using the browser's built-in WebCrypto.
 *
 * - Every device has a P-256 ECDH key pair. Its private key is created non-extractable, so even
 *   the app's own code cannot read it out; it only lives in this browser's IndexedDB.
 * - A key (a chat key or a team's private key) is "wrapped" for a public key ECIES-style: a fresh
 *   one-off key pair, ECDH with the recipient, HKDF-SHA-256 to an AES-256-GCM key, then AES-GCM.
 * - Messages are AES-256-GCM with the chat key and a random 96-bit IV.
 *
 * Everything is sent as base64url text, parts joined with '.'.
 */

const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;
const WRAP_INFO = new TextEncoder().encode('ticketmanager chat key v1');
const VERSION = 'v1';

/** WebCrypto only works on HTTPS pages (and localhost). */
export function cryptoAvailable() {
  return typeof crypto !== 'undefined' && !!crypto.subtle;
}

export function toB64(bytes: ArrayBuffer | Uint8Array): string {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const b of u8) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64(text: string): Uint8Array<ArrayBuffer> {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** A device's key pair. The private key can be used but never exported. */
export async function newDeviceKeys(): Promise<{ privateKey: CryptoKey; publicKey: string }> {
  const pair = await crypto.subtle.generateKey(ECDH, false, ['deriveBits']);
  return {
    privateKey: pair.privateKey,
    publicKey: toB64(await crypto.subtle.exportKey('raw', pair.publicKey)),
  };
}

/** A team key pair; the private half is handed around wrapped, so it comes back as bytes. */
export async function newTeamKeys(): Promise<{ privateBytes: Uint8Array; publicKey: string }> {
  const pair = await crypto.subtle.generateKey(ECDH, true, ['deriveBits']);
  return {
    privateBytes: new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey)),
    publicKey: toB64(await crypto.subtle.exportKey('raw', pair.publicKey)),
  };
}

/** Turns an unwrapped team private key into a key that can open things wrapped for the team. */
export function importTeamPrivate(bytes: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return crypto.subtle.importKey('pkcs8', bytes, ECDH, false, ['deriveBits']);
}

/** A fresh random chat key, as 32 bytes. */
export function newChatKey(): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(32));
}

async function wrappingKey(
  privateKey: CryptoKey,
  publicKey: CryptoKey,
  salt: Uint8Array<ArrayBuffer>,
) {
  const shared = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: publicKey },
    privateKey,
    256,
  );
  const hkdf = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: WRAP_INFO },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

const importPublic = (b64: string) => crypto.subtle.importKey('raw', fromB64(b64), ECDH, false, []);

/** Encrypts `secret` so only the holder of the private half of `publicKey` can read it. */
export async function wrapFor(publicKey: string, secret: Uint8Array<ArrayBuffer>): Promise<string> {
  const recipient = await importPublic(publicKey);
  const eph = await crypto.subtle.generateKey(ECDH, true, ['deriveBits']);
  const ephRaw = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const key = await wrappingKey(eph.privateKey, recipient, ephRaw);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, secret);
  return [VERSION, toB64(ephRaw), toB64(iv), toB64(ct)].join('.');
}

/** Opens something wrapped for this private key. Throws if it was not meant for it. */
export async function unwrap(
  privateKey: CryptoKey,
  wrapped: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const [version, ephB64, ivB64, ctB64] = wrapped.split('.');
  if (version !== VERSION || !ephB64 || !ivB64 || !ctB64) throw new Error('Unknown key format');
  const ephRaw = fromB64(ephB64);
  const eph = await crypto.subtle.importKey('raw', ephRaw, ECDH, false, []);
  const key = await wrappingKey(privateKey, eph, ephRaw);
  return new Uint8Array(
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(ivB64) }, key, fromB64(ctB64)),
  );
}

const messageKey = (chatKey: Uint8Array<ArrayBuffer>) =>
  crypto.subtle.importKey('raw', chatKey, 'AES-GCM', false, ['encrypt', 'decrypt']);

/** Scrambles a message with the chat key. `keyId` is bound in, so it can't be moved between chats. */
export async function encryptMessage(
  chatKey: Uint8Array<ArrayBuffer>,
  keyId: string,
  text: string,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(keyId) },
    await messageKey(chatKey),
    new TextEncoder().encode(text),
  );
  return [VERSION, toB64(iv), toB64(ct)].join('.');
}

export async function decryptMessage(
  chatKey: Uint8Array<ArrayBuffer>,
  keyId: string,
  body: string,
): Promise<string> {
  const [version, ivB64, ctB64] = body.split('.');
  if (version !== VERSION || !ivB64 || !ctB64) throw new Error('Unknown message format');
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64(ivB64), additionalData: new TextEncoder().encode(keyId) },
    await messageKey(chatKey),
    fromB64(ctB64),
  );
  return new TextDecoder().decode(plain);
}
