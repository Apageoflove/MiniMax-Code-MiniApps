// @ts-check
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { runChecks } from './checks.mjs';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */

const MAX_BODY_BYTES = 64 * 1024;

function sendJson(response, status, payload) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

async function readJsonBody(request) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) throw Object.assign(new Error('请求体过大'), { code: 'invalid' });
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text === '') return {};
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed;
  } catch {
    throw Object.assign(new Error('请求体不是合法的 JSON 对象。'), { code: 'invalid' });
  }
}

async function readTarget(request) {
  const body = await readJsonBody(request);
  const target = typeof body?.path === 'string' ? body.path.trim() : '';
  if (target === '') throw Object.assign(new Error('请给出要体检的插件目录路径。'), { code: 'invalid' });
  return { target, full: body.full === true };
}

/**
 * Build (but do not listen) the HTTP app. Exported for tests.
 * @param {MiniAppContext} context
 */
export async function createApp(context) {
  // Read every asset up front: a missing file must fail loudly at startup,
  // never serve an empty script and leave the user with a dead panel.
  const page = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
  const script = await readFile(join(context.pluginRoot, 'miniapp/client/app.js'));
  const style = await readFile(join(context.pluginRoot, 'miniapp/client/app.css'));

  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://miniapp.local');
      if (request.method === 'GET' && url.pathname === '/dashboard') {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(page);
        return;
      }
      if (request.method === 'GET' && url.pathname === '/app.js') {
        response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
        response.end(script);
        return;
      }
      if (request.method === 'GET' && url.pathname === '/app.css') {
        response.writeHead(200, { 'content-type': 'text/css; charset=utf-8' });
        response.end(style);
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/health') {
        sendJson(response, 200, { ok: true });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/self') {
        sendJson(response, 200, { pluginDir: resolve(context.pluginRoot) });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/check') {
        const { target, full } = await readTarget(request);
        sendJson(response, 200, await runChecks(target, { full }));
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/check/stream') {
        const { target, full } = await readTarget(request);
        response.writeHead(200, {
          'content-type': 'application/x-ndjson; charset=utf-8',
          'cache-control': 'no-store',
        });
        // One JSON object per line: progress steps first, then the full result.
        const result = await runChecks(target, {
          full,
          onProgress(step) {
            response.write(`${JSON.stringify({ type: 'progress', ...step })}\n`);
          },
        });
        response.write(`${JSON.stringify({ type: 'result', result })}\n`);
        response.end();
        return;
      }
      sendJson(response, 404, { error: 'not_found' });
    } catch (error) {
      const status = error?.code === 'not_found' ? 404 : error?.code === 'invalid' ? 400 : 500;
      context.logger?.error?.('ship-check.error', { message: String(error?.message ?? error) });
      if (response.headersSent) {
        response.write(`${JSON.stringify({ type: 'error', message: String(error?.message ?? error) })}\n`);
        response.end();
        return;
      }
      sendJson(response, status, { error: error?.code ?? 'internal', message: String(error?.message ?? error) });
    }
  });
}

/**
 * @param {MiniAppContext} context
 */
export async function start(context) {
  const server = await createApp(context);
  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('miniapp.runtime.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    await close(server);
  };
  const onAbort = () => { void dispose(); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();
  // `server` is exposed so tests can assert the lifecycle; the host only uses dispose.
  return { dispose, server };
}

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve();
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
