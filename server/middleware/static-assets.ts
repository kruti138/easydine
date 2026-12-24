import path from 'node:path';
import express, { type Express } from 'express';

const versionedAsset = /^[^/]+-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+$/;
const immutable = 'public, max-age=31536000, immutable';

export function mountProductionAssets(app: Express, distDir: string): void {
  // Compatibility for local image paths stored by older demo seeds.
  app.get(/^\/src\/assets\/images\/((?:dish|hero)_[a-z0-9_]+)\.jpg$/, (req, res) => {
    res.redirect(301, '/src/assets/images/' + req.params[0] + '.webp');
  });
  const compressedAssets = express.static(path.join(distDir, '.gzip', 'assets'), {
    index: false,
    redirect: false,
    setHeaders(res) {
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Cache-Control', immutable);
    },
  });

  app.use('/assets', (req, res, next) => {
    const filename = req.path.slice(1);
    if (!versionedAsset.test(filename) || !/\.(js|css)$/.test(filename)) return next();
    res.vary('Accept-Encoding');
    if (!req.headers.range && req.acceptsEncodings('gzip', 'identity') === 'gzip') {
      return compressedAssets(req, res, next);
    }
    next();
  });

  app.use(express.static(distDir, {
    dotfiles: 'ignore',
    setHeaders(res, filePath) {
      const relativePath = path.relative(distDir, filePath).split(path.sep).join('/');
      if (relativePath.startsWith('assets/') && versionedAsset.test(relativePath.slice(7))) {
        res.setHeader('Cache-Control', immutable);
      } else if (relativePath === 'index.html') {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }));

  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/assets/') || req.path.startsWith('/.gzip/')) return next();
    res.set('Cache-Control', 'no-cache').sendFile(path.join(distDir, 'index.html'));
  });
}
