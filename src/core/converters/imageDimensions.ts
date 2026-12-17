export interface ImageDimensions {
  width: number;
  height: number;
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) >>> 0) |
    (bytes[offset + 1] << 16) |
    (bytes[offset + 2] << 8) |
    bytes[offset + 3]
  );
}

function readInt32LE(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    (bytes[offset + 3] << 24)
  );
}

const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3,
  0xc5, 0xc6, 0xc7,
  0xc9, 0xca, 0xcb,
  0xcd, 0xce, 0xcf,
]);

export function readImageDimensions(
  bytes: Uint8Array,
  type: 'png' | 'jpg' | 'gif' | 'bmp',
): ImageDimensions | null {
  if (type === 'png') {
    if (
      bytes.length < 24 ||
      bytes[0] !== 0x89 ||
      bytes[1] !== 0x50 ||
      bytes[2] !== 0x4e ||
      bytes[3] !== 0x47
    ) {
      return null;
    }
    const width = readUint32BE(bytes, 16);
    const height = readUint32BE(bytes, 20);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  if (type === 'gif') {
    if (bytes.length < 10) return null;
    const width = readUint16LE(bytes, 6);
    const height = readUint16LE(bytes, 8);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  if (type === 'bmp') {
    if (bytes.length < 26 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) {
      return null;
    }
    const width = Math.abs(readInt32LE(bytes, 18));
    const height = Math.abs(readInt32LE(bytes, 22));
    return width > 0 && height > 0 ? { width, height } : null;
  }

  if (type === 'jpg') {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
      return null;
    }
    let i = 2;
    while (i + 3 < bytes.length) {
      if (bytes[i] !== 0xff) {
        i += 1;
        continue;
      }
      while (i < bytes.length && bytes[i] === 0xff) {
        i += 1;
      }
      if (i >= bytes.length) break;
      const marker = bytes[i];
      i += 1;

      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd9)) {
        continue;
      }
      if (marker === 0xda) {
        // Start of Scan
        break;
      }
      if (i + 1 >= bytes.length) break;
      const segLen = readUint16BE(bytes, i);
      if (segLen < 2 || i + segLen > bytes.length) break;

      if (JPEG_SOF_MARKERS.has(marker) && segLen >= 7 && i + 7 < bytes.length) {
        const height = readUint16BE(bytes, i + 3);
        const width = readUint16BE(bytes, i + 5);
        return width > 0 && height > 0 ? { width, height } : null;
      }

      i += segLen;
    }
    return null;
  }

  return null;
}

export function fitImageDimensions(
  natural: ImageDimensions | null,
  attrW: number,
  attrH: number,
  maxW: number,
  maxH: number,
): ImageDimensions {
  const hasW = Number.isFinite(attrW) && attrW > 0;
  const hasH = Number.isFinite(attrH) && attrH > 0;

  let width: number;
  let height: number;

  if (hasW && hasH) {
    width = attrW;
    height = attrH;
  } else if (hasW) {
    width = attrW;
    height = natural
      ? (attrW * natural.height) / natural.width
      : (attrW * 240) / 360;
  } else if (hasH) {
    height = attrH;
    width = natural
      ? (attrH * natural.width) / natural.height
      : (attrH * 360) / 240;
  } else if (natural) {
    width = natural.width;
    height = natural.height;
  } else {
    width = 360;
    height = 240;
  }

  if (width > maxW || height > maxH) {
    const scale = Math.min(maxW / width, maxH / height);
    width *= scale;
    height *= scale;
  }

  return {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
  };
}
