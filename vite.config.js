import { defineConfig } from 'vite';

export default defineConfig({
  base: '/vtt/',
  server: {
    host: true,
    port: 5173
  },
  preview: {
    host: true,
    port: 4173
  },
  build: {
    target: 'esnext',
    // OpenCV.js embute o binário WASM (~13 MB) em chunk dinâmico separado
    chunkSizeWarningLimit: 15000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('/three/')) return 'vendor-three';
          if (id.includes('/@tensorflow/') || id.includes('/@tensorflow-models/') || id.includes('/@mediapipe/')) {
            return 'vendor-tfjs';
          }
          if (id.includes('/@techstark/opencv-js/')) return 'vendor-opencv';
          return 'vendor-utils';
        }
      }
    }
  }
});
