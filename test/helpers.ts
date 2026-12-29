/** A JPEG data URL with a valid header (size marker) and `bytes` of filler, for tests of the Aadhaar photo. */
export function cardPhoto(width = 1200, height = 800, bytes = 2000): string {
  const head = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0]);
  return `data:image/jpeg;base64,${Buffer.concat([head, Buffer.alloc(Math.max(0, Math.floor(bytes) - head.length), 7)]).toString('base64')}`;
}
