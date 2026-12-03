import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// `npm run build`        → UI for the Node server (WebSocket mode), served from dist/
// `npm run build:replay` → one self-contained HTML file that runs the pipeline in the page (hosted demo)
export default defineConfig(({ mode }) => ({
  root: 'src/web',
  base: './',
  plugins: mode === 'replay' ? [react(), viteSingleFile()] : [react()],
  define: mode === 'replay' ? { 'import.meta.env.VITE_IN_BROWSER': JSON.stringify('1') } : {},
  build: { outDir: mode === 'replay' ? '../../dist-replay' : '../../dist', emptyOutDir: true },
  server: { proxy: { '/ws': { target: 'ws://localhost:8787', ws: true } } },
}));
