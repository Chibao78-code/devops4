// Writes the demo images served from public/ (docs/specs/S1-09-web.md BR-W06): one SVG per SKU of the
// seed (FM-0001 to FM-0050, apps/api/src/db/seed.ts), a placeholder and the favicon. The files are
// committed; run this again only to change their design:
//   node apps/web/scripts/generate-images.ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const PRODUCT_COUNT = 50;

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));

export function skuOf(index: number): string {
  return `FM-${String(index).padStart(4, '0')}`;
}

export function productSvg(sku: string, hue: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240" role="img" aria-label="${sku}">
  <rect width="240" height="240" rx="16" fill="hsl(${hue} 70% 92%)"/>
  <circle cx="120" cy="100" r="56" fill="hsl(${hue} 65% 55%)"/>
  <text x="120" y="196" font-family="system-ui, sans-serif" font-size="30" font-weight="700" text-anchor="middle" fill="hsl(${hue} 60% 25%)">${sku}</text>
  <text x="120" y="222" font-family="system-ui, sans-serif" font-size="14" text-anchor="middle" fill="hsl(${hue} 40% 35%)">FlashMart</text>
</svg>
`;
}

const PLACEHOLDER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240" role="img" aria-label="FlashMart">
  <rect width="240" height="240" rx="16" fill="#f6f8fa"/>
  <text x="120" y="128" font-family="system-ui, sans-serif" font-size="22" text-anchor="middle" fill="#59636e">FlashMart</text>
</svg>
`;

/** A 16x16 32-bit ICO: a white "F" on the brand colour. */
export function faviconIco(): Buffer {
  const size = 16;
  const letter = [
    '................',
    '................',
    '....########....',
    '....########....',
    '....##..........',
    '....##..........',
    '....#######.....',
    '....#######.....',
    '....##..........',
    '....##..........',
    '....##..........',
    '....##..........',
    '....##..........',
    '................',
    '................',
    '................',
  ];
  const pixels = Buffer.alloc(size * size * 4);
  // BMP rows are stored bottom-up, pixels as blue, green, red, alpha.
  for (let row = 0; row < size; row++) {
    const line = letter[size - 1 - row] ?? '';
    for (let col = 0; col < size; col++) {
      const white = line[col] === '#';
      pixels.set(
        white ? [0xff, 0xff, 0xff, 0xff] : [0x2e, 0x57, 0xe4, 0xff],
        (row * size + col) * 4,
      );
    }
  }
  const andMask = Buffer.alloc(size * 4); // 32-bit rows of 16 opaque pixels
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8); // XOR bitmap plus AND mask
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  const image = Buffer.concat([header, pixels, andMask]);

  const dir = Buffer.alloc(6 + 16);
  dir.writeUInt16LE(0, 0);
  dir.writeUInt16LE(1, 2); // icon
  dir.writeUInt16LE(1, 4); // one image
  dir.writeUInt8(size, 6);
  dir.writeUInt8(size, 7);
  dir.writeUInt16LE(1, 10); // planes
  dir.writeUInt16LE(32, 12); // bits per pixel
  dir.writeUInt32LE(image.length, 14);
  dir.writeUInt32LE(dir.length, 18);
  return Buffer.concat([dir, image]);
}

if (import.meta.main) {
  mkdirSync(`${publicDir}images/products`, { recursive: true });
  for (let index = 1; index <= PRODUCT_COUNT; index++) {
    const sku = skuOf(index);
    writeFileSync(
      `${publicDir}images/products/${sku.toLowerCase()}.svg`,
      productSvg(sku, (index * 47) % 360),
    );
  }
  writeFileSync(`${publicDir}images/placeholder.svg`, PLACEHOLDER_SVG);
  writeFileSync(`${publicDir}favicon.ico`, faviconIco());
  console.log(`wrote ${PRODUCT_COUNT} product images, the placeholder and the favicon`);
}
