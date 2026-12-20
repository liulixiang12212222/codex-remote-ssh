import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { renameSync, writeFileSync } from 'node:fs';
import { access, mkdtemp, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../package.json', import.meta.url));
const lockPath = path.join(packageRoot, '.dependency-install.lock');
const ownerName = 'owner-' + process.pid + '-' + randomUUID() + '.json';
const deadline = Date.now() + 300000;

function processExists(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}

async function dependenciesReady() {
  try {
    for (const name of ['@modelcontextprotocol/sdk/server/mcp.js', '@xterm/addon-fit', '@xterm/xterm', 'ssh2', 'zod']) {
      require.resolve(name);
    }
    // Loading the server-side packages also detects incomplete transitive installs.
    require('@modelcontextprotocol/sdk/server/mcp.js');
    require('@modelcontextprotocol/sdk/server/stdio.js');
    require('ssh2');
    require('zod');
    for (const asset of ['@xterm/xterm/lib/xterm.js', '@xterm/xterm/css/xterm.css', '@xterm/addon-fit/lib/addon-fit.js']) {
      await access(path.join(packageRoot, 'node_modules', asset));
    }
    return true;
  } catch { return false; }
}

async function removeOwnedLock(name) {
  await rm(path.join(lockPath, name + '.tmp'), { force: true });
  await rm(path.join(lockPath, name), { force: true });
  try { await rmdir(lockPath); }
  catch (error) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error; }
}

async function recoverStoppedInstaller() {
  let entries;
  try { entries = await readdir(lockPath); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  const owner = entries.find((name) => /^owner-[0-9]+-[0-9a-f-]+[.]json$/.test(name));
  if (!owner) return;
  const ownerPid = Number(owner.split('-')[1]);
  if (processExists(ownerPid)) return;
  let saved;
  try { saved = JSON.parse(await readFile(path.join(lockPath, owner), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if (processExists(saved.installerPid)) return;
  const reaper = 'owner-' + process.pid + '-' + randomUUID() + '.json';
  try { await rename(path.join(lockPath, owner), path.join(lockPath, reaper)); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  await rm(path.join(lockPath, owner + '.tmp'), { force: true });
  await removeOwnedLock(reaper);
}

async function acquireInstallLock() {
  // Publish a fully initialized owner record with one atomic directory rename.
  const candidate = await mkdtemp(path.join(packageRoot, '.dependency-install-'));
  await writeFile(path.join(candidate, ownerName), JSON.stringify({ pid: process.pid }));
  try {
    while (true) {
      try { await rename(candidate, lockPath); return; }
      catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
      }
      if (Date.now() >= deadline) throw new Error('Timed out waiting for another Remote SSH dependency installation.');
      await recoverStoppedInstaller();
      await delay(250);
    }
  } finally {
    await rm(path.join(candidate, ownerName), { force: true });
    await rmdir(candidate).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  }
}

async function installDependencies() {
  process.stderr.write('[codex-remote-ssh] Preparing dependencies for the first launch…\n');
  const windows = process.platform === 'win32';
  const executable = windows ? process.env.ComSpec || 'cmd.exe' : 'npm';
  const args = windows
    ? ['/d', '/s', '/c', 'npm ci --omit=dev --ignore-scripts --no-audit --no-fund']
    : ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'];
  const child = spawn(executable, args, { cwd: packageRoot, windowsHide: true, stdio: ['ignore', 2, 2] });
  let timeout;
  let timedOut = false;
  try {
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
      if (child.pid) {
        const pendingOwner = path.join(lockPath, ownerName + '.tmp');
        writeFileSync(pendingOwner, JSON.stringify({ pid: process.pid, installerPid: child.pid }));
        renameSync(pendingOwner, path.join(lockPath, ownerName));
      }
      timeout = setTimeout(() => {
        timedOut = true;
        if (windows && child.pid) {
          spawn('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        } else child.kill('SIGKILL');
      }, Math.min(240000, Math.max(1, deadline - Date.now())));
    });
    if (timedOut) throw new Error('Dependency installation timed out. Check the npm registry connection, then retry.');
    if (code !== 0) throw new Error('Dependency installation failed. Check that Node.js, npm and access to registry.npmjs.org are available, then retry.');
  } finally { clearTimeout(timeout); }
  if (!await dependenciesReady()) throw new Error('Dependency installation completed, but required Remote SSH packages or terminal assets are missing.');
}

try {
  await acquireInstallLock();
  try {
    if (!await dependenciesReady()) await installDependencies();
  } finally { await removeOwnedLock(ownerName); }
  await import('../src/server.js');
} catch (error) {
  process.stderr.write('[codex-remote-ssh] ' + error.message + '\n');
  process.exitCode = 1;
}
