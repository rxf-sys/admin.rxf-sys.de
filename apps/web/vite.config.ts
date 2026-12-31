import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, type Plugin } from 'vite';
import { securityHeaders } from './security-headers.ts';

// The dev server and `vite preview` forward /api to the Fastify server, as Caddy does in production. The Host
// header stays as the browser sent it (Vite's shorthand would rewrite it), because the server compares it
// with Origin on every state-changing request (ADR 0005).
const api = { '/api': { target: process.env.RXF_API_URL ?? 'http://127.0.0.1:3000', changeOrigin: false } };

const boot = fileURLToPath(new URL('src/boot.ts', import.meta.url));

/**
 * Loads src/boot.ts as a classic script in the head, because only such a script runs before the first paint. The
 * CSP allows none inside the page (ADR 0008). As an asset of its own, browsers keep it for a year.
 */
const bootScript = (): Plugin => ({
  name: 'rxf-boot-script',
  transformIndexHtml: {
    order: 'post',
    handler(_html, { bundle }) {
      const built = Object.values(bundle ?? {}).find(
        (file) => 'facadeModuleId' in file && file.facadeModuleId === boot,
      );
      if (bundle && !built) throw new Error('src/boot.ts is missing in the build');
      return [{ tag: 'script', attrs: { src: `/${built?.fileName ?? 'src/boot.ts'}` }, injectTo: 'head' }];
    },
  },
});

export default defineConfig({
  plugins: [react(), bootScript()],
  resolve: { conditions: ['@rxf/source', ...defaultClientConditions] },
  server: { proxy: api },
  build: {
    // The manifest lets tooling/check-web-bundle.ts prove that no plugin module sits in the entry chunk.
    manifest: true,
    rollupOptions: {
      input: ['index.html', boot],
      output: {
        // One recognisable chunk family per plugin (ADR 0003): plugin-<id>-<module>-<hash>.js.
        chunkFileNames: (chunk) => {
          const modules = chunk.facadeModuleId ? [chunk.facadeModuleId] : chunk.moduleIds;
          const plugin = modules
            .map((id) => id.match(/\/packages\/plugins\/([a-z0-9-]+)\//)?.[1])
            .find((id) => id !== undefined);
          return plugin ? `assets/plugin-${plugin}-[name]-[hash].js` : 'assets/[name]-[hash].js';
        },
      },
    },
  },
  // Preview (and so e2e) runs under the production headers, CSP included (ADR 0008).
  preview: { proxy: api, headers: { ...securityHeaders } },
});
