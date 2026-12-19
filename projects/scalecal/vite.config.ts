import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

async function loadEnvAndHttps() {
  const procMod = 'node:process';
  const proc = (await import(/* @vite-ignore */ procMod)) as {
    env: Record<string, string | undefined>;
  };
  const fsModule = 'node:fs';
  const fs = (await import(/* @vite-ignore */ fsModule)) as {
    existsSync: (p: string) => boolean;
    readFileSync: (p: string, enc: string) => string;
  };

  const rawBase = proc.env.VITE_BASE_PATH?.trim() || '/scalecal/';
  const base = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
  const outDir = proc.env.VITE_OUT_DIR?.trim() || '../../dist/scalecal';
  const hasLocalCaCert = fs.existsSync('public/scalecal-ca.crt');

  let httpsConfig: { key: string; cert: string } | undefined;
  if (proc.env.VITE_LOCAL_HTTPS === '1') {
    const keyPath = '.certs/server.key';
    const certPath = '.certs/server.crt';
    if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
      httpsConfig = {
        key: fs.readFileSync(keyPath, 'utf8'),
        cert: fs.readFileSync(certPath, 'utf8'),
      };
    }
  }

  return { base, outDir, hasLocalCaCert, httpsConfig };
}

const allowedHosts = ['.ts.net', 'localhost', '127.0.0.1'];

export default defineConfig(async () => {
  const { base, outDir, hasLocalCaCert, httpsConfig } = await loadEnvAndHttps();
  const includeAssets = ['icon.svg', 'icon-192.png', 'icon-512.png'];
  if (hasLocalCaCert) {
    includeAssets.push('scalecal-ca.crt');
  }

  return {
    base,
    css: {
      // Prevent Vite from walking up to the portfolio root's Tailwind v3 postcss.config.js
      postcss: {
        plugins: [],
      },
    },
    build: {
      outDir,
      emptyOutDir: true,
    },
    define: {
      __APP_BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    },
    server: { https: httpsConfig, allowedHosts },
    preview: {
      https: httpsConfig,
      allowedHosts,
      headers: {
        'Cache-Control': 'no-cache, no-store, must-revalidate',
      },
    },
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        injectRegister: false,
        workbox: {
          clientsClaim: true,
          skipWaiting: true,
          cleanupOutdatedCaches: true,
        },
        includeAssets,
        manifest: {
          id: base,
          name: 'ScaleCal — Tare-Free Calorie Tracker',
          short_name: 'ScaleCal',
          description:
            'Tare-free smart scale calorie and macro tracker with Etekcity ESN00 Web Bluetooth, Gemini estimation, and Health Connect bridge.',
          theme_color: '#0f172a',
          background_color: '#0f172a',
          display: 'standalone',
          start_url: base,
          scope: base,
          icons: [
            {
              src: 'icon-192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: 'icon-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: 'icon-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
            {
              src: 'icon.svg',
              sizes: 'any',
              type: 'image/svg+xml',
              purpose: 'any',
            },
          ],
        },
      }),
    ],
  };
});
