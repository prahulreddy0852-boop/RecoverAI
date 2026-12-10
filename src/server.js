import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getDb,
  getMatchById,
  getStats,
  listAgentLogs,
  listItems,
  listMatches,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead
} from './db.js';
import {
  completeRecovery,
  evaluateVerificationAnswers,
  runFullAutonomousScan,
  runIngestionAgent,
  runRecoveryAgent
} from './agents/workflow.js';
import { isGeminiEnabled } from './engine/gemini.js';
import { seedIfEmpty } from './seed.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg'
};

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    const MAX_BYTES = 10 * 1024 * 1024; // 10MB for base64 images
    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BYTES) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sanitizeMatchForClient(match) {
  if (!match) return null;
  // Hide expectedHint from public verification_questions until evaluated or recovered
  const isFinalized = ['VERIFIED', 'RECOVERY_SCHEDULED', 'RECOVERED', 'REJECTED'].includes(match.status);
  return {
    ...match,
    found_item: match.found_item
      ? {
          ...match.found_item,
          hidden_details: isFinalized ? match.found_item.hidden_details : '[Protected for ownership verification]'
        }
      : null,
    verification_questions: (match.verification_questions || []).map((q) => {
      if (isFinalized) return q;
      const { expectedHint, ...safeQ } = q;
      return safeQ;
    })
  };
}

export function createAppServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    try {
      // API Routes
      if (pathname.startsWith('/api/')) {
        if (req.method === 'GET' && pathname === '/api/health') {
          return sendJson(res, 200, { ok: true, geminiEnabled: isGeminiEnabled(), stats: getStats() });
        }

        if (req.method === 'GET' && pathname === '/api/stats') {
          return sendJson(res, 200, getStats());
        }

        if (req.method === 'GET' && pathname === '/api/items') {
          const items = listItems({
            type: url.searchParams.get('type') || undefined,
            status: url.searchParams.get('status') || undefined,
            category: url.searchParams.get('category') || undefined,
            search: url.searchParams.get('search') || undefined
          });
          // Mask hidden_details on found items in public listing
          const safeItems = items.map((item) =>
            item.type === 'found' && item.status !== 'RECOVERED'
              ? { ...item, hidden_details: item.hidden_details ? '[Protected]' : '' }
              : item
          );
          return sendJson(res, 200, safeItems);
        }

        if (req.method === 'POST' && pathname === '/api/items') {
          const body = await readJsonBody(req);
          if (!body.type || !['lost', 'found'].includes(body.type)) {
            return sendJson(res, 400, { error: 'type must be "lost" or "found"' });
          }
          if (!body.title || !body.description || !body.location_name || !body.reporter_name || !body.reporter_contact) {
            return sendJson(res, 400, { error: 'Missing required item fields' });
          }
          const result = await runIngestionAgent({
            ...body,
            latitude: body.latitude !== '' && body.latitude !== null && body.latitude !== undefined ? Number(body.latitude) : null,
            longitude: body.longitude !== '' && body.longitude !== null && body.longitude !== undefined ? Number(body.longitude) : null
          });
          return sendJson(res, 201, {
            item: result.item,
            matches: result.matches.map(sanitizeMatchForClient)
          });
        }

        if (req.method === 'GET' && pathname === '/api/matches') {
          const matches = listMatches({
            status: url.searchParams.get('status') || undefined,
            itemId: url.searchParams.get('itemId') || undefined
          });
          return sendJson(res, 200, matches.map(sanitizeMatchForClient));
        }

        if (req.method === 'POST' && pathname === '/api/matches/scan') {
          const result = await runFullAutonomousScan();
          return sendJson(res, 200, {
            ...result,
            allMatches: result.allMatches.map(sanitizeMatchForClient)
          });
        }

        const matchVerifyMatch = pathname.match(/^\/api\/matches\/([^/]+)\/verify$/);
        if (req.method === 'POST' && matchVerifyMatch) {
          const body = await readJsonBody(req);
          const updated = await evaluateVerificationAnswers(matchVerifyMatch[1], body.answers || {});
          return sendJson(res, 200, sanitizeMatchForClient(updated));
        }

        const matchScheduleMatch = pathname.match(/^\/api\/matches\/([^/]+)\/schedule$/);
        if (req.method === 'POST' && matchScheduleMatch) {
          const body = await readJsonBody(req);
          const updated = await runRecoveryAgent(matchScheduleMatch[1], {
            handoffLocation: body.handoff_location,
            handoffTime: body.handoff_time
          });
          if (!updated) return sendJson(res, 404, { error: 'Match not found' });
          return sendJson(res, 200, sanitizeMatchForClient(updated));
        }

        const matchRecoverMatch = pathname.match(/^\/api\/matches\/([^/]+)\/recover$/);
        if (req.method === 'POST' && matchRecoverMatch) {
          const body = await readJsonBody(req);
          const updated = completeRecovery(matchRecoverMatch[1], body.handoff_code);
          return sendJson(res, 200, sanitizeMatchForClient(updated));
        }

        const matchByIdMatch = pathname.match(/^\/api\/matches\/([^/]+)$/);
        if (req.method === 'GET' && matchByIdMatch) {
          const match = getMatchById(matchByIdMatch[1]);
          if (!match) return sendJson(res, 404, { error: 'Match not found' });
          return sendJson(res, 200, sanitizeMatchForClient(match));
        }

        if (req.method === 'GET' && pathname === '/api/notifications') {
          const notes = listNotifications({
            contact: url.searchParams.get('contact') || undefined,
            unreadOnly: url.searchParams.get('unreadOnly') === 'true'
          });
          return sendJson(res, 200, notes);
        }

        if (req.method === 'POST' && pathname === '/api/notifications/read-all') {
          markAllNotificationsRead();
          return sendJson(res, 200, { ok: true });
        }

        const notifReadMatch = pathname.match(/^\/api\/notifications\/([^/]+)\/read$/);
        if (req.method === 'POST' && notifReadMatch) {
          return sendJson(res, 200, markNotificationRead(notifReadMatch[1]));
        }

        if (req.method === 'GET' && pathname === '/api/agent-logs') {
          const limit = Number(url.searchParams.get('limit') || 60);
          return sendJson(res, 200, listAgentLogs(limit));
        }

        return sendJson(res, 404, { error: 'API route not found' });
      }

      // Static files
      const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const filePath = path.normalize(path.join(PUBLIC_DIR, relPath));
      if (!filePath.startsWith(PUBLIC_DIR)) {
        res.writeHead(403);
        return res.end('Forbidden');
      }

      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        return fs.createReadStream(filePath).pipe(res);
      }

      // SPA fallback
      const indexPath = path.join(PUBLIC_DIR, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return fs.createReadStream(indexPath).pipe(res);
      }

      res.writeHead(404);
      res.end('Not Found');
    } catch (err) {
      const status = err.message === 'Match not found' ? 404 : err.message === 'Invalid 6-digit recovery PIN' ? 400 : 500;
      sendJson(res, status, { error: err.message || 'Internal server error' });
    }
  });
}

const appServer = createAppServer();
let serverlessInitialization;

async function initializeServerlessApp() {
  if (process.env.VERCEL && !process.env.DB_PATH) {
    process.env.DB_PATH = '/tmp/recoverai.db';
  }

  if (!serverlessInitialization) {
    serverlessInitialization = (async () => {
      getDb();
      await seedIfEmpty();
    })();
  }

  await serverlessInitialization;
}

export default async function vercelHandler(req, res) {
  await initializeServerlessApp();
  const requestUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const apiPath = requestUrl.searchParams.get('__api_path');
  if (apiPath !== null) {
    requestUrl.searchParams.delete('__api_path');
    req.url = `/api/${apiPath}${requestUrl.search}`;
  }
  appServer.emit('request', req, res);
}

const isMain = process.argv[1] && import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`;
if (isMain) {
  getDb();
  await seedIfEmpty();
  const port = Number(process.env.PORT || 3000);
  appServer.listen(port, () => {
    console.log(`Lost & Found AI Platform running at http://localhost:${port}`);
    console.log(`AI Engine Mode: ${isGeminiEnabled() ? 'Gemini 2.5 Flash + Local Multimodal' : 'Local Multimodal AI Engine'}`);
  });
}
