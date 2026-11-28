import { execFileSync } from 'node:child_process';
import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * Stage clean, self-contained bundle resources (runtime/node, sidecar + deps, demo-project)
 * into `apps/desktop/src-tauri/resources` for desktop packaging.
 */
const root = resolve(import.meta.dirname, '..');
const outDir = resolve(root, 'apps/desktop/src-tauri/resources');
const sidecarOut = resolve(outDir, 'sidecar');
const tscBin = resolve(root, 'node_modules/.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
const nodeBinSrc = process.env.QA_STUDIO_NODE_BIN || process.execPath;
// Node refuses to spawn .cmd shims without a shell (CVE-2024-27980), so use one on Windows.
const isWin = process.platform === 'win32';
const quote = (a: string) => (isWin && /\s/.test(a) ? `"${a}"` : a);
const run = (cmd: string, args: string[]) =>
  execFileSync(quote(cmd), args.map(quote), { cwd: root, stdio: 'inherit', shell: isWin });
const slash = (p: string) => p.replace(/\\/g, '/');
// The platform the bundle is for (defaults to this machine). Set QA_STUDIO_TARGET_PLATFORM=win32
// together with QA_STUDIO_NODE_BIN=<path to node.exe> to stage a Windows build from macOS.
const targetWin =
  process.argv.includes('--windows') ||
  (process.env.QA_STUDIO_TARGET_PLATFORM || process.platform) === 'win32';
if (targetWin && process.platform !== 'win32' && !process.env.QA_STUDIO_NODE_BIN) {
  console.error(
    'Staging a Windows build on another OS needs a Windows node.exe: set QA_STUDIO_NODE_BIN=<path to node.exe> ' +
      '(from https://nodejs.org/dist/, the win-x64 zip of the same Node version).',
  );
  process.exit(1);
}
const nodeBinDest = resolve(outDir, 'runtime', targetWin ? 'node.exe' : 'node');

await rm(outDir, { recursive: true, force: true });
await mkdir(resolve(outDir, 'examples'), { recursive: true });
await mkdir(resolve(outDir, 'runtime'), { recursive: true });

await copyFile(nodeBinSrc, nodeBinDest);
if (!targetWin) {
  await chmod(nodeBinDest, 0o755);
}

await cp(resolve(root, 'examples/demo-project'), resolve(outDir, 'examples/demo-project'), {
  recursive: true,
  filter: (src) => !slash(src).includes('/.qastudio'),
});

await cp(resolve(root, 'demo-app'), resolve(outDir, 'demo-app'), {
  recursive: true,
  filter: (src) => !src.includes('node_modules'),
});

await mkdir(sidecarOut, { recursive: true });
for (const entry of ['src', 'package.json', 'tsconfig.json']) {
  await cp(resolve(root, 'sidecar', entry), resolve(sidecarOut, entry), { recursive: true });
}

const deployTmp = await mkdtemp(join(tmpdir(), 'qastudio-sidecar-deploy-'));
try {
  run(isWin ? 'pnpm.cmd' : 'pnpm', [
    '--filter',
    '@qastudio/sidecar',
    'deploy',
    '--prod',
    '--legacy',
    deployTmp,
  ]);

  // Dereference symlinks so macOS .app bundling/signing sees real files with no broken links.
  await cp(resolve(deployTmp, 'node_modules'), resolve(sidecarOut, 'node_modules'), {
    recursive: true,
    dereference: true,
    filter: (src) => !slash(src).endsWith('/.pnpm') && !slash(src).includes('/.pnpm/'),
  });

  // Node 24 refuses to strip TypeScript types from files under `node_modules/`,
  // so compile workspace packages to standard ESM `.js` in `dist/` and point exports there.
  for (const pkg of ['protocol', 'codegen'] as const) {
    const pkgSrc = resolve(root, 'packages', pkg);
    const pkgOut = resolve(sidecarOut, 'node_modules/@qastudio', pkg);
    await rm(pkgOut, { recursive: true, force: true });
    await mkdir(resolve(pkgOut, 'dist'), { recursive: true });

    const emitTsConfig = resolve(deployTmp, `tsconfig.${pkg}.json`);
    await writeFile(
      emitTsConfig,
      // Forward slashes throughout: tsc's include globs don't match Windows backslash paths.
      JSON.stringify({
        extends: slash(resolve(pkgSrc, 'tsconfig.json')),
        compilerOptions: {
          noEmit: false,
          emitDeclarationOnly: false,
          rewriteRelativeImportExtensions: true,
          rootDir: slash(resolve(pkgSrc, 'src')),
          outDir: slash(resolve(pkgOut, 'dist')),
          typeRoots: [
            slash(resolve(pkgSrc, 'node_modules/@types')),
            slash(resolve(root, 'node_modules/@types')),
          ],
        },
        include: [`${slash(resolve(pkgSrc, 'src'))}/**/*.ts`],
      }),
    );
    run(tscBin, ['-p', emitTsConfig]);

    const rawPkg = await readFile(resolve(pkgSrc, 'package.json'), 'utf8');
    const pkgJson = JSON.parse(rawPkg) as {
      exports?: Record<string, string>;
      [key: string]: unknown;
    };
    if (pkgJson.exports) {
      for (const [subpath, target] of Object.entries(pkgJson.exports)) {
        pkgJson.exports[subpath] = target.replace(/^\.\/src\//, './dist/').replace(/\.ts$/, '.js');
      }
    }
    await writeFile(resolve(pkgOut, 'package.json'), `${JSON.stringify(pkgJson, null, 2)}\n`);
  }
} finally {
  await rm(deployTmp, { recursive: true, force: true });
}

console.log(`Staged bundle resources in ${outDir}`);
