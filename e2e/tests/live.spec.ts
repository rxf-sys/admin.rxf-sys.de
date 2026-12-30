import { createServer, request, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect } from '@playwright/test';
import { expectAccessible, shootAllVariants, signIn, test } from './support.ts';

/**
 * Stands in front of the site as Caddy does in production. While the server is away, open streams break and the
 * API answers 502. `change` is what became of an answer meanwhile.
 */
async function startProxy(site: URL) {
  let away = false;
  let change = (body: string) => body;
  const streams = new Set<ServerResponse>();
  const server = createServer((req, res) => {
    const path = req.url ?? '/';
    if (away && path.startsWith('/api/')) return void res.writeHead(502).end();
    // The server compares Origin with Host and with its public origin (ADR 0005).
    const headers = { ...req.headers, host: site.host, 'accept-encoding': 'identity' };
    if (req.headers.origin) headers.origin = site.origin;
    const upstream = request({ host: '127.0.0.1', port: site.port, method: req.method, path, headers }, (answer) => {
      if (path.startsWith('/api/entities')) {
        let body = '';
        answer.setEncoding('utf8');
        answer.on('data', (chunk: string) => {
          body += chunk;
        });
        answer.on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end(change(body)));
        return;
      }
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    upstream.on('error', () => res.destroy());
    if (path === '/api/stream') {
      streams.add(res);
      res.on('close', () => {
        streams.delete(res);
        upstream.destroy();
      });
    }
    req.pipe(upstream);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    // The same host as the site: cookies do not tell ports apart.
    url: `http://${site.hostname}:${(server.address() as AddressInfo).port}/`,
    leave() {
      away = true;
      for (const stream of streams) stream.destroy();
    },
    comeBack(changed: (body: string) => string) {
      change = changed;
      away = false;
    },
    stop() {
      server.closeAllConnections();
      server.close();
    },
  };
}

test('an open page says that the server is away, and shows right values within 10 s of its return', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60_000);
  await signIn(page);
  const proxy = await startProxy(new URL(baseURL as string));
  try {
    await page.goto(proxy.url);
    const status = page.getByRole('banner').getByRole('status');
    await expect(status).toHaveText('Live');
    await expect(page.getByText('Dashboard-API')).toBeVisible();

    const left = Date.now();
    proxy.leave();
    await expect(status).toHaveText(/^Keine Verbindung, Stand \d\d:\d\d$/);
    await expect(page.getByText('Dashboard-API')).toBeVisible();
    await expectAccessible(page);
    await shootAllVariants(page, 'live-lost');
    await page.waitForTimeout(Math.max(0, left + 8_000 - Date.now()));

    proxy.comeBack((body) => body.replaceAll('Dashboard-API', 'Changed meanwhile'));
    await expect(page.getByText('Changed meanwhile')).toBeVisible({ timeout: 10_000 });
    await expect(status).toHaveText('Live');
  } finally {
    proxy.stop();
  }
});
