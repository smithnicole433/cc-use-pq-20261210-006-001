import { createServer } from 'node:http';
import { resolve, extname } from 'node:path';
import { readFile } from 'node:fs/promises';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { directory, county } from './terms/catalog.js';
import { Fault, int, must } from './terms/checks.js';
import { quote, competingQuotes } from './settlement/subsidy.js';
import { atNumber, list } from './settlement/decisions.js';
import { RoundBook } from './settlement/rounds.js';
import { openJournal } from './journal/store.js';
import { budgetCheck, projectCash } from './settlement/statistics.js';
import { movements } from './settlement/calendar.js';
import { movementExport } from './journal/exports.js';
import { details, chart, statement } from './journal/statement.js';

const json = 'application/json';
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };
const compressible = new Set([json, 'text/css', 'text/javascript']);

function encodeBody(payload, media, acceptEncoding) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
  if (body.length < 256 || !compressible.has(media)) return { body, encoding: null, vary: false };
  const accepted = acceptEncoding ?? '';
  if (accepted.includes('br')) {
    return { body: brotliCompressSync(body), encoding: 'br', vary: true };
  }
  if (accepted.includes('gzip')) {
    return { body: gzipSync(body), encoding: 'gzip', vary: true };
  }
  return { body, encoding: null, vary: false };
}

function send(response, code, media, payload, cache = 'no-store', request) {
  const raw = media === json && typeof payload !== 'string' && !Buffer.isBuffer(payload)
    ? JSON.stringify(payload) : payload;
  const encoded = encodeBody(raw, media, request?.headers?.['accept-encoding']);
  const headers = { 'Content-Type': media + '; charset=utf-8',
    'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff',
    'Content-Length': encoded.body.length };
  if (encoded.encoding) headers['Content-Encoding'] = encoded.encoding;
  if (encoded.vary) headers.Vary = 'Accept-Encoding';
  response.writeHead(code, headers);
  response.end(encoded.body);
}

async function input(request) {
  must(request.headers['content-type']?.split(';')[0] === json, 'media', '应使用 JSON 提交', 415);
  let size = 0;
  const chunks = [];
  for await (const line of request) {
    size += line.length;
    if (size <= 8192) chunks.push(line);
  }
  must(size <= 8192, 'size', '提交过大', 413);
  let raw;
  try {
    raw = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Fault('json', '无法读取 JSON');
  }
  must(raw && typeof raw === 'object' && !Array.isArray(raw), 'body', '应提交对象');
  return raw;
}

function windowNumber(value, fallback, minimum, maximum) {
  if (value === null) return fallback;
  must(/^\d{1,6}$/.test(value), 'number', '分页数字不合法');
  return int(Number(value), minimum, maximum, '分页数字');
}

function queries(journal, url, response, request) {
  const path = url.pathname.slice(5);
  const args = url.searchParams;
  if (path === 'directory') return directory();
  const state = journal.snapshot();
  if (path === 'pools') return budgetCheck(state);
  if (path === 'movements' || path === 'movement-csv') {
    const region = args.get('county');
    const year = args.get('year');
    if (path === 'movements') {
      return movements(state, region, year,
        windowNumber(args.get('start'), 0, 0, 999999), windowNumber(args.get('limit'), 8, 1, 100));
    }
    const report = movements(state, region, year, 0, Number.MAX_SAFE_INTEGER);
    response.setHeader('Content-Disposition', 'attachment; filename="' + region + '-' + year + '.csv"');
    send(response, 200, 'text/csv', movementExport(report), 'no-store', request);
    return null;
  }
  if (path === 'list') {
    const region = args.get('county'), status = args.get('status');
    must(!region || county(region), 'county', '县域无效');
    must(!status || ['confirmed', 'cancelled', 'reserved'].includes(status), 'status', '状态无效');
    return { revision: state.revision, rows: list(state, region, status) };
  }
  must(['statement', 'chart', 'csv'].includes(path), 'route', '不存在该接口', 404);
  const id = args.get('id');
  must(id && /^[1-9]\d{0,5}$/.test(id), 'quote', '测算编号无效');
  const row = atNumber(state, Number(id));
  if (path === 'chart') return chart(row);
  if (path === 'statement') {
    const year = args.get('year');
    must(!year || /^20\d\d$/.test(year), 'year', '年份无效');
    return details(row, year);
  }
  response.setHeader('Content-Disposition', 'attachment; filename="quote-' + row.id + '.csv"');
  send(response, 200, 'text/csv', statement(row), 'no-store', request);
  return null;
}

async function write(journal, request, response, path, rounds) {
  must(request.method === 'POST', 'method', '暂不支持此方法', 405);
  const payload = await input(request);
  if (path === '/api/liquidity') return send(response, 200, json, projectCash(journal.snapshot(), payload), 'no-store', request);
  if (path === '/api/compare') return send(response, 200, json, competingQuotes(journal.snapshot(), payload), 'no-store', request);
  if (path === '/api/preview') return send(response, 200, json, quote(journal.snapshot(), payload), 'no-store', request);
  if (path === '/api/round') return send(response, 200, json, rounds.open(journal.snapshot(), payload), 'no-store', request);
  if (path === '/api/round-detail') return send(response, 200, json, rounds.detail(journal.snapshot(), payload), 'no-store', request);
  if (path === '/api/round-check') return send(response, 200, json, rounds.check(journal.snapshot(), payload), 'no-store', request);
  if (path === '/api/round-cash') return send(response, 200, json, rounds.cash(journal.snapshot(), payload), 'no-store', request);
  const result = journal.perform(path.slice(5), payload.request, payload.data, { rounds });
  send(response, result.replayed ? 200 : 201, json, result, 'no-store', request);
}

async function asset(root, request, response, path) {
  must(request.method === 'GET', 'method', '暂不支持此方法', 405);
  const key = path === '/' ? 'index.html' : path.slice(1);
  must(['index.html', 'site.css'].includes(key) || /^assets\/[A-Za-z0-9-]+\.js$/.test(key),
    'path', '资源不存在', 404);
  const file = await readFile(resolve(root, key)).catch(error => {
    if (error.code === 'ENOENT') throw new Fault('path', '找不到已构建资源', 404);
    throw error;
  });
  send(response, 200, types[extname(key)], file, key.startsWith('assets/') ?
    'public, max-age=31536000, immutable' : 'no-cache', request);
}

export function server(reg, root) {
  const rounds = new RoundBook();
  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      if (!url.pathname.startsWith('/api/')) return await asset(root, request, response, url.pathname);
      if (request.method !== 'GET') return await write(reg, request, response, url.pathname, rounds);
      const result = queries(reg, url, response, request);
      if (result !== null) send(response, 200, json, result, 'no-store', request);
    } catch (error) {
      if (error instanceof Fault) {
        send(response, error.status, json, { code: error.code, message: error.message, detail: error.detail },
          'no-store', request);
      } else {
        console.error(error);
        send(response, 500, json, { code: 'server', message: '测算台暂时无法办理' }, 'no-store', request);
      }
    }
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const journal = openJournal(process.env.COUNTY_DB ?? 'var/county.sqlite3');
  const app = server(journal, process.env.COUNTY_BUILD ?? 'dist/split');
  app.on('close', () => journal.close());
  for (const name of ['SIGINT', 'SIGTERM']) process.once(name, () => app.close());
  app.listen(Number(process.env.PORT ?? 4196), '127.0.0.1', () =>
    console.log('http://127.0.0.1:' + app.address().port));
}
