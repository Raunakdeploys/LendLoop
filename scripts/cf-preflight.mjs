import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const MIN_NODE_MAJOR = 22;
const MIN_NODE_MINOR = 19;

function ok(label, detail = '') {
  console.log(`PASS  ${label}${detail ? ` — ${detail}` : ''}`);
}

function warn(label, detail = '') {
  console.log(`WARN  ${label}${detail ? ` — ${detail}` : ''}`);
}

function fail(label, detail = '') {
  console.log(`FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
}

function findCfBin() {
  const candidates = [
    path.join('node_modules', '.bin', 'cf'),
    path.join(process.env.HOME || '', '.npm-global', 'bin', 'cf'),
    'cf',
  ];
  for (const bin of candidates) {
    try {
      const out = execFileSync(bin, ['--version'], { stdio: 'pipe', encoding: 'utf8' }).trim();
      return { bin, version: out };
    } catch {
      // try next candidate
    }
  }
  return null;
}

let hardFailures = 0;

// 1. Node.js version check (required for cf CLI + native .ts config stripping)
const [major, minor] = process.versions.node.split('.').map(Number);
if (major > MIN_NODE_MAJOR || (major === MIN_NODE_MAJOR && minor >= MIN_NODE_MINOR)) {
  ok('Node.js version', `v${process.versions.node}`);
} else {
  fail('Node.js version', `v${process.versions.node} (need >= ${MIN_NODE_MAJOR}.${MIN_NODE_MINOR})`);
  hardFailures += 1;
}

// 2. Required Cloudflare & build files
for (const file of ['cloudflare.config.ts', 'wrangler.config.ts', 'cloudflare/worker.js', 'dist/index.html']) {
  if (fs.existsSync(file)) {
    ok('File present', file);
  } else {
    fail('File missing', `${file} (run "npm run build" if dist/index.html is missing)`);
    hardFailures += 1;
  }
}

// 3. Syntax check on Worker entry
try {
  execFileSync(process.execPath, ['--check', 'cloudflare/worker.js'], { stdio: 'pipe' });
  ok('Worker syntax', 'cloudflare/worker.js parsed cleanly');
} catch (err) {
  fail('Worker syntax', err.stderr?.toString().trim() || err.message);
  hardFailures += 1;
}

// 4. cf CLI presence
const cfInfo = findCfBin();
if (cfInfo) {
  ok('cf CLI available', `${cfInfo.version} (${cfInfo.bin})`);
} else {
  fail('cf CLI missing', 'Install with: npm install --global cf');
  hardFailures += 1;
}

// 5. Cloudflare authentication status (never prints tokens)
let authenticated = false;
if (cfInfo) {
  const hasApiToken = Boolean(process.env.CLOUDFLARE_API_TOKEN);
  const hasAccountId = Boolean(process.env.CLOUDFLARE_ACCOUNT_ID);
  if (hasApiToken && hasAccountId) {
    authenticated = true;
    ok('Cloudflare auth (env)', 'CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are set');
  } else if (hasApiToken && !hasAccountId) {
    warn('Cloudflare auth (env)', 'CLOUDFLARE_API_TOKEN is set, but CLOUDFLARE_ACCOUNT_ID is missing');
  } else {
    try {
      const whoamiRaw = execFileSync(cfInfo.bin, ['auth', 'whoami'], { stdio: 'pipe', encoding: 'utf8' });
      const whoami = JSON.parse(whoamiRaw);
      if (whoami?.authenticated) {
        authenticated = true;
        ok('Cloudflare auth (CLI)', whoami.email || 'Authenticated session active');
      } else {
        warn('Cloudflare auth', 'Not logged in yet. Run: cf auth login');
      }
    } catch {
      warn('Cloudflare auth', 'Not logged in yet. Run: cf auth login');
    }
  }
}

// 6. Check ADMIN_KEY secret readiness (never prints the secret value)
const hasAdminEnv = Boolean(process.env.ADMIN_KEY);
const hasSecretsFile = fs.existsSync('.env.cf') || fs.existsSync('.dev.vars');
if (hasAdminEnv) {
  ok('ADMIN_KEY env', 'Present in current shell environment');
} else if (hasSecretsFile) {
  const fileUsed = fs.existsSync('.env.cf') ? '.env.cf' : '.dev.vars';
  const content = fs.readFileSync(fileUsed, 'utf8');
  if (/^\s*ADMIN_KEY\s*=\s*\S+/m.test(content)) {
    ok('ADMIN_KEY secrets file', `Found in ${fileUsed} (gitignored)`);
  } else {
    warn('ADMIN_KEY secrets file', `${fileUsed} exists but ADMIN_KEY is empty`);
  }
} else {
  warn(
    'ADMIN_KEY secret',
    'Not set locally. Set remotely after deploy with: cf workers secrets update ADMIN_KEY --worker lendloop --type secret_text --text "<your-key>"'
  );
}

// 7. Summary & next exact commands
console.log('');
if (hardFailures > 0) {
  console.log(`Preflight FAILED (${hardFailures} blocking issue${hardFailures === 1 ? '' : 's'}). Fix items above first.`);
  process.exit(1);
}

if (authenticated) {
  console.log('Environment READY for live Cloudflare deployment.');
  console.log('Next: npm run cf:check && npm run cf:deploy');
} else {
  console.log('Project READY. Only Cloudflare authentication (and ADMIN_KEY secret) remain:');
  console.log('  1. cf auth login');
  console.log('  2. npm run cf:deploy');
  console.log('  3. cf workers secrets update ADMIN_KEY --worker lendloop --type secret_text --text "<your-strong-passphrase>"');
  console.log('  4. BASE_URL=https://lendloop.<your-subdomain>.workers.dev ADMIN_KEY="<your-passphrase>" npm run test:race');
}
