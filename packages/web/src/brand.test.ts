/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { SHELL_FILES } from './shell-cache';

const publicFile = (path: string) => readFileSync(new URL('../public/' + path, import.meta.url));
const brandFile = (path: string) => readFileSync(new URL('../../../brand/' + path, import.meta.url), 'utf8');
const webFile = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const manifest = JSON.parse(publicFile('manifest.webmanifest').toString());

// Decode the committed rasteriser's non-interlaced RGB/RGBA PNGs so tests need no rasteriser or image dependency.
function png(path: string) {
  const bytes = publicFile(path), chunks: Buffer[] = [];
  expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20), color = bytes[25];
  expect([bytes[24], bytes[28]]).toEqual([8, 0]);
  expect([2, 6]).toContain(color);
  const channels = color === 6 ? 4 : 3, stride = width * channels;
  for (let offset = 8; offset < bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    if (bytes.toString('ascii', offset + 4, offset + 8) === 'IDAT') chunks.push(bytes.subarray(offset + 8, offset + 8 + length));
    offset += length + 12;
  }
  const raw = inflateSync(Buffer.concat(chunks)), pixels = Buffer.alloc(height * stride);
  expect(raw.length).toBe(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    if (filter > 4) throw new Error(`Unknown PNG filter ${filter}`);
    for (let x = 0; x < stride; x++) {
      const offset = y * stride + x, left = x >= channels ? pixels[offset - channels]! : 0;
      const up = y ? pixels[offset - stride]! : 0, corner = y && x >= channels ? pixels[offset - stride - channels]! : 0;
      const p = left + up - corner;
      const paeth = Math.abs(p - left) <= Math.abs(p - up) && Math.abs(p - left) <= Math.abs(p - corner) ? left : Math.abs(p - up) <= Math.abs(p - corner) ? up : corner;
      const prediction = [0, left, up, Math.floor((left + up) / 2), paeth][filter]!;
      pixels[offset] = (raw[y * (stride + 1) + x + 1]! + prediction) & 255;
    }
  }
  const pixel = (x: number, y: number) => {
    const offset = y * stride + x * channels;
    return [pixels[offset]!, pixels[offset + 1]!, pixels[offset + 2]!, channels === 4 ? pixels[offset + 3]! : 255];
  };
  return { width, height, pixel };
}

it('ships separate any, maskable and monochrome icons with real files of the declared sizes', () => {
  expect(manifest.icons.map((icon: { sizes: string; purpose: string }) => [icon.sizes, icon.purpose])).toEqual([
    ['192x192', 'any'], ['512x512', 'any'], ['192x192', 'maskable'], ['512x512', 'maskable'], ['512x512', 'monochrome'],
  ]);
  for (const icon of manifest.icons) {
    expect(icon.type).toBe('image/png');
    const image = png(icon.src.slice(1));
    expect(`${image.width}x${image.height}`).toBe(icon.sizes);
    expect(SHELL_FILES).toContain(icon.src);
  }
  expect(manifest.background_color).toBe('#0c0f0d');
  expect(manifest).not.toHaveProperty('theme_color');
});

it('keeps the approved layers unchanged in the full composite and cropped squircle SVG', () => {
  const composite = brandFile('composite.svg');
  const icon = publicFile('icon.svg').toString();
  expect(composite).toContain('viewBox="0 0 108 108"');
  expect(icon).toContain('viewBox="18 18 72 72"');
  expect(icon).toContain('clip-path="url(#squircle)"');
  for (const name of ['background', 'foreground']) {
    const layer = brandFile(`source/${name}.svg`).trim().replace(/^<svg\b[^>]*>/, '').replace(/<\/svg>$/, '');
    expect(composite).toContain(layer); expect(icon).toContain(layer);
  }
});

it('gives any icons and the favicon transparent squircle corners, and iOS an opaque square', () => {
  for (const [path, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['favicon-32.png', 32], ['apple-touch-icon.png', 180]] as const) {
    const image = png(path), alpha = path === 'apple-touch-icon.png' ? 255 : 0;
    expect([image.width, image.height]).toEqual([size, size]);
    for (const [x, y] of [[0, 0], [size - 1, 0], [0, size - 1], [size - 1, size - 1]]) expect(image.pixel(x!, y!)[3]).toBe(alpha);
    expect(image.pixel(Math.floor(size / 2), 1)).toEqual([205, 237, 197, 255]);
    expect(image.pixel(Math.floor(size / 2), size - 2)).toEqual([169, 217, 159, 255]);
  }
});

it('keeps the complete monochrome silhouette inside the adaptive and maskable safe circles', () => {
  const mono = png('icon-monochrome-512.png');
  let maxRadius = 0, colored = 0, visible = 0;
  for (let y = 0; y < mono.height; y++) for (let x = 0; x < mono.width; x++) {
    const [r, g, b, a] = mono.pixel(x, y);
    if (a) {
      visible++;
      if (r || g || b) colored++;
      maxRadius = Math.max(maxRadius, Math.hypot(x + 0.5 - mono.width / 2, y + 0.5 - mono.height / 2));
    }
  }
  expect(visible).toBeGreaterThan(1000); expect(colored).toBe(0);
  expect(maxRadius / mono.width).toBeLessThan(33 / 108);
  expect(maxRadius / mono.width).toBeLessThan(0.4);
  for (const size of [192, 512]) {
    const image = png(`icon-maskable-${size}.png`);
    let transparent = 0, markRadius = 0;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const [r, g, b, a] = image.pixel(x, y);
      if (a !== 255) transparent++;
      if (r === 23 && g === 81 && b === 42) markRadius = Math.max(markRadius, Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2));
    }
    expect(transparent).toBe(0); expect(markRadius).toBeGreaterThan(0);
    expect(markRadius / size).toBeLessThan(0.4);
  }
});

it('links the SVG favicon, PNG fallback and iOS icon and caches every shell file', () => {
  const html = webFile('index.html');
  for (const link of ['<link rel="icon" type="image/svg+xml" href="/icon.svg" />', '<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png" />', '<link rel="apple-touch-icon" href="/apple-touch-icon.png" />']) expect(html).toContain(link);
  for (const path of SHELL_FILES.filter(path => path !== '/index.html')) expect(publicFile(path.slice(1)).length).toBeGreaterThan(0);
});
