import solid from '@solidjs/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [
    solid({ compiler: 'native', hot: false, solid: { delegateEvents: false } }),
  ],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // Everything is a file of its own, so that a strict Content-Security-Policy works.
    assetsInlineLimit: 0,
    modulePreload: false,
  },
});
