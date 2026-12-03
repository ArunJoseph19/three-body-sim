import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: {
    port: 4730,
    open: false,
  },
  build: {
    target: 'es2022',
    sourcemap: true,
  },
});
