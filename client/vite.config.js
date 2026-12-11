import { defineConfig } from 'vite';

export default defineConfig({
  root: 'client',
  envDir: '..',
  build: { outDir: '../dist', emptyOutDir: true },
  server: {
    port: 5173,
    allowedHosts: true, // lets a tunnel hostname (cloudflared / ngrok) reach the dev server
    fs: { allow: ['..'] },
    proxy: {
      '/api': 'http://localhost:3001',
      '/ws': { target: 'ws://localhost:3001', ws: true },
    },
  },
});
