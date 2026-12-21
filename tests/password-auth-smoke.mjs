import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import ssh2 from 'ssh2';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverPath = path.join(packageRoot, 'src', 'server.js');
const browserPath = process.env.PROGRAMFILES_X86
  ? path.join(process.env.PROGRAMFILES_X86, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
  : 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const browserProfile = await mkdtemp(path.join(tmpdir(), 'codex-remote-ssh-browser-smoke-'));
const isolatedRoot = await mkdtemp(path.join(tmpdir(), 'codex-remote-ssh-password-smoke-'));
const userProfile = path.join(isolatedRoot, 'profile');
const clearPassword = 'synthetic-password-for-integration-test';
const replacementPassword = 'synthetic-replacement-password';
const username = 'tester';
const replacementUsername = 'tester2';
const threadId = 'password-integration-test';
const initialAlias = 'synthetic-password-host';
const nativeAlias = 'synthetic-native-settings-host';
const renamedAlias = 'synthetic-password-renamed';
const failedAlias = 'synthetic-password-failed';
const { Server: SshServer } = ssh2;
const authAttempts = [];
const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
});

const sshServer = new SshServer({ hostKeys: [privateKey] }, (connection) => {
  connection.on('error', (error) => {
    if (error.code !== 'ECONNRESET') throw error;
  });
  connection.on('authentication', (context) => {
    authAttempts.push({ method: context.method, username: context.username, password: context.password });
    const expectedPassword = context.username === username ? clearPassword : context.username === replacementUsername ? replacementPassword : null;
    if (context.method === 'password' && expectedPassword !== null && context.password === expectedPassword) context.accept();
    else context.reject();
  });
  connection.on('ready', () => {
    connection.on('session', (acceptSession) => {
      const session = acceptSession();
      session.on('pty', (acceptPty) => acceptPty());
      session.on('exec', (acceptExec, rejectExec, info) => {
        const channel = acceptExec();
        if (!info.command) return rejectExec();
        channel.exit(0);
        channel.end(info.command.includes('python3')
          ? JSON.stringify({ result: { path: '/tmp', parent: null, entries: [] } })
          : 'codex-remote-ssh-ok');
      });
      session.on('shell', (acceptShell) => {
        const channel = acceptShell();
        channel.write('terminal-ready\r\n');
        let buffered = '';
        channel.on('data', (chunk) => {
          buffered += chunk.toString('utf8');
          const lines = buffered.split('\n');
          buffered = lines.pop() || '';
          for (const line of lines) {
            if (line.includes('codex-remote-ssh;')) {
              if (line.includes('timeout-smoke')) {
                channel.write('waiting-for-timeout\r\n');
                continue;
              }
              if (line.includes('disconnect-smoke')) {
                channel.exit(0);
                channel.end('partial-before-disconnect\r\n');
                continue;
              }
              const exitCode = line.includes('smoke-fail') ? 7 : 0;
              const commandOutput = line.includes('smoke-ok') ? 'streamed-smoke-ok\r\n' : line.includes('smoke-fail') ? 'streamed-smoke-fail\r\n' : 'terminal-input-ok\r\n';
              channel.write(commandOutput + '\u001b]777;codex-remote-ssh;' + line.split('codex-remote-ssh;')[1].split(';')[0] + ';' + exitCode + '\u0007\r\n');
            } else if (line.trim()) channel.write('terminal-input-ok\r\n');
          }
        });
      });
    });
  });
});

const port = await new Promise((resolve, reject) => {
  sshServer.once('error', reject);
  sshServer.listen(0, '127.0.0.1', function onListening() {
    sshServer.removeListener('error', reject);
    resolve(this.address().port);
  });
});

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [serverPath],
  cwd: packageRoot,
  env: { ...process.env, LOCALAPPDATA: isolatedRoot, USERPROFILE: userProfile, SSH_EXECUTABLE: 'ssh-not-used.exe' },
  stderr: 'pipe',
});
const mcpClient = new McpClient({ name: 'password-integration', version: '1.0.0' }, { capabilities: {} });

try {
  await mcpClient.connect(transport);
  const workspaceAppSource = await readFile(path.join(packageRoot, 'web', 'app.js'), 'utf8');
  assert.ok(workspaceAppSource.includes("if (!window.Terminal) { d.terminalStatus.textContent = '终端组件未加载'; d.terminalEmpty.hidden = false; d.terminalReconnect.disabled = !state.workspace;"), 'terminal reconnect button remains disabled when xterm is unavailable');
  assert.ok(workspaceAppSource.includes("catch (error) { d.terminalStatus.textContent = '连接失败'; d.terminalEmpty.hidden = false; d.terminalReconnect.disabled = !state.workspace;"), 'terminal reconnect button remains disabled after connection failure');

  const host = { alias: initialAlias, hostname: '127.0.0.1', user: username, port, authMode: 'password', password: clearPassword, remoteRoot: '~' };
  const wrongHost = { ...host, alias: failedAlias, password: 'wrong-synthetic-password' };
  const wrongTest = await invokeAllowError('host.test', wrongHost);
  assert.equal(wrongTest.isError, undefined, JSON.stringify(wrongTest));
  const wrongTestPayload = wrongTest.structuredContent || JSON.parse(wrongTest.content?.find((item) => item.type === 'text')?.text || '{}');
  assert.equal(wrongTestPayload.connected, false, 'wrong password host.test unexpectedly succeeded');
  const wrongAdd = await invokeAllowError('host.add', wrongHost);
  assert.equal(wrongAdd.isError, true, 'wrong password host.add unexpectedly succeeded');
  const afterWrong = await invoke('state', {});
  assert.equal(afterWrong.hosts.some((entry) => entry.alias === failedAlias), false, 'failed login was saved');
  await delay(100);

  // Exercise the native Codex settings entry point in the same order a user fills the form.
  const nativeInitial = await invokeNative('settings.read');
  assert.equal('password' in nativeInitial.schema.properties, false, 'native settings must not expose a plain text password field');
  assert.ok(nativeInitial.layout.some((group) => group.items?.some((item) => item.tool === 'connections.open')), 'native settings layout omitted the safe connection manager action');
  assertSafeResult(nativeInitial, clearPassword);
  const openAction = nativeInitial.layout.flatMap((group) => group.items || []).find((item) => item.tool === 'connections.open');
  assert.ok(openAction, 'native settings layout omitted the connection manager action');
  const openTool = (await mcpClient.listTools()).tools.find((tool) => tool.name === 'connections.open');
  assert.equal(openTool._meta?.ui?.resourceUri, 'ui://remote-workspace/connections', 'settings action omitted its MCP App resource');
  assert.equal(openTool._meta?.['openai/outputTemplate'], 'ui://remote-workspace/connections', 'settings action did not select the connection manager App');
  const connectionApp = await mcpClient.readResource({ uri: openTool._meta.ui.resourceUri });
  const connectionHtml = connectionApp.contents[0].text;
  assert.ok(connectionHtml.includes('data-view="connections"'), 'connection manager view is missing');
  assert.ok(connectionHtml.includes('id="connectionsDialog"'), 'connection manager dialog is missing');
  assert.ok(connectionHtml.includes('connectionPasswordInput'), 'password authentication form is missing');
  assert.ok(connectionHtml.includes('connections.manage'), 'connection manager cannot call its MCP tool');
  assert.ok(connectionHtml.includes('appInfo:'), 'MCP Apps initialize request metadata is missing');
  assert.ok(connectionHtml.includes("protocolVersion: '2026-01-26'"), 'connection manager uses the current MCP Apps protocol version');
  assert.equal(connectionHtml.includes('clientInfo:'), false, 'MCP Apps initialize request uses the wrong metadata property');
  assert.ok(connectionHtml.indexOf('</body>') > connectionHtml.lastIndexOf('<script>\n(() => {'), 'connection manager app does not run after its body exists');
  assert.equal(connectionHtml.includes('<head>\n<script>\n(() => {'), false, 'connection manager app must not run inside the document head');
  await verifyConnectionManagerBrowser(connectionHtml);
  const managerTool = (await mcpClient.listTools()).tools.find((tool) => tool.name === 'connections.manage');
  assert.deepEqual(managerTool._meta?.ui?.visibility, ['app'], 'connection manager operations are callable from native settings actions');
  const openResponse = await mcpClient.callTool({ name: 'connections.open', arguments: {} });
  assert.equal(openResponse.isError, undefined, JSON.stringify(openResponse));
  assert.equal(openResponse.structuredContent.ready, true, 'connection manager action was not completed');
  const managerLink = openResponse.content?.find((item) => item.type === 'resource_link');
  assert.equal(managerLink, undefined, 'connection manager action created an unneeded browser panel link');
  assert.match(openResponse.content?.find((item) => item.type === 'text')?.text || '', /opened/i);
  // Switch authentication first, then provide the remaining fields one at a time.
  const nativeAuthMode = await invokeNative('settings.update', { set: { authMode: 'password' } });
  assert.equal(nativeAuthMode.values.authMode, 'password');
  const nativeFields = [
    ['alias', nativeAlias],
    ['hostname', '127.0.0.1'],
    ['port', port],
    ['user', username],
    ['remoteRoot', '~'],
  ];
  const partialUpdates = await Promise.all(nativeFields.map(([property, value]) =>
    invokeNative('settings.update', { set: { [property]: value } }),
  ));
  for (const [index, [property, value]] of nativeFields.entries()) {
    const updated = partialUpdates[index];
    assert.equal(updated.values[property], value);
    assertSafeResult(updated, clearPassword);
  }
  const nativeMergedFields = await invokeNative('settings.read');
  for (const [property, value] of nativeFields) {
    assert.equal(nativeMergedFields.values[property], value, `concurrent setting update lost ${property}`);
  }
  const nativePassword = await invokeNative('settings.update', { set: { password: clearPassword } });
  assertSafeResult(nativePassword, clearPassword);
  // Hold the state lock while each update is queued so Test and Save cannot read the
  // previous JSON snapshot. This reproduces the native settings form race deterministically.
  const nativeStatePath = path.join(isolatedRoot, 'Codex', 'Remote SSH', 'state.json');
  const nativeLockPath = nativeStatePath + '.lock';
  const raceCorrectPassword = replacementPassword;
  const raceWrongPassword = 'synthetic-race-wrong-password';

  authAttempts.length = 0;
  const releaseCorrectTest = await holdNativeStateLock(nativeStatePath, nativeLockPath);
  const correctTestUpdatePromise = invokeNative('settings.update', { set: { user: replacementUsername, password: raceCorrectPassword } });
  await waitForNativeStateCandidate(nativeStatePath);
  const correctTestPromise = invokeAllowErrorNative('connections.test');
  await delay(250);
  await releaseCorrectTest();
  const [correctTestUpdate, correctTestResult] = await Promise.all([correctTestUpdatePromise, correctTestPromise]);
  assert.equal(correctTestUpdate.values?.password, undefined, 'racing settings.update returned a password');
  assert.equal(correctTestResult.isError, undefined, JSON.stringify(correctTestResult));
  assert.equal(correctTestResult.structuredContent?.connected, true, JSON.stringify(correctTestResult));
  assert.equal(authAttempts.some((attempt) => attempt.username === replacementUsername && attempt.password === raceCorrectPassword), true, 'Test did not use the newly supplied correct password');
  assert.equal(authAttempts.some((attempt) => attempt.username === username && attempt.password === clearPassword), false, 'Test used a stale credential after the update race');
  assertSafeResult(correctTestResult, raceCorrectPassword);

  authAttempts.length = 0;
  const releaseWrongTest = await holdNativeStateLock(nativeStatePath, nativeLockPath);
  const wrongTestUpdatePromise = invokeNative('settings.update', { set: { user: username, password: raceWrongPassword } });
  await waitForNativeStateCandidate(nativeStatePath);
  const wrongTestPromise = invokeAllowErrorNative('connections.test');
  await delay(250);
  await releaseWrongTest();
  const [wrongTestUpdate, wrongTestResult] = await Promise.all([wrongTestUpdatePromise, wrongTestPromise]);
  assert.equal(wrongTestUpdate.values?.password, undefined, 'racing wrong-password update returned a password');
  assert.equal(wrongTestResult.isError, undefined, JSON.stringify(wrongTestResult));
  assert.equal(wrongTestResult.structuredContent?.connected, false, JSON.stringify(wrongTestResult));
  assert.equal(authAttempts.some((attempt) => attempt.username === username && attempt.password === raceWrongPassword), true, 'Test did not use the newly supplied wrong password');
  assert.equal(authAttempts.some((attempt) => attempt.username === replacementUsername && attempt.password === raceCorrectPassword), false, 'Test succeeded with a stale credential after the wrong-password race');
  assertSafeResult(wrongTestResult, raceWrongPassword);

  await invokeNative('settings.update', { set: { user: username, password: clearPassword } });
  authAttempts.length = 0;
  const releaseCorrectSave = await holdNativeStateLock(nativeStatePath, nativeLockPath);
  const correctSaveUpdatePromise = invokeNative('settings.update', { set: { user: replacementUsername, password: replacementPassword } });
  await waitForNativeStateCandidate(nativeStatePath);
  const correctSavePromise = invokeAllowErrorNative('connections.save');
  await delay(250);
  await releaseCorrectSave();
  const [correctSaveUpdate, correctSaveResult] = await Promise.all([correctSaveUpdatePromise, correctSavePromise]);
  assert.equal(correctSaveUpdate.values?.password, undefined, 'racing save update returned a password');
  assert.equal(correctSaveResult.isError, undefined, JSON.stringify(correctSaveResult));
  assert.equal(correctSaveResult.structuredContent?.connected, true, JSON.stringify(correctSaveResult));
  assert.equal(correctSaveResult.structuredContent?.alias, nativeAlias);
  assert.equal(authAttempts.some((attempt) => attempt.username === replacementUsername && attempt.password === replacementPassword), true, 'Save did not use the newly supplied correct password');
  assert.equal(authAttempts.some((attempt) => attempt.username === username && attempt.password === clearPassword), false, 'Save used a stale credential after the update race');
  assertSafeResult(correctSaveResult, replacementPassword);

  authAttempts.length = 0;
  const releaseWrongSave = await holdNativeStateLock(nativeStatePath, nativeLockPath);
  const wrongSaveUpdatePromise = invokeNative('settings.update', { set: { user: username, password: raceWrongPassword } });
  await waitForNativeStateCandidate(nativeStatePath);
  const wrongSavePromise = invokeAllowErrorNative('connections.save');
  await delay(250);
  await releaseWrongSave();
  const [wrongSaveUpdate, wrongSaveResult] = await Promise.all([wrongSaveUpdatePromise, wrongSavePromise]);
  assert.equal(wrongSaveUpdate.values?.password, undefined, 'racing wrong-save update returned a password');
  assert.equal(wrongSaveResult.isError, true, 'Save accepted a connection with the newly supplied wrong password');
  assert.equal(authAttempts.some((attempt) => attempt.username === username && attempt.password === raceWrongPassword), true, 'Save did not test the newly supplied wrong password');
  assert.equal(authAttempts.some((attempt) => attempt.username === replacementUsername && attempt.password === replacementPassword), false, 'Save succeeded with a stale credential after the wrong-password race');
  assertSafeResult(wrongSaveResult, raceWrongPassword);
  const nativeConfigured = await invokeNative('settings.read');
  assertSafeResult(nativeConfigured, clearPassword);
  const incorrectNativePassword = 'incorrect-native-settings-password';
  const incorrectNativeUpdate = await invokeNative('settings.update', { set: { password: incorrectNativePassword } });
  const incorrectNativeTest = await invokeAllowErrorNative('connections.test');
  assert.equal(incorrectNativeTest.isError, undefined, 'native settings marked a failed connection test as an MCP action error');
  assert.equal(incorrectNativeTest.structuredContent?.connected, false, JSON.stringify(incorrectNativeTest));
  assert.match(incorrectNativeTest.content?.find((item) => item.type === 'text')?.text || '', /SSH 连接失败/);
  assertSafeResult(incorrectNativeTest, incorrectNativePassword);
  const incorrectNativeSave = await invokeAllowErrorNative('connections.save');
  assert.equal(incorrectNativeSave.isError, true, 'native settings saved a connection with the wrong SSH password');
  assertSafeResult(incorrectNativeSave, incorrectNativePassword);
  await invokeNative('settings.update', { set: { password: clearPassword } });
  const nativeTest = await invokeAllowErrorNative('connections.test');
  assert.equal(nativeTest.isError, undefined, JSON.stringify(nativeTest));
  assert.equal(nativeTest.structuredContent?.connected, true, JSON.stringify(nativeTest));
  assertSafeResult(nativeTest, clearPassword);
  const nativeSaved = await invokeNative('connections.save');
  assert.equal(nativeSaved.connected, true, JSON.stringify(nativeSaved));
  assert.equal(nativeSaved.alias, nativeAlias);
  assertSafeResult(nativeSaved, clearPassword);
  const nativeStateText = await readFile(path.join(isolatedRoot, 'Codex', 'Remote SSH', 'state.json'), 'utf8');
  const nativePersisted = JSON.parse(nativeStateText);
  const nativePersistedHost = new Map(nativePersisted.hosts).get(nativeAlias);
  assert.ok(nativePersistedHost?.protectedCredential?.value, 'native settings password was not persisted as DPAPI ciphertext');
  assert.equal(nativeStateText.includes(clearPassword), false, 'native settings persisted a plaintext password');

  // Clearing the field while editing reuses the saved DPAPI credential.
  const nativeReuseSettings = await invokeNative('settings.update', { set: { authMode: 'password', password: '' } });
  const nativeReuse = await invokeNative('connections.test');
  assert.equal(nativeReuse.connected, true, 'native settings did not reuse a saved password');
  assertSafeResult(nativeReuse, clearPassword);

  // Changing the login identity must invalidate the old credential. The fake server records every
  // password offered, so this catches an accidental reuse even when the connection is rejected.
  authAttempts.length = 0;
  const changedUser = await invokeNative('settings.update', { set: { user: replacementUsername, password: '' } });
  const changedUserTest = await invokeAllowErrorNative('connections.test');
  const changedUserPayload = changedUserTest.structuredContent || {};
  assert.equal(changedUserTest.isError === true || changedUserPayload.connected === false, true, 'changed user unexpectedly connected without a new password');
  assert.equal(authAttempts.some((attempt) => attempt.password === clearPassword), false, 'old password was sent after changing the user');
  const changedEndpoint = await invokeNative('settings.update', { set: { port: port + 1, password: '' } });
  const endpointTest = await invokeAllowErrorNative('connections.test');
  const endpointPayload = endpointTest.structuredContent || {};
  assert.equal(endpointTest.isError === true || endpointPayload.connected === false, true, 'changed endpoint unexpectedly connected without a new password');
  assert.equal(authAttempts.some((attempt) => attempt.password === clearPassword), false, 'old password was sent after changing the endpoint');
  await invokeNative('settings.update', { set: { port } });
  const replacementSet = await invokeNative('settings.update', { set: { password: replacementPassword } });
  const replacementTest = await invokeNative('connections.test');
  assert.equal(replacementTest.connected, true, JSON.stringify(replacementTest));
  assert.equal(authAttempts.some((attempt) => attempt.username === replacementUsername && attempt.password === replacementPassword), true, 'new password was not sent for the changed user');
  assert.equal(authAttempts.some((attempt) => attempt.username === replacementUsername && attempt.password === clearPassword), false, 'old password was sent for the changed user');
  assertSafeResult(replacementTest, replacementPassword);

  // Return to the original identity before exercising the existing host and terminal checks.
  await invokeNative('settings.update', { set: { user: username, password: clearPassword } });
  const restoredNativeTest = await invokeNative('connections.test');
  assert.equal(restoredNativeTest.connected, true, JSON.stringify(restoredNativeTest));
  await invoke('host.remove', { alias: nativeAlias });

  const tested = await invoke('host.test', host);
  assert.equal(tested.connected, true, JSON.stringify(tested));
  assertSafeResult(tested, clearPassword);

  const added = await invoke('host.add', host);
  assert.equal(added.connected, true, JSON.stringify(added));
  assert.equal(added.host.alias, initialAlias);
  assertSafeResult(added.host, clearPassword);

  const state = await invoke('state', {});
  const storedHost = state.hosts.find((item) => item.alias === initialAlias);
  assert.ok(storedHost, 'state did not return the added host');
  assertSafeResult(storedHost, clearPassword);

  const panel = await invoke('panel.open', {});
  const panelUrl = new URL(panel.url);
  const panelHash = new URLSearchParams(panelUrl.hash.slice(1));
  const stateResponse = await fetch(panelUrl.origin + '/api/state?threadId=' + encodeURIComponent(threadId), {
    headers: { Authorization: 'Bearer ' + panelHash.get('token') },
  });
  assert.equal(stateResponse.status, 200);
  const httpState = await stateResponse.json();
  const httpStateText = JSON.stringify(httpState);
  assert.equal(httpStateText.includes(clearPassword), false, 'HTTP state exposed the password');
  assert.equal(httpStateText.includes('protectedCredential'), false, 'HTTP state exposed protected credentials');
  assert.equal(httpStateText.includes('hostKey'), false, 'HTTP state exposed SSH host key');

  const statePath = path.join(isolatedRoot, 'Codex', 'Remote SSH', 'state.json');
  const stateText = await readFile(statePath, 'utf8');
  const persisted = JSON.parse(stateText);
  const persistedHost = new Map(persisted.hosts).get(initialAlias);
  assert.equal(stateText.includes(clearPassword), false, 'plaintext password was written to state.json');
  assert.ok(persistedHost.protectedCredential?.value, 'DPAPI ciphertext was not persisted');
  assert.match(persistedHost.hostKey, /^SHA256:/, 'SSH host-key pin was not persisted');

  const reused = await invoke('host.test', { ...host, password: '' });
  assert.equal(reused.connected, true, 'saved DPAPI credential did not decrypt for a later SSH connection');

  const renamed = await invoke('host.add', { ...host, alias: renamedAlias, password: '', replaceAlias: initialAlias });
  assert.equal(renamed.connected, true, JSON.stringify(renamed));
  assert.equal(renamed.host.alias, renamedAlias);
  assertSafeResult(renamed.host, clearPassword);
  const afterRename = await invoke('state', {});
  assert.equal(afterRename.hosts.some((entry) => entry.alias === initialAlias), false, 'old alias remained after rename');
  assert.equal(afterRename.hosts.some((entry) => entry.alias === renamedAlias), true, 'renamed alias was not saved');
  const renamedReuse = await invoke('host.test', { ...host, alias: renamedAlias, password: '', replaceAlias: '' });
  assert.equal(renamedReuse.connected, true, 'renamed saved credential could not be reused');

  const workspace = await invoke('workspace.open', { host: renamedAlias, path: '/tmp', name: 'smoke workspace' });
  assert.equal(workspace.host, renamedAlias);
  const terminal = await invoke('terminal.open', { workspaceId: workspace.id, cwd: '/tmp', cols: 80, rows: 24 });
  await delay(50);
  const terminalReady = await invoke('terminal.poll', { terminalId: terminal.id, offset: terminal.offset });
  assert.match(Buffer.from(terminalReady.data, 'base64').toString('utf8'), /terminal-ready|terminal-input-ok/);
  const written = await invoke('terminal.write', { terminalId: terminal.id, data: Buffer.from('echo smoke\n').toString('base64') });
  assert.equal(written.written, Buffer.byteLength('echo smoke\n'));
  const resized = await invoke('terminal.resize', { terminalId: terminal.id, cols: 100, rows: 30 });
  assert.equal(resized.resizeSupported, true);
  await delay(50);
  const terminalOutput = await invoke('terminal.poll', { terminalId: terminal.id, offset: terminalReady.offset });
  assert.match(Buffer.from(terminalOutput.data, 'base64').toString('utf8'), /terminal-input-ok/);
  const closed = await invoke('terminal.close', { terminalId: terminal.id });
  assert.equal(closed.closed, terminal.id);
  const reconnectedTerminal = await invoke('terminal.open', { workspaceId: workspace.id, cwd: '/tmp', cols: 80, rows: 24 });
  assert.notEqual(reconnectedTerminal.id, terminal.id, 'reconnecting reused the closed terminal session');
  await delay(50);
  const reconnectedOutput = await invoke('terminal.poll', { terminalId: reconnectedTerminal.id, offset: reconnectedTerminal.offset });
  assert.match(Buffer.from(reconnectedOutput.data, 'base64').toString('utf8'), /terminal-ready|terminal-input-ok/);
  const streamed = await invoke('exec', { workspaceId: workspace.id, cwd: '/tmp', command: 'echo smoke-ok', stream: true });
  let streamOffset = 0;
  let streamOutput = '';
  let streamResult;
  do {
    streamResult = await invoke('terminal.command.poll', { terminalId: streamed.terminalId, commandId: streamed.commandId, offset: streamOffset });
    streamOutput += streamResult.output;
    streamOffset = streamResult.offset;
    if (!streamResult.done) await delay(10);
  } while (!streamResult.done);
  assert.match(streamOutput, /streamed-smoke-ok/);
  assert.equal(streamResult.exitCode, 0);
  const streamedTerminalOutput = await invoke('terminal.poll', { terminalId: streamed.terminalId, offset: reconnectedTerminal.offset });
  assert.match(Buffer.from(streamedTerminalOutput.data, 'base64').toString('utf8'), /streamed-smoke-ok/, 'live command output was not added to the terminal panel output buffer');
  const streamFailure = await invoke('exec', { workspaceId: workspace.id, cwd: '/tmp', command: 'echo smoke-fail', stream: true });
  let failureOffset = 0;
  let failureResult;
  do {
    failureResult = await invoke('terminal.command.poll', { terminalId: streamFailure.terminalId, commandId: streamFailure.commandId, offset: failureOffset });
    failureOffset = failureResult.offset;
    if (!failureResult.done) await delay(10);
  } while (!failureResult.done);
  assert.equal(failureResult.exitCode, 7, 'streaming failed to preserve the remote exit code');
  const streamedAgain = await invoke('exec', { workspaceId: workspace.id, cwd: '/tmp', command: 'echo smoke-ok', stream: true });
  assert.ok(streamedAgain.commandId, 'a second streamed command could not start');
  let againOffset = 0;
  let againResult;
  let againOutput = '';
  do {
    againResult = await invoke('terminal.command.poll', { terminalId: streamedAgain.terminalId, commandId: streamedAgain.commandId, offset: againOffset });
    againOutput += againResult.output;
    againOffset = againResult.offset;
    if (!againResult.done) await delay(10);
  } while (!againResult.done);
  assert.match(againOutput, /streamed-smoke-ok/, 'a streamed command could not run after a failed command');
  assert.equal(againResult.exitCode, 0);
  const disconnected = await invoke('exec', { workspaceId: workspace.id, cwd: '/tmp', command: 'echo disconnect-smoke', stream: true });
  let disconnectedResult;
  do {
    disconnectedResult = await invoke('terminal.command.poll', { terminalId: disconnected.terminalId, commandId: disconnected.commandId, offset: disconnectedResult?.offset || 0 });
    if (!disconnectedResult.done) await delay(10);
  } while (!disconnectedResult.done);
  assert.equal(disconnectedResult.exitCode, -1, 'a disconnected terminal without a completion marker was reported as a successful command');
  assert.match(disconnectedResult.error, /completion marker/, 'a premature terminal close did not explain the failed streamed command');
  const timeoutTerminal = await invoke('terminal.open', { workspaceId: workspace.id, cwd: '/tmp', cols: 80, rows: 24 });
  const timedOut = await invoke('exec', { workspaceId: workspace.id, cwd: '/tmp', command: 'echo timeout-smoke', stream: true, timeoutMs: 1000 });
  let timeoutResult;
  do {
    timeoutResult = await invoke('terminal.command.poll', { terminalId: timedOut.terminalId, commandId: timedOut.commandId, offset: timeoutResult?.offset || 0 });
    if (!timeoutResult.done) await delay(25);
  } while (!timeoutResult.done);
  assert.equal(timeoutResult.exitCode, -1, 'a streamed command timeout was reported as successful');
  assert.match(timeoutResult.error, /timed out/, 'a streamed command timeout did not report its timeout');
  assert.equal(timeoutTerminal.id, timedOut.terminalId);
  const helperRun = (request) => {
    const script = 'import json,sys,runpy; namespace=runpy.run_path(sys.argv[1], run_name="remote_helper");\ntry:\n result=namespace["_dispatch"](json.loads(sys.stdin.readline())); print(json.dumps({"result":result}))\nexcept namespace["HelperError"] as error:\n print(json.dumps({"error":{"message":error.message}})); sys.exit(1)';
    const input = JSON.stringify({ root: isolatedRoot, ...request });
    const output = spawnSync('python', ['-c', script, path.join(packageRoot, 'src', 'remote-helper.py')], { input, encoding: 'utf8' });
    const response = JSON.parse(output.stdout);
    if (output.status !== 0) throw new Error(response.error?.message || output.stderr);
    return response.result;
  };
  const remoteFilePath = 'codex-remote-ssh-smoke-' + randomUUID() + '.txt';
  const localFilePath = path.join(isolatedRoot, remoteFilePath);
  const initialContent = 'codex remote file before\n';
  const initialHash = createHash('sha256').update(initialContent).digest('hex');
  assert.throws(() => helperRun({ operation: 'stat', path: remoteFilePath }), /does not exist/);
  const firstRead = helperRun({ operation: 'write', path: remoteFilePath, content: initialContent, expectedSha256: null });
  assert.equal(firstRead.sha256, initialHash);
  assert.equal(helperRun({ operation: 'stat', path: remoteFilePath, expectedSha256: initialHash }).unchanged, true);
  const updatedContent = 'Codex updated remote file content\n';
  await writeFile(localFilePath, updatedContent, 'utf8');
  const updatedHash = createHash('sha256').update(updatedContent).digest('hex');
  const changedStat = helperRun({ operation: 'stat', path: remoteFilePath, expectedSha256: initialHash });
  assert.notEqual(changedStat.sha256, initialHash, 'remote file change was not detected by hash');
  assert.equal(changedStat.sha256, updatedHash);
  assert.equal(helperRun({ operation: 'read', path: remoteFilePath, expectedSha256: initialHash }).content, updatedContent);
  await writeFile(localFilePath, initialContent, 'utf8');
  assert.equal(helperRun({ operation: 'read', path: remoteFilePath, expectedSha256: initialHash }).unchanged, true, 'a file that reverted after hash polling returned an empty body');
  await import('node:fs/promises').then(({ unlink }) => unlink(localFilePath));
  const missingStat = helperRun({ operation: 'stat', path: remoteFilePath, expectedSha256: initialHash });
  assert.equal(missingStat.type, 'missing', 'remote file deletion was not reported by file.stat');
  const reclosed = await invoke('terminal.close', { terminalId: reconnectedTerminal.id });
  assert.equal(reclosed.closed, reconnectedTerminal.id);

  console.log(JSON.stringify({ passed: true, wrongLoginNotSaved: true, passwordAuth: tested.connected, dpapiPersistence: true, ciphertextPersisted: true, plaintextAbsent: true, hostKeyPinned: true, laterReuse: reused.connected, renameReuse: renamedReuse.connected, httpStateRedacted: true, terminal: true, terminalReconnect: true }, null, 2));
} finally {
  await mcpClient.close().catch(() => {});
  await new Promise((resolve) => sshServer.close(resolve));
  await rm(isolatedRoot, { recursive: true, force: true });
  await rm(browserProfile, { recursive: true, force: true });
}

async function invoke(operation, argumentsValue) {
  const result = await invokeAllowError(operation, argumentsValue);
  assert.equal(result.isError, undefined, JSON.stringify(result.structuredContent || result));
  return result.structuredContent;
}

async function invokeAllowError(operation, argumentsValue) {
  return mcpClient.callTool({
    name: 'remote_workspace',
    arguments: { operation, arguments: argumentsValue },
    _meta: { 'openai/threadId': threadId },
  });
}

async function invokeNative(name, argumentsValue = {}) {
  const result = await mcpClient.callTool({ name, arguments: argumentsValue });
  assert.equal(result.isError, undefined, JSON.stringify(result.structuredContent || result));
  return result.structuredContent;
}

async function invokeAllowErrorNative(name, argumentsValue = {}) {
  return mcpClient.callTool({ name, arguments: argumentsValue });
}

async function verifyConnectionManagerBrowser(html) {
  const browser = spawn(browserPath, ['--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--remote-debugging-port=0', '--user-data-dir=' + browserProfile, 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let browserOutput = '';
  browser.stderr.setEncoding('utf8');
  browser.stderr.on('data', (chunk) => { browserOutput += chunk; });
  try {
    const endpoint = await waitForBrowserEndpoint(browser);
    const response = await fetch(endpoint + '/json/new?about:blank', { method: 'PUT' });
    assert.equal(response.ok, true, 'headless browser did not create a debugging target');
    const target = await response.json();
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    const pending = new Map();
    const pageErrors = [];
    const toolCalls = [];
    let nextId = 0;
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) {
        pending.get(message.id)(message);
        pending.delete(message.id);
        return;
      }
      if (message.method === 'Runtime.exceptionThrown') pageErrors.push(message.params.exceptionDetails.text);
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') pageErrors.push(message.params.args.map((item) => item.value || item.description).join(' '));
      if (message.method === 'Runtime.bindingCalled') toolCalls.push(JSON.parse(message.params.payload));
    });
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    async function devtools(method, params = {}) {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('Browser DevTools call timed out: ' + method)); }, 8000);
        pending.set(id, (message) => { clearTimeout(timer); message.error ? reject(new Error(message.error.message)) : resolve(message.result); });
        socket.send(JSON.stringify({ id, method, params }));
      });
    }
    await devtools('Runtime.enable');
    await devtools('Runtime.addBinding', { name: '__codexPostMessage' });
    await devtools('Page.enable');
    const bridgeStub = `window.codexRemoteMcp = { initialize: async () => ({threadId: 'browser-thread'}), callTool: async (name, args) => { window.__managerCalls.push({name, args}); return {structuredContent: {hosts: [{alias: 'browser-smoke', hostname: '127.0.0.1', user: 'tester', port: 22, authMode: 'password'}]}}; } };`;
    const testHtml = html.replace('window.codexRemoteMcp = { initialize, callTool };', bridgeStub);
    const documentHtml = '<!doctype html>' + testHtml.replace('<head>', '<head><script>window.showModalCalls=0;window.__managerCalls=[];HTMLDialogElement.prototype.showModal=function(){window.showModalCalls++;this.open=true;};</script>');
    await devtools('Page.navigate', { url: 'data:text/html;base64,' + Buffer.from(documentHtml).toString('base64') });
    await delay(900);
    const { result } = await devtools('Runtime.evaluate', { expression: `JSON.stringify({dialogOpen:document.getElementById('connectionsDialog').open, showModalCalls:window.showModalCalls, list:document.getElementById('connectionList').textContent, view:document.body.dataset.view, managerCalls:window.__managerCalls})`, returnByValue: true });
    const state = JSON.parse(result.value);
    assert.deepEqual(pageErrors, [], 'connection manager browser raised script errors: ' + pageErrors.join('; ') + browserOutput.slice(-1000));
    assert.equal(state.view, 'connections');
    assert.equal(state.showModalCalls, 1, 'connection manager did not open its dialog');
    assert.equal(state.dialogOpen, true);
    assert.match(state.list, /browser-smoke/, 'connection manager did not render its MCP host response');
    assert.ok(state.managerCalls.some((item) => item.name === 'connections.manage' && item.args.operation === 'hosts'), 'connection manager did not request the saved host list');
    socket.close();
  } finally {
    browser.kill();
    await new Promise((resolve) => browser.once('close', resolve));
  }
}

async function waitForBrowserEndpoint(browser) {
  const portFile = path.join(browserProfile, 'DevToolsActivePort');
  let browserOutput = '';
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (browser.exitCode !== null) throw new Error('Headless browser exited before startup: ' + browserOutput);
    try {
      const [port] = (await readFile(portFile, 'utf8')).trim().split(/\r?\n/);
      return 'http://127.0.0.1:' + port;
    } catch {
      await delay(50);
    }
  }
  throw new Error('Headless browser did not expose DevTools: ' + browserOutput);
}

function assertSafeResult(value, secret) {
  const serialized = JSON.stringify(value);
  assert.equal(serialized.includes(secret), false, 'response exposed the synthetic password');
  assert.equal(serialized.includes('protectedCredential'), false, 'response exposed protected credentials');
  assert.equal(serialized.includes('hostKey'), false, 'response exposed the SSH host key');
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function holdNativeStateLock(statePath, lockPath) {
  await mkdir(path.dirname(lockPath), { recursive: true });
  const ownerName = `owner-${process.pid}-${randomUUID()}.json`;
  await mkdir(lockPath);
  await writeFile(path.join(lockPath, ownerName), JSON.stringify({ pid: process.pid, createdAt: Date.now() }), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    await rm(path.join(lockPath, ownerName), { force: true });
    await rm(lockPath, { recursive: true, force: true });
  };
}

async function waitForNativeStateCandidate(statePath) {
  const parent = path.dirname(statePath);
  const prefix = path.basename(statePath) + '.lock.';
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const entries = await readdir(parent).catch(() => []);
    if (entries.some((entry) => entry.startsWith(prefix))) return;
    await delay(20);
  }
  throw new Error('settings.update did not enter the state write queue');
}
