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
      {
        name: 'responsive-static-images',
        apply: 'build',
        async writeBundle(options) {
          const { default: sharp } = await import('sharp');
          const out = path.resolve(options.dir ?? 'dist');
          const root = import.meta.dirname;
          // Preserve the original URLs used by menu records and the games.
          const source = path.join(root, 'src/assets');
          await fs.promises.cp(source, path.join(out, 'src/assets'), { recursive: true });
          const photos = path.join(source, 'images');
          for (const file of await fs.promises.readdir(photos)) {
            if (!/^(dish_|hero_).*\.webp$/.test(file)) continue;
            for (const width of [160, 384, 640]) {
              await sharp(path.join(photos, file)).resize({ width, withoutEnlargement: true })
                .webp({ quality: 78 })
                .toFile(path.join(out, 'src/assets/images', file.replace('.webp', '-' + width + '.webp')));
            }
          }
          // These PNGs are displayed at up to 40 CSS pixels high.
          for (const [file, width] of [['ED_logo.png', 360], ['ED_logo_mark.png', 192]] as const) {
            await sharp(path.join(root, 'public', file)).resize({ width })
              .png({ palette: true, compressionLevel: 9 }).toFile(path.join(out, file));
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
