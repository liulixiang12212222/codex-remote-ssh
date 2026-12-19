(() => {
  const pending = new Map();
  let nextRequestId = 0;
  let initializePromise;
  let hostContext = {};

  function request(method, params = {}) {
    const id = ++nextRequestId;
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        pending.delete(id);
        reject(new Error('Codex 工具调用超时'));
      }, 120000);
      pending.set(id, { resolve, reject, timer });
      window.parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
    });
  }

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (!message || message.jsonrpc !== '2.0') return;

    if (message.id !== undefined && (message.result !== undefined || message.error !== undefined)) {
      const call = pending.get(message.id);
      if (!call) return;
      pending.delete(message.id);
      window.clearTimeout(call.timer);
      if (message.error) call.reject(new Error(message.error.message || 'Codex 工具调用失败'));
      else call.resolve(message.result);
      return;
    }

    window.dispatchEvent(new CustomEvent('codex-mcp-notification', { detail: message }));
  });

  async function initialize() {
    if (!initializePromise) {
      initializePromise = request('ui/initialize', {
        appInfo: { name: 'codex-remote-ssh', version: '0.1.6' },
        appCapabilities: {},
        protocolVersion: '2026-01-26',
      }).then((response) => {
        const result = response?.result ?? response;
        hostContext = result?.hostContext || {};
        const toolMetadata = hostContext.toolInfo?.tool?._meta || hostContext.toolInfo?._meta || {};
        const turn = toolMetadata['x-codex-turn-metadata']
          || hostContext._meta?.['x-codex-turn-metadata']
          || hostContext.metadata;
        const threadId = turn?.thread_id || hostContext.thread?.id || hostContext.threadId || hostContext.thread_id;
        window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized' }, '*');
        return { hostContext, threadId: typeof threadId === 'string' ? threadId : '' };
      }).catch((error) => {
        initializePromise = null;
        throw error;
      });
    }
    return initializePromise;
  }

  async function callTool(name, argumentsValue = {}, threadId = '') {
    const initialized = await initialize();
    const thread = threadId || initialized.threadId;
    const params = { name, arguments: argumentsValue };
    if (thread) params._meta = { 'x-codex-turn-metadata': { thread_id: thread } };
    return request('tools/call', params);
  }

  window.codexRemoteMcp = { initialize, callTool };
})();
