export function rgbaToBmpBytes(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): Uint8Array {
  const rowSize = Math.floor((24 * width + 31) / 32) * 4;
  const pixelArraySize = rowSize * height;
  const fileSize = 54 + pixelArraySize;
  const buf = new Uint8Array(fileSize);
  const view = new DataView(buf.buffer);

  // BITMAPFILEHEADER (14 bytes)
  buf[0] = 0x42; // 'B'
  buf[1] = 0x4d; // 'M'
  view.setUint32(2, fileSize, true);
  view.setUint32(10, 54, true);

  // BITMAPINFOHEADER (40 bytes)
  view.setUint32(14, 40, true);
  view.setInt32(18, width, true);
  view.setInt32(22, height, true);
  view.setUint16(26, 1, true); // planes
  view.setUint16(28, 24, true); // 24-bit BGR
  view.setUint32(34, pixelArraySize, true);
  view.setInt32(38, 2835, true); // 72 DPI
  view.setInt32(42, 2835, true);

  for (let y = 0; y < height; y += 1) {
    const srcRow = height - 1 - y;
    const rowOffset = 54 + y * rowSize;
    for (let x = 0; x < width; x += 1) {
      const srcIdx = (srcRow * width + x) * 4;
      const a = rgba[srcIdx + 3];
      let r = rgba[srcIdx];
      let g = rgba[srcIdx + 1];
      let b = rgba[srcIdx + 2];
      if (a < 255) {
        const inv = 255 - a;
        r = Math.round((r * a + 255 * inv) / 255);
        g = Math.round((g * a + 255 * inv) / 255);
        b = Math.round((b * a + 255 * inv) / 255);
      }
      const dstIdx = rowOffset + x * 3;
      buf[dstIdx] = b;
      buf[dstIdx + 1] = g;
      buf[dstIdx + 2] = r;
    }
  }

  return buf;
}

export function pngBytesToIcoBytes(
  pngBytes: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  const headerSize = 6 + 16;
  const out = new Uint8Array(headerSize + pngBytes.byteLength);
  const view = new DataView(out.buffer);

  // ICONDIR (6 bytes)
  view.setUint16(0, 0, true); // reserved
  view.setUint16(2, 1, true); // type = ICO
  view.setUint16(4, 1, true); // image count = 1

  // ICONDIRENTRY (16 bytes)
  out[6] = width >= 256 ? 0 : Math.max(1, width);
  out[7] = height >= 256 ? 0 : Math.max(1, height);
  out[8] = 0; // color palette
  out[9] = 0; // reserved
  view.setUint16(10, 1, true); // color planes
  view.setUint16(12, 32, true); // bits per pixel
  view.setUint32(14, pngBytes.byteLength, true);
  view.setUint32(18, headerSize, true); // image offset

  out.set(pngBytes, headerSize);
  return out;
}
