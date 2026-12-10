import assert from 'node:assert/strict';
import test from 'node:test';

process.env.DB_PATH = ':memory:';
const { default: vercelHandler } = await import('../api/index.js');

test('Vercel function routes rewritten API requests and initializes demo data', async () => {
  const response = await vercelHandler.fetch(
    new Request('https://recoverai.test/api/index?__api_path=items&type=lost')
  );

  assert.equal(response.status, 200);
  const items = await response.json();
  assert.equal(items.length, 3);
  assert.ok(items.every((item) => item.type === 'lost'));
});
