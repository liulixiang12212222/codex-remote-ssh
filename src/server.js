import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shellQuote, resolveRemotePath } from './remote-utils.js';
import ssh2 from 'ssh2';

const pluginRoot = fileURLToPath(new URL('../', import.meta.url));
const helperSource = await readFile(new URL('./remote-helper.py', import.meta.url), 'utf8');
const sshExecutable = process.env.SSH_EXECUTABLE || 'ssh.exe';
const powershellExecutable = process.env.POWERSHELL_EXECUTABLE || 'powershell.exe';
const remotePython = process.env.REMOTE_PYTHON || 'python3';
const dataRoot = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || tmpdir(), 'AppData', 'Local');
const stateDirectory = path.join(dataRoot, 'Codex', 'Remote SSH');
const statePath = path.join(stateDirectory, 'state.json');
const configuredHosts = await discoverHosts();
const sshHosts = new Map();
let stateWriteQueue = Promise.resolve();
const initialState = await loadState();
if ([...initialState.hosts.values()].some((host) => typeof host.password === 'string')) await saveState(() => {});
mergeStoredHosts(await loadState());
const browserTokens = new Map();
const terminals = new Map();
const { Client } = ssh2;
const testedHostKeys = new Map();
const mcp = new McpServer({ name: 'codex-remote-ssh', version: '0.1.13' }, { capabilities: { tools: {}, resources: {}, experimental: { 'openai/settings': { readTool: 'settings.read', updateTool: 'settings.update' } } } });

mcp.registerResource('remote-workspace-panel', 'ui://remote-workspace/panel', {
  title: 'Remote SSH workspace',
  description: 'Browse the remote project bound to this conversation.',
  mimeType: 'text/html;profile=mcp-app',
}, async () => ({
  contents: [{ uri: 'ui://remote-workspace/panel', mimeType: 'text/html;profile=mcp-app', text: await readFile(path.join(pluginRoot, 'web', 'mcp-app.html'), 'utf8') }],
}));
mcp.registerResource('ssh-connection-manager', 'ui://remote-workspace/connections', {
  title: 'SSH connection manager',
  description: 'View, add, test, edit and delete saved SSH connections.',
  mimeType: 'text/html;profile=mcp-app',
}, async () => ({
  contents: [{
    uri: 'ui://remote-workspace/connections',
    mimeType: 'text/html;profile=mcp-app',
    text: await connectionManagerHtml(),
    _meta: { ui: { prefersBorder: false } },
  }],
}));
mcp.registerTool('remote_workspace', {
  title: 'Remote SSH workspace',
  description: 'Add and test SSH servers, then work with a remote project directory. Browse, edit, search and run commands. Use exec with stream:true while the workspace terminal is open to show command output live in the Remote SSH terminal. The editor checks open files for remote changes every two seconds. Each Codex conversation has its own remote directory binding.',
  inputSchema: {
    operation: z.string().describe('hosts, host.test, host.add, host.import, host.remove, directory.browse, state, workspace.open, workspace.bind, workspace.close, panel.open, directory.list, file.read, file.stat, file.write, search, exec, terminal.open, terminal.poll, terminal.command.poll, terminal.write, terminal.resize, terminal.close'),
    arguments: z.record(z.string(), z.unknown()).optional(),
  },
}, async ({ operation, arguments: args = {} }, extra) => {
  try {
    const thread = getThreadId(extra._meta) || 'settings';
    const result = await dispatch(operation, args, thread);
    const toolResult = { ...result, threadId: thread };
    return { content: [{ type: 'text', text: JSON.stringify(toolResult, null, 2) }], structuredContent: toolResult };
  } catch (error) {
    const detail = { code: error.code || 'REMOTE_ERROR', message: error.message || String(error) };
    if (error.currentSha256 !== undefined) detail.currentSha256 = error.currentSha256;
    return { content: [{ type: 'text', text: JSON.stringify(detail) }], structuredContent: { error: detail }, isError: true };
  }
});
const connectionSettingProperties = {
  alias: { type: 'string', title: 'SSH alias', maxLength: 64 },
  hostname: { type: 'string', title: 'Host' },
  port: { type: 'integer', title: 'Port', minimum: 1, maximum: 65535 },
  user: { type: 'string', title: 'Username' },
  authMode: { type: 'string', title: 'Authentication', description: 'Use a saved password for this endpoint, or enter a password in Manage SSH connections.', enum: ['key', 'agent', 'password'] },
  identityFile: { type: 'string', title: 'Private key path', description: 'A path on this computer. Private key contents are never stored.' },
  remoteRoot: { type: 'string', title: 'Default remote root', description: 'Starting directory on the remote host.' },
  proxyJump: { type: 'string', title: 'ProxyJump', description: 'Optional SSH config alias for a jump host.' },
};
const internalConnectionSettingsSchema = z.object({ originalAlias: z.string().optional(), connectionSource: z.enum(['ssh-config', 'manual']).optional() });
const connectionSettingsSchema = z.object({
  alias: z.string().max(64).optional(), hostname: z.string().optional(), port: z.number().int().min(1).max(65535).optional(),
  user: z.string().optional(), authMode: z.enum(['key', 'agent', 'password']).optional(), identityFile: z.string().optional(), password: z.string().max(1024).optional(),
  remoteRoot: z.string().optional(), proxyJump: z.string().optional(),
});
const settingsReadSchema = z.object({ schema: z.record(z.string(), z.unknown()), values: z.record(z.string(), z.unknown()), layout: z.array(z.unknown()).optional() });
mcp.registerTool('settings.read', { title: 'Read Remote SSH settings', inputSchema: {}, outputSchema: settingsReadSchema, annotations: { readOnlyHint: true } }, async () => {
  const { hosts, connectionSettings } = await loadState();
  mergeStoredHosts({ hosts });
  const saved = connectionSettings.originalAlias ? sshHosts.get(connectionSettings.originalAlias) : [...sshHosts.values()].find((host) => host.manual || host.imported);
  const defaults = saved ? { alias: saved.alias, hostname: saved.hostname, port: saved.port || 22, user: saved.user || '', authMode: saved.authMode || (saved.identityFile ? 'key' : 'agent'), identityFile: saved.identityFile || '', password: '', remoteRoot: saved.remoteRoot || '~', proxyJump: saved.proxyJump || '' } : { alias: '', hostname: '', port: 22, user: '', authMode: 'agent', identityFile: '', password: '', remoteRoot: '~', proxyJump: '' };
  const layout = [{ kind: 'group', title: 'SSH connection', items: [{ kind: 'tool', tool: 'connections.open', description: 'Manage SSH connection' }] }];
  const visibleValues = Object.fromEntries(Object.keys(connectionSettingProperties).map((key) => [key, saved?.imported && key !== 'remoteRoot' ? defaults[key] : connectionSettings[key] ?? defaults[key]]));
  return { content: [], structuredContent: { schema: { type: 'object', properties: {} }, values: visibleValues, layout } };
});
mcp.registerTool('settings.update', {
  title: 'Update Remote SSH settings', inputSchema: { set: connectionSettingsSchema.merge(internalConnectionSettingsSchema).refine((values) => Object.keys(values).length > 0, 'At least one setting must change.') },
  outputSchema: z.object({ values: z.record(z.string(), z.unknown()) }),
}, async ({ set }) => {
  let visibleValues;
  await saveState(async (state) => {
    const connectionSettings = state.connectionSettings || {};
    mergeStoredHosts(state);
    const saved = connectionSettings.originalAlias ? sshHosts.get(connectionSettings.originalAlias) : [...sshHosts.values()].find((host) => host.manual || host.imported);
    const defaults = saved ? { alias: saved.alias, hostname: saved.hostname, port: saved.port || 22, user: saved.user || '', authMode: saved.authMode || (saved.identityFile ? 'key' : 'agent'), identityFile: saved.identityFile || '', remoteRoot: saved.remoteRoot || '~', proxyJump: saved.proxyJump || '' } : { alias: '', hostname: '', port: 22, user: '', authMode: 'agent', identityFile: '', remoteRoot: '~', proxyJump: '' };
    const { password = '', ...setWithoutPassword } = set;
    const values = { ...defaults, ...connectionSettings, ...setWithoutPassword };
    const originalAlias = connectionSettings.originalAlias || defaults.alias;
    const source = connectionSettings.connectionSource || (saved?.imported ? 'ssh-config' : 'manual');
    const importedConfigurationUnchanged = ['hostname', 'port', 'user', 'authMode', 'identityFile', 'proxyJump'].every((key) => values[key] === defaults[key]);
    values.connectionSource = source === 'ssh-config' && values.alias === originalAlias && importedConfigurationUnchanged ? 'ssh-config' : 'manual';
    delete values.originalAlias;
    const storedValues = { ...values, originalAlias };
    const previousCredential = connectionSettings.protectedCredential || saved?.protectedCredential;
    const previousCredentialEndpoint = connectionSettings.credentialEndpoint || (saved ? { hostname: saved.hostname, port: saved.port || 22, user: saved.user || '' } : null);
    const currentCredentialEndpoint = { hostname: values.hostname || '', port: values.port || 22, user: values.user || '' };
    const sameCredentialEndpoint = previousCredentialEndpoint
      && previousCredentialEndpoint.hostname?.toLowerCase() === currentCredentialEndpoint.hostname.toLowerCase()
      && Number(previousCredentialEndpoint.port || 22) === Number(currentCredentialEndpoint.port)
      && (previousCredentialEndpoint.user || '') === currentCredentialEndpoint.user;
    if (values.authMode === 'password') {
      storedValues.protectedCredential = password ? await protectPassword(password) : sameCredentialEndpoint ? previousCredential : undefined;
      storedValues.credentialEndpoint = storedValues.protectedCredential ? (password ? currentCredentialEndpoint : previousCredentialEndpoint) : undefined;
      // Native settings sends partial updates while the user is filling the form.
      // Keep an existing credential when present and allow a new connection to be
      // completed before its password is entered. Testing and saving still require it.
      if (!storedValues.protectedCredential) delete storedValues.protectedCredential;
    } else {
      delete storedValues.protectedCredential;
      delete storedValues.credentialEndpoint;
    }
    delete storedValues.password;
    delete values.connectionSource;
    state.connectionSettings = storedValues;
    visibleValues = Object.fromEntries(Object.keys(connectionSettingProperties).map((key) => [key, values[key]]));
  });
  return { content: [], structuredContent: { values: visibleValues } };
});
mcp.registerTool('connections.test', { title: 'Test SSH connection', inputSchema: {}, outputSchema: z.object({ connected: z.boolean(), elapsedMs: z.number(), message: z.string() }) }, async () => {
  await stateWriteQueue;
  const { hosts, connectionSettings } = await loadState();
  mergeStoredHosts({ hosts });
  const saved = connectionSettings.originalAlias ? sshHosts.get(connectionSettings.originalAlias) : [...sshHosts.values()].find((host) => host.manual || host.imported);
  const connectionSource = connectionSettings.connectionSource || (saved?.imported && connectionSettings.alias === saved.alias ? 'ssh-config' : 'manual');
  const password = await resolveSettingsPassword(connectionSettings, saved);
  const candidate = saved?.imported && connectionSource === 'ssh-config' ? { ...saved, remoteRoot: connectionSettings.remoteRoot || saved.remoteRoot } : connectionSource === 'ssh-config' ? await resolveConnection({ sshConfigAlias: connectionSettings.alias, remoteRoot: connectionSettings.remoteRoot }) : await resolveConnection({ ...(saved || {}), ...connectionSettings, ...(password ? { password } : {}), ...(connectionSettings.originalAlias ? { replaceAlias: connectionSettings.originalAlias } : {}) });
  const result = publicConnectionTest(await testHostConnection(candidate));
  return { content: [{ type: 'text', text: result.connected ? 'SSH 连接成功。' : 'SSH 连接失败。' + result.message }], structuredContent: result };
});
mcp.registerTool('connections.save', { title: 'Save SSH connection', inputSchema: {}, outputSchema: z.object({ alias: z.string(), connected: z.boolean() }) }, async () => {
  await stateWriteQueue;
  const { hosts, connectionSettings } = await loadState();
  mergeStoredHosts({ hosts });
  const saved = connectionSettings.originalAlias ? sshHosts.get(connectionSettings.originalAlias) : [...sshHosts.values()].find((host) => host.manual || host.imported);
  const values = { ...(saved || {}), ...connectionSettings };
  const connectionSource = values.connectionSource || (saved?.imported && values.alias === saved.alias ? 'ssh-config' : 'manual');
  const replaceAlias = values.originalAlias || saved?.alias || '';
  const password = await resolveSettingsPassword(values, saved);
  const candidate = connectionSource === 'ssh-config'
    ? await resolveConnection({ sshConfigAlias: values.alias, remoteRoot: values.remoteRoot })
    : await resolveConnection({ ...(saved || {}), ...values, ...(password ? { password } : {}), ...(replaceAlias ? { replaceAlias } : {}) });
  const result = connectionSource === 'ssh-config'
    ? await dispatch('host.import', { alias: values.alias, remoteRoot: values.remoteRoot, preserveExisting: true }, 'settings')
    : await dispatch('host.add', { ...values, ...(password ? { password } : {}), ...(replaceAlias ? { replaceAlias } : {}) }, 'settings');
  return { content: [{ type: 'text', text: 'SSH connection tested and saved.' }], structuredContent: { alias: result.host.alias, connected: true } };
});
mcp.registerTool('connections.open', {
   title: 'Manage SSH connection', inputSchema: {},
  outputSchema: z.object({ ready: z.boolean() }),
  _meta: { ui: { resourceUri: 'ui://remote-workspace/connections' }, 'openai/outputTemplate': 'ui://remote-workspace/connections' },
}, async (_args, extra) => {
  return {
    content: [{ type: 'text', text: 'SSH connection manager opened.' }],
    structuredContent: { ready: true },
  };
});
mcp.registerTool('connections.manage', {
  title: 'Manage a saved SSH connection',
  inputSchema: { operation: z.enum(['hosts', 'host.test', 'host.add', 'host.import', 'host.remove']), arguments: z.record(z.string(), z.unknown()).optional() },
  _meta: { ui: { visibility: ['app'] } },
}, async ({ operation, arguments: args = {} }, extra) => {
  try {
    const result = await dispatch(operation, args, getThreadId(extra._meta) || 'settings');
    return { content: [], structuredContent: result };
  } catch (error) {
    return { content: [{ type: 'text', text: error.message || String(error) }], isError: true };
  }
});

async function connectionManagerHtml() {
  const [html, css, bridge, app] = await Promise.all(['index.html', 'style.css', 'mcp-bridge.js', 'app.js'].map((file) => readFile(path.join(pluginRoot, 'web', file), 'utf8')));
  return html
    .replace('<title>Codex Remote SSH</title>', '<title>SSH 连接管理</title>')
    .replace('<body data-view="workspace">', '<body class="connection-manager" data-view="connections">')
    .replace(/<header class="app-header">[\s\S]*?<\/header>/, '')
    .replace(/<div class="workspace-bar">[\s\S]*?<\/div>/, '')
    .replace(/<div id="notice"[\s\S]*?<\/div>/, '')
    .replace(/<main class="workspace-body">[\s\S]*?<\/main>/, '')
    .replace(/<section class="terminal-panel"[\s\S]*?<\/section>/, '')
    .replace(/<footer class="workspace-footer">[\s\S]*?<\/footer>/, '')
    .replace(/<dialog id="workspaceDialog"[\s\S]*?<\/dialog>/, '')
    .replace(/<dialog id="discardDialog"[\s\S]*?<\/dialog>/, '')
    .replace('<script src="/mcp-bridge.js" defer></script>', () => `<script>${bridge}</script>`)
    .replace(/    <link[^>]+href="\/vendor\/xterm.css">\r?\n/, '')
    .replace('<link rel="stylesheet" href="/style.css">', () => `<style>${css}</style>`)
    .replace(/    <script src="\/vendor\/[^"]+" defer><\/script>\r?\n/g, '')
    .replace('<script src="/app.js" defer></script>', '')
    .replace('</body>', () => `<script>${app}</script>\n</body>`);
}

async function resolveSettingsPassword(settings, saved) {
  if (typeof settings?.password === 'string' && settings.password) return settings.password;
  const credentialEndpoint = settings?.credentialEndpoint || (saved ? { hostname: saved.hostname, port: saved.port || 22, user: saved.user || '' } : null);
  const currentEndpoint = { hostname: settings?.hostname || saved?.hostname || '', port: settings?.port || saved?.port || 22, user: settings?.user || saved?.user || '' };
  const sameEndpoint = credentialEndpoint
    && credentialEndpoint.hostname?.toLowerCase() === currentEndpoint.hostname.toLowerCase()
    && Number(credentialEndpoint.port || 22) === Number(currentEndpoint.port)
    && (credentialEndpoint.user || '') === currentEndpoint.user;
  if (!sameEndpoint) return '';
  const credential = settings?.protectedCredential || saved?.protectedCredential;
  return credential ? unprotectPassword(credential) : '';
}

const panel = await startPanel();
await mcp.connect(new StdioServerTransport());

async function dispatch(operation, args, thread) {
  const { workspaces, bindings, hosts } = await loadState();
  mergeStoredHosts({ hosts });
  if (operation === 'hosts') return { hosts: [...sshHosts.values()].map(publicHost) };
  if (operation === 'host.test') return publicConnectionTest(await testHostConnection(await resolveConnection(args)));
  if (operation === 'host.import') {
    const alias = validateSshAlias(args.alias);
    const source = configuredHosts.get(alias);
    if (!source) throw new Error('SSH config alias was not found: ' + alias);
    if (sshHosts.get(alias)?.manual) throw new Error('A manually configured connection already uses this alias. Choose a different alias first.');
    const existingImported = sshHosts.get(alias);
    if (args.preserveExisting && existingImported?.imported) {
      const remoteRoot = validateRemoteRoot(args.remoteRoot || existingImported.remoteRoot || '~');
      const test = await testHostConnection(existingImported);
      if (!test.connected) throw Object.assign(new Error(test.message), { code: 'SSH_CONNECTION_FAILED' });
      const imported = { ...existingImported, remoteRoot };
      await saveState((state) => {
        state.hosts.set(alias, imported);
        state.connectionSettings = { alias, remoteRoot, originalAlias: alias };
      });
      sshHosts.set(alias, imported);
      return { host: publicHost(imported), connected: true, elapsedMs: test.elapsedMs, message: test.message };
    }
    const imported = { ...source, alias, imported: true, ...(source.identityFile ? { identityFile: expandIdentityPath(source.identityFile) } : {}), remoteRoot: validateRemoteRoot(args.remoteRoot || '~') };
    const test = await testHostConnection(imported);
    if (!test.connected) throw Object.assign(new Error(test.message), { code: 'SSH_CONNECTION_FAILED' });
    await saveState((state) => {
      const existing = state.hosts.get(alias);
      if (existing?.manual) throw new Error('A manually configured connection already uses this alias.');
      state.hosts.set(alias, imported);
      state.connectionSettings = {};
    });
    sshHosts.set(alias, imported);
    return { host: publicHost(imported), connected: true, elapsedMs: test.elapsedMs, message: test.message };
  }
  if (operation === 'host.remove') {
    const alias = validateSshAlias(args.alias);
    const existing = requireHost(alias);
    if (!existing.manual && !existing.imported) throw new Error('SSH config aliases cannot be removed from the local SSH configuration.');
    await saveState((state) => {
      state.hosts.delete(alias);
      for (const [thread, workspaceId] of state.bindings) {
        if (state.workspaces.get(workspaceId)?.host === alias) state.bindings.delete(thread);
      }
      state.connectionSettings = {};
    });
    sshHosts.delete(alias);
    if (configuredHosts.has(alias)) sshHosts.set(alias, configuredHosts.get(alias));
    return { removed: alias };
  }
  if (operation === 'host.add') {
  const host = await validateManualHost(args);
    const replaceAlias = args.replaceAlias ? validateSshAlias(args.replaceAlias) : '';
    const testedHostKey = takeTestedHostKey(host);
    if (!host.hostKey && testedHostKey) host.hostKey = testedHostKey;
    const test = await testHostConnection(host);
    if (!test.connected) throw Object.assign(new Error(test.message), { code: 'SSH_CONNECTION_FAILED' });
    const replaced = replaceAlias ? sshHosts.get(replaceAlias) : null;
    if (replaceAlias && (!replaced || (!replaced.manual && !replaced.imported))) throw new Error('The connection selected for replacement no longer exists.');
    const target = sshHosts.get(host.alias);
    if (host.authMode === 'password') {
      const savedCredential = host.protectedCredential;
      const previousHost = replaced || target;
      const savedHostKey = previousHost && sameSshEndpoint(previousHost, host) ? previousHost.hostKey : host.hostKey;
      const expectedHostKey = savedHostKey || testedHostKey;
      if (expectedHostKey && test.hostKey !== expectedHostKey) throw new Error('SSH host key changed. Refusing to save this connection.');
      host.hostKey = expectedHostKey || test.hostKey;
      host.protectedCredential = host.password ? await protectPassword(host.password) : savedCredential;
      if (!host.protectedCredential) throw new Error('Save an SSH password before using password authentication.');
      delete host.password;
    }
    if (target?.manual && host.alias !== replaceAlias) throw new Error('This alias is already used by another saved connection. Choose a different alias.');
    if (sshHosts.has(host.alias) && !sshHosts.get(host.alias).manual && !sshHosts.get(host.alias).imported) throw new Error('This alias already exists in your SSH config. Choose a different alias.');
    if (sshHosts.get(host.alias)?.imported && replaceAlias !== host.alias) throw new Error('This alias is imported from SSH config. Edit the imported connection or choose another alias.');
    await saveState((state) => {
      mergeStoredHosts(state);
      const owner = [...sshHosts.entries()].find(([alias, current]) => alias !== replaceAlias && current.manual && current.hostname.toLowerCase() === host.hostname.toLowerCase() && current.user === host.user && current.port === host.port && normalizedIdentityPath(current.identityFile) === normalizedIdentityPath(host.identityFile));
      if (owner && owner[0] !== host.alias) throw new Error('This server is already saved as ' + owner[0] + '.');
      if (replaceAlias) {
        state.hosts.delete(replaceAlias);
        for (const [id, workspace] of state.workspaces) {
          if (workspace.host === replaceAlias) state.workspaces.set(id, { ...workspace, host: host.alias, hostname: host.hostname });
        }
      }
      state.hosts.set(host.alias, host);
      state.connectionSettings = {};
    });
    if (replaceAlias) sshHosts.delete(replaceAlias);
    sshHosts.set(host.alias, host);
    return { host: publicHost(host), connected: true, elapsedMs: test.elapsedMs, message: test.message };
  }
  if (operation === 'directory.browse') { const host = requireHost(args.host); return remote(host, { operation: 'browse', path: args.path || host.remoteRoot || '.' }); }
  if (operation === 'state') {
    return { hosts: [...sshHosts.values()].map(publicHost), workspaces: [...workspaces.values()], binding: workspaces.get(bindings.get(thread)) || null, threadId: thread };
  }
  if (operation === 'workspace.open') {
    if (!args.host) throw new Error('Choose an SSH host and remote directory to open a workspace. To show the Remote SSH panel, use panel.open.');
    const host = requireHost(args.host);
    const directory = await remote(host, { operation: 'browse', path: args.path || host.remoteRoot || '.' });
    const workspace = { id: randomUUID(), host: host.alias, hostname: host.hostname, name: args.name || path.posix.basename(directory.path) || directory.path, root: directory.path, createdAt: new Date().toISOString() };
    await saveState((state) => { state.workspaces.set(workspace.id, workspace); state.bindings.set(thread, workspace.id); });
    closeThreadTerminals(thread);
    return workspace;
  }
  if (operation === 'workspace.bind') {
    const workspace = requireWorkspace(args.workspaceId, workspaces);
    await saveState((state) => state.bindings.set(thread, workspace.id));
    closeThreadTerminals(thread);
    return workspace;
  }
  if (operation === 'workspace.close') {
    await saveState((state) => state.bindings.delete(thread));
    closeThreadTerminals(thread);
    return { binding: null };
  }
  if (operation === 'panel.open') {
    const workspace = workspaces.get(bindings.get(thread));
    const token = randomBytes(32).toString('base64url');
    browserTokens.set(token, { thread, expiresAt: Date.now() + 8 * 60 * 60 * 1000 });
    const query = new URLSearchParams({ token, thread, workspace: workspace?.id || '' });
    return { url: 'http://127.0.0.1:' + panel.port + '/#' + query.toString(), expiresInSeconds: 28800 };
  }
  if (operation === 'directory.list') {
    const workspace = boundWorkspace(args, thread, workspaces, bindings);
    return remote(requireHost(workspace.host), { operation: 'list', root: workspace.root, path: args.path || '.' });
  }
  if (operation === 'file.read' || operation === 'file.write' || operation === 'file.stat' || operation === 'search') {
    const workspace = boundWorkspace(args, thread, workspaces, bindings);
    const request = { operation: operation === 'search' ? 'search' : operation === 'file.stat' ? 'stat' : operation.slice(5), root: workspace.root, path: args.path || '.' };
    if (operation === 'file.write') Object.assign(request, { content: args.content, expectedSha256: args.expectedSha256 });
    if ((operation === 'file.read' || operation === 'file.stat') && args.expectedSha256) request.expectedSha256 = args.expectedSha256;
    if (operation === 'search') request.query = args.query || '';
    return remote(requireHost(workspace.host), request);
  }
  if (operation === 'exec') {
    const workspace = boundWorkspace(args, thread, workspaces, bindings);
    const cwd = resolveRemotePath(args.cwd || '.', workspace.root, path.posix);
    const command = String(args.command || '');
    if (!command.trim()) throw new Error('command is required.');
    if (args.stream === true) return runCommandInTerminal(workspace, command, cwd, thread, clamp(args.timeoutMs, 120000, 1000, 3600000));
    const result = await runSsh(requireHost(workspace.host), 'cd -- ' + shellQuote(cwd) + ' && ( ' + command + ' )', clamp(args.timeoutMs, 120000, 1000, 3600000));
    return { cwd, ...result };
  }
  if (operation === 'terminal.open') return openTerminal(boundWorkspace(args, thread, workspaces, bindings), args, thread);
  if (operation === 'terminal.poll') return pollTerminal(requireTerminal(args.terminalId, thread), args.offset);
  if (operation === 'terminal.command.poll') return pollTerminalCommand(requireTerminal(args.terminalId, thread), args.commandId, args.offset);
  if (operation === 'terminal.write') return writeTerminal(requireTerminal(args.terminalId, thread), args.data);
  if (operation === 'terminal.resize') return resizeTerminal(requireTerminal(args.terminalId, thread), args.cols, args.rows);
  if (operation === 'terminal.close') {
    const terminal = requireTerminal(args.terminalId, thread);
    closeTerminal(terminal.id);
    return { closed: terminal.id };
  }
  throw new Error('Unknown remote workspace operation: ' + operation);
}

function getThreadId(metadata = {}) {
  for (const key of ['openai/threadId', 'openai/thread_id', 'codexThreadId', 'codex_thread_id', 'threadId', 'thread_id']) {
    if (typeof metadata[key] === 'string' && metadata[key].trim()) return metadata[key];
  }
  let turn = metadata['x-codex-turn-metadata'];
  if (typeof turn === 'string') { try { turn = JSON.parse(turn); } catch { turn = null; } }
  if (typeof turn?.thread_id === 'string' && turn.thread_id.trim()) return turn.thread_id;
  return typeof metadata.thread?.id === 'string' ? metadata.thread.id : null;
}
function requireHost(alias) {
  const value = sshHosts.get(String(alias || ''));
  if (!value) throw new Error('SSH alias was not found: ' + String(alias || ''));
  return value;
}
async function validateManualHost(args) {
  const alias = String(args.alias || '').trim();
  const hostname = String(args.hostname || '').trim();
  const user = String(args.user || '').trim();
  const port = args.port === undefined || args.port === null || args.port === '' ? 22 : Number(args.port);
  const identityFile = String(args.identityFile || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(alias)) throw new Error('Alias must start with a letter or number and contain only letters, numbers, dot, underscore or hyphen.');
  if (!hostname || hostname.length > 253 || !(/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(hostname) || /^[0-9A-Fa-f:]+$/.test(hostname))) throw new Error('Enter a valid host name or IP address.');
  if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(user)) throw new Error('Enter a valid SSH username.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Port must be between 1 and 65535.');
  if (identityFile.length > 1024 || /[\r\n\0]/.test(identityFile)) throw new Error('Enter a valid private key file path.');
  const authMode = ['agent', 'password'].includes(args.authMode) ? args.authMode : (!args.authMode && !identityFile ? 'agent' : 'key');
  if (authMode === 'key' && !identityFile) throw new Error('Enter a private key path, or select SSH agent authentication.');
  const password = typeof args.password === 'string' ? args.password : '';
  const requestedReplacement = args.replaceAlias ? validateSshAlias(args.replaceAlias) : '';
  const targetHost = sshHosts.get(alias);
  const replacementHost = requestedReplacement ? sshHosts.get(requestedReplacement) : null;
  const savedCredential = targetHost?.authMode === 'password' ? targetHost : replacementHost;
  const sameEndpoint = savedCredential && String(savedCredential.hostname || '').toLowerCase() === hostname.toLowerCase() && Number(savedCredential.port || 22) === port;
  const canReuseCredential = savedCredential?.authMode === 'password' && sameEndpoint && savedCredential.user === user && savedCredential.protectedCredential;
  if (authMode === 'password' && !password && !canReuseCredential) throw new Error('Enter the SSH password.');
  const storedPassword = password || (canReuseCredential ? await unprotectPassword(savedCredential.protectedCredential) : '');
  if (password.length > 1024 || /[\r\n\0]/.test(password)) throw new Error('Enter a valid SSH password.');
  if (authMode === 'password' && String(args.proxyJump || '').trim()) throw new Error('Password authentication currently does not support ProxyJump.');
  const remoteRoot = validateRemoteRoot(args.remoteRoot || '~');
  const proxyJump = String(args.proxyJump || '').trim();
  if (proxyJump && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(proxyJump)) throw new Error('Enter a valid SSH config alias for ProxyJump.');
  return { alias, hostname, user, port, authMode, ...(identityFile ? { identityFile } : {}), ...(authMode === 'password' ? { password: storedPassword } : {}), ...(sameEndpoint && savedCredential?.hostKey ? { hostKey: savedCredential.hostKey } : {}), remoteRoot, ...(proxyJump ? { proxyJump } : {}), manual: true };
}
function validateSshAlias(value) {
  const alias = String(value || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(alias)) throw new Error('Enter a valid SSH alias.');
  return alias;
}
function sameSshEndpoint(left, right) {
  return String(left.hostname || '').toLowerCase() === String(right.hostname || '').toLowerCase() && Number(left.port || 22) === Number(right.port || 22);
}
function testedHostKeyKey(host) { return String(host.hostname || '').toLowerCase() + ':' + Number(host.port || 22); }
function rememberTestedHostKey(host, hostKey) { if (hostKey) testedHostKeys.set(testedHostKeyKey(host), { hostKey, expiresAt: Date.now() + 120000 }); }
function takeTestedHostKey(host) {
  const key = testedHostKeyKey(host);
  const value = testedHostKeys.get(key);
  testedHostKeys.delete(key);
  return value && value.expiresAt >= Date.now() ? value.hostKey : '';
}
function validateRemoteRoot(value) {
  const remoteRoot = String(value || '~').trim();
  if (!remoteRoot || remoteRoot.length > 4096 || /[\r\n\0]/.test(remoteRoot)) throw new Error('Enter a valid remote root directory.');
  return remoteRoot;
}
async function resolveConnection(args) {
  if (args.sshConfigAlias) {
    const alias = validateSshAlias(args.sshConfigAlias);
    const host = configuredHosts.get(alias);
    if (!host) throw new Error('SSH config alias was not found: ' + alias);
    return { ...host, alias, useSshConfig: true, ...(args.remoteRoot ? { remoteRoot: validateRemoteRoot(args.remoteRoot) } : {}) };
  }
    const host = await validateManualHost(args);
  if (host.authMode === 'password' && !host.password && host.protectedCredential) {
    host.password = await unprotectPassword(host.protectedCredential);
  }
  return host;
}
function requireWorkspace(id, workspaces) {
  const value = workspaces.get(String(id || ''));
  if (!value) throw new Error('Remote workspace was not found.');
  return value;
}
function boundWorkspace(args, thread, workspaces, bindings) {
  const boundId = bindings.get(thread);
  if (args.workspaceId && args.workspaceId !== boundId) throw new Error('Workspace is not bound to this Codex conversation.');
  if (!boundId) throw new Error('Open a remote project directory first.');
  return requireWorkspace(boundId, workspaces);
}
function requireTerminal(id, thread) {
  const value = terminals.get(String(id || ''));
  if (!value || value.thread !== thread) throw new Error('Terminal does not belong to the current Codex conversation.');
  return value;
}
function clamp(value, fallback, min, max) { return Math.max(min, Math.min(max, Number(value) || fallback)); }

async function remote(host, request) {
  const source = Buffer.from(helperSource, 'utf8').toString('base64');
  const bootstrap = "import sys,base64;src=base64.b64decode(sys.stdin.buffer.readline());ns={'__name__':'remote_helper'};exec(compile(src,'remote-helper.py','exec'),ns);raise SystemExit(ns['main']())";
  const input = Buffer.from(source + '\n' + JSON.stringify(request) + '\n', 'utf8');
  const result = await runSsh(host, shellQuote(remotePython) + ' -c ' + shellQuote(bootstrap), 30000, input);
  let payload;
  try { payload = JSON.parse(result.stdout.trim()); } catch { throw new Error(result.stderr || 'Remote helper returned invalid JSON.'); }
  if (payload.error) {
    const error = new Error(payload.error.message);
    error.code = payload.error.code;
    error.currentSha256 = payload.error.currentSha256;
    throw error;
  }
  if (result.exitCode !== 0) throw new Error(result.stderr || 'Remote filesystem operation failed.');
  return payload.result;
}
async function testHostConnection(host) {
  const startedAt = Date.now();
  try {
    const result = await runSsh(host, 'printf codex-remote-ssh-ok', 15000);
    const connected = result.exitCode === 0 && result.stdout.includes('codex-remote-ssh-ok');
    if (host.authMode === 'password' && !host.hostKey && result.hostKey) rememberTestedHostKey(host, result.hostKey);
    return { connected, elapsedMs: Date.now() - startedAt, message: connected ? 'SSH connection succeeded.' : (result.stderr.trim().slice(0, 1000) || `SSH probe failed with exit code ${result.exitCode}.`), ...(result.hostKey ? { hostKey: result.hostKey } : {}) };
  } catch (error) {
    return { connected: false, elapsedMs: Date.now() - startedAt, message: String(error.message || error).slice(0, 1000) };
  }
}
function sshArguments(host, { pty = false } = {}) {
  const args = pty ? ['-tt', '-o', 'RequestTTY=force'] : ['-T'];
  args.push('-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10');
  if (host.manual || host.useSshConfig) {
    args.push('-o', 'StrictHostKeyChecking=accept-new');
    if (host.identityFile && host.authMode !== 'agent') args.push('-i', expandIdentityPath(host.identityFile));
    if (host.useSshConfig) {
      args.push('-p', String(host.port || 22));
      if (host.proxyJump) args.push('-J', host.proxyJump);
      args.push((host.user ? host.user + '@' : '') + host.hostname);
      return args;
    }
    args.push('-p', String(host.port));
    if (host.proxyJump) args.push('-J', host.proxyJump);
    args.push(host.user + '@' + host.hostname);
  } else {
    args.push(host.alias);
  }
  return args;
}
function expandIdentityPath(value) {
  if (value === '~') return process.env.USERPROFILE || value;
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(process.env.USERPROFILE || '', value.slice(2));
  return value;
}
function normalizedIdentityPath(value) {
  return value ? path.resolve(expandIdentityPath(value)) : '';
}

function runSsh(host, command, timeLimit, input = null) {
  if (host.authMode === 'password') return runPasswordSsh(host, command, timeLimit, input);
  return new Promise((resolve, reject) => {
    const child = spawn(sshExecutable, [...sshArguments(host), command], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const stdout = [], stderr = [];
    let stdoutBytes = 0, stderrBytes = 0;
    let truncated = false;
    let settled = false;
    const timer = setTimeout(() => { settled = true; child.kill(); reject(new Error('SSH operation timed out.')); }, timeLimit);
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => {
      const currentBytes = stream === child.stdout ? stdoutBytes : stderrBytes;
      if (currentBytes >= 4 * 1024 * 1024) { truncated = true; return; }
      const part = chunk.subarray(0, 4 * 1024 * 1024 - currentBytes);
      if (part.length < chunk.length) truncated = true;
      (stream === child.stdout ? stdout : stderr).push(part);
      if (stream === child.stdout) stdoutBytes += part.length; else stderrBytes += part.length;
    });
    child.once('error', (error) => { clearTimeout(timer); if (!settled) { settled = true; reject(error); } });
    child.once('close', (code) => { clearTimeout(timer); if (!settled) { settled = true; resolve({ exitCode: code ?? -1, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8'), truncated }); } });
    child.stdin.on('error', (error) => { if (error.code !== 'EPIPE' && !settled) { settled = true; clearTimeout(timer); reject(error); } });
    child.stdin.end(input || undefined);
  });
}
async function runPasswordSsh(host, command, timeLimit, input) {
  const password = host.password || await unprotectPassword(host.protectedCredential);
  const client = await connectPasswordHost(host, password);
  return new Promise((resolve, reject) => {
    const stdout = [], stderr = []; let stdoutBytes = 0, stderrBytes = 0, settled = false;
    const timer = setTimeout(() => finish(new Error('SSH operation timed out.')), timeLimit);
    const finish = (error, result) => { if (settled) return; settled = true; clearTimeout(timer); client.end(); error ? reject(error) : resolve(result); };
    client.once('error', finish);
    client.exec(command, (error, channel) => {
      if (error) return finish(error);
      channel.on('data', (chunk) => { if (stdoutBytes < 4 * 1024 * 1024) { const part = chunk.subarray(0, 4 * 1024 * 1024 - stdoutBytes); stdout.push(part); stdoutBytes += part.length; } });
      channel.stderr.on('data', (chunk) => { if (stderrBytes < 4 * 1024 * 1024) { const part = chunk.subarray(0, 4 * 1024 * 1024 - stderrBytes); stderr.push(part); stderrBytes += part.length; } });
      channel.once('close', (code) => finish(null, { exitCode: code ?? -1, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8'), hostKey: client.__hostKey }));
      channel.end(input || undefined);
    });
  });
}
function connectPasswordHost(host, password) {
  return new Promise((resolve, reject) => {
    const client = new Client(); let acceptedHostKey = '';
    let settled = false;
    const timer = setTimeout(() => finish(new Error('SSH connection timed out.')), 12000);
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) { client.end(); reject(error); }
      else { client.__hostKey = acceptedHostKey; resolve(client); }
    };
    client.once('ready', () => finish(null));
    client.once('error', (error) => finish(error));
    client.once('close', () => { if (!settled) finish(new Error('SSH connection closed before authentication completed.')); });
    client.connect({ host: host.hostname, port: host.port, username: host.user, password, readyTimeout: 10000, hostVerifier(key) {
      const fingerprint = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
      if (host.hostKey && host.hostKey !== fingerprint) return false;
      acceptedHostKey = fingerprint; return true;
    } });
  });
}
function publicHost(host) { const { password, protectedCredential, hostKey, ...visible } = host; return { ...visible, passwordSaved: Boolean(protectedCredential) }; }
function publicConnectionTest(result) { const { hostKey, ...visible } = result; return visible; }
function runPowerShell(script, input) {
  return new Promise((resolve, reject) => {
    const encodedScript = Buffer.from(script, 'utf16le').toString('base64');
    const child = spawn(powershellExecutable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodedScript], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const stdout = [], stderr = []; let outputBytes = 0;
    let settled = false;
    const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(value); };
    const timer = setTimeout(() => { child.kill(); finish(new Error('Windows credential protection timed out.')); }, 10000);
    child.stdout.on('data', (chunk) => { outputBytes += chunk.length; if (outputBytes <= 65536) stdout.push(chunk); });
    child.stderr.on('data', (chunk) => { outputBytes += chunk.length; if (outputBytes <= 65536) stderr.push(chunk); });
    child.once('error', (error) => finish(error));
    child.once('close', (code) => { const value = Buffer.concat(stdout).toString('utf8').trim(); if (code === 0 && value) finish(null, value); else finish(new Error('Windows could not protect the SSH password. ' + Buffer.concat(stderr).toString('utf8').slice(0, 300))); });
    if (typeof input !== 'string' || Buffer.byteLength(input, 'utf8') > 65536) {
      child.kill();
      finish(new Error('Windows credential input exceeds 64 KiB.'));
      return;
    }
    const inputBuffer = Buffer.from(input + '\n', 'utf8'); child.stdin.end(inputBuffer, () => inputBuffer.fill(0));
  });
}
async function protectPassword(password) {
  if (typeof password !== 'string' || password.length === 0 || Buffer.byteLength(password, 'utf8') > 1024 || /[\r\n\0]/.test(password)) throw new Error('Enter a valid SSH password.');
  const script = 'Add-Type -AssemblyName System.Security; $line = [Console]::In.ReadLine(); $bytes = [Convert]::FromBase64String($line); try { $protected = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($protected)) } finally { [Array]::Clear($bytes, 0, $bytes.Length) }';
  const passwordBytes = Buffer.from(password, 'utf8');
  try { return { version: 1, value: await runPowerShell(script, passwordBytes.toString('base64')) }; }
  finally { passwordBytes.fill(0); }
}
async function unprotectPassword(credential) {
  if (credential?.version !== 1 || typeof credential.value !== 'string' || credential.value.length > 16384) throw new Error('Saved SSH password credential is invalid.');
  const script = 'Add-Type -AssemblyName System.Security; $line = [Console]::In.ReadLine(); $protected = [Convert]::FromBase64String($line); $bytes = [Security.Cryptography.ProtectedData]::Unprotect($protected, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser); try { [Console]::Out.Write([Convert]::ToBase64String($bytes)) } finally { [Array]::Clear($bytes, 0, $bytes.Length); [Array]::Clear($protected, 0, $protected.Length) }';
  const clearBytes = Buffer.from(await runPowerShell(script, credential.value), 'base64');
  try { return clearBytes.toString('utf8'); } finally { clearBytes.fill(0); }
}

async function discoverHosts() {
  const aliases = new Set();
  await readHostAliases(path.join(process.env.USERPROFILE || '', '.ssh', 'config'), aliases, new Set());
  const result = new Map();
  for (const alias of aliases) {
    try {
      const output = await runLocalSsh(['-G', alias], 8000);
      const config = new Map(output.split(/\r?\n/).map((line) => line.trim().split(/\s+/, 2)).filter((parts) => parts.length === 2));
      if (config.has('hostname') && config.has('user')) result.set(alias, { alias, hostname: config.get('hostname'), user: config.get('user'), port: Number(config.get('port')) || 22, identityFile: config.get('identityfile'), proxyJump: config.get('proxyjump') === 'none' ? '' : config.get('proxyjump'), remoteRoot: '~' });
    } catch { /* ssh -G filters aliases disabled by local SSH configuration. */ }
  }
  return result;
}
async function readHostAliases(file, aliases, ancestors) {
  let text;
  try { text = await readFile(file, 'utf8'); } catch { return; }
  const real = await realpath(file).catch(() => file);
  if (ancestors.has(real)) return;
  ancestors.add(real);
  for (const line of text.split(/\r?\n/)) {
    const value = line.replace(/#.*$/, '').trim();
    const include = /^Include\s+(.+)$/i.exec(value);
    if (include) {
      for (const pattern of include[1].split(/\s+/)) {
        const expanded = pattern.replace(/^~(?=$|[/\\])/, process.env.USERPROFILE || '');
        for (const target of await expandGlob(path.resolve(path.dirname(file), expanded))) await readHostAliases(target, aliases, ancestors);
      }
      continue;
    }
    const host = /^Host\s+(.+)$/i.exec(value);
    if (host) for (const alias of host[1].split(/\s+/)) if (!/[*!?]/.test(alias)) aliases.add(alias);
  }
  ancestors.delete(real);
}
async function expandGlob(pattern) {
  const wildcard = pattern.search(/[?*[]/);
  if (wildcard < 0) return existsSync(pattern) ? [pattern] : [];
  const separator = pattern.slice(0, wildcard).lastIndexOf(path.sep);
  const base = pattern.slice(0, separator + 1) || path.parse(pattern).root;
  const suffix = pattern.slice(base.length).replace(/[.+^{}()|\\$]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  const matcher = new RegExp('^' + suffix + '$', process.platform === 'win32' ? 'i' : '');
  const found = [];
  async function visit(directory, prefix = '') {
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const relative = prefix ? prefix + '/' + entry.name : entry.name;
      if (matcher.test(relative)) found.push(path.join(base, relative));
      if (entry.isDirectory()) await visit(path.join(directory, entry.name), relative);
    }
  }
  await visit(base);
  return found;
}
function runLocalSsh(args, timeLimit) {
  return new Promise((resolve, reject) => {
    const child = spawn(sshExecutable, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks = [];
    const timer = setTimeout(() => { child.kill(); reject(new Error('ssh -G timed out.')); }, timeLimit);
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('close', (code) => { clearTimeout(timer); code === 0 ? resolve(Buffer.concat(chunks).toString('utf8')) : reject(new Error('ssh -G failed.')); });
  });
}
async function loadState() {
  let source;
  try {
    source = await readFile(statePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { workspaces: new Map(), bindings: new Map(), hosts: new Map(), connectionSettings: {} };
    throw error;
  }
  const value = JSON.parse(source);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Remote SSH state must be an object.');
  const state = {};
  for (const key of ['workspaces', 'bindings', 'hosts']) {
    const entries = value[key] === undefined ? [] : value[key];
    if (!Array.isArray(entries) || entries.some((entry) => !Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string')) throw new Error('Remote SSH state contains invalid ' + key + '.');
    state[key] = new Map(entries);
  }
  state.connectionSettings = value.connectionSettings && typeof value.connectionSettings === 'object' && !Array.isArray(value.connectionSettings) ? value.connectionSettings : {};
  return state;
}
function mergeStoredHosts(state) {
  sshHosts.clear();
  for (const [alias, host] of configuredHosts) sshHosts.set(alias, host);
  for (const [alias, host] of state.hosts) sshHosts.set(alias, host);
}
function saveState(update) {
  const operation = stateWriteQueue.catch(() => {}).then(() => writeState(update));
  stateWriteQueue = operation.then(() => {}, () => {});
  return operation;
}
async function writeState(update) {
  await mkdir(stateDirectory, { recursive: true });
  const lockPath = statePath + '.lock';
  const instanceId = randomUUID();
  const candidatePath = lockPath + '.' + process.pid + '.' + instanceId;
  const ownerName = 'owner-' + process.pid + '-' + instanceId + '.json';
  const temporary = statePath + '.' + process.pid + '.' + instanceId + '.tmp';
  let candidateCreated = false;
  let locked = false;
  const deadline = Date.now() + 30000;
  try {
    await mkdir(candidatePath);
    candidateCreated = true;
    await writeFile(path.join(candidatePath, ownerName), JSON.stringify({ pid: process.pid, createdAt: Date.now() }), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    while (!locked) {
      try {
        await rename(candidatePath, lockPath);
        locked = true;
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code)) throw error;
        await recoverStaleStateLock(lockPath);
        if (Date.now() >= deadline) throw new Error('Timed out waiting for the shared state lock.');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    const current = await loadState();
    await update(current);
    const hosts = [];
    for (const [alias, host] of current.hosts) {
      const safeHost = { ...host };
      if (typeof safeHost.password === 'string') {
        safeHost.protectedCredential ||= await protectPassword(safeHost.password);
        delete safeHost.password;
      }
      current.hosts.set(alias, safeHost);
      hosts.push([alias, safeHost]);
    }
    await writeFile(temporary, JSON.stringify({ workspaces: [...current.workspaces], bindings: [...current.bindings], hosts, connectionSettings: current.connectionSettings || {} }, null, 2), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await rename(temporary, statePath);
  } finally {
    if (locked) await releaseStateLock(lockPath, ownerName);
    if (candidateCreated) await rm(candidatePath, { recursive: true, force: true });
    await rm(temporary, { force: true });
  }
}
async function recoverStaleStateLock(lockPath) {
  let entries;
  try {
    entries = await readdir(lockPath);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  if (entries.length === 1) {
    const ownerName = entries[0];
    const ownerMatch = /^owner-([0-9]+)-[0-9a-f-]+[.]json$/.exec(ownerName);
    if (!ownerMatch) return;
    const ownerPid = Number(ownerMatch[1]);
    let owner;
    try {
      owner = JSON.parse(await readFile(path.join(lockPath, ownerName), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return;
      if (!(error instanceof SyntaxError)) throw error;
    }
    if (owner && owner.pid !== ownerPid) return;
    const lockInfo = await stat(lockPath).catch(() => null);
    const createdAt = Number(owner?.createdAt) || lockInfo?.mtimeMs;
    if (isProcessAlive(ownerPid) || !createdAt || Date.now() - createdAt < 120000) return;
    const reaperName = 'owner-' + process.pid + '-' + randomUUID() + '.json';
    try {
      await rename(path.join(lockPath, ownerName), path.join(lockPath, reaperName));
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    await releaseStateLock(lockPath, reaperName);
  } else if (entries.length === 0) {
    await removeEmptyStateLock(lockPath);
  }
}
async function releaseStateLock(lockPath, ownerName) {
  await rm(path.join(lockPath, ownerName), { force: true });
  await removeEmptyStateLock(lockPath);
}
async function removeEmptyStateLock(lockPath) {
  try { await rmdir(lockPath); }
  catch (error) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error; }
}
function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}
async function startPanel() {
  const web = createServer(async (request, response) => {
    try {
      const url = new URL(request.url || '/', 'http://127.0.0.1');
      const assets = {
        '/app.js': ['web/app.js', 'text/javascript'], '/mcp-bridge.js': ['web/mcp-bridge.js', 'text/javascript'], '/style.css': ['web/style.css', 'text/css'],
        '/vendor/xterm.js': ['node_modules/@xterm/xterm/lib/xterm.js', 'text/javascript'],
        '/vendor/xterm.css': ['node_modules/@xterm/xterm/css/xterm.css', 'text/css'],
      '/vendor/addon-fit.js': ['node_modules/@xterm/addon-fit/lib/addon-fit.js', 'text/javascript'],
      };
      if (assets[url.pathname]) {
        const [file, mime] = assets[url.pathname];
        response.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        response.end(await readFile(path.join(pluginRoot, file)));
        return;
      }
      if (url.pathname === '/api/state' && request.method === 'GET') {
        const grant = requireBrowserToken(request, url.searchParams.get('threadId'));
        const state = await loadState();
        mergeStoredHosts(state);
        const binding = state.workspaces.get(state.bindings.get(grant.thread)) || null;
        responseJson(response, 200, { hosts: [...sshHosts.values()].map(publicHost), workspaces: [...state.workspaces.values()], binding, threadId: grant.thread });
        return;
      }
      if (url.pathname === '/api/call' && request.method === 'POST') {
        const grant = requireBrowserToken(request);
        const payload = JSON.parse(await readRequestBody(request));
        if (payload.threadId && payload.threadId !== grant.thread) throw new Error('Panel belongs to a different Codex conversation.');
        const result = await dispatch(payload.method, payload.params || {}, grant.thread);
        responseJson(response, 200, { result });
        return;
      }
      if (url.pathname !== '/') { responseJson(response, 404, { error: { message: 'Not found.' } }); return; }
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; font-src 'self' data; img-src 'self' data; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" });
      response.end(await readFile(path.join(pluginRoot, 'web', 'index.html')));
    } catch (error) {
      responseJson(response, error.message.includes('expired') ? 401 : 400, { error: { code: error.code || 'REMOTE_ERROR', message: error.message || String(error), currentSha256: error.currentSha256 } });
    }
  });
  web.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { web.once('listening', resolve); web.once('error', reject); });
  return { address: '127.0.0.1', port: web.address().port };
}
function requireBrowserToken(request, threadId = null) {
  const authorization = request.headers.authorization || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  const grant = browserTokens.get(token);
  if (!grant || grant.expiresAt < Date.now()) throw new Error('Workspace panel link expired. Open a new panel from Codex.');
  if (threadId && threadId !== grant.thread) throw new Error('Panel belongs to another Codex conversation.');
  return grant;
}
function responseJson(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(JSON.stringify(value));
}
function readRequestBody(request) {
  return new Promise((resolve, reject) => {
    let value = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => { value += chunk; if (value.length > 4 * 1024 * 1024) reject(new Error('Request exceeds 4 MiB.')); });
    request.once('end', () => resolve(value));
    request.once('error', reject);
  });
}
async function openTerminal(workspace, args, thread) {
  const cols = clamp(args.cols, 100, 20, 500), rows = clamp(args.rows, 30, 5, 200);
  const cwd = resolveRemotePath(args.cwd || '.', workspace.root, path.posix);
  const command = 'cd -- ' + shellQuote(cwd) + ' && stty cols ' + cols + ' rows ' + rows + ' 2>/dev/null; exec ' + shellQuote(process.env.REMOTE_SHELL || 'bash') + ' -l';
  const host = requireHost(workspace.host);
  if (host.authMode === 'password') return openPasswordTerminal(host, command, workspace, thread, cols, rows);
  const child = spawn(sshExecutable, [...sshArguments(host, { pty: true }), command], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const terminal = { id: randomUUID(), thread, workspaceId: workspace.id, child, chunks: [], bytes: 0, offset: 0, exitCode: null, commands: new Map(), activeCommand: null };
  child.stdout.on('data', (chunk) => appendTerminal(terminal, chunk));
  child.stderr.on('data', (chunk) => appendTerminal(terminal, chunk));
  child.once('close', (code) => { if (terminal.exitCode === null) terminal.exitCode = code ?? -1; });
  child.once('error', (error) => { appendTerminal(terminal, Buffer.from('\\r\\n[ssh error] ' + error.message)); terminal.exitCode = -1; });
  terminals.set(terminal.id, terminal);
  return { id: terminal.id, cols, rows, offset: terminal.offset };
}
async function openPasswordTerminal(host, command, workspace, thread, cols, rows) {
  const password = host.password || await unprotectPassword(host.protectedCredential);
  const client = await connectPasswordHost(host, password);
  let channel;
  try {
    channel = await new Promise((resolve, reject) => client.shell({ term: 'xterm-256color', cols, rows }, (error, stream) => error ? reject(error) : resolve(stream)));
  } catch (error) {
    client.end();
    throw error;
  }
  channel.write(command + '\n');
  const terminal = { id: randomUUID(), thread, workspaceId: workspace.id, client, child: channel, passwordChannel: channel, chunks: [], bytes: 0, offset: 0, exitCode: null, commands: new Map(), activeCommand: null };
  channel.on('data', (chunk) => appendTerminal(terminal, chunk));
  channel.once('close', () => { if (terminal.exitCode === null) terminal.exitCode = 0; client.end(); });
  client.once('error', (error) => { appendTerminal(terminal, Buffer.from('\r\n[ssh error] ' + error.message)); terminal.exitCode = -1; client.end(); });
  terminals.set(terminal.id, terminal);
  return { id: terminal.id, cols, rows, offset: terminal.offset };
}
function appendTerminal(terminal, value) {
  const bytes = Buffer.from(value);
  terminal.chunks.push({ offset: terminal.offset, bytes });
  terminal.offset += bytes.length;
  terminal.bytes += bytes.length;
  while (terminal.bytes > 1024 * 1024) terminal.bytes -= terminal.chunks.shift().bytes.length;
  const command = terminal.activeCommand;
  if (!command || command.done) return;
  command.pending += command.decoder.decode(bytes, { stream: true });
  const markerIndex = command.pending.indexOf(command.markerPrefix);
  if (markerIndex >= 0) {
    const completion = command.pending.slice(markerIndex + command.markerPrefix.length).match(/^(-?\d+)\x07/);
    if (completion) {
      command.output += command.pending.slice(0, markerIndex);
      command.pending = '';
      finishTerminalCommand(terminal, command, Number(completion[1]));
      return;
    }
  }
  const safeLength = Math.max(0, command.pending.length - command.markerPrefix.length - 16);
  command.output += command.pending.slice(0, safeLength);
  command.pending = command.pending.slice(safeLength);
  trimCommandOutput(command);
}
function trimCommandOutput(command) {
  if (command.output.length <= 1024 * 1024) return;
  const removed = command.output.length - 1024 * 1024;
  command.output = command.output.slice(removed);
  command.outputBase += removed;
  command.truncated = true;
}
function pollTerminal(terminal, cursorValue) {
  const cursor = Number(cursorValue) || 0;
  const oldest = terminal.chunks[0]?.offset ?? terminal.offset;
  if (cursor < oldest) throw new Error('Terminal output buffer expired. Reconnect the terminal.');
  const chunks = terminal.chunks.filter((item) => item.offset + item.bytes.length > cursor).map((item) => item.bytes.subarray(Math.max(0, cursor - item.offset)));
  return { data: Buffer.concat(chunks).toString('base64'), offset: terminal.offset, exited: terminal.exitCode !== null, exitCode: terminal.exitCode };
}
function startTerminalCommand(terminal, commandText, cwd, timeoutMs) {
  if (terminal.activeCommand) throw new Error('A live command is already running in this terminal. Poll it until it finishes before starting another command.');
  const commandId = randomUUID().replaceAll('-', '');
  const markerPrefix = String.fromCharCode(27) + ']777;codex-remote-ssh;' + commandId + ';';
  const command = { id: commandId, markerPrefix, decoder: new TextDecoder(), output: '', pending: '', outputBase: 0, delivered: 0, done: false, exitCode: null, truncated: false, error: '', timeout: null };
  terminal.commands.set(commandId, command);
  terminal.activeCommand = command;
  for (const [id, prior] of terminal.commands) if (terminal.commands.size > 16 && prior.done) terminal.commands.delete(id);
  const format = '\\033]777;codex-remote-ssh;' + commandId + ';%s\\a';
  const script = 'cd -- ' + shellQuote(cwd) + ' && { ' + commandText + '; }; __codex_remote_exit=$?; printf ' + shellQuote(format) + ' "$__codex_remote_exit"\\n';
  writeTerminal(terminal, Buffer.from(script + '\n').toString('base64'));
  command.timeout = setTimeout(() => terminateTimedOutCommand(terminal, command), timeoutMs);
  return { streamed: true, terminalId: terminal.id, commandId, cwd };
}
function runCommandInTerminal(workspace, command, cwd, thread, timeoutMs) {
  const terminal = [...terminals.values()].filter((item) => item.thread === thread && item.workspaceId === workspace.id && item.exitCode === null).at(-1);
  if (!terminal) throw new Error('Start the Remote SSH terminal for this workspace before requesting live command output.');
  return startTerminalCommand(terminal, command, cwd, timeoutMs);
}
function pollTerminalCommand(terminal, commandId, offsetValue) {
  const command = terminal.commands.get(String(commandId || ''));
  if (!command) throw new Error('Live command was not found. Start it again from the active Remote SSH terminal.');
  const offset = Math.max(0, Number(offsetValue) || 0);
  if (terminal.exitCode !== null && !command.done) {
    finishTerminalCommand(terminal, command, -1, 'Remote terminal closed before the command completion marker arrived.');
  }
  const cursor = Math.max(command.delivered, command.outputBase);
  const pending = command.output.slice(cursor - command.outputBase);
  const markerStart = pending.indexOf(command.markerPrefix);
  const safeEnd = markerStart >= 0 ? cursor + markerStart : command.outputBase + command.output.length;
  const output = command.output.slice(cursor - command.outputBase, safeEnd - command.outputBase);
  command.delivered = safeEnd;
  const result = { commandId: command.id, output, offset: safeEnd, done: command.done, truncated: command.truncated || command.outputBase > 0 };
  if (command.done) result.exitCode = command.exitCode;
  if (command.error) result.error = command.error;
  return result;
}
function finishTerminalCommand(terminal, command, exitCode, error = '') {
  if (command.done) return;
  command.output += command.pending + command.decoder.decode();
  command.pending = '';
  command.done = true;
  command.exitCode = exitCode;
  command.error = error;
  clearTimeout(command.timeout);
  if (terminal.activeCommand === command) terminal.activeCommand = null;
  trimCommandOutput(command);
}
function terminateTimedOutCommand(terminal, command) {
  if (command.done) return;
  finishTerminalCommand(terminal, command, -1, 'Remote command timed out. The SSH terminal was disconnected.');
  terminal.exitCode = -1;
  if (terminal.passwordChannel) terminal.passwordChannel.close();
  else terminal.child.kill();
  terminal.client?.end();
}
function writeTerminal(terminal, value) {
  if (typeof value !== 'string' || value.length > 256 * 1024) throw new Error('Terminal input exceeds 256 KiB.');
  if (terminal.exitCode !== null || (!terminal.passwordChannel && !terminal.child.stdin.writable)) throw new Error('Terminal has exited.');
  const data = Buffer.from(value, 'base64');
  terminal.passwordChannel ? terminal.passwordChannel.write(data) : terminal.child.stdin.write(data);
  return { written: data.length };
}
function resizeTerminal(terminal, cols, rows) {
  const width = clamp(cols, 100, 20, 500), height = clamp(rows, 30, 5, 200);
  if (terminal.passwordChannel) terminal.passwordChannel.setWindow(height, width, 0, 0);
  return { cols: width, rows: height, resizeSupported: Boolean(terminal.passwordChannel) };
}
function closeTerminal(id) { const terminal = terminals.get(id); if (terminal) { terminals.delete(id); if (terminal.passwordChannel) terminal.passwordChannel.close(); else if (terminal.child.close) terminal.child.close(); else terminal.child.kill(); terminal.client?.end(); } }
function closeThreadTerminals(thread) { for (const [id, terminal] of terminals) if (terminal.thread === thread) closeTerminal(id); }
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
function shutdown() { for (const id of terminals.keys()) closeTerminal(id); void mcp.close().finally(() => process.exit(0)); }


