import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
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
      // Precompress built text assets with Brotli and gzip so production serves
      // compact payloads with zero per-request CPU overhead.
      {
        name: 'precompress-dist-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          if (!fs.existsSync(distDir)) {
            return;
          }
          const compressible = new Set(['.js', '.css', '.html', '.svg', '.json', '.wasm']);
          const walk = (dir: string) => {
            for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
              const full = path.join(dir, entry.name);
              if (entry.isDirectory()) {
                walk(full);
                continue;
              }
              if (!entry.isFile()) {
                continue;
              }
              const ext = path.extname(entry.name).toLowerCase();
              if (!compressible.has(ext)) {
                continue;
              }
              const raw = fs.readFileSync(full);
              if (raw.byteLength < 1024) {
                continue;
              }
              const br = zlib.brotliCompressSync(raw, {
                params: {
                  [zlib.constants.BROTLI_PARAM_QUALITY]: 9,
                },
              });
              if (br.byteLength < raw.byteLength) {
                fs.writeFileSync(`${full}.br`, br);
              }
              const gz = zlib.gzipSync(raw, {level: 9});
              if (gz.byteLength < raw.byteLength) {
                fs.writeFileSync(`${full}.gz`, gz);
              }
            }
          };
          walk(distDir);
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
      dedupe: ['react', 'react-dom'],
    },
    optimizeDeps: {
      holdUntilCrawlEnd: true,
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
        'lucide-react',
        'motion/react',
        'qrcode',
        '@react-pdf/renderer',
        '@supabase/supabase-js',
        'zod',
      ],
    },
    build: {
      rolldownOptions: {
        output: {
          manualChunks(id: string) {
            const normalized = id.replace(/\\/g, '/');
            if (
              /\/node_modules\/(?:react|react-dom|scheduler)\//.test(normalized) &&
              !normalized.includes('/node_modules/@react-pdf/')
            ) {
              return 'react-vendor';
            }
            if (normalized.includes('/node_modules/@supabase/')) {
              return 'supabase-vendor';
            }
            if (
              normalized.includes('/node_modules/recharts/') ||
              normalized.includes('/node_modules/d3-')
            ) {
              return 'charts-vendor';
            }
          },
        },
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
