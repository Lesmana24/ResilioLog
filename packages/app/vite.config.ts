import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const NGROK_HOSTS = ['.ngrok-free.dev', '.ngrok-free.app', '.ngrok.io'];

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    allowedHosts: NGROK_HOSTS,
  },
  preview: {
    allowedHosts: NGROK_HOSTS,
  },
  build: {
    rolldownOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react') || id.includes('node_modules/react-dom')) {
            return 'vendor-react';
          }
          if (id.includes('node_modules/dexie') || id.includes('node_modules/fflate') || id.includes('node_modules/zod')) {
            return 'vendor-data';
          }
          if (id.includes('node_modules/qrcode') || id.includes('node_modules/qr-scanner')) {
            return 'vendor-qr';
          }
          if (id.includes('node_modules/lucide-react')) {
            return 'vendor-icons';
          }
          return undefined;
        },
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      '@resiliolog/crdt-core': path.resolve(__dirname, '../crdt-core/src/index.ts'),
      '@resiliolog/sync': path.resolve(__dirname, '../sync/src/index.ts'),
    },
  },
});
