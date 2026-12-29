import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

// Identity of a professional: Aadhaar number, date of birth and a photo of the card.
// Checks here catch typing mistakes and unusable photos. They cannot tell whether a card is genuine
// or belongs to the person: someone has to look at it (npm run id:show).

export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
const MIN_LONG_SIDE = 600, MIN_SHORT_SIDE = 350;
const MIN_AGE = 18, MAX_AGE = 90;

// ── Aadhaar number ──
// 12 digits, never starting with 0 or 1; the last digit is a Verhoeff check digit, which catches
// every single wrong digit and every swap of two neighbours.
const D = ['0123456789', '1234067895', '2340178956', '3401289567', '4012395678', '5987604321', '6598710432', '7659821043', '8765932104', '9876543210'];
const P = ['0123456789', '1576283094', '5803796142', '8916043527', '9453126870', '4286573901', '2793806415', '7046913258'];

export function aadhaarProblem(digits: string): string | null {
  if (!digits) return 'Enter your 12-digit Aadhaar number';
  if (/^\d{16}$/.test(digits)) return 'That looks like a 16-digit Virtual ID. Enter the 12-digit Aadhaar number';
  if (!/^\d{12}$/.test(digits)) return 'An Aadhaar number has 12 digits';
  const sum = [...digits].reverse().reduce((c, n, i) => Number(D[c][Number(P[i % 8][Number(n)])]), 0);
  // 1111 1111 1111 style repeats are never issued, though some pass the check digit
  if (!/^[2-9]/.test(digits) || sum !== 0 || /^(\d)\1+$/.test(digits)) return 'This Aadhaar number is not valid. Check the digits on your card';
  return null;
}

// ── Date of birth ──
export function dobProblem(iso: string, today: string): string | null {
  const d = new Date(`${iso}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) return 'Enter your date of birth';
  const age = Number(today.slice(0, 4)) - Number(iso.slice(0, 4)) - (today.slice(5) < iso.slice(5) ? 1 : 0);
  if (age < MIN_AGE) return `You must be ${MIN_AGE} or older to work with us`;
  if (age > MAX_AGE) return 'Check the year of your date of birth';
  return null;
}

// ── Photo ──
/** Width and height from a JPEG's header, or null when the bytes are not a JPEG. */
export function jpegSize(b: Buffer): { width: number; height: number } | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < b.length; ) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) { i++; continue; }
    if (marker === 0xda || marker === 0xd9) return null; // picture data before any size
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    }
    const length = b.readUInt16BE(i + 2);
    if (length < 2) return null;
    i += 2 + length;
  }
  return null;
}

/** The website sends the photo as a JPEG data URL (it converts and shrinks whatever was picked). */
export function readPhoto(dataUrl: string): { photo: Buffer } | { problem: string } {
  if (!dataUrl) return { problem: 'Add a photo of your Aadhaar card' };
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  const photo = m && Buffer.from(m[1], 'base64');
  const size = photo && jpegSize(photo);
  if (!photo || !size) return { problem: 'We could not read this photo. Choose a JPG or PNG picture' };
  if (photo.length > MAX_PHOTO_BYTES) return { problem: 'This photo is too large. Use one under 2 MB' };
  if (Math.max(size.width, size.height) < MIN_LONG_SIDE || Math.min(size.width, size.height) < MIN_SHORT_SIDE) {
    return { problem: 'This photo is too small to read. Take a closer, clearer one' };
  }
  return { photo };
}

// ── Storage ──
export interface IdentityInput { number: string; dob: string; photo: Buffer }

const subkey = (key: string, use: string) => Buffer.from(hkdfSync('sha256', Buffer.from(key, 'hex'), '', `voltfix:${use}`, 32));

/** AES-256-GCM: 12-byte IV, 16-byte tag, ciphertext. `use` keeps details and photos from being swapped. */
export function seal(key: string, use: 'details' | 'photo', plain: Buffer): Buffer {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', subkey(key, use), iv);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}

export function unseal(key: string, use: 'details' | 'photo', sealed: Buffer): Buffer {
  const d = createDecipheriv('aes-256-gcm', subkey(key, use), sealed.subarray(0, 12), { authTagLength: 16 });
  d.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([d.update(sealed.subarray(28)), d.final()]);
}

/** Keyed, because there are few enough Aadhaar numbers to try them all against a plain hash. */
export const aadhaarHash = (key: string, number: string) => createHmac('sha256', subkey(key, 'number')).update(number).digest();
