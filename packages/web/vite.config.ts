import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const worker = process.env.RUNGIST_DEV_WORKER ?? 'http://127.0.0.1:8787';
export default defineConfig({
  plugins: [react()],
  build: { outDir: '../worker/public', emptyOutDir: true, assetsInlineLimit: 0, target: 'es2023' },
  server: { host: '127.0.0.1', proxy: Object.fromEntries(['/api', '/a', '/install.sh', '^/t/.+\\.(?:json|md)$'].map(path => [path, worker])) },
  preview: { host: '127.0.0.1' },
});
