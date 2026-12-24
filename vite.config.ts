import fs from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const pkg = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const appVersion = typeof pkg.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '1.0.0';

/**
 * Strips legacy .woff fallback assets (~181 KB) from production builds since all Windows 10/11
 * browsers supporting React 19 & Tailwind v4 use .woff2 natively.
 */
function stripLegacyWoffPlugin(): Plugin {
  return {
    name: 'strip-legacy-woff',
    apply: 'build',
    generateBundle(_options, bundle) {
      for (const [fileName, asset] of Object.entries(bundle)) {
        if (fileName.endsWith('.woff')) {
          delete bundle[fileName];
        } else if (fileName.endsWith('.css') && asset.type === 'asset' && typeof asset.source === 'string') {
          asset.source = asset.source.replace(
            /,?\s*url\([^)]*\.woff(?:\?[^)]*)?\)\s*format\((?:"woff"|'woff'|woff)\)/g,
            ''
          );
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), stripLegacyWoffPlugin()],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4780',
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
