import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import esbuild from 'esbuild';

function collectFiles(dir, extensions) {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, extensions));
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

let failed = false;

// Check server and script JS/MJS files with Node's syntax parser
const nodeFiles = [
  'build.js',
  ...collectFiles('server', ['.js', '.mjs']),
  ...collectFiles('cloudflare', ['.js', '.mjs']),
  ...collectFiles('scripts', ['.js', '.mjs']),
];

for (const file of nodeFiles) {
  if (!fs.existsSync(file)) continue;
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    failed = true;
    console.error(`Syntax error in ${file}:\n${err.stderr?.toString() || err.message}`);
  }
}

// Verify frontend JS/JSX compiles and resolves all imports via esbuild dry-run
const mainEntry = path.join('src', 'main.jsx');
if (fs.existsSync(mainEntry)) {
  try {
    await esbuild.build({
      entryPoints: [mainEntry],
      bundle: true,
      write: false,
      format: 'esm',
      target: ['es2022'],
      jsx: 'automatic',
      loader: { '.js': 'jsx', '.jsx': 'jsx', '.css': 'empty', '.jpg': 'empty', '.png': 'empty', '.svg': 'dataurl' },
      logLevel: 'silent',
    });
  } catch (err) {
    failed = true;
    console.error('Frontend bundle check failed:', err.errors || err.message);
  }
}

// Enforce strictly zero TypeScript or Vite config files
const forbiddenFiles = ['vite.config.ts', 'vite.config.js', 'tsconfig.json'];
for (const file of forbiddenFiles) {
  if (fs.existsSync(file)) {
    failed = true;
    console.error(`Forbidden file present: ${file}`);
  }
}

if (failed) {
  process.exit(1);
}
console.log(`Syntax and import check passed (${nodeFiles.length} Node files + frontend JSX bundle).`);
