import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';

process.env.DB_PATH = ':memory:';
const { default: vercelHandler } = await import('../api/index.js');
const { default: nodeHandler } = await import('../src/server.js');

test('Vercel function routes rewritten API requests and initializes demo data', async () => {
  const response = await vercelHandler.fetch(
    new Request('https://recoverai.test/api/index?__api_path=items&type=lost')
  );

  assert.equal(response.status, 200);
  const items = await response.json();
  assert.equal(items.length, 3);
  assert.ok(items.every((item) => item.type === 'lost'));
});

test('Node function handler serves the app and API routes', async () => {
  const server = createServer(nodeHandler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();

  try {
    const page = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /RecoverAI/);

    const health = await fetch(`http://127.0.0.1:${port}/api/index?__api_path=health`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);
  } finally {
    server.close();
    await once(server, 'close');
  }
});
