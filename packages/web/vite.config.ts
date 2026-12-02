import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { SHELL_FILES } from './src/shell-cache.ts';
export default defineConfig({
  plugins: [react(), tailwindcss(), {
    name: 'shell-precache',
    generateBundle(_options, bundle) {
      const sw = bundle['sw.js'];
      if (!sw || sw.type !== 'chunk') throw new Error('Missing service worker build');
      const assets = [...SHELL_FILES, ...Object.keys(bundle).filter(path => /^assets\/.*\.(js|css)$/.test(path)).map(path => '/' + path)];
      const hash = createHash('sha256').update(JSON.stringify(assets));
      for (const file of Object.values(bundle)) if (file !== sw) hash.update(file.type === 'chunk' ? file.code : file.source);
      for (const path of SHELL_FILES.filter(path => path !== '/index.html')) hash.update(readFileSync(new URL('./public' + path, import.meta.url)));
      const version = hash.digest('hex').slice(0, 16);
      sw.code = sw.code.replace(/['"`]__BOGLYA_SHELL_ASSETS__['"`]/, JSON.stringify(assets)).replace('__BOGLYA_SHELL_VERSION__', 'boglya-shell-' + version);
    },
  }],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: { rolldownOptions: { input: { main: 'index.html', sw: 'src/sw.ts' }, output: { entryFileNames: chunk => chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js' } } },
  // themes.test.ts reads the shipped themes.css as text (?raw); every other stylesheet stays out of unit tests.
  test: { exclude: ['e2e/**', 'node_modules/**'], environment: 'jsdom', setupFiles: ['./src/test-setup.ts'], css: { include: [/themes\.css/] } },
});
