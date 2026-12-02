import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const publicDir = new URL('../packages/web/public/', import.meta.url);
const layer = name => {
  const svg = readFileSync(new URL(`source/${name}.svg`, import.meta.url), 'utf8').trim();
  if (!svg.includes('viewBox="0 0 108 108"')) throw new Error(`${name}.svg must use the 108 dp adaptive canvas`);
  return svg.replace(/^<svg\b[^>]*>/, '').replace(/<\/svg>$/, '');
};
const svg = (viewBox, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">\n${body}\n</svg>\n`;
const artwork = `${layer('background')}\n${layer('foreground')}`;
const composite = svg('0 0 108 108', artwork);
// Superellipse |x|^4 + |y|^4 = 1, fitted to the visible 72 dp square without changing the artwork.
const points = Array.from({ length: 256 }, (_, i) => {
  const angle = i * Math.PI * 2 / 256;
  const coordinate = value => +(54 + 36 * Math.sign(value) * Math.sqrt(Math.abs(value))).toFixed(4);
  return `${i ? 'L' : 'M'}${coordinate(Math.cos(angle))} ${coordinate(Math.sin(angle))}`;
}).join('');
const squircle = svg('18 18 72 72', `<defs><clipPath id="squircle"><path d="${points}Z"/></clipPath></defs>\n<g clip-path="url(#squircle)">${artwork}</g>`);
writeFileSync(new URL('composite.svg', import.meta.url), composite);
writeFileSync(new URL('icon.svg', publicDir), squircle);

if (process.argv.includes('--svg-only')) {
  console.log('Generated composite.svg and icon.svg only; committed PNGs are unchanged.');
} else if (spawnSync('rsvg-convert', ['--version']).status !== 0) {
  console.error('Generated SVGs; PNGs are unchanged. Install rsvg-convert (Debian/Ubuntu: librsvg2-bin; macOS: librsvg), then rerun node brand/generate-icons.mjs. Use --svg-only to regenerate only the SVGs. CI/Docker use the committed PNGs.');
  process.exitCode = 1;
} else {
  const outputs = [
    ['icon-maskable-512.png', 512, composite],
    ['icon-maskable-192.png', 192, composite],
    ['icon-512.png', 512, squircle],
    ['icon-192.png', 192, squircle],
    ['icon-monochrome-512.png', 512, svg('0 0 108 108', layer('monochrome'))],
    ['apple-touch-icon.png', 180, svg('18 18 72 72', artwork)],
    ['favicon-32.png', 32, squircle],
  ];
  for (const [name, size, source] of outputs) {
    writeFileSync(new URL(name, publicDir), execFileSync('rsvg-convert', ['--width', String(size), '--height', String(size)], { input: source }));
  }
  console.log('Generated composite.svg and all public Boglya icons.');
}
