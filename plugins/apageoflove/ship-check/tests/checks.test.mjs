import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import {
  checkIconDuplicate,
  checkVersions,
  classifyTrackedFiles,
  findConflictMarkers,
  readmePosition,
  runChecks,
} from '../miniapp/node/checks.mjs';
import { createApp, start } from '../miniapp/node/server.mjs';

const execFileAsync = promisify(execFile);

const PNG_BYTES = Buffer.from(
  '89504e470d0a1a0b0000000d49484452000000010000000108060000001f15c489'
  + '0000000a49444154789c6360000000020001e221bc330000000049454e44ae426082',
  'hex',
);

const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
};

async function tempPlugin(t, files) {
  const dir = await mkdtemp(join(tmpdir(), 'ship-check-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    await mkdir(join(full, '..'), { recursive: true });
    await writeFile(full, content);
  }
  return dir;
}

function cleanFiles(version = '1.2.3') {
  return {
    '.minimax-plugin/plugin.json': JSON.stringify({
      name: 'demo',
      version,
      icon: 'icon.png',
      exampleQueries: ['体检一下这个插件'],
    }),
    'package.json': JSON.stringify({
      name: 'demo',
      mcode: { schemaVersion: 2, miniApp: './miniapp/miniapp.json' },
    }),
    'miniapp/miniapp.json': JSON.stringify({
      schemaVersion: 1,
      runtime: { kind: 'process', entry: './miniapp/node/server.mjs' },
    }),
    'catalog.json': JSON.stringify({
      legacyOrder: 999,
      en: { title: 'Demo', description: 'demo', credit: '[Demo](https://example.com)' },
      'zh-CN': { title: '演示', description: '演示', credit: '[Demo](https://example.com)' },
    }),
    'README.md': [
      '# Demo',
      '',
      `## ${version} Changes`,
      '',
      '- first release',
      '',
      '## Tested environment',
      '',
      '- Node.js 22',
      '',
      '## Data & access',
      '',
      '- reads its own package only',
      '',
    ].join('\n'),
    'icon.png': PNG_BYTES,
    'miniapp/node/server.mjs': 'export const x = 1;\n',
    'tests/demo.test.mjs': "import { test } from 'node:test';\ntest('noop', () => {});\n",
  };
}

const idsOf = (result) => new Set(result.findings.map((f) => f.id));

// ---------------- conflict markers ----------------

test('conflict markers are found with file and line evidence', async (t) => {
  const dir = await tempPlugin(t, {
    ...cleanFiles(),
    'README.md': '# Demo\n\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> branch\n',
  });
  const { hits } = await findConflictMarkers(dir);
  assert.equal(hits.length, 3);
  assert.match(hits[0], /^README\.md:3:/);
});

test('CRLF files and bare markers are detected too', async (t) => {
  const dir = await tempPlugin(t, {
    ...cleanFiles(),
    'crlf.md': 'a\r\n<<<<<<< HEAD\r\nx\r\n=======\r\ny\r\n>>>>>>> br\r\n',
    'bare.md': '<<<<<<<\r\n=======\r\n>>>>>>>\r\n',
  });
  const { hits } = await findConflictMarkers(dir);
  assert.equal(hits.filter((h) => h.startsWith('crlf.md')).length, 3);
  assert.equal(hits.filter((h) => h.startsWith('bare.md')).length, 3);
});

test('a markdown setext underline of seven equals is not a conflict marker', async (t) => {
  const dir = await tempPlugin(t, {
    ...cleanFiles(),
    'heading.md': 'Title\n=======\n\nbody\n',
  });
  const { hits } = await findConflictMarkers(dir);
  assert.deepEqual(hits, []);
});

test('extensionless and large files are handled', async (t) => {
  const big = 'x'.repeat(9 * 1024 * 1024) + '\n<<<<<<< HEAD\n';
  const dir = await tempPlugin(t, {
    ...cleanFiles(),
    LICENSE: 'MIT\n<<<<<<< HEAD\n',
    'big.js': big,
  });
  const { hits, skipped } = await findConflictMarkers(dir);
  assert.ok(hits.some((h) => h.startsWith('LICENSE:')), 'extensionless file should be scanned');
  assert.ok(!hits.some((h) => h.startsWith('big.js:')), 'oversized file is not scanned');
  assert.ok(skipped.some((s) => s.startsWith('big.js')));
});

// ---------------- versions ----------------

test('only the plugin manifest version is red; other manifests are a convention warning', async (t) => {
  const dir = await tempPlugin(t, {
    ...cleanFiles('1.0.0'),
    'package.json': JSON.stringify({ name: 'demo', version: '2.0.0' }),
  });
  const { findings, currentVersion } = await checkVersions(dir);
  assert.equal(currentVersion, '1.0.0');
  const mismatch = findings.find((f) => f.id === 'version-mismatch');
  assert.equal(mismatch.level, 'yellow');
  assert.ok(!findings.some((f) => f.level === 'red'));
});

test('an invalid version in package.json alone is not red', async (t) => {
  const dir = await tempPlugin(t, {
    ...cleanFiles('1.0.0'),
    'package.json': JSON.stringify({ name: 'demo', version: '1.0' }),
  });
  const { findings } = await checkVersions(dir);
  assert.ok(!findings.some((f) => f.level === 'red'), JSON.stringify(findings));
  assert.ok(findings.some((f) => f.id === 'version-mismatch' && f.level === 'yellow'));
});

test('the repository SemVer is enforced on the manifest', async (t) => {
  for (const bad of ['1.0', '1.0.0-01', '1.0.0-..', '01.0.0', 'v1.0.0']) {
    const dir = await tempPlugin(t, { ...cleanFiles(bad) });
    const { findings } = await checkVersions(dir);
    assert.ok(findings.some((f) => f.id === 'version-not-semver' && f.level === 'red'), bad);
  }
  for (const good of ['1.0.0', '1.1.0-beta.1', '1.0.0+build.5', '0.1.0']) {
    const dir = await tempPlugin(t, { ...cleanFiles(good) });
    const { findings } = await checkVersions(dir);
    assert.ok(!findings.some((f) => f.level === 'red'), good);
  }
});

test('missing manifest is red', async (t) => {
  const dir = await tempPlugin(t, { 'README.md': '# x\n' });
  const { findings } = await checkVersions(dir);
  assert.ok(findings.some((f) => f.id === 'version-missing' && f.level === 'red'));
});

// ---------------- readme position ----------------

test('readme position: adjacent to the newest section passes in both orders', () => {
  const asc = '# D\n\n## 1.0.0\n\nold\n\n## 2.0.0\n\nnew\n';
  const desc = '# D\n\n## 2.0.0\n\nnew\n\n## 1.0.0\n\nold\n';
  assert.equal(readmePosition(asc, '1.0.0', '2.0.0').level, 'info');
  assert.equal(readmePosition(desc, '1.0.0', '2.0.0').level, 'info');
});

test('readme position: direction is inferred from the existing sections', () => {
  // Descending README: the newest existing section is 1.5.0 and it sits above 1.0.0,
  // so the new 2.0.0 belongs right above 1.5.0 — which is where it is.
  const descOk = '# D\n\n## 2.0.0\n\nnew\n\n## 1.5.0\n\nmid\n\n## 1.0.0\n\nold\n';
  assert.equal(readmePosition(descOk, '1.0.0', '2.0.0').level, 'info');
  // Same sections in ascending order: 2.0.0 must sit right below 1.5.0.
  const ascOk = '# D\n\n## 1.0.0\n\nold\n\n## 1.5.0\n\nmid\n\n## 2.0.0\n\nnew\n';
  assert.equal(readmePosition(ascOk, '1.0.0', '2.0.0').level, 'info');
  // Dropped at the wrong end of a descending README: far from the newest section.
  const descWrong = '# D\n\n## 1.5.0\n\nmid\n\n## 1.0.0\n\nold\n\n## 2.0.0\n\nnew\n';
  assert.equal(readmePosition(descWrong, '1.0.0', '2.0.0').level, 'yellow');
  // Dropped at the wrong end of an ascending README.
  const ascWrong = '# D\n\n## 2.0.0\n\nnew\n\n## 1.0.0\n\nold\n\n## 1.5.0\n\nmid\n';
  assert.equal(readmePosition(ascWrong, '1.0.0', '2.0.0').level, 'yellow');
});

test('readme position: prerelease headings are recognised', () => {
  const text = '# D\n\n## 1.0.0\n\nold\n\n## 1.1.0-beta.1\n\nnew\n';
  assert.equal(readmePosition(text, '1.0.0', '1.1.0-beta.1').level, 'info');
});

test('readme position: single existing section allows either side; missing section is yellow', () => {
  const above = '# D\n\n## 2.0.0\n\nnew\n\n## 1.0.0\n\nold\n';
  assert.equal(readmePosition(above, null, '2.0.0').level, 'info');
  assert.equal(readmePosition('# D\n\n## 1.0.0\n\nold\n', '1.0.0', '2.0.0').level, 'yellow');
  assert.equal(readmePosition('# D\n\n## 1.0.0\n\nold\n', null, null).level, 'info');
});

// ---------------- tracked files ----------------

test('tracked forbidden files are flagged exactly', () => {
  const { red } = classifyTrackedFiles([
    'plugins/a/b/tests/node_modules/x/index.js',
    'plugins/a/b/.mimosa/hook-state/x.json',
    'plugins/a/b/.v2c/cache.json',
    'plugins/a/b/tests/package-lock.json',
    'plugins/a/b/miniapp/node/server.mjs',
    'plugins/a/node_modules-note.md',
    'plugins/a/b/.MIMOSA/x.json',
  ]);
  assert.deepEqual(red.map((r) => r.split('（')[0]), [
    'plugins/a/b/tests/node_modules/x/index.js',
    'plugins/a/b/.mimosa/hook-state/x.json',
    'plugins/a/b/.v2c/cache.json',
  ]);
});

// ---------------- catalog ----------------

test('catalog missing credit is red', async (t) => {
  const dir = await tempPlugin(t, {
    ...cleanFiles(),
    'catalog.json': JSON.stringify({
      en: { title: 'Demo', description: 'demo' },
      'zh-CN': { title: '演示', description: '演示' },
    }),
  });
  const result = await runChecks(dir);
  assert.ok(result.findings.some((f) => f.id === 'catalog-invalid' && f.level === 'red'));
});

test('catalog unknown field and bad legacyOrder are red', async (t) => {
  const dir = await tempPlugin(t, {
    ...cleanFiles(),
    'catalog.json': JSON.stringify({
      legacyOrder: 0,
      extra: 1,
      en: { title: 'Demo', description: 'demo', credit: 'c', nope: 1 },
      'zh-CN': { title: '演示', description: '演示', credit: 'c' },
    }),
  });
  const result = await runChecks(dir);
  const found = result.findings.find((f) => f.id === 'catalog-invalid');
  assert.equal(found.level, 'red');
  assert.match(found.detail, /legacyOrder/);
  assert.match(found.detail, /未知字段/);
});

// ---------------- icon ----------------

test('icon path traversal is refused before any read', async (t) => {
  const dir = await tempPlugin(t, {
    ...cleanFiles(),
    '.minimax-plugin/plugin.json': JSON.stringify({
      name: 'demo', version: '1.2.3', icon: '../../../../etc/hostname', exampleQueries: ['x'],
    }),
  });
  const findings = await checkIconDuplicate(dir, null);
  assert.ok(findings.some((f) => f.id === 'icon-path-invalid' && f.level === 'red'));
  assert.ok(!findings.some((f) => f.id === 'icon-ok'));
});

test('icon identical to the hello example is yellow, distinct icon is info', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ship-check-repo-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pkg = join(root, 'plugins', 'demo');
  await mkdir(join(root, 'examples', 'hello-miniapp'), { recursive: true });
  await mkdir(join(pkg, '.minimax-plugin'), { recursive: true });
  await writeFile(join(root, 'examples', 'hello-miniapp', 'icon.png'), PNG_BYTES);
  await writeFile(join(pkg, 'icon.png'), PNG_BYTES);
  await writeFile(join(pkg, '.minimax-plugin', 'plugin.json'), JSON.stringify({ icon: 'icon.png' }));
  assert.ok((await checkIconDuplicate(pkg, root)).some((f) => f.id === 'icon-duplicate'));

  await writeFile(join(pkg, 'icon.png'), Buffer.concat([PNG_BYTES, Buffer.from([0])]));
  assert.ok((await checkIconDuplicate(pkg, root)).some((f) => f.id === 'icon-ok'));

  await rm(join(pkg, 'icon.png'));
  assert.ok((await checkIconDuplicate(pkg, root)).some((f) => f.id === 'icon-missing'));
});

// ---------------- end to end ----------------

test('a clean plugin passes with no red or yellow', async (t) => {
  const dir = await tempPlugin(t, cleanFiles());
  const result = await runChecks(dir);
  assert.equal(result.counts.red, 0, JSON.stringify(result.findings, null, 2));
  assert.equal(result.counts.yellow, 0, JSON.stringify(result.findings, null, 2));
  assert.match(result.verdict, /机械项全过/);
  assert.match(result.verdict, /不代表.*上架/);
});

test('a dirty plugin reports red for markers and mismatch, each with a fix and a why', async (t) => {
  const dir = await tempPlugin(t, {
    ...cleanFiles('1.0.0'),
    'package.json': JSON.stringify({ name: 'demo', version: '9.9.9', mcode: { schemaVersion: 2, miniApp: './miniapp/miniapp.json' } }),
    'miniapp/node/server.mjs': 'const a = 1;\n<<<<<<< HEAD\n',
  });
  const result = await runChecks(dir);
  assert.ok(result.counts.red >= 1);
  assert.ok(result.findings.some((f) => f.id === 'conflict-markers'));
  for (const item of result.findings.filter((f) => f.level !== 'info')) {
    assert.ok(typeof item.fix === 'string' && item.fix.length > 8, `${item.id} needs a fix hint`);
    assert.ok(typeof item.why === 'string' && item.why.length > 8, `${item.id} needs a why`);
  }
});

test('new maintainer-convention checks fire on an incomplete package', async (t) => {
  const dir = await tempPlugin(t, {
    ...cleanFiles(),
    '.minimax-plugin/plugin.json': JSON.stringify({ name: 'demo', version: '1.2.3', icon: 'icon.png' }),
    'README.md': '# Demo\n\n## 1.2.3\n\n- first release\n',
  });
  await rm(join(dir, 'tests'), { recursive: true, force: true });
  const ids = idsOf(await runChecks(dir));
  assert.ok(ids.has('example-queries-missing'));
  assert.ok(ids.has('readme-headings-missing'));
  assert.ok(ids.has('tests-missing'));
});

test('a git repository without the validator gets shape checks, not a fake validator failure', async (t) => {
  const repo = await mkdtemp(join(tmpdir(), 'ship-check-git-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  await execFileAsync('git', ['init', '-q'], { cwd: repo, env: { ...process.env, ...GIT_ENV } });
  const pkg = join(repo, 'pkg');
  await mkdir(join(pkg, '.minimax-plugin'), { recursive: true });
  for (const [rel, content] of Object.entries(cleanFiles())) {
    await mkdir(join(pkg, rel, '..'), { recursive: true });
    await writeFile(join(pkg, rel), content);
  }
  const result = await runChecks(pkg);
  const ids = idsOf(result);
  assert.ok(!ids.has('validator-failed'), 'must not report a validator failure it never ran');
  assert.ok(ids.has('validator-skipped'));
  assert.ok(ids.has('shape-ok'));
  assert.equal(result.validatorScope, 'none');
  assert.equal(result.counts.red, 0, JSON.stringify(result.findings, null, 2));
});

test('broken mcode wiring is caught by the shape fallback', async (t) => {
  const dir = await tempPlugin(t, { ...cleanFiles(), 'package.json': JSON.stringify({ name: 'demo' }) });
  const result = await runChecks(dir);
  assert.ok(result.findings.some((f) => f.id === 'shape-mcode-missing' && f.level === 'red'));
});

test('tracked .mimosa file inside a git repo is red', async (t) => {
  const dir = await tempPlugin(t, { ...cleanFiles(), '.mimosa/hook-state/session.json': '{}\n' });
  const env = { ...process.env, ...GIT_ENV };
  await execFileAsync('git', ['init', '-q'], { cwd: dir, env });
  await execFileAsync('git', ['add', '-A'], { cwd: dir, env });
  await execFileAsync('git', ['commit', '-qm', 'init'], { cwd: dir, env });
  const result = await runChecks(dir);
  assert.ok(result.findings.some((f) => f.id === 'forbidden-tracked' && f.level === 'red'));
});

test('git status is read-only: .git/index is not rewritten', async (t) => {
  const { createHash } = await import('node:crypto');
  const { utimes } = await import('node:fs/promises');
  const dir = await tempPlugin(t, cleanFiles());
  const env = { ...process.env, ...GIT_ENV };
  await execFileAsync('git', ['init', '-q'], { cwd: dir, env });
  await execFileAsync('git', ['add', '-A'], { cwd: dir, env });
  await execFileAsync('git', ['commit', '-qm', 'init'], { cwd: dir, env });
  const indexPath = join(dir, '.git', 'index');
  const digest = async () => createHash('sha256').update(await readFile(indexPath)).digest('hex');
  const before = await digest();
  const future = new Date(Date.now() + 60000);
  await utimes(join(dir, 'README.md'), future, future);
  await runChecks(dir);
  assert.equal(await digest(), before, 'running the checks must not rewrite .git/index');
});

// ---------------- http ----------------

function testContext(pluginRoot) {
  return {
    pluginRoot,
    listen: { host: '127.0.0.1', port: 0 },
    logger: { info() {}, error() {} },
    signal: new AbortController().signal,
  };
}

test('http app serves assets and answers checks', async (t) => {
  const dir = await tempPlugin(t, cleanFiles());
  const { fileURLToPath } = await import('node:url');
  const app = await createApp(testContext(fileURLToPath(new URL('..', import.meta.url))));
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => app.close(resolve)));
  const { port } = app.address();
  const base = `http://127.0.0.1:${port}`;

  const page = await fetch(`${base}/dashboard`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /插件交付体检台/);
  assert.equal((await fetch(`${base}/app.js`)).status, 200);
  assert.equal((await fetch(`${base}/app.css`)).status, 200);
  assert.equal((await fetch(`${base}/api/health`)).status, 200);

  const self = await fetch(`${base}/api/self`);
  assert.equal(self.status, 200);
  assert.ok((await self.json()).pluginDir.endsWith('ship-check'));

  const res = await fetch(`${base}/api/check`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: dir }),
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).counts.red, 0);

  assert.equal((await fetch(`${base}/api/check`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: join(dir, 'no-such-dir') }),
  })).status, 404);

  assert.equal((await fetch(`${base}/api/check`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: '   ' }),
  })).status, 400);

  // Malformed JSON is a client error and must not leak the Node parser message.
  const broken = await fetch(`${base}/api/check`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json',
  });
  assert.equal(broken.status, 400);
  const brokenBody = await broken.json();
  assert.equal(brokenBody.error, 'invalid');
  assert.ok(!/JSON at position/.test(brokenBody.message), 'must not echo the parser error');

  // Streaming endpoint: progress lines first, then exactly one result.
  const stream = await fetch(`${base}/api/check/stream`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: dir }),
  });
  assert.equal(stream.status, 200);
  const lines = (await stream.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const progress = lines.filter((m) => m.type === 'progress');
  assert.ok(progress.length >= 4, 'expected progress steps');
  assert.equal(lines.filter((m) => m.type === 'result').length, 1);

  assert.equal((await fetch(`${base}/../../etc/passwd`)).status, 404);
});

test('a missing client asset fails startup instead of serving an empty script', async () => {
  const brokenRoot = await mkdtemp(join(tmpdir(), 'ship-check-broken-'));
  await assert.rejects(() => createApp(testContext(brokenRoot)), /ENOENT/);
  await rm(brokenRoot, { recursive: true, force: true });
});

test('lifecycle: start() listens, serves, and disposes on abort', async (t) => {
  const { fileURLToPath } = await import('node:url');
  const controller = new AbortController();
  const context = {
    pluginRoot: fileURLToPath(new URL('..', import.meta.url)),
    listen: { host: '127.0.0.1', port: 0 },
    logger: { info() {}, error() {} },
    signal: controller.signal,
  };
  const lifecycle = await start(context);
  t.after(() => lifecycle.dispose());
  const server = lifecycle.server;
  assert.ok(server, 'start() should expose the listening server for tests');
  const { port } = server.address();
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/health`)).status, 200);
  controller.abort();
  await new Promise((resolve) => setTimeout(resolve, 100));
  await assert.rejects(() => fetch(`http://127.0.0.1:${port}/api/health`));
});

// ---------------- shipped package ----------------

test('package manifests shipped in the plugin are self-consistent', async () => {
  const root = new URL('..', import.meta.url).pathname;
  const plugin = JSON.parse(await readFile(join(root, '.minimax-plugin/plugin.json'), 'utf8'));
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const miniapp = JSON.parse(await readFile(join(root, 'miniapp/miniapp.json'), 'utf8'));
  const catalog = JSON.parse(await readFile(join(root, 'catalog.json'), 'utf8'));
  assert.equal(pkg.version, plugin.version);
  assert.equal(pkg.mcode.miniApp, './miniapp/miniapp.json');
  assert.equal(miniapp.runtime.entry, './miniapp/node/server.mjs');
  assert.ok(catalog.en.credit && catalog['zh-CN'].credit);
});
