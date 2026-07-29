import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const devProxyTarget = process.env.VITE_DEV_PROXY_TARGET || 'http://127.0.0.1:8000';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    // Cho phép truy cập qua hostname public của Cloudflare Tunnel (mặc định Vite chặn Host
    // header lạ để tránh DNS rebinding). Cần thiết khi public web qua trycloudflare.com.
    allowedHosts: true,
    proxy: {
      '/api': {
        target: devProxyTarget,
        changeOrigin: true,
      },
      '/auth': {
        target: devProxyTarget,
        changeOrigin: true,
      },
    },
  },
});
