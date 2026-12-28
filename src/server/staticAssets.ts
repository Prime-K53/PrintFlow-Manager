import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';

const ONE_YEAR = 'public, max-age=31536000, immutable';
const ENCODINGS = [
  ['br', '.br'],
  ['gzip', '.gz'],
] as const;

/**
 * Serves the hashed build files under /assets with long-lived caching, using
 * the precompressed copy when the browser accepts it.
 */
export function serveBuiltAssets(distDir: string) {
  const assetsDir = path.resolve(distDir, 'assets');

  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const file = path.join(assetsDir, req.path);
    if (!file.startsWith(assetsDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return next();
    }
    const match = ENCODINGS.find(
      ([name, ext]) => req.acceptsEncodings(name) === name && fs.existsSync(file + ext),
    );
    res.setHeader('Cache-Control', ONE_YEAR);
    res.vary('Accept-Encoding');
    res.type(path.extname(file));
    if (match) res.setHeader('Content-Encoding', match[0]);
    res.sendFile(match ? file + match[1] : file, { cacheControl: false }, err => {
      if (err) next(err);
    });
  };
}
