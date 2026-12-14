import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

const backendDir = fileURLToPath(new URL('../backend', import.meta.url));

export default defineConfig(({ mode }) => {
  const { PORT } = loadEnv(mode, backendDir, 'PORT');
  const proxy = { '/api': `http://127.0.0.1:${PORT || 3000}` };

  return {
    plugins: [react()],
    server: {
      port: 5173,
      host: true,
      proxy,
    },
    preview: { proxy },
  };
});
