import { PassThrough } from 'node:stream';
import { createAppServer } from '../src/server.js';
import { getDb } from '../src/db.js';
import { seedIfEmpty } from '../src/seed.js';

if (process.env.VERCEL && !process.env.DB_PATH) {
  process.env.DB_PATH = '/tmp/recoverai.db';
}

const appServer = createAppServer();
let initialization;

function initialize() {
  if (!initialization) {
    initialization = Promise.resolve().then(() => {
      getDb();
      return seedIfEmpty();
    });
  }
  return initialization;
}

function routedUrl(requestUrl) {
  const url = new URL(requestUrl);
  const apiPath = url.searchParams.get('__api_path');
  if (apiPath === null) return `${url.pathname}${url.search}`;

  url.searchParams.delete('__api_path');
  return `/api/${apiPath}${url.search}`;
}

async function handleApiRequest(request) {
  await initialize();

  const url = new URL(request.url);
  const incoming = new PassThrough();
  incoming.method = request.method;
  incoming.url = routedUrl(request.url);
  incoming.headers = Object.fromEntries(request.headers);
  incoming.headers.host = url.host;

  const body = Buffer.from(await request.arrayBuffer());

  return new Promise((resolve) => {
    let status = 200;
    let headers = {};
    const response = {
      writeHead(statusCode, responseHeaders) {
        status = statusCode;
        headers = responseHeaders;
        return response;
      },
      end(content = '') {
        resolve(new Response(content, { status, headers }));
      }
    };

    appServer.emit('request', incoming, response);
    incoming.end(body);
  });
}

export default {
  async fetch(request) {
    if (!new URL(request.url).pathname.startsWith('/api/')) {
      return new Response('Not Found', { status: 404 });
    }
    return handleApiRequest(request);
  }
};
