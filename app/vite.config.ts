import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function extractBuiltAssetsFromHtml(html: string): string[] {
  const found = new Set<string>();
  const re = /(?:src|href)=["'](\/assets\/[^"'?#]+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    found.add(m[1]);
  }
  return Array.from(found).sort();
}

function verrieraSwPlugin(): Plugin {
  return {
    name: 'verriera-sw-precache',
    apply: 'build',
    closeBundle() {
      const distDir = path.resolve(__dirname, 'dist');
      const swPath = path.join(distDir, 'sw.js');
      const indexPath = path.join(distDir, 'index.html');
      if (!fs.existsSync(swPath) || !fs.existsSync(indexPath)) return;

      const html = fs.readFileSync(indexPath, 'utf8');
      // Only precache assets referenced by this production build's index.html (never stale leftovers).
      const referencedAssets = extractBuiltAssetsFromHtml(html);
      if (referencedAssets.length === 0) {
        throw new Error('verriera-sw-precache: no /assets/* references found in dist/index.html');
      }
      for (const assetUrl of referencedAssets) {
        const assetFile = path.join(distDir, assetUrl.slice(1));
        if (!fs.existsSync(assetFile)) {
          throw new Error(`verriera-sw-precache: missing referenced asset ${assetUrl}`);
        }
      }

      const staticUrls = ['/', '/index.html', '/manifest.json', '/favicon.svg', '/icon-192.png', '/icon-512.png'];
      for (const rel of staticUrls.slice(1)) {
        const full = path.join(distDir, rel.slice(1));
        if (!fs.existsSync(full)) {
          throw new Error(`verriera-sw-precache: missing required shell file ${rel}`);
        }
      }

      const precacheUrls = [...staticUrls, ...referencedAssets];
      const swTemplate = fs.readFileSync(swPath, 'utf8');
      if (
        !swTemplate.includes('__VERRIERA_CACHE_VERSION__') ||
        !swTemplate.includes('__VERRIERA_PRECACHE_URLS__')
      ) {
        throw new Error('verriera-sw-precache: missing template placeholders in sw.js');
      }

      // Hash the SW template itself + HTML + manifest + icons + exact JS/CSS bundles
      // so ANY service worker logic change or asset change bumps the cache version.
      const hash = crypto.createHash('sha256');
      hash.update('sw-template:\0');
      hash.update(swTemplate);
      for (const rel of [...staticUrls.slice(1), ...referencedAssets]) {
        hash.update(`\0${rel}\0`);
        hash.update(fs.readFileSync(path.join(distDir, rel.slice(1))));
      }
      const version = hash.digest('hex').slice(0, 16);
      const next = swTemplate
        .replace('__VERRIERA_CACHE_VERSION__', version)
        .replace('__VERRIERA_PRECACHE_URLS__', JSON.stringify(precacheUrls));
      fs.writeFileSync(swPath, next, 'utf8');
    },
  };
}

export default defineConfig({
  plugins: [react(), verrieraSwPlugin()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:4177',
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
