(() => {
  'use strict';
  const d = {}, state = {
    token: '', threadId: '', requested: '', hosts: [], workspaces: [], binding: null,
    workspace: null, directory: '', entries: [], file: null, browse: {}, terminal: null, noticeTimer: 0, pollTimer: 0, filePollTimer: 0, discardAction: null, testedConnection: null, testedHost: null,
  };
  const connectionManagerView = document.body.dataset.view === 'connections';
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else window.setTimeout(init, 0);

  function init() {
    if (connectionManagerView) {
      initConnectionManager();
      return;
    }
    const ids = 'connectionDot connectionStatus manageConnectionsButton openWorkspaceButton workspaceSelect refreshButton notice noticeText noticeDismiss hostLabel fileTree fileName dirtyMarker saveButton conflictNotice reloadFileButton editorEmpty fileContent filePath fileFormat fileSyncStatus terminalStatus terminalReconnect terminalClose terminalContainer terminalEmpty workspacePath workspaceDialog workspaceForm closeWorkspaceDialog cancelWorkspaceDialog addHostDetails hostAliasInput hostNameInput hostUserInput hostPortInput hostAuthModeInput hostIdentityInput hostPasswordInput hostTestResult testHostButton saveHostButton hostSelect remotePathInput browseButton parentDirectoryButton browsePath directoryBrowser dialogError confirmWorkspaceButton connectionsDialog closeConnectionsDialog connectionList newConnectionButton connectionForm connectionFormTitle connectionAliasInput connectionHostnameInput connectionPortInput connectionUserInput connectionAuthModeInput connectionIdentityInput connectionPasswordInput connectionRemoteRootInput connectionProxyJumpInput connectionTestResult connectionFormError testConnectionButton saveConnectionButton sshConfigAliasSelect importSshConfigButton sshImportResult discardDialog keepEditingButton discardChangesButton'.split(' ');
    ids.forEach((id) => { d[id] = document.getElementById(id); });
    const query = new URLSearchParams(location.hash.replace(/^#/, ''));
    state.token = query.get('token') || '';
    state.threadId = query.get('thread') || query.get('threadId') || '';
    state.requested = query.get('workspace') || '';
    d.openWorkspaceButton.onclick = openDialog;
    d.manageConnectionsButton.onclick = openConnections;
    d.closeConnectionsDialog?.addEventListener('click', () => { if (d.connectionsDialog.open) d.connectionsDialog.close(); });
    d.newConnectionButton.onclick = () => editConnection(null);
    d.connectionForm.onsubmit = saveConnection;
    d.testConnectionButton.onclick = testConnection;
    d.importSshConfigButton.onclick = importSshConfig;
    d.sshConfigAliasSelect.onchange = updateImportButton;
    for (const input of [d.connectionAliasInput, d.connectionHostnameInput, d.connectionPortInput, d.connectionUserInput, d.connectionAuthModeInput, d.connectionIdentityInput, d.connectionPasswordInput, d.connectionRemoteRootInput, d.connectionProxyJumpInput]) input.addEventListener('input', invalidateConnectionTest);
    d.connectionAuthModeInput.addEventListener('change', () => { syncAuthFields(); invalidateConnectionTest(); });
    syncManualHostAuthFields();
    d.closeWorkspaceDialog.onclick = () => d.workspaceDialog.close();
    d.cancelWorkspaceDialog.onclick = () => d.workspaceDialog.close();
    d.workspaceForm.onsubmit = openWorkspace;
    d.testHostButton.onclick = () => { guard(testManualHost); };
    d.saveHostButton.onclick = addManualHost;
    for (const input of [d.hostAliasInput, d.hostNameInput, d.hostUserInput, d.hostPortInput, d.hostAuthModeInput, d.hostIdentityInput, d.hostPasswordInput]) { input.addEventListener('input', invalidateHostTest); }
    d.hostAuthModeInput.addEventListener('change', () => { syncManualHostAuthFields(); invalidateHostTest(); });
    d.hostSelect.onchange = () => browse(d.hostSelect.value, d.remotePathInput.value || '.');
    d.browseButton.onclick = () => browse(d.hostSelect.value, d.remotePathInput.value || '.');
    d.parentDirectoryButton.onclick = () => browse(state.browse.host, state.browse.parent || '.');
    d.workspaceSelect.onchange = changeWorkspace;
    d.refreshButton.onclick = refresh;
    d.noticeDismiss.onclick = clearNotice;
    d.saveButton.onclick = save;
    d.reloadFileButton.onclick = reloadFile;
    d.fileContent.oninput = input;
    d.terminalReconnect.onclick = () => terminalOpen(true);
    d.terminalClose.onclick = closeTerminal;
    d.keepEditingButton.onclick = () => discard(false);
    d.discardChangesButton.onclick = () => discard(true);
    window.onresize = fitTerminal;
    if ('ResizeObserver' in window) new ResizeObserver(fitTerminal).observe(d.terminalContainer);
    window.onbeforeunload = (event) => { if (dirty()) { event.preventDefault(); event.returnValue = ''; } };
    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); if (!d.saveButton.disabled) save(); }
    });
    loadState();
  }

  async function initConnectionManager() {
    const ids = 'connectionsDialog closeConnectionsDialog connectionList newConnectionButton connectionForm connectionFormTitle connectionAliasInput connectionHostnameInput connectionPortInput connectionUserInput connectionAuthModeInput connectionIdentityInput connectionPasswordInput connectionRemoteRootInput connectionProxyJumpInput connectionTestResult connectionFormError testConnectionButton saveConnectionButton sshConfigAliasSelect importSshConfigButton sshImportResult removeConnectionDialog removeConnectionMessage cancelRemoveConnectionButton confirmRemoveConnectionButton'.split(' ');
    ids.forEach((id) => { d[id] = document.getElementById(id); });
    d.connectionsDialog.showModal();
    d.connectionList.textContent = '正在读取 SSH 连接…';
    const bridge = window.codexRemoteMcp;
    if (!bridge) { showManagerError(new Error('MCP App 通信组件未加载。')); return; }
    d.closeConnectionsDialog.onclick = () => d.connectionsDialog.close();
    d.cancelRemoveConnectionButton.onclick = () => d.removeConnectionDialog.close();
    d.confirmRemoveConnectionButton.onclick = confirmRemoveConnection;
    d.newConnectionButton.onclick = () => editConnection(null);
    d.connectionForm.onsubmit = saveConnection;
    d.testConnectionButton.onclick = testConnection;
    d.importSshConfigButton.onclick = importSshConfig;
    d.sshConfigAliasSelect.onchange = updateImportButton;
    for (const input of [d.connectionAliasInput, d.connectionHostnameInput, d.connectionPortInput, d.connectionUserInput, d.connectionAuthModeInput, d.connectionIdentityInput, d.connectionPasswordInput, d.connectionRemoteRootInput, d.connectionProxyJumpInput]) input.addEventListener('input', invalidateConnectionTest);
    d.connectionAuthModeInput.addEventListener('change', () => { syncAuthFields(); invalidateConnectionTest(); });
    try {
      const initialized = await bridge.initialize();
      state.threadId = initialized.threadId || state.threadId;
      const result = await callConnectionManagerTool('hosts');
      state.hosts = Array.isArray(result.hosts) ? result.hosts : [];
      renderConnections();
    } catch (error) {
      showManagerError(error);
    }
  }

  async function callConnectionManagerTool(operation, argumentsValue = {}) {
    const response = await window.codexRemoteMcp.callTool('connections.manage', { operation, arguments: argumentsValue }, state.threadId);
    const result = response?.structuredContent ?? {};
    if (response?.isError) throw new Error(response.content?.find((item) => item.type === 'text')?.text || '连接管理操作失败');
    return result;
  }

  function showManagerError(error) {
    if (!d.connectionList) return;
    d.connectionList.replaceChildren();
    const message = document.createElement('p');
    message.className = 'dialog-error';
    message.setAttribute('role', 'alert');
    message.textContent = error?.message || String(error);
    d.connectionList.append(message);
  }

  function headers() { const value = { Accept: 'application/json' }; if (state.token) value.Authorization = 'Bearer ' + state.token; return value; }
  function setHash(id) { const query = new URLSearchParams(); if (state.token) query.set('token', state.token); if (id) query.set('workspace', id); if (state.threadId) query.set('thread', state.threadId); history.replaceState(null, '', location.pathname + location.search + '#' + query.toString()); }
  async function call(method, params) {
    const response = await fetch('/api/call', { method: 'POST', headers: Object.assign(headers(), { 'Content-Type': 'application/json' }), body: JSON.stringify({ method, params: params || {}, threadId: state.threadId || undefined }) });
    let payload;
    try { payload = await response.json(); } catch { throw new Error('请求返回了无效响应'); }
    if (!response.ok || payload.error) { const error = new Error(payload.error && payload.error.message || ('请求 ' + method + ' 失败')); if (payload.error) Object.assign(error, payload.error); throw error; }
    return payload.result === undefined ? payload : payload.result;
  }

  async function loadState() {
    connection('connecting', '正在连接');
    try {
      const suffix = state.threadId ? '?threadId=' + encodeURIComponent(state.threadId) : '';
      const response = await fetch('/api/state' + suffix, { headers: headers() });
      if (!response.ok) throw new Error('状态接口返回 ' + response.status);
      const value = await response.json();
      state.hosts = Array.isArray(value.hosts) ? value.hosts : [];
      state.workspaces = Array.isArray(value.workspaces) ? value.workspaces : [];
      state.binding = value.binding || null;
      if (value.threadId && !state.threadId) { state.threadId = value.threadId; setHash(state.binding && state.binding.id); }
      renderHosts(); renderWorkspaces(); connection('connected', '已连接');
      const bindingId = state.binding && state.binding.id;
      const restoreId = state.requested && state.requested === bindingId ? state.requested : bindingId;
      const workspace = state.workspaces.find((item) => item.id === restoreId) || (state.binding && state.binding.id ? state.binding : null);
      if (workspace) { state.workspace = workspace; renderWorkspaces(); await loadWorkspace(); }
      if (state.requested && state.requested !== bindingId) { setHash(bindingId || ''); notice('工作区与当前聊天的绑定不一致，已恢复此聊天绑定的目录。'); }
    } catch (error) { connection('error', '连接失败'); notice(error.message || '无法连接到远程工作区服务'); }
  }

  function connection(kind, label) { d.connectionDot.className = 'connection-dot ' + (kind === 'connected' ? 'connected' : kind === 'error' ? 'error' : ''); d.connectionStatus.textContent = label; }
  function renderHosts() {
    const prior = d.hostSelect.value; d.hostSelect.replaceChildren();
    const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = state.hosts.length ? '选择服务器' : '请先添加远程服务器'; d.hostSelect.append(placeholder);
    state.hosts.forEach((host) => { const option = document.createElement('option'); option.value = String(host.alias || host.hostname || ''); const identity = [host.user, host.hostname || host.host].filter(Boolean).join('@'); option.textContent = identity ? String(host.alias || host.hostname) + ' — ' + identity : String(host.alias || host.hostname || '服务器'); d.hostSelect.append(option); });
    if (prior && state.hosts.some((host) => host.alias === prior)) d.hostSelect.value = prior;
    d.hostSelect.disabled = !state.hosts.length; d.browseButton.disabled = !state.hosts.length; d.confirmWorkspaceButton.disabled = !state.hosts.length;
    renderConnections();
  }
  function isSshConfigHost(host) { return !host.manual && !host.imported; }
  function renderConnections() {
    if (!d.connectionList) return;
    d.connectionList.replaceChildren();
    const importable = state.hosts.filter(isSshConfigHost).sort(compare);
    d.sshConfigAliasSelect.replaceChildren();
    const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = importable.length ? '选择 ~/.ssh/config 主机别名' : '没有可导入的主机别名'; d.sshConfigAliasSelect.append(placeholder);
    importable.forEach((host) => { const option = document.createElement('option'); option.value = host.alias; option.textContent = host.alias + ' — ' + [host.user, host.hostname].filter(Boolean).join('@'); d.sshConfigAliasSelect.append(option); });
    d.sshConfigAliasSelect.disabled = !importable.length; updateImportButton();
      const saved = state.hosts.filter((host) => connectionManagerView || host.manual || host.imported).sort(compare);
    if (!saved.length) { const empty = document.createElement('p'); empty.className = 'empty-copy'; empty.textContent = '还没有已保存的连接。可添加连接，或从下方导入。'; d.connectionList.append(empty); return; }
    const heading = document.createElement('p'); heading.className = 'connection-group-label'; heading.textContent = '已保存'; d.connectionList.append(heading);
    saved.forEach((host) => {
      const item = document.createElement('article'); item.className = 'connection-card';
      const copy = document.createElement('div'); copy.className = 'connection-card-copy';
      const name = document.createElement('strong'); name.textContent = host.alias;
      const details = document.createElement('span'); details.textContent = [host.user && host.user + '@', host.hostname || host.host, ':' + (host.port || 22)].filter(Boolean).join('') + (host.remoteRoot ? ' · ' + host.remoteRoot : '');
      const origin = document.createElement('span'); origin.className = 'connection-origin'; origin.textContent = host.imported ? '导入自 ~/.ssh/config' : host.manual ? '手动配置' : '来自 ~/.ssh/config';
      copy.append(name, details, origin);
      const actions = document.createElement('div'); actions.className = 'connection-card-actions';
      const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'text-button'; edit.textContent = '编辑'; edit.disabled = !host.manual && !host.imported; edit.onclick = () => editConnection(host);
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'text-button danger-button'; remove.textContent = '删除'; remove.disabled = !host.manual && !host.imported; remove.onclick = () => removeConnection(host);
      actions.append(edit, remove); item.append(copy, actions); d.connectionList.append(item);
    });
  }
  function updateImportButton() { if (d.importSshConfigButton) d.importSshConfigButton.disabled = !d.sshConfigAliasSelect.value; }
  function renderWorkspaces() {
    const selected = state.workspace && state.workspace.id || state.binding && state.binding.id || '';
    d.workspaceSelect.replaceChildren();
    const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = state.workspaces.length ? '选择远程工作区' : '尚未打开远程目录'; d.workspaceSelect.append(placeholder);
    state.workspaces.forEach((workspace) => { const option = document.createElement('option'); option.value = workspace.id; option.textContent = String(workspace.name || workspace.root) + (workspace.host ? ' · ' + workspace.host : ''); d.workspaceSelect.append(option); });
    d.workspaceSelect.disabled = !state.workspaces.length; d.refreshButton.disabled = !state.workspace; d.workspaceSelect.value = selected;
  }

  function openDialog() {
    renderHosts();
    d.addHostDetails.open = state.hosts.length === 0;
    clearDialogError(); d.hostSelect.value = state.workspace && state.workspace.host || state.hosts[0]?.alias || ''; d.remotePathInput.value = state.workspace && state.workspace.root || '.'; state.browse = {};
    d.directoryBrowser.replaceChildren(); const empty = document.createElement('p'); empty.className = 'empty-copy'; empty.textContent = '点击“浏览”读取服务器目录。'; d.directoryBrowser.append(empty); d.browsePath.textContent = ''; d.workspaceDialog.showModal();
  }
  function manualHostValues() {
    return { alias: d.hostAliasInput.value.trim(), hostname: d.hostNameInput.value.trim(), user: d.hostUserInput.value.trim(), port: Number(d.hostPortInput.value || 22), authMode: d.hostAuthModeInput.value, identityFile: d.hostIdentityInput.value.trim(), password: d.hostPasswordInput.value };
  }
  function syncManualHostAuthFields() {
    const passwordMode = d.hostAuthModeInput.value === 'password';
    d.hostIdentityInput.disabled = d.hostAuthModeInput.value !== 'key';
    d.hostPasswordInput.disabled = !passwordMode;
  }
  function openConnections() {
    d.connectionForm.hidden = true; d.connectionTestResult.hidden = true; d.connectionFormError.hidden = true; renderConnections();
    d.connectionsDialog.showModal();
  }
  function editConnection(host) {
    d.connectionForm.hidden = false; d.connectionForm.reset(); d.connectionFormTitle.textContent = host ? '编辑连接' : '添加连接';
    d.connectionAliasInput.value = host ? host.alias || '' : ''; d.connectionHostnameInput.value = host ? host.hostname || host.host || '' : '';
    d.connectionPortInput.value = host ? host.port || 22 : 22; d.connectionUserInput.value = host ? host.user || '' : '';
    d.connectionAuthModeInput.value = host ? host.authMode || (host.identityFile ? 'key' : 'agent') : 'agent'; d.connectionIdentityInput.value = host ? host.identityFile || '' : ''; d.connectionPasswordInput.value = ''; d.connectionPasswordInput.placeholder = host && host.authMode === 'password' ? '留空以保留已保存密码，输入新密码可替换' : '密码认证时填写';
    d.connectionRemoteRootInput.value = host ? host.remoteRoot || '~' : '~'; d.connectionProxyJumpInput.value = host ? host.proxyJump || '' : '';
    d.connectionForm.dataset.originalAlias = host ? host.alias : ''; d.connectionForm.dataset.imported = host && host.imported ? 'true' : '';
    for (const input of [d.connectionAliasInput, d.connectionHostnameInput, d.connectionPortInput, d.connectionUserInput, d.connectionAuthModeInput, d.connectionIdentityInput, d.connectionProxyJumpInput]) input.disabled = Boolean(host && host.imported);
    d.connectionPasswordInput.disabled = Boolean(host && host.imported);
    d.connectionRemoteRootInput.disabled = false;
    syncAuthFields(); invalidateConnectionTest(); d.connectionForm.scrollIntoView({ block: 'nearest' });
  }
  function connectionValues() {
    return { alias: d.connectionAliasInput.value.trim(), hostname: d.connectionHostnameInput.value.trim(), port: Number(d.connectionPortInput.value || 22), user: d.connectionUserInput.value.trim(), authMode: d.connectionAuthModeInput.value, identityFile: d.connectionIdentityInput.value.trim(), password: d.connectionPasswordInput.value, remoteRoot: d.connectionRemoteRootInput.value.trim() || '~', proxyJump: d.connectionProxyJumpInput.value.trim() };
  }
  function sameConnection(left, right) { return ['alias','hostname','port','user','authMode','identityFile','password','remoteRoot','proxyJump'].every((key) => left[key] === right[key]); }
  function invalidateConnectionTest() { d.connectionTestResult.hidden = true; d.saveConnectionButton.disabled = true; d.connectionTestResult.className = 'host-test-result'; state.testedConnection = null; }
  function syncAuthFields() { d.connectionIdentityInput.disabled = d.connectionAuthModeInput.value !== 'key' || d.connectionForm.dataset.imported === 'true'; d.connectionPasswordInput.disabled = d.connectionAuthModeInput.value !== 'password' || d.connectionForm.dataset.imported === 'true'; }
  async function testConnection() {
    invalidateConnectionTest(); const tested = connectionValues(); d.testConnectionButton.disabled = true; d.testConnectionButton.textContent = '正在测试…'; d.connectionTestResult.hidden = false; d.connectionTestResult.textContent = '正在尝试 SSH 连接';
    try {
      const testParams = { ...tested };
      const originalAlias = d.connectionForm.dataset.originalAlias;
      if (d.connectionForm.dataset.imported) testParams.sshConfigAlias = originalAlias;
      else if (originalAlias) testParams.replaceAlias = originalAlias;
      const result = connectionManagerView ? await callConnectionManagerTool('host.test', testParams) : await call('host.test', testParams); const matches = sameConnection(tested, connectionValues());
      d.connectionTestResult.className = 'host-test-result ' + (result.connected ? 'success' : 'failure');
      d.connectionTestResult.textContent = (result.connected ? '连接成功' : '连接失败') + (result.elapsedMs ? '（' + result.elapsedMs + ' ms）' : '') + (result.message ? ' · ' + result.message : '') + (matches ? '' : ' · 表单内容已变更，请重新测试');
      state.testedConnection = result.connected && matches ? tested : null; d.saveConnectionButton.disabled = !state.testedConnection;
    } catch (error) { d.connectionTestResult.className = 'host-test-result failure'; d.connectionTestResult.textContent = '测试失败 · ' + (error.message || '无法测试连接'); d.connectionTestResult.hidden = false; }
    finally { d.testConnectionButton.disabled = false; d.testConnectionButton.textContent = '测试连接'; }
  }
  async function saveConnection(event) {
    event.preventDefault(); const values = connectionValues();
    if (!state.testedConnection || !sameConnection(state.testedConnection, values)) { d.connectionFormError.textContent = '请先测试当前连接配置。'; d.connectionFormError.hidden = false; return; }
    d.connectionFormError.hidden = true; d.saveConnectionButton.disabled = true; d.testConnectionButton.disabled = true;
    try {
      const originalAlias = d.connectionForm.dataset.originalAlias;
      if (d.connectionForm.dataset.imported) {
        const result = connectionManagerView ? await callConnectionManagerTool('host.import', { alias: originalAlias, remoteRoot: values.remoteRoot }) : await call('host.import', { alias: originalAlias, remoteRoot: values.remoteRoot }); upsertHost(result.host || result);
      } else {
        const result = connectionManagerView ? await callConnectionManagerTool('host.add', { ...values, ...(originalAlias ? { replaceAlias: originalAlias } : {}) }) : await call('host.add', { ...values, ...(originalAlias ? { replaceAlias: originalAlias } : {}) }); upsertHost(result.host || result);
      }
      await reloadHosts(); d.connectionPasswordInput.value = ''; state.testedConnection = null; d.connectionForm.hidden = true;
      if (connectionManagerView) { d.sshImportResult.className = 'host-test-result success'; d.sshImportResult.textContent = 'SSH 连接已保存'; d.sshImportResult.hidden = false; }
      else notice('SSH 连接已保存', true);
    } catch (error) { d.connectionFormError.textContent = error.message || '无法保存连接'; d.connectionFormError.hidden = false; }
    finally { d.saveConnectionButton.disabled = !state.testedConnection || !sameConnection(state.testedConnection, connectionValues()); d.testConnectionButton.disabled = false; }
  }
  function upsertHost(host) { if (!host || !host.alias) return; state.hosts = state.hosts.filter((item) => item.alias !== host.alias); state.hosts.push(host); connectionManagerView ? renderConnections() : renderHosts(); }
  async function reloadHosts() { const result = connectionManagerView ? await callConnectionManagerTool('hosts') : await call('hosts'); state.hosts = Array.isArray(result.hosts) ? result.hosts : Array.isArray(result) ? result : []; connectionManagerView ? renderConnections() : renderHosts(); }
  async function importSshConfig() {
    const alias = d.sshConfigAliasSelect.value; if (!alias) return; d.importSshConfigButton.disabled = true; d.sshImportResult.hidden = false; d.sshImportResult.className = 'host-test-result'; d.sshImportResult.textContent = '正在导入并测试连接…';
    try { const result = connectionManagerView ? await callConnectionManagerTool('host.import', { alias, remoteRoot: '~' }) : await call('host.import', { alias, remoteRoot: '~' }); upsertHost(result.host || result); await reloadHosts(); d.sshImportResult.className = 'host-test-result success'; d.sshImportResult.textContent = '已从 SSH 配置导入 ' + alias; }
    catch (error) { d.sshImportResult.className = 'host-test-result failure'; d.sshImportResult.textContent = '导入失败 · ' + (error.message || '无法导入连接'); }
    finally { updateImportButton(); }
  }
  async function confirmRemoveConnection() {
    const host = state.pendingDeleteHost;
    if (!host) return;
    d.confirmRemoveConnectionButton.disabled = true;
    try {
      await callConnectionManagerTool('host.remove', { alias: host.alias });
      state.pendingDeleteHost = null;
      d.removeConnectionDialog.close();
      await reloadHosts();
      d.connectionForm.hidden = true;
      d.connectionFormError.hidden = true;
      d.sshImportResult.className = 'host-test-result success';
      d.sshImportResult.textContent = '连接已删除';
      d.sshImportResult.hidden = false;
    } catch (error) {
      d.connectionFormError.textContent = error.message || '无法删除连接';
      d.connectionFormError.hidden = false;
      d.removeConnectionDialog.close();
    } finally {
      d.confirmRemoveConnectionButton.disabled = false;
    }
  }
  async function removeConnection(host) {
    if (connectionManagerView) {
      state.pendingDeleteHost = host;
      d.removeConnectionMessage.textContent = '确定删除连接“' + host.alias + '”？已打开的远程工作区绑定不会自动删除。';
      d.removeConnectionDialog.showModal();
      return;
    }
    if (connectionManagerView) {
      state.pendingDeleteHost = host;
      d.removeConnectionMessage.textContent = '确定删除连接“' + host.alias + '”？已打开的远程工作区绑定不会自动删除。';
      d.removeConnectionDialog.showModal();
      return;
    }
    if (!window.confirm('删除连接“' + host.alias + '”？已打开的远程工作区绑定不会自动删除。')) return;
    try { if (connectionManagerView) { await callConnectionManagerTool('host.remove', { alias: host.alias }); await reloadHosts(); d.connectionForm.hidden = true; d.connectionFormError.hidden = true; d.connectionTestResult.hidden = true; d.sshImportResult.textContent = '连接已删除'; d.sshImportResult.hidden = false; } else { await call('host.remove', { alias: host.alias }); await reloadHosts(); d.connectionForm.hidden = true; notice('连接已删除', true); } }
    catch (error) { if (connectionManagerView) { d.connectionFormError.textContent = error.message || '无法删除连接'; d.connectionFormError.hidden = false; } else notice(error.message || '无法删除连接'); }
  }
  function sameHost(left, right) { return ['alias','hostname','user','port','authMode','identityFile','password'].every((key) => left[key] === right[key]); }
  function invalidateHostTest() { d.hostTestResult.hidden = true; d.saveHostButton.disabled = true; d.hostTestResult.className = 'host-test-result'; state.testedHost = null; }
  async function testManualHost() {
    invalidateHostTest(); const testedHost = manualHostValues(); d.testHostButton.disabled = true; d.testHostButton.textContent = '正在测试…'; d.hostTestResult.hidden = false; d.hostTestResult.textContent = '正在测试 SSH 连接';
    try {
      const result = await call('host.test', testedHost);
      d.hostTestResult.className = 'host-test-result ' + (result.connected ? 'success' : 'failure');
      d.hostTestResult.textContent = (result.connected ? '连接成功' : '连接失败') + '（' + result.elapsedMs + ' ms）' + (result.message ? ' · ' + result.message : '');
      const fieldsMatch = sameHost(testedHost, manualHostValues());
      state.testedHost = result.connected && fieldsMatch ? testedHost : null; d.saveHostButton.disabled = !state.testedHost;
      if (!fieldsMatch) d.hostTestResult.textContent += ' · 表单内容已变更，请重新测试';
    } catch (error) { d.hostTestResult.className = 'host-test-result failure'; d.hostTestResult.hidden = false; d.hostTestResult.textContent = '测试失败 · ' + (error.message || '无法测试连接'); }
    finally { d.testHostButton.disabled = false; d.testHostButton.textContent = '重新测试连接'; }
  }
  async function addManualHost() {
    d.saveHostButton.disabled = true; d.testHostButton.disabled = true; d.hostTestResult.hidden = false; d.hostTestResult.className = 'host-test-result'; d.hostTestResult.textContent = '正在测试并保存服务器';
    try {
      const values = manualHostValues(); if (!state.testedHost || !sameHost(state.testedHost, values)) throw new Error('请先测试当前连接配置。');
      const result = await call('host.add', values);
      state.hosts = state.hosts.filter((host) => host.alias !== result.host.alias); state.hosts.push(result.host); renderHosts(); d.hostSelect.value = result.host.alias;
      d.hostPasswordInput.value = ''; state.testedHost = null; d.hostTestResult.className = 'host-test-result success'; d.hostTestResult.textContent = '服务器已添加并通过连接测试。'; d.addHostDetails.open = false;
    } catch (error) { d.hostTestResult.className = 'host-test-result failure'; d.hostTestResult.textContent = '添加失败 · ' + (error.message || '无法保存服务器'); }
    finally { d.testHostButton.disabled = false; d.saveHostButton.disabled = !state.testedHost || !sameHost(state.testedHost, manualHostValues()); }
  }
  async function browse(host, path) {
    if (!host) return; clearDialogError(); d.browseButton.disabled = true;
    try {
      const result = await call('directory.browse', { host, path: path || '.' });
      state.browse = { host, path: result.path || path, parent: result.parent || null, entries: result.entries || [] };
      d.remotePathInput.value = state.browse.path; d.browsePath.textContent = state.browse.path; d.parentDirectoryButton.disabled = !state.browse.parent; renderBrowser();
    } catch (error) { dialogError(error.message || '读取目录失败'); } finally { d.browseButton.disabled = false; }
  }
  function renderBrowser() {
    d.directoryBrowser.replaceChildren();
    const entries = state.browse.entries.filter((entry) => entry.type === 'directory' || entry.type === 'dir').sort(compare);
    if (!entries.length) { const empty = document.createElement('p'); empty.className = 'empty-copy'; empty.textContent = '此目录没有可进入的子目录。'; d.directoryBrowser.append(empty); return; }
    entries.forEach((entry) => { const row = document.createElement('button'); row.type = 'button'; row.className = 'directory-row'; const icon = document.createElement('span'); icon.textContent = '▸'; icon.setAttribute('aria-hidden', 'true'); const name = document.createElement('span'); name.className = 'directory-name'; name.textContent = String(entry.name || entry.path); const arrow = document.createElement('span'); arrow.className = 'directory-arrow'; arrow.textContent = '›'; arrow.setAttribute('aria-hidden', 'true'); row.append(icon, name, arrow); row.onclick = () => browse(state.browse.host, entry.path); d.directoryBrowser.append(row); });
  }

  async function openWorkspace(event) {
    event.preventDefault(); const host = d.hostSelect.value; const path = d.remotePathInput.value.trim(); if (!host || !path) return;
    guard(async () => {
      clearDialogError(); d.confirmWorkspaceButton.disabled = true;
      try { const opened = await call('workspace.open', { host, path }); await bindWorkspace(opened.workspace || opened.binding || opened); d.workspaceDialog.close(); }
      catch (error) { dialogError(error.message || '无法打开远程目录'); throw error; }
      finally { d.confirmWorkspaceButton.disabled = false; }
    });
  }
  async function changeWorkspace() {
    const id = d.workspaceSelect.value; if (!id || id === (state.workspace && state.workspace.id)) return;
    const workspace = state.workspaces.find((item) => item.id === id); if (!workspace) return;
    guard(async () => {
      try { await bindWorkspace(workspace); }
      catch (error) { renderWorkspaces(); throw error; }
    });
  }
  async function bindWorkspace(workspace) {
    if (!workspace || !workspace.id) throw new Error('远程工作区缺少 id');
    await closeTerminal();
    const bound = await call('workspace.bind', { workspaceId: workspace.id }); state.workspace = bound.workspace || bound.binding || bound || workspace; state.binding = state.workspace;
    if (!state.workspaces.some((item) => item.id === state.workspace.id)) state.workspaces.push(state.workspace);
    setHash(state.workspace.id); state.file = null; renderEditor(); renderWorkspaces(); await loadWorkspace();
  }
  async function loadWorkspace() {
    if (!state.workspace) return;
    d.hostLabel.textContent = state.workspace.host || ''; d.workspacePath.textContent = state.workspace.root || ''; d.refreshButton.disabled = false;
    await loadDirectory('.'); await terminalOpen(false);
    if (state.terminal) {
      try { await call('terminal.resize', { terminalId: state.terminal.id, cols: state.terminal.terminal.cols, rows: state.terminal.terminal.rows }); } catch { /* terminal may have exited during initial output */ }
    }
  }
  async function refresh() {
    if (!state.workspace) return;
    guard(async () => { try { await loadDirectory(state.directory || '.'); await terminalOpen(true); notice('远程工作区已刷新', true); } catch (error) { notice(error.message || '刷新失败'); } });
  }
  async function loadDirectory(path) {
    const result = await call('directory.list', { workspaceId: state.workspace.id, path });
    const previousPath = state.directory;
    state.directory = path || '.';
    state.entries = Array.isArray(result.entries) ? result.entries : [];
    if (previousPath && previousPath !== state.directory) { state.file = null; renderEditor(); }
    renderTree();
  }
  function compare(a, b) { return String(a.name || a.path).localeCompare(String(b.name || b.path), 'zh-CN', { numeric: true }); }
  function parentPath(path) { const value = String(path || '.').replace(/\/+$/, ''); const index = value.lastIndexOf('/'); if (index < 0) return '.'; if (index === 0) return '.'; return value.slice(0, index); }
  function isRelativeChild(path) { return path !== '.' && !String(path).startsWith('/') && !String(path).split('/').includes('..'); }
  function renderTree() {
    d.fileTree.replaceChildren();
    if (state.workspace && state.directory && state.directory !== '.') {
      const parent = parentPath(state.directory);
      if (isRelativeChild(state.directory) && (parent === '.' || isRelativeChild(parent))) {
        const up = document.createElement('button'); up.type = 'button'; up.className = 'tree-row'; up.setAttribute('role', 'treeitem');
        const glyph = document.createElement('span'); glyph.className = 'tree-glyph'; glyph.textContent = '↑';
        const label = document.createElement('span'); label.className = 'tree-name'; label.textContent = '上级目录';
        up.append(glyph, label); up.onclick = () => guard(() => loadDirectory(parent)); d.fileTree.append(up);
      }
    }
    const directories = state.entries.filter((entry) => ['directory', 'dir'].includes(entry.type)).sort(compare); const files = state.entries.filter((entry) => !['directory', 'dir'].includes(entry.type)).sort(compare);
    if (!directories.length && !files.length) { const empty = document.createElement('p'); empty.className = 'empty-copy'; empty.textContent = '此目录为空。'; d.fileTree.append(empty); return; }
    [...directories, ...files].forEach((entry) => {
      const isDirectory = ['directory', 'dir'].includes(entry.type); const row = document.createElement('button'); row.type = 'button'; row.className = 'tree-row' + (state.file && state.file.path === entry.path ? ' selected' : ''); row.setAttribute('role', 'treeitem'); row.title = String(entry.path || entry.name);
      const glyph = document.createElement('span'); glyph.className = 'tree-glyph'; glyph.textContent = isDirectory ? '▸' : '·'; glyph.setAttribute('aria-hidden', 'true'); const name = document.createElement('span'); name.className = 'tree-name'; name.textContent = String(entry.name || entry.path); row.append(glyph, name);
      row.onclick = () => { if (isDirectory) guard(() => loadDirectory(entry.path)); else guard(() => openFile(entry)); }; d.fileTree.append(row);
    });
  }
  async function openFile(entry) {
    window.clearTimeout(state.filePollTimer);
    try { const result = await call('file.read', { workspaceId: state.workspace.id, path: entry.path }); const content = normalize(result.content || ''); state.file = Object.assign({}, result, { original: content, content, dirty: false, lineEnding: result.lineEnding || '' }); renderEditor(); renderTree(); watchFile(state.file); }
    catch (error) { notice(error.message || '无法读取文件'); }
  }
  function renderEditor() {
    const file = state.file;
    if (!file) { d.editorEmpty.hidden = false; d.fileContent.hidden = true; d.fileContent.disabled = true; d.saveButton.disabled = true; d.fileName.textContent = '文件编辑器'; d.filePath.textContent = ''; d.fileFormat.textContent = ''; d.fileSyncStatus.textContent = ''; d.conflictNotice.hidden = true; return; }
    d.editorEmpty.hidden = true; d.fileContent.hidden = false; d.fileContent.disabled = false; d.fileContent.value = file.content; d.fileName.textContent = basename(file.path); d.filePath.textContent = joinRemotePath(state.workspace.root, file.path); d.fileFormat.textContent = [file.encoding || 'UTF-8', isCrlf(file.lineEnding) ? 'CRLF' : 'LF'].join(' · '); d.fileSyncStatus.textContent = '自动检查远端更新'; d.conflictNotice.hidden = true; updateDirty();
  }
  function joinRemotePath(root, relative) { return String(root || '').replace(/\/+$/, '') + '/' + String(relative || '').replace(/^\/+/, ''); }
  function basename(path) { return String(path || '').split(/[\\/]/).filter(Boolean).pop() || '文件'; }
  function normalize(value) { return String(value).replace(/\r\n/g, '\n').replace(/\r/g, '\n'); }
  function isCrlf(ending) { return String(ending).toLowerCase() === 'crlf' || ending === '\r\n'; }
  function encodeEnding(value, ending) { return isCrlf(ending) ? String(value).replace(/\n/g, '\r\n') : String(value); }
  function input() { if (!state.file) return; state.file.content = d.fileContent.value; state.file.dirty = state.file.content !== state.file.original; updateDirty(); }
  function dirty() { return Boolean(state.file && state.file.dirty); }
  function updateDirty() { d.dirtyMarker.hidden = !dirty(); d.saveButton.disabled = !dirty(); }
  async function save() {
    const file = state.file; if (!file || !file.dirty || !state.workspace) return; d.saveButton.disabled = true;
    try { const result = await call('file.write', { workspaceId: state.workspace.id, path: file.path, content: encodeEnding(file.content, file.lineEnding), expectedSha256: file.sha256 }); file.sha256 = result.sha256 || file.sha256; file.original = file.content; file.dirty = false; file.externalSha256 = ''; d.conflictNotice.hidden = true; updateDirty(); notice('文件已保存', true); }
    catch (error) { if (error.currentSha256 || error.code === 'CONFLICT' || /conflict|changed|modified|冲突|更新/i.test(String(error.code || '') + ' ' + (error.message || ''))) { d.conflictNotice.hidden = false; notice('保存失败：服务器上的文件已更新'); } else notice(error.message || '保存失败'); updateDirty(); }
  }
  async function reloadFile() {
    if (!state.file || !state.workspace) return;
    try { const result = await call('file.read', { workspaceId: state.workspace.id, path: state.file.path }); const content = normalize(result.content || ''); state.file = Object.assign({}, result, { original: content, content, dirty: false, lineEnding: result.lineEnding || '', externalSha256: '' }); d.conflictNotice.hidden = true; d.fileSyncStatus.textContent = ''; renderEditor(); renderTree(); watchFile(state.file); notice('已读取服务器上的最新版本', true); }
    catch (error) { notice(error.message || '读取最新版本失败'); }
  }

  async function watchFile(file) {
    window.clearTimeout(state.filePollTimer);
    if (!file || state.file !== file || !state.workspace) return;
    try {
      const result = await call('file.stat', { workspaceId: state.workspace.id, path: file.path, expectedSha256: file.sha256 });
      if (state.file !== file) return;
      if (result.type !== 'file') {
        if (file.dirty) {
          file.externalSha256 = result.sha256 || '';
          d.conflictNotice.hidden = false;
          d.fileSyncStatus.textContent = '远端文件已删除或替换，当前草稿已保留';
        } else {
          d.conflictNotice.hidden = false;
          d.fileSyncStatus.textContent = '远端文件已删除或替换';
        }
      } else if (!result.unchanged) {
        if (file.dirty) {
          if (file.externalSha256 !== result.sha256) notice('服务器上的文件已更新。当前编辑内容已保留，请先比较或读取最新版本。');
          file.externalSha256 = result.sha256;
          d.conflictNotice.hidden = false;
        } else {
          const latest = await call('file.read', { workspaceId: state.workspace.id, path: file.path, expectedSha256: file.sha256 });
          if (state.file !== file) return;
          if (file.dirty) {
            file.externalSha256 = latest.sha256 || result.sha256;
            d.conflictNotice.hidden = false;
            d.fileSyncStatus.textContent = '远端文件已更新，当前草稿已保留';
            notice('服务器上的文件已更新。当前编辑内容已保留，请先比较或读取最新版本。');
          } else if (latest.unchanged) {
            file.sha256 = latest.sha256 || result.sha256;
            file.externalSha256 = '';
          } else {
            const content = normalize(latest.content || '');
            Object.assign(file, latest, { original: content, content, dirty: false, lineEnding: latest.lineEnding || '', externalSha256: '' });
            renderEditor();
            renderTree();
            d.fileSyncStatus.textContent = '已同步服务器上的文件更新';
            notice('已同步服务器上的文件更新', true);
          }
        }
      }
    } catch (error) {
      if (state.file === file) {
        if (error.code === 'NOT_FOUND') {
          d.fileSyncStatus.textContent = '远端文件已删除或替换';
          d.conflictNotice.hidden = false;
        } else d.fileSyncStatus.textContent = '同步检查失败';
      }
    }
    if (state.file === file) state.filePollTimer = window.setTimeout(() => watchFile(file), 2000);
  }

  async function runCommandInTerminal(command, cwd) {
    if (!state.terminal || state.terminal.stopped) throw new Error('请先打开远程终端，再运行需要实时显示输出的命令。');
    const started = await call('exec', { command, cwd, stream: true });
    let offset = 0;
    let capturedOutput = '';
    let wasTruncated = false;
    let result;
    do {
      result = await call('terminal.command.poll', { terminalId: started.terminalId, commandId: started.commandId, offset });
      if (result.output) capturedOutput += result.output;
      offset = Number(result.offset || offset);
      if (result.truncated && !wasTruncated) {
        wasTruncated = true;
        state.terminal?.terminal.write('\r\n[Codex 命令输出超出缓存上限，较早输出已截断]\r\n');
      }
      if (state.terminal?.stopped && !result.done) throw new Error('远程终端已关闭，命令输出读取已停止。');
      if (!result.done) await new Promise((resolve) => window.setTimeout(resolve, 80));
    } while (!result.done);
    if (state.terminal && !state.terminal.stopped) state.terminal.terminal.write('\r\n[Codex 命令结束，退出码 ' + result.exitCode + ']\r\n');
    if (result.error) throw new Error(result.error);
    return { cwd: started.cwd, exitCode: result.exitCode, stdout: capturedOutput, stderr: '', streamed: true, truncated: wasTruncated };
  }

  async function terminalOpen(reopen) {
    if (!state.workspace) return; if (reopen) await closeTerminal(); if (state.terminal) return; d.terminalEmpty.hidden = true; d.terminalReconnect.disabled = true; d.terminalStatus.textContent = '正在启动';
    if (!window.Terminal) { d.terminalStatus.textContent = '终端组件未加载'; d.terminalEmpty.hidden = false; d.terminalReconnect.disabled = !state.workspace; notice('本地 xterm.js 组件尚未加载'); return; }
    let terminal = null;
    try {
      const fitAddon = window.FitAddon && window.FitAddon.FitAddon ? new window.FitAddon.FitAddon() : null;
      terminal = new window.Terminal({ convertEol: true, cursorBlink: true, fontFamily: 'IBM Plex Mono, Cascadia Code, Consolas, monospace', fontSize: 12, scrollback: 4000, theme: { background: '#1c2026', foreground: '#e4e8ed', cursor: '#9bd4bf', selectionBackground: '#446c5e' } });
      if (fitAddon) terminal.loadAddon(fitAddon); terminal.open(d.terminalContainer); if (fitAddon) fitAddon.fit();
      const remote = await call('terminal.open', { workspaceId: state.workspace.id, cols: terminal.cols || 80, rows: terminal.rows || 24 });
      state.terminal = { terminal, fitAddon, id: remote.id, offset: Number(remote.offset || 0), stopped: false, inputQueue: Promise.resolve(), decoder: new TextDecoder() };
      terminal.onData((data) => terminalWrite(data));
      d.terminalStatus.textContent = '已连接'; d.terminalReconnect.disabled = false; d.terminalClose.disabled = false; await pollTerminal();
    } catch (error) { d.terminalStatus.textContent = '连接失败'; d.terminalEmpty.hidden = false; d.terminalReconnect.disabled = !state.workspace; d.terminalClose.disabled = true; if (terminal) { terminal.dispose(); d.terminalContainer.replaceChildren(); } notice(error.message || '无法启动远程终端'); await disposeTerminal(); }
  }
  function terminalWrite(data) {
    const terminal = state.terminal; if (!terminal || terminal.stopped) return;
    terminal.inputQueue = terminal.inputQueue.then(async () => {
      if (state.terminal !== terminal || terminal.stopped) return;
      await call('terminal.write', { terminalId: terminal.id, data: toBase64(data) });
    }).catch((error) => notice(error.message || '终端输入失败'));
  }
  async function pollTerminal() {
    const current = state.terminal; if (!current || current.stopped) return;
    try {
      const result = await call('terminal.poll', { terminalId: current.id, offset: current.offset }); if (state.terminal !== current || current.stopped) return;
      if (result.data) current.terminal.write(fromBase64(result.data, !result.exited)); current.offset = Number(result.offset === undefined ? current.offset : result.offset);
      if (result.exited) { const tail = current.decoder.decode(); if (tail) current.terminal.write(tail); current.stopped = true; const exit = result.exitCode == null ? '' : '，退出码 ' + result.exitCode; current.terminal.write('\r\n[进程已退出' + exit + ']\r\n'); d.terminalStatus.textContent = '已退出'; return; }
      state.pollTimer = window.setTimeout(pollTerminal, 80);
    } catch (error) { if (state.terminal === current && !current.stopped) { current.terminal.write('\r\n[终端连接已断开]\r\n'); d.terminalStatus.textContent = '已断开'; notice(error.message || '终端连接已断开'); } }
  }
  async function closeTerminal() {
    if (!state.terminal) return; const current = state.terminal; current.stopped = true; state.terminal = null; window.clearTimeout(state.pollTimer);
    try { await call('terminal.close', { terminalId: current.id }); } catch { /* remote terminal may already be gone */ }
    current.terminal.dispose(); d.terminalContainer.replaceChildren(); d.terminalEmpty.hidden = false; d.terminalStatus.textContent = state.workspace ? '已关闭' : '等待工作区'; d.terminalReconnect.disabled = !state.workspace; d.terminalClose.disabled = true;
  }
  async function disposeTerminal() { if (!state.terminal) return; const current = state.terminal; current.stopped = true; state.terminal = null; window.clearTimeout(state.pollTimer); try { await call('terminal.close', { terminalId: current.id }); } catch { /* remote terminal may already be gone */ } current.terminal.dispose(); }
  function fitTerminal() { if (!state.terminal) return; try { state.terminal.fitAddon && state.terminal.fitAddon.fit(); } catch { /* terminal hidden during resize */ } }

  function guard(action) { if (!dirty()) { Promise.resolve(action()).catch((error) => notice(error.message || '操作失败')); return; } state.discardAction = action; d.discardDialog.showModal(); }
  function discard(confirmed) {
    if (d.discardDialog.open) d.discardDialog.close();
    const action = state.discardAction; state.discardAction = null;
    if (!confirmed || !action) { renderTree(); renderWorkspaces(); return; }
    const previousFile = state.file;
    if (previousFile) { previousFile.dirty = false; updateDirty(); }
    Promise.resolve(action()).catch((error) => {
      if (state.file === previousFile && previousFile) { previousFile.dirty = previousFile.content !== previousFile.original; updateDirty(); }
      notice(error.message || '操作失败');
    });
  }
  function notice(message, success) { window.clearTimeout(state.noticeTimer); d.noticeText.textContent = message; d.notice.classList.toggle('success', Boolean(success)); d.notice.hidden = false; state.noticeTimer = window.setTimeout(clearNotice, success ? 2600 : 6000); }
  function clearNotice() { d.notice.hidden = true; }
  function clearDialogError() { d.dialogError.hidden = true; d.dialogError.textContent = ''; }
  function dialogError(message) { d.dialogError.textContent = message; d.dialogError.hidden = false; }
  function toBase64(value) { const bytes = new TextEncoder().encode(value); let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte); return btoa(binary); }
  function fromBase64(value, streaming) { const binary = atob(value || ''); const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0)); return state.terminal.decoder.decode(bytes, { stream: Boolean(streaming) }); }
})();
