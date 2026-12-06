import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import {defineConfig} from 'vitest/config';

const gzipAsset = promisify(gzip);

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'precompress-versioned-assets',
        apply: 'build',
        async writeBundle(options, bundle) {
          const outputDir = path.resolve(options.dir ?? 'dist');
          const compressedDir = path.join(outputDir, '.gzip', 'assets');
          await fs.promises.mkdir(compressedDir, { recursive: true });
          await Promise.all(Object.values(bundle).map(async (asset) => {
            if (!asset.fileName.startsWith('assets/') || !/\.(js|css)$/.test(asset.fileName)) return;
            const content = await fs.promises.readFile(path.join(outputDir, asset.fileName));
            if (content.byteLength < 1024) return;
            const compressed = await gzipAsset(content, { level: 9 });
            await fs.promises.writeFile(path.join(compressedDir, path.basename(asset.fileName)), compressed);
          }));
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [{ name: 'icons', test: /node_modules[\\/]lucide-react[\\/]/ }],
          },
        },
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
    test: {
      testTimeout: 120_000,
      hookTimeout: 120_000,
    },
  };
});
