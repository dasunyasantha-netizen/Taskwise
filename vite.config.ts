import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      strategies: 'injectManifest',
      srcDir: 'public',
      filename: 'sw.js',
      base: '/taskwise/',
      scope: '/taskwise/',
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
      },
      manifest: {
        name: 'TaskWise – National Youth Services Council',
        short_name: 'TaskWise',
        description: 'Hierarchical Task Management for National Youth Services Council',
        theme_color: '#1f2d3d',
        background_color: '#1f2d3d',
        display: 'standalone',
        orientation: 'portrait',
        scope: '/taskwise/',
        start_url: '/taskwise/',
        icons: [
          { src: '/taskwise/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/taskwise/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
    }),
  ],
  server: {
    port: 3500,
    proxy: {
      // index.html loads /pickiti/display.js from its own origin; locally that is SysWise on :3100.
      // If SysWise is not running the script just fails to load and the app opens as normal.
      '/pickiti/display.js': 'http://localhost:3100',
      '/api': {
        target: 'http://localhost:4300',
        changeOrigin: true,
      },
    },
  },
  // `vite preview`: same proxies as the dev server, plus the production API base /taskwise-api/api
  // forwarded to the local API (used by the Applications e2e with its throwaway demo server).
  preview: {
    proxy: {
      '/pickiti/display.js': 'http://localhost:3100',
      '/api': { target: 'http://localhost:4300', changeOrigin: true },
      '/taskwise-api': { target: 'http://localhost:4300', changeOrigin: true, rewrite: (p: string) => p.replace(/^\/taskwise-api/, '') },
    },
  },
  build: {
    outDir: 'dist',
  },
  base: process.env.NODE_ENV === 'production' ? '/taskwise/' : '/',
})
