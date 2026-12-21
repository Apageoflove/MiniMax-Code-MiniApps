// @ts-check
// Read-only pre-submission checks for a MiniApp plugin directory.
// Every check only reads files or runs git/validator subprocesses with argv
// arrays (no shell). Nothing in the target directory is ever written.
//
// A finding is { id, level, title, detail, evidence[], fix?, why?, group }.
// level: 'red'   = repository rule or maintainer-stated requirement; do not submit
//        'yellow'= maintainer convention the validator does not enforce; expect review comments
//        'info'  = environment fact, no judgement
//
// Where the repository has an authoritative rule (SemVer, icon path, catalog
// entry shape) this file mirrors that rule instead of inventing a looser one.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const TEXT_EXTENSIONS = new Set([
  '.cjs', '.conf', '.css', '.html', '.ini', '.js', '.json', '.jsx', '.md', '.mjs',
  '.py', '.sh', '.svg', '.toml', '.ts', '.tsx', '.txt', '.vue', '.xml', '.yaml', '.yml',
]);
const SKIP_DIRS = new Set(['.git', '.mimosa', '.v2c', '.video_agent', 'node_modules']);
const MAX_SCAN_BYTES = 8 * 1024 * 1024;
const MAX_PACKAGE_FILE_BYTES = 16 * 1024 * 1024;
// Kept in sync with the repository's own contract (scripts/lib/contract.mjs):
// a looser local copy would pass packages the repository rejects.
const SEMVER = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-((?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/u;
const ICON_PATH = /^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.(?:png|jpe?g|webp)$/u;

/** @typedef {{ id: string, level: 'red' | 'yellow' | 'info', title: string, detail: string, evidence: string[], fix?: string, why?: string, group: string }} Finding */

function finding(id, level, title, detail, evidence = [], extra = {}) {
  return { id, level, title, detail, evidence, group: 'files', ...extra };
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function git(cwd, args, timeout = 30000) {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd, timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
    });
    return stdout;
  } catch {
    return null;
  }
}

/**
 * Walk up from `startDir` looking for a MiniApps checkout (scripts/validate.mjs).
 * A plain git repository is reported separately: it gives us git facts but no
 * validator, and must never be mistaken for a checkout.
 */
export async function findRepoRoot(startDir) {
  let dir = path.resolve(startDir);
  let gitRoot = null;
  for (let i = 0; i < 12; i += 1) {
    if (existsSync(path.join(dir, 'scripts', 'validate.mjs'))) {
      return { root: dir, hasValidator: true, gitRoot: dir };
    }
    if (gitRoot === null && existsSync(path.join(dir, '.git'))) gitRoot = dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return { root: gitRoot, hasValidator: false, gitRoot };
}

/**
 * Only `.minimax-plugin/plugin.json` is required to carry a version, and only
 * it is checked for SemVer — that is exactly what the repository enforces.
 * A version in the other manifests is not required; if one is present and
 * disagrees it is reported as a convention issue, never as a blocker.
 */
export async function checkVersions(dir) {
  const findings = [];
  const manifestPath = path.join(dir, '.minimax-plugin', 'plugin.json');
  let currentVersion = null;
  if (!existsSync(manifestPath)) {
    findings.push(finding('version-missing', 'red', '缺少插件清单',
      '.minimax-plugin/plugin.json 是必需文件，但没有找到。', [],
      {
        group: 'manifest',
        fix: '补上 .minimax-plugin/plugin.json（至少含 name 和 version，SemVer）。',
        why: '仓库校验器把缺失清单判为错误，PR 必然红。',
      }));
  } else {
    const manifest = await readJson(manifestPath);
    if (!manifest || typeof manifest !== 'object') {
      findings.push(finding('version-unreadable', 'red', '清单无法解析',
        '.minimax-plugin/plugin.json 不是可解析的 JSON。', ['.minimax-plugin/plugin.json'],
        {
          group: 'manifest',
          fix: '修好 JSON 语法（多余逗号、引号未闭合最常见）。',
          why: '清单解析失败时仓库校验器直接报错。',
        }));
    } else if (typeof manifest.version !== 'string' || manifest.version === '') {
      findings.push(finding('version-missing-field', 'red', '清单缺版本号',
        '.minimax-plugin/plugin.json 没有 version 字段。', ['.minimax-plugin/plugin.json'],
        {
          group: 'manifest',
          fix: '给清单补上 version 字段（SemVer，例如 1.0.0）。',
          why: '仓库校验器要求清单必须有 version。',
        }));
    } else if (!SEMVER.test(manifest.version)) {
      findings.push(finding('version-not-semver', 'red', '版本号不是 SemVer',
        `清单的 version 是 "${manifest.version}"，不符合仓库使用的 SemVer 写法。`,
        ['.minimax-plugin/plugin.json'],
        {
          group: 'manifest',
          fix: '改成 x.y.z 形式（可带 -预发布 与 +构建后缀，数字段不能有前导零）。',
          why: '仓库用同一条 SemVer 正则校验清单，1.0.0-01 这类写法会被判错。',
        }));
    } else {
      currentVersion = manifest.version;
    }
  }

  const others = [];
  for (const rel of ['package.json', 'miniapp/miniapp.json']) {
    const full = path.join(dir, rel);
    if (!existsSync(full)) continue;
    const json = await readJson(full);
    if (json && typeof json === 'object' && typeof json.version === 'string' && json.version !== '') {
      others.push({ rel, version: json.version });
    }
  }
  const mismatched = currentVersion === null
    ? []
    : others.filter((o) => o.version !== currentVersion);
  if (mismatched.length > 0) {
    findings.push(finding('version-mismatch', 'yellow', '版本号与清单不一致',
      '仓库只要求清单带版本号，所以这不是拦截项；但同一个包里有两套版本号，评审和后续 rebase 都会踩到。',
      [`${'.minimax-plugin/plugin.json'} = ${currentVersion}`, ...mismatched.map((o) => `${o.rel} = ${o.version}`)],
      {
        group: 'manifest',
        fix: '把其余文件里的 version 改成与清单一致，或直接删掉那些多余的 version 字段。',
        why: '串行 rebase 时版本号是固定冲突点；#189/#190/#194 每次都要处理三处版本号。',
      }));
  } else if (currentVersion !== null) {
    findings.push(finding('version-ok', 'info', '版本号正常',
      `清单版本 ${currentVersion}${others.length > 0 ? '，其余文件与之一致' : ''}。`,
      ['.minimax-plugin/plugin.json', ...others.map((o) => o.rel)], { group: 'manifest' }));
  }
  return { findings, currentVersion };
}

const CONFLICT_HEAD = /^<{7}(?: |$)/;
const CONFLICT_TAIL = /^>{7}(?: |$)/;
const CONFLICT_MIDDLE = /^={7}$/;

/**
 * Scan text files for unresolved merge-conflict markers.
 * Lines are compared after stripping a trailing CR so CRLF files are covered.
 * A lone `=======` only counts when the same file also has a `<<<<<<<` or
 * `>>>>>>>` marker; otherwise it is a Markdown setext underline, not a conflict.
 * @returns {Promise<{ hits: string[], skipped: string[] }>}
 */
export async function findConflictMarkers(dir, limit = 20) {
  const hits = [];
  const skipped = [];
  async function walk(current) {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (hits.length >= limit) return;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      // Extensionless files (LICENSE, Makefile, dotfiles) are text often enough to scan.
      const ext = path.extname(entry.name).toLowerCase();
      if (ext !== '' && !TEXT_EXTENSIONS.has(ext)) continue;
      const info = await stat(full).catch(() => null);
      if (!info) continue;
      if (info.size > MAX_SCAN_BYTES) {
        skipped.push(`${path.relative(dir, full)}（${(info.size / 1024 / 1024).toFixed(1)} MiB，超过扫描上限）`);
        continue;
      }
      const text = await readFile(full, 'utf8').catch(() => '');
      const lines = text.split('\n').map((line) => line.replace(/\r$/, ''));
      const hasEdge = lines.some((line) => CONFLICT_HEAD.test(line) || CONFLICT_TAIL.test(line));
      for (let i = 0; i < lines.length && hits.length < limit; i += 1) {
        const line = lines[i];
        const isMarker = CONFLICT_HEAD.test(line) || CONFLICT_TAIL.test(line)
          || (CONFLICT_MIDDLE.test(line) && hasEdge);
        if (isMarker) {
          hits.push(`${path.relative(dir, full)}:${i + 1}: ${line.trim().slice(0, 60)}`);
        }
      }
    }
  }
  await walk(path.resolve(dir));
  return { hits, skipped };
}

function parseVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(value);
  if (!match) return null;
  return { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] ?? null };
}

function compareVersions(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a.core[i] !== b.core[i]) return a.core[i] < b.core[i] ? -1 : 1;
  }
  if (a.pre === b.pre) return 0;
  if (a.pre === null) return 1;
  if (b.pre === null) return -1;
  return a.pre < b.pre ? -1 : 1;
}

const VERSION_HEADING = /^##\s+(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)\b/;

/**
 * The new version section must sit next to the newest other version section.
 * Which side is "next to" depends on the README's own order: with two or more
 * existing sections we read the direction from them (newest below = ascending,
 * newest above = descending) and require the new section on that same side.
 * With only one existing section the direction is unknowable, so either side passes.
 * `baselineVersion` is only used for wording; the check works without it.
 */
export function readmePosition(readmeText, baselineVersion, currentVersion) {
  if (!currentVersion) {
    return { level: 'info', detail: '清单里没有可用的版本号，跳过版本段位置检查。' };
  }
  const headings = [];
  for (const line of readmeText.split('\n')) {
    const match = VERSION_HEADING.exec(line.replace(/\r$/, ''));
    if (match) headings.push(match[1]);
  }
  const currentIndex = headings.indexOf(currentVersion);
  if (currentIndex === -1) {
    return {
      level: 'yellow',
      detail: `README 里没有 ## ${currentVersion} 小节。新版本说明应补在最新版本段旁边。`,
    };
  }
  const others = headings
    .map((version, index) => ({ version, index, parsed: parseVersion(version) }))
    .filter((item) => item.version !== currentVersion && item.parsed !== null);
  if (others.length === 0) {
    return { level: 'info', detail: `README 里只有 ## ${currentVersion} 一个版本段。` };
  }
  const sorted = [...others].sort((a, b) => compareVersions(b.parsed, a.parsed));
  const newest = sorted[0];
  const expectBelow = sorted.length >= 2 ? newest.index > sorted[1].index : null;
  const adjacent = expectBelow === null
    ? Math.abs(currentIndex - newest.index) === 1
    : currentIndex === newest.index + (expectBelow ? 1 : -1);
  if (adjacent) {
    return { level: 'info', detail: `## ${currentVersion} 紧邻最新版本段 ## ${newest.version}。` };
  }
  return {
    level: 'yellow',
    detail: `## ${currentVersion} 没有紧邻最新版本段 ## ${newest.version}`
      + `${baselineVersion ? `（基线版本 ${baselineVersion}）` : ''}`
      + `（当前顺序：${headings.slice(0, 8).join(', ')}…）。`,
  };
}

/** Classify tracked paths that must never be committed from a plugin directory. */
export function classifyTrackedFiles(paths) {
  const red = [];
  for (const rel of paths) {
    const normalized = rel.split(path.sep).join('/');
    if (/(^|\/)node_modules\//.test(normalized)) {
      red.push(`${normalized}（node_modules 禁止入库）`);
    } else if (/(^|\/)\.mimosa(\/|$)/.test(normalized)) {
      red.push(`${normalized}（本地工具状态文件，#204 曾被维护者点名）`);
    } else if (/(^|\/)\.v2c(\/|$)/.test(normalized) || /(^|\/)\.video_agent(\/|$)/.test(normalized)) {
      red.push(`${normalized}（本地工具产物目录）`);
    }
  }
  return { red };
}

async function sha256Of(file) {
  try {
    const data = await readFile(file);
    return createHash('sha256').update(data).digest('hex');
  } catch {
    return null;
  }
}

/** The plugin icon must be a package-relative image and not the hello example's. */
export async function checkIconDuplicate(dir, repoRoot) {
  const manifest = await readJson(path.join(dir, '.minimax-plugin/plugin.json'));
  const declared = typeof manifest?.icon === 'string' && manifest.icon !== '' ? manifest.icon : 'icon.png';
  if (!ICON_PATH.test(declared)) {
    return [finding('icon-path-invalid', 'red', '图标路径不合法',
      `清单声明的图标 "${declared}" 不是包内相对路径的 .png/.jpg/.webp 文件名。`, ['.minimax-plugin/plugin.json'],
      {
        group: 'manifest',
        fix: '把 icon 改成包内相对路径的图片文件名（例如 icon.png），不要用绝对路径或 .. 。',
        why: '仓库用同一条路径正则校验清单，越界路径会被直接判错。',
      })];
  }
  const iconPath = path.join(dir, declared);
  const own = await sha256Of(iconPath);
  if (!own) {
    return [finding('icon-missing', 'red', '找不到图标', `清单声明的图标 ${declared} 不存在或不可读。`, [declared],
      {
        group: 'manifest',
        fix: '放一张真实图片到清单声明的路径（PNG/JPG/WebP，建议 512×512）。',
        why: '仓库校验器要求图标文件存在且是真实图片。',
      })];
  }
  if (repoRoot) {
    const example = path.join(repoRoot, 'examples', 'hello-miniapp', 'icon.png');
    const exampleHash = await sha256Of(example);
    if (exampleHash && exampleHash === own) {
      return [finding('icon-duplicate', 'yellow', '图标与示例完全相同',
        '图标与 examples/hello-miniapp/icon.png 字节相同。',
        [declared],
        {
          group: 'manifest',
          fix: '换一张你自己的 icon.png（真实图片，建议 512×512），不要沿用示例图。',
          why: '校验器只查图标是不是合法图片，不查重复；#196 是维护者人工比对哈希才发现的。',
        })];
    }
  }
  return [finding('icon-ok', 'info', '图标无重复', `图标 ${declared} 存在，未与示例图标撞字节。`, [declared],
    { group: 'manifest' })];
}

const CATALOG_LOCALES = ['en', 'zh-CN'];
const CATALOG_LOCALE_KEYS = ['title', 'description', 'readme', 'credit'];
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isLine = (value) => typeof value === 'string' && value.trim() === value && value.length > 0
  && !/[\x00-\x1f\x7f]/u.test(value);

/** Mirrors scripts/lib/catalog.mjs: entry shape, single-line fields, legacyOrder. */
async function checkCatalog(dir) {
  const full = path.join(dir, 'catalog.json');
  if (!existsSync(full)) {
    return [finding('catalog-missing', 'red', '缺少 catalog.json',
      '本仓要求每个插件自带 catalog.json（#224 起）。缺失会在仓库校验时报错。', ['catalog.json'],
      {
        group: 'manifest',
        fix: '在仓库根目录运行 npm run catalog 生成条目，再按生成的 catalog.json 补双语文案。',
        why: '仓库级校验把缺失 catalog.json 判为错误。',
      })];
  }
  const json = await readJson(full);
  const problems = [];
  if (!isObject(json)) {
    problems.push('不是 JSON 对象');
  } else {
    const unknownTop = Object.keys(json).filter((k) => !CATALOG_LOCALES.includes(k) && k !== 'legacyOrder');
    if (unknownTop.length > 0) problems.push(`顶层出现未知字段：${unknownTop.join(', ')}`);
    if (json.legacyOrder !== undefined
      && (!Number.isSafeInteger(json.legacyOrder) || json.legacyOrder < 1)) {
      problems.push('legacyOrder 必须是正整数');
    }
    for (const locale of CATALOG_LOCALES) {
      const item = json[locale];
      if (!isObject(item)) {
        problems.push(`${locale} 缺失或不是对象`);
        continue;
      }
      const unknown = Object.keys(item).filter((k) => !CATALOG_LOCALE_KEYS.includes(k));
      if (unknown.length > 0) problems.push(`${locale} 出现未知字段：${unknown.join(', ')}`);
      for (const key of ['title', 'description', 'credit']) {
        if (!isLine(item[key])) problems.push(`${locale}.${key} 必须是非空单行文本`);
      }
      if (item.readme !== undefined
        && (typeof item.readme !== 'string' || !/^README(?:[._-][A-Za-z0-9-]+)?\.md$/i.test(item.readme))) {
        problems.push(`${locale}.readme 必须是本包内的 README 文件名`);
      }
    }
  }
  if (problems.length > 0) {
    return [finding('catalog-invalid', 'red', 'catalog.json 不符合仓库格式',
      problems.join('；'), ['catalog.json'],
      {
        group: 'manifest',
        fix: '按证据逐条修：en 与 zh-CN 各需 title、description、credit 三个非空单行字段，不要加未知字段。',
        why: '仓库级校验会逐字段检查 catalog 条目，缺 credit 或多字段都会报 REPO_CATALOG_ENTRY_INVALID。',
      })];
  }
  return [finding('catalog-ok', 'info', 'catalog.json 齐全', '双语标题、描述与署名都在。', ['catalog.json'],
    { group: 'manifest' })];
}

async function checkManifestExtras(dir) {
  const findings = [];
  const manifest = await readJson(path.join(dir, '.minimax-plugin/plugin.json'));
  if (manifest && typeof manifest === 'object') {
    const queries = Array.isArray(manifest.exampleQueries)
      ? manifest.exampleQueries.filter((q) => typeof q === 'string' && q.trim() !== '')
      : [];
    if (queries.length === 0) {
      findings.push(finding('example-queries-missing', 'yellow', '没有示例提问',
        'plugin.json 的 exampleQueries 为空。仓库校验器对此给警告。', ['.minimax-plugin/plugin.json'],
        {
          group: 'manifest',
          fix: '补 1–3 条用户真会说的话，例如「体检一下这个插件能不能提 PR」。',
          why: '示例提问是市场卡片上的入口文案，空着等于少一个被发现的机会。',
        }));
    }
  }
  return findings;
}

const README_HEADINGS = ['## Tested environment', '## Data & access'];

async function checkReadmeHeadings(dir) {
  const readmePath = path.join(dir, 'README.md');
  if (!existsSync(readmePath)) return [];
  const text = await readFile(readmePath, 'utf8').catch(() => '');
  const missing = README_HEADINGS.filter((h) => !text.split('\n').some((line) => line.trim() === h));
  if (missing.length === 0) {
    return [finding('readme-headings-ok', 'info', 'README 必备小节齐全',
      'Tested environment 与 Data & access 都在。', ['README.md'], { group: 'readme' })];
  }
  return [finding('readme-headings-missing', 'yellow', 'README 缺必备小节',
    `缺少：${missing.join('、')}。仓库校验器对此给警告。`, ['README.md'],
    {
      group: 'readme',
      fix: `在 README 里补上 ${missing.join(' 与 ')} 两节（英文标题原文照抄）。`,
      why: '维护者要求 README 写清实测环境与读写范围，缺了会被要求补。',
    })];
}

async function checkTestsPresent(dir) {
  const testsDir = path.join(dir, 'tests');
  if (!existsSync(testsDir)) {
    return [finding('tests-missing', 'yellow', '包里没有测试',
      '没有 tests/ 目录。', ['tests/'],
      {
        group: 'files',
        fix: '在包内加 tests/*.test.mjs（放包内、不放 miniapp/ 下），至少覆盖失败与重启路径。',
        why: '维护者在 #136 明确要求测试随包发布并覆盖写失败与重启恢复。',
      })];
  }
  const entries = await readdir(testsDir, { withFileTypes: true }).catch(() => []);
  const files = entries.filter((e) => e.isFile() && /\.test\.(mjs|js|ts)$/.test(e.name));
  if (files.length === 0) {
    return [finding('tests-empty', 'yellow', 'tests/ 里没有测试文件',
      'tests/ 存在但没有 *.test.mjs / *.test.js。', ['tests/'],
      {
        group: 'files',
        fix: '至少放一个可被 node --test 跑起来的测试文件。',
        why: '空目录给不了维护者任何可复跑的证据，等于没交测试。',
      })];
  }
  return [finding('tests-ok', 'info', '包内测试已就位',
    `${files.length} 个测试文件。`, files.map((f) => `tests/${f.name}`), { group: 'files' })];
}

/**
 * Only used when the repository validator cannot run (target is not inside a
 * MiniApps checkout). Mirrors the cheapest structural rules so the panel still
 * says something useful; the validator stays authoritative when available.
 */
async function checkPackageShape(dir) {
  const findings = [];
  const pkg = await readJson(path.join(dir, 'package.json'));
  const miniappPath = pkg?.mcode?.miniApp;
  if (typeof miniappPath !== 'string' || miniappPath === '') {
    findings.push(finding('shape-mcode-missing', 'red', 'package.json 缺 mcode.miniApp',
      '没有指向 miniapp/miniapp.json 的声明。', ['package.json'],
      {
        group: 'manifest',
        fix: '在 package.json 写 "mcode": { "schemaVersion": 2, "miniApp": "./miniapp/miniapp.json" }。',
        why: '仓库校验器要求 package.json 的 mcode 块形状固定且指向存在的 miniapp.json。',
      }));
  } else if (!existsSync(path.join(dir, miniappPath))) {
    findings.push(finding('shape-miniapp-missing', 'red', 'mcode.miniApp 指向的文件不存在',
      `${miniappPath} 不存在。`, [miniappPath],
      {
        group: 'manifest',
        fix: '确认 miniapp/miniapp.json 路径与 package.json 声明一致。',
        why: '声明指向不存在的文件时宿主装不上，仓库校验器也会报错。',
      }));
  }
  const miniapp = await readJson(path.join(dir, 'miniapp', 'miniapp.json'));
  const entry = miniapp?.runtime?.entry;
  if (typeof entry !== 'string' || entry === '') {
    findings.push(finding('shape-entry-missing', 'red', 'miniapp.json 缺 runtime.entry',
      '没有声明 Node 入口。', ['miniapp/miniapp.json'],
      {
        group: 'manifest',
        fix: '补 "runtime": { "kind": "process", "entry": "./miniapp/node/server.mjs" }。',
        why: '没有入口声明，宿主不知道该起哪个进程。',
      }));
  } else if (!existsSync(path.join(dir, entry))) {
    findings.push(finding('shape-entry-file-missing', 'red', 'runtime.entry 指向的文件不存在',
      `${entry} 不存在。`, [entry],
      {
        group: 'manifest',
        fix: '确认入口文件路径正确（相对包根）。',
        why: '入口文件缺失时插件起不来，仓库校验器同样会报错。',
      }));
  }
  const big = [];
  async function walk(current) {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const item of entries) {
      const full = path.join(current, item.name);
      if (item.isDirectory()) {
        if (!SKIP_DIRS.has(item.name)) await walk(full);
        continue;
      }
      if (!item.isFile()) continue;
      const info = await stat(full).catch(() => null);
      if (info && info.size > MAX_PACKAGE_FILE_BYTES) {
        big.push(`${path.relative(dir, full)}（${(info.size / 1024 / 1024).toFixed(1)} MiB）`);
      }
    }
  }
  await walk(dir);
  if (big.length > 0) {
    findings.push(finding('shape-large-file', 'red', '存在超过 16 MiB 的文件',
      '仓库规则禁止单个文件超过 16 MiB。', big,
      {
        group: 'files',
        fix: '把大文件移出包，或换成运行时下载的资源。',
        why: '超过 16 MiB 的单文件会被仓库校验器直接判错。',
      }));
  }
  if (findings.length === 0) {
    findings.push(finding('shape-ok', 'info', '包结构自洽',
      'mcode.miniApp、runtime.entry 与文件大小都正常（未运行仓库校验器时的替代检查）。', [],
      { group: 'manifest' }));
  }
  return findings;
}

function parseValidatorOutput(stdout, stderr) {
  const lines = `${stdout}\n${stderr}`.split('\n');
  return {
    errors: lines.filter((l) => /^\s*error\s/.test(l)).map((l) => l.trim()),
    warnings: lines.filter((l) => /^\s*warning\s/.test(l)).map((l) => l.trim()),
  };
}

/**
 * Run the repository's own validator; never invent rules.
 * `full` runs the no-argument mode, which is the only mode that also performs
 * repository-level checks (duplicate plugin names, catalog entry validation).
 */
async function checkRepoValidator(repoRoot, pluginRel, full) {
  const script = path.join(repoRoot, 'scripts', 'validate.mjs');
  const args = full ? [script] : [script, pluginRel];
  let stdout = '';
  let stderr = '';
  let exitCode = 0;
  try {
    const result = await execFileAsync(process.execPath, args, {
      cwd: repoRoot, timeout: full ? 300000 : 120000, maxBuffer: 16 * 1024 * 1024, windowsHide: true,
    });
    stdout = result.stdout;
    stderr = result.stderr;
  } catch (error) {
    stdout = error.stdout ?? '';
    stderr = error.stderr ?? '';
    exitCode = typeof error.code === 'number' ? error.code : 1;
  }
  const { errors, warnings } = parseValidatorOutput(stdout, stderr);
  const scope = full ? '全仓' : '单包';
  // In full mode every package is validated; only this plugin's lines and the
  // repository section are about the plugin under test.
  const mine = (line) => full
    ? line.includes(pluginRel) || /^repository:/.test(line)
    : true;
  const myErrors = errors.filter(mine);
  const myWarnings = warnings.filter(mine);
  const findings = [];
  if (exitCode !== 0 || myErrors.length > 0) {
    findings.push(finding('validator-failed', 'red', `仓库校验器报错（${scope}）`,
      '与 CI 同一个脚本的结论：先修这些再提交。',
      myErrors.length > 0 ? myErrors.slice(0, 12) : [`退出码 ${exitCode}`],
      {
        group: 'validator',
        fix: '按证据里校验器的报错逐条修，修完在这个面板复跑一遍。',
        why: '校验器与仓库 CI 是同一个脚本，它报红则 PR 必然红。',
      }));
  } else {
    findings.push(finding('validator-ok', 'info', `仓库校验器通过（${scope}）`,
      `node scripts/validate.mjs ${full ? '' : pluginRel} 退出码 0。`.trim(), [pluginRel],
      { group: 'validator' }));
  }
  if (myWarnings.length > 0) {
    findings.push(finding('validator-warnings', 'yellow', `仓库校验器有警告（${scope}）`,
      '警告不拦 CI，但维护者常按警告要求补充说明。', myWarnings.slice(0, 12),
      {
        group: 'validator',
        fix: '逐条看警告；多数是 README 缺小节或声明了未使用的权限。',
        why: '警告是维护者评审时的固定话题，先自己处理掉能省一轮往返。',
      }));
  }
  if (!full) {
    findings.push(finding('validator-single-scope', 'info', '本次只跑了单包校验',
      '单包模式不包含仓库级检查（插件重名、catalog 条目格式）。勾选「同时跑全仓校验」可覆盖。', [],
      { group: 'validator' }));
  }
  return { findings, ran: true };
}

async function baselineVersion(repoRoot, pluginRel) {
  if (!repoRoot || !pluginRel || pluginRel.startsWith('..')) return null;
  const shown = await git(repoRoot, ['show', `origin/main:${pluginRel}/.minimax-plugin/plugin.json`]);
  if (!shown) return null;
  try {
    const version = JSON.parse(shown).version;
    return typeof version === 'string' ? version : null;
  } catch {
    return null;
  }
}

function parseStatusZ(raw) {
  const entries = raw.split('\0').filter(Boolean);
  const parsed = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const code = entry.slice(0, 2);
    parsed.push({ code, path: entry.slice(3) });
    // A rename/copy entry is followed by its original path as a separate field.
    if (code[0] === 'R' || code[0] === 'C') i += 1;
  }
  return parsed;
}

async function checkGitState(repoRoot, pluginRel) {
  const findings = [];
  if (!repoRoot) return findings;
  const inside = await git(repoRoot, ['rev-parse', '--is-inside-work-tree']);
  if (inside === null || inside.trim() !== 'true') {
    findings.push(finding('git-unavailable', 'info', 'Git 检查未执行',
      'git 不可用或目标目录不在 git 工作区内，Git 相关结论全部跳过。', [],
      { group: 'git' }));
    return findings;
  }
  const branch = await git(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch) {
    findings.push(finding('git-branch', 'info', '当前分支', branch.trim(), [], { group: 'git' }));
  }

  const scoped = pluginRel && !pluginRel.startsWith('..') ? pluginRel : '.';
  const tracked = await git(repoRoot, ['ls-files', '-z', '--', scoped]);
  if (tracked !== null) {
    const { red } = classifyTrackedFiles(tracked.split('\0').filter(Boolean));
    for (const item of red) {
      findings.push(finding('forbidden-tracked', 'red', '禁入文件已被跟踪', item, [item],
        {
          group: 'files',
          fix: '运行 git rm -r --cached 把它移出暂存区（本地文件保留），然后重新体检。',
          why: '本地工具的状态文件进了提交，#204 被维护者点名要求清掉。',
        }));
    }
    if (red.length === 0) {
      findings.push(finding('tracked-ok', 'info', '无禁入文件被跟踪', 'ls-files 扫描通过。', [], { group: 'files' }));
    }
  }

  // --no-optional-locks keeps git from refreshing (writing) .git/index.
  const status = await git(repoRoot, ['--no-optional-locks', 'status', '--porcelain', '-z', '--', scoped]);
  if (status !== null) {
    const entries = parseStatusZ(status);
    const untrackedJunk = entries
      .filter((e) => e.code === '??')
      .map((e) => e.path)
      .filter((p) => /(^|\/)(\.mimosa|\.v2c|\.video_agent|node_modules)(\/|$)/.test(p));
    for (const item of untrackedJunk) {
      findings.push(finding('junk-untracked', 'yellow', '本地杂物未跟踪（勿提交）', item, [item],
        {
          group: 'files',
          fix: '不要 git add 它；需要长期忽略就把路径加进仓库 .gitignore。',
          why: '未跟踪不等于安全：一次 git add -A 就会把它带进提交。',
        }));
    }
    findings.push(finding('git-dirty', entries.length > 0 ? 'yellow' : 'info',
      entries.length > 0 ? '工作区有未提交改动' : '工作区干净',
      entries.length > 0 ? `${scoped} 下有 ${entries.length} 条未提交条目。` : '没有未提交条目。', [],
      {
        group: 'git',
        fix: entries.length > 0 ? '提交或丢弃这些改动，让工作区干净后再体检。' : undefined,
        why: entries.length > 0
          ? '带着未提交改动体检，看到的证据可能和你真正要推的提交不一致。'
          : undefined,
      }));
  }

  const merges = await git(repoRoot, ['log', '--merges', '--oneline', 'origin/main..HEAD']);
  if (merges !== null && merges.trim() !== '') {
    findings.push(finding('git-merge-commits', 'yellow', '分支里有 merge 提交',
      '维护者要求 rebase，不要把 main merge 进分支，也不要用 Update branch 按钮。',
      merges.trim().split('\n').slice(0, 5),
      {
        group: 'git',
        fix: '改用 rebase：git rebase origin/main <你的分支>，解决冲突后重新体检。',
        why: 'merge 提交会让维护者无法按提交逐条审查，#189/#190/#194 都被明确要求 rebase。',
      }));
  }

  const behind = await git(repoRoot, ['rev-list', '--count', 'HEAD..origin/main']);
  const behindCount = behind === null ? null : Number.parseInt(behind.trim(), 10);
  if (behindCount !== null && Number.isFinite(behindCount) && behindCount > 0) {
    findings.push(finding('git-behind-main', 'yellow', '分支落后于 main',
      `按本地 origin/main 引用，本分支落后 ${behindCount} 个提交。`,
      [`HEAD..origin/main = ${behindCount}`],
      {
        group: 'git',
        fix: '先 git fetch，再 git rebase origin/main；不要用 Update branch 按钮。',
        why: '维护者每次都要求 rebase 到最新 main；本地引用可能过期，提交前先 fetch。',
      }));
  }

  const ahead = await git(repoRoot, ['rev-list', '--count', 'origin/main..HEAD']);
  const aheadCount = ahead === null ? null : Number.parseInt(ahead.trim(), 10);
  if (aheadCount !== null && Number.isFinite(aheadCount)) {
    findings.push(finding('git-ahead-main', 'info', '本分支领先 main 的提交数',
      `${aheadCount} 个提交。`, [], { group: 'git' }));
  }

  const changedRaw = await git(repoRoot, ['diff', '--name-only', '-z', 'origin/main...HEAD']);
  if (changedRaw !== null) {
    const changed = changedRaw.split('\0').filter(Boolean);
    if (changed.length > 0) {
      findings.push(finding('git-changed-files', 'info', '相对 main 改动的文件',
        `${changed.length} 个文件。提交前请确认没有范围外文件。`, changed.slice(0, 20), { group: 'git' }));
      if (pluginRel) {
        const outside = changed.filter((f) => !f.startsWith(`${pluginRel}/`));
        if (outside.length > 0) {
          findings.push(finding('git-out-of-scope', 'yellow', '改动超出本插件目录',
            `这些文件不在 ${pluginRel}/ 下。`, outside.slice(0, 20),
            {
              group: 'git',
              fix: '确认这些改动是否属于本次 PR；不属于就单独拆出去。',
              why: '范围外改动会让维护者多审一轮，#172 就因为误删 README 标题被要求补回。',
            }));
        }
      }
    }
  }
  return findings;
}

/**
 * Run all read-only checks against one plugin directory.
 * @param {string} targetDir
 * @param {{ onProgress?: (step: { id: string, title: string }) => void, full?: boolean }} [options]
 */
export async function runChecks(targetDir, options = {}) {
  const dir = path.resolve(targetDir);
  const info = await stat(dir).catch(() => null);
  if (!info || !info.isDirectory()) {
    throw Object.assign(new Error(`目录不存在：${dir}`), { code: 'not_found' });
  }
  const repo = await findRepoRoot(dir);
  const repoRoot = repo.root;
  const relToRepo = repoRoot ? path.relative(repoRoot, dir) : '';
  const pluginRel = relToRepo && !relToRepo.startsWith('..') ? relToRepo.split(path.sep).join('/') : '';
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  const full = options.full === true && repo.hasValidator;

  /** @type {Finding[]} */
  const findings = [];
  const startedAt = Date.now();

  onProgress({ id: 'versions', title: '版本号与清单' });
  const { findings: versionFindings, currentVersion } = await checkVersions(dir);
  findings.push(...versionFindings, ...await checkManifestExtras(dir));

  onProgress({ id: 'catalog-icon', title: 'catalog 与图标' });
  findings.push(...await checkCatalog(dir));
  findings.push(...await checkIconDuplicate(dir, repo.hasValidator ? repoRoot : null));

  onProgress({ id: 'readme', title: 'README 小节与版本段位置' });
  findings.push(...await checkReadmeHeadings(dir));
  const readmePath = path.join(dir, 'README.md');
  if (existsSync(readmePath)) {
    const text = await readFile(readmePath, 'utf8').catch(() => '');
    const base = await baselineVersion(repoRoot, pluginRel);
    const position = readmePosition(text, base, currentVersion);
    findings.push(finding('readme-version-position',
      position.level === 'info' ? 'info' : 'yellow',
      'README 版本段位置', position.detail, ['README.md'],
      {
        group: 'readme',
        fix: position.level === 'info' ? undefined
          : '把新版本小节整段挪到 README 里最新版本段的紧邻位置（与既有顺序同侧），再复跑。',
        why: '维护者在 #190/#194 都要求把插错位置的新版本段挪到最新版本段旁边。',
      }));
  } else {
    findings.push(finding('readme-missing', 'red', '缺少 README.md',
      '插件包必须带 README。', ['README.md'],
      {
        group: 'readme',
        fix: '补一份 README，写清做什么、实测环境与读写范围。',
        why: '仓库校验器要求每个包带 README。',
      }));
  }

  onProgress({ id: 'files', title: '冲突标记、测试与禁入文件' });
  const { hits: markers, skipped } = await findConflictMarkers(dir);
  if (markers.length > 0) {
    findings.push(finding('conflict-markers', 'red', '存在未解决的冲突标记',
      '这些标记进提交会被维护者直接拦下。', markers,
      {
        group: 'files',
        fix: '逐个打开证据文件，删掉 <<<<<<<、=======、>>>>>>> 三行，保留你要的那一侧，然后复跑体检。',
        why: '#189 首轮复审被拦：rebase 自动合并成功，冲突标记被一起提交了上去。',
      }));
  } else {
    findings.push(finding('conflict-ok', 'info', '无冲突标记', '文本文件扫描通过。', [], { group: 'files' }));
  }
  if (skipped.length > 0) {
    findings.push(finding('conflict-scan-skipped', 'info', '有文件因过大未扫描冲突标记',
      '这些文件超过扫描上限，冲突标记检查没有覆盖它们。', skipped, { group: 'files' }));
  }
  findings.push(...await checkTestsPresent(dir));

  onProgress({ id: 'validator', title: '仓库校验器' });
  if (repo.hasValidator && pluginRel) {
    const validator = await checkRepoValidator(repoRoot, pluginRel, full);
    findings.push(...validator.findings);
  } else {
    findings.push(...await checkPackageShape(dir));
    findings.push(finding('validator-skipped', 'info', '未运行仓库校验器',
      '没有在祖先目录找到 scripts/validate.mjs，改用包结构替代检查。只有在 MiniApps 仓库内才有完整校验。', [],
      { group: 'validator' }));
  }

  onProgress({ id: 'git', title: 'Git 状态' });
  findings.push(...await checkGitState(repo.gitRoot, pluginRel));

  const red = findings.filter((f) => f.level === 'red').length;
  const yellow = findings.filter((f) => f.level === 'yellow').length;
  const verdict = red > 0
    ? '先修红档项，再考虑提交。'
    : yellow > 0
      ? '机械红档项全过；黄档是维护者惯例项，提了大概率被要求改。'
      : '机械项全过，可以提 PR。不代表一定会被合并，更不代表能上架——上架以官方市场审核为准。';

  return {
    targetDir: dir,
    repoRoot,
    pluginRel,
    validatorScope: repo.hasValidator && pluginRel ? (full ? 'full' : 'package') : 'none',
    currentVersion,
    verdict,
    counts: { red, yellow, info: findings.length - red - yellow },
    durationMs: Date.now() - startedAt,
    findings,
  };
}
