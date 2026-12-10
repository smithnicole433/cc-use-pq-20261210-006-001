import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openJournal } from '../journal/store.js';
import { server } from '../server.js';
import { build } from './build.js';
import { browser, profile } from './profile.js';
import { storeRound } from './store-round.js';
import { cardWindow } from './card-budget.js';

async function main() {
  const work = await mkdtemp(join(tmpdir(), 'county-store-'));
  const assets = join(work, 'split');
  await mkdir(assets, { recursive: true });
  const manifest = await build('split', assets);
  const chrome = await browser();
  const store = openJournal(':memory:', () => new Date('2026-12-10T10:00:00.000Z'));
  const service = server(store, assets);
  try {
    service.listen(0, '127.0.0.1');
    await once(service, 'listening');
    const origin = 'http://127.0.0.1:' + service.address().port;
    const result = await profile(chrome, origin, storeRound, true);
    const budget = cardWindow(result);
    const report = {
      generatedAt: new Date().toISOString(),
      chromium: result.chromium,
      conditions: { viewport: '390x844', networkLatencyMs: 52, downBps: 610000, upBps: 230000, cpuThrottle: 3, cache: 'disabled' },
      gate: { limitKiB: 17, ...budget, pass: budget.transfer <= 17 * 1024 },
      clsDetail: result.actual.clsDetail,
      clsPass: result.actual.clsDetail <= 0.05,
      overflow: result.overflow, errors: result.errors,
      phases: result.phases.map(phase => ({
        name: phase.name, elapsed: phase.elapsed,
        script: phase.script, business: phase.business,
      })),
      actual: result.actual,
      chunks: manifest.chunks.map(chunk => ({ file: chunk.file, size: chunk.size, brotli: chunk.brotli })),
    };
    const reportPath = join(process.cwd(), 'bench', 'reports', 'store-round.json');
    await mkdir(join(process.cwd(), 'bench', 'reports'), { recursive: true });
    await writeFile(reportPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({
      chromium: report.chromium,
      gateTransfer: budget.transfer, limit: budget.limit, pass: report.gate.pass,
      cls: result.actual.clsDetail, clsPass: report.clsPass,
      overflow: result.overflow, errors: result.errors,
      report: reportPath,
    }, null, 2));
    if (!report.gate.pass || !report.clsPass || result.overflow || result.errors.length) process.exitCode = 1;
  } finally {
    await new Promise(resolve => service.close(resolve));
    store.close();
    await chrome.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => { console.error(error); process.exit(1); });
}
