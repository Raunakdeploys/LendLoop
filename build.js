import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import esbuild from 'esbuild';

const rootDir = process.cwd();
const distDir = path.join(rootDir, 'dist');
const srcAssetsDir = path.join(rootDir, 'src', 'assets');
const tailwindBin = path.join(rootDir, 'node_modules', '.bin', 'tailwindcss');

export async function buildApp() {
  const stageDir = path.join(rootDir, '.dist-stage');
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });
  fs.mkdirSync(distDir, { recursive: true });

  // 1. Bundle React + JavaScript frontend with esbuild (no Vite, no TypeScript)
  await esbuild.build({
    entryPoints: [path.join(rootDir, 'src', 'main.jsx')],
    bundle: true,
    format: 'esm',
    splitting: false,
    minify: process.env.NODE_ENV === 'production',
    sourcemap: process.env.NODE_ENV !== 'production',
    target: ['es2022'],
    jsx: 'automatic',
    outfile: path.join(stageDir, 'app.js'),
    define: {
      'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV || 'development'),
    },
    loader: {
      '.js': 'jsx',
      '.jsx': 'jsx',
      '.css': 'empty',
      '.svg': 'dataurl',
      '.png': 'file',
      '.jpg': 'file',
      '.jpeg': 'file',
      '.webp': 'file',
    },
    logLevel: 'silent',
  });

  // 2. Compile Tailwind CSS v4 via @tailwindcss/cli
  execFileSync(
    tailwindBin,
    ['-i', path.join(rootDir, 'src', 'index.css'), '-o', path.join(stageDir, 'styles.css'), '--minify'],
    { stdio: 'inherit' }
  );

  // 3. Copy index.html into staging dir
  fs.copyFileSync(path.join(rootDir, 'index.html'), path.join(stageDir, 'index.html'));

  // 4. Copy static image assets if present so /assets/... resolves reliably
  if (fs.existsSync(srcAssetsDir)) {
    fs.cpSync(srcAssetsDir, path.join(stageDir, 'assets'), { recursive: true, force: true });
  }

  // 5. Promote staged build into dist/ atomically per file so dist/index.html never disappears mid-request
  const stagedEntries = fs.readdirSync(stageDir, { withFileTypes: true });
  for (const entry of stagedEntries) {
    const srcPath = path.join(stageDir, entry.name);
    const destPath = path.join(distDir, entry.name);
    if (entry.isDirectory()) {
      fs.cpSync(srcPath, destPath, { recursive: true, force: true });
    } else {
      const tmpDest = `${destPath}.tmp`;
      fs.copyFileSync(srcPath, tmpDest);
      fs.renameSync(tmpDest, destPath);
    }
  }
  fs.rmSync(stageDir, { recursive: true, force: true });

  console.log('LENDLOOP built cleanly with Node.js, esbuild, and Tailwind CLI -> dist/');
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === path.resolve('build.js');
if (isDirectRun) {
  buildApp().catch((err) => {
    console.error('Build failed:', err);
    process.exit(1);
  });
}
