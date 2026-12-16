import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

const dir = import.meta.dirname;

export default defineConfig({
  root: resolve(dir, 'src'),
  publicDir: resolve(dir, 'public'),
  build: {
    outDir: resolve(dir, 'dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        popup: resolve(dir, 'src/popup/popup.html'),
        history: resolve(dir, 'src/history/history.html'),
        offscreen: resolve(dir, 'src/offscreen/offscreen.html'),
        background: resolve(dir, 'src/background.ts'),
      },
      // O manifest aponta para background.js, então o nome não pode ter hash
      output: { entryFileNames: '[name].js' },
    },
  },
  plugins: [
    {
      name: 'copy-manifest',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'manifest.json', source: readFileSync(resolve(dir, 'manifest.json'), 'utf8') });
      },
    },
  ],
});
