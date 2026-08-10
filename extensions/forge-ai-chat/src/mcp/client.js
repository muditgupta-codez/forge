const { spawn } = require('child_process');

/**
 * MCP Client — communicates with a single MCP server using JSON-RPC over stdio or HTTP.
 */
class McpClient {
  constructor(config) {
    this._config = config;
    this._name = config.name;
    this._transport = config.transport || 'stdio';
    this._process = null;
    this._connected = false;
    this._connecting = false;
    this._disconnected = false;
    this._requestId = 0;
    this._pendingRequests = new Map();
    this._buffer = '';
    this._serverInfo = null;
    this._capabilities = null;
    this._tools = [];
    this._connectTime = null;
    this._reconnectAttempts = 0;
    this._maxReconnectAttempts = 3;
    this._reconnectDelay = 1000;
    this._messageHandler = null;
    this._disconnectHandler = null;
    this._onStdoutData = this._onStdoutData.bind(this);
    this._onStderrData = this._onStderrData.bind(this);
    this._onProcessExit = this._onProcessExit.bind(this);
  }

  get name() { return this._name; }
  get config() { return this._config; }
  get connected() { return this._connected; }
  get serverInfo() { return this._serverInfo; }
  get capabilities() { return this._capabilities; }
  get toolCount() { return this._tools.length; }
  get tools() { return [...this._tools]; }
  get connectTime() { return this._connectTime; }

  async connect() {
    if (this._connected) return;
    if (this._connecting) throw new Error('Already connecting to ' + this._name);
    this._connecting = true;
    this._disconnected = false;

    try {
      if (this._transport === 'stdio') {
        await this._connectStdio();
      } else if (this._transport === 'http') {
        await this._connectHttp();
      } else {
        throw new Error('Unsupported transport: ' + this._transport);
      }
      await this._initialize();
      this._connected = true;
      this._connecting = false;
      this._connectTime = Date.now();
      this._reconnectAttempts = 0;
      await this._discoverTools();
    } catch (err) {
      this._connecting = false;
      this._cleanup();
      throw err;
    }
  }

  disconnect() {
    this._disconnected = true;
    this._connected = false;
    this._connecting = false;
    this._cleanup();
  }

  async listTools() {
    if (!this._connected) throw new Error('Not connected to MCP server: ' + this._name);
    return [...this._tools];
  }

  async callTool(toolName, args = {}) {
    if (!this._connected) throw new Error('Not connected to MCP server: ' + this._name);
    return await this._sendRequest('tools/call', { name: toolName, arguments: args });
  }

  onMessage(handler) { this._messageHandler = handler; }
  onDisconnect(handler) { this._disconnectHandler = handler; }

  async reconnect() {
    if (this._reconnectAttempts >= this._maxReconnectAttempts) return false;
    this._reconnectAttempts++;
    const delay = this._reconnectDelay * Math.pow(2, this._reconnectAttempts - 1);
    await new Promise(resolve => setTimeout(resolve, delay));
    try {
      this._cleanup();
      await this.connect();
      return true;
    } catch { return false; }
  }

  async _connectStdio() {
    const { command, args = [] } = this._config;
    if (!command) throw new Error('MCP server "' + this._name + '" has no command configured');

    return new Promise((resolve, reject) => {
      try {
        const child = spawn(command, args, {
          stdio: ['pipe', 'pipe', 'pipe'],
          env: { ...process.env },
          shell: process.platform === 'win32',
        });
        this._process = child;
        child.stdout.on('data', this._onStdoutData);
        child.stderr.on('data', this._onStderrData);
        child.on('exit', this._onProcessExit);
        child.on('error', (err) => reject(new Error('Failed to start "' + this._name + '": ' + err.message)));
        setTimeout(resolve, 200);
      } catch (err) {
        reject(new Error('Failed to spawn "' + this._name + '": ' + err.message));
      }
    });
  }

  async _connectHttp() {
    const { url } = this._config;
    if (!url) throw new Error('MCP server "' + this._name + '" has no URL configured');
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { 'User-Agent': 'Forge-MCP/1.0' },
        signal: AbortSignal.timeout(5000),
      });
    } catch (fetchErr) {
      throw new Error('Cannot connect to MCP server at "' + url + '": ' + fetchErr.message);
    }
  }

  async _initialize() {
    const result = await this._sendRequest('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {}, resources: {} },
      clientInfo: { name: 'forge-ai-chat', version: '0.1.0' },
    });
    this._serverInfo = result.serverInfo || null;
    this._capabilities = result.capabilities || null;
    this._sendNotification('notifications/initialized', {}).catch(() => {});
  }

  async _discoverTools() {
    try {
      const result = await this._sendRequest('tools/list', {});
      this._tools = (result.tools || []).map(tool => ({
        name: tool.name,
        description: tool.description || '',
        inputSchema: tool.inputSchema || tool.parameters || {},
      }));
    } catch (err) {
      console.error('Forge MCP: Failed to discover tools from "' + this._name + '":', err.message);
      this._tools = [];
    }
  }

  async _sendRequest(method, params = {}) {
    const id = ++this._requestId;
    const request = { jsonrpc: '2.0', id, method, params };
    if (this._transport === 'http') {
      return this._sendHttpRequest(request);
    } else {
      return this._sendStdioRequest(request, id);
    }
  }

  async _sendNotification(method, params = {}) {
    const request = { jsonrpc: '2.0', method, params };
    if (this._transport === 'http') {
      try { await fetch(this._config.url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'Forge-MCP/1.0' }, body: JSON.stringify(request), signal: AbortSignal.timeout(5000) }); } catch {}
    } else {
      this._writeToStdin(JSON.stringify(request) + '\n');
    }
  }

  async _sendStdioRequest(request, id) {
    return new Promise((resolve, reject) => {
      if (!this._process || this._process.killed) {
        reject(new Error('Process not running: ' + this._name));
        return;
      }
      const timeout = setTimeout(() => {
        this._pendingRequests.delete(id);
        reject(new Error('Request timed out: ' + request.method));
      }, 30000);
      this._pendingRequests.set(id, { resolve, reject, timeout });
      this._writeToStdin(JSON.stringify(request) + '\n');
    });
  }

  async _sendHttpRequest(request) {
    const url = this._config.url;
    if (!url) throw new Error('No URL configured for HTTP MCP server: ' + this._name);
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Forge-MCP/1.0' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error('HTTP request failed: ' + response.status + ' ' + text.slice(0, 200));
    }
    const result = await response.json();
    if (result.error) throw new Error('MCP error: ' + (result.error.message || JSON.stringify(result.error)));
    return result.result;
  }

  _writeToStdin(data) {
    if (this._process && this._process.stdin && !this._process.stdin.destroyed) {
      this._process.stdin.write(data);
    }
  }

  _onStdoutData(data) {
    this._buffer += data.toString();
    const lines = this._buffer.split('\n');
    this._buffer = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const message = JSON.parse(trimmed);
        this._handleMessage(message);
      } catch (err) {
        console.log('Forge MCP [' + this._name + ']:', trimmed);
      }
    }
  }

  _onStderrData(data) {
    const text = data.toString().trim();
    if (text) console.log('Forge MCP [' + this._name + ' stderr]:', text);
  }

  _onProcessExit(code, signal) {
    console.log('Forge MCP: Server "' + this._name + '" exited with code', code, 'signal', signal);
    this._connected = false;
    this._connecting = false;
    for (const [id, pending] of this._pendingRequests) {
      clearTimeout(pending.timeout);
      pending.reject(new Error('Server "' + this._name + '" disconnected'));
    }
    this._pendingRequests.clear();
    if (this._disconnectHandler) this._disconnectHandler({ code, signal });
    if (!this._disconnected) this.reconnect().catch(() => {});
  }

  _handleMessage(message) {
    if (message.id !== undefined && this._pendingRequests.has(message.id)) {
      const pending = this._pendingRequests.get(message.id);
      this._pendingRequests.delete(message.id);
      clearTimeout(pending.timeout);
      if (message.error) pending.reject(new Error(message.error.message || 'MCP error'));
      else pending.resolve(message.result || {});
      return;
    }
    if (this._messageHandler) this._messageHandler(message);
  }

  _cleanup() {
    if (this._process) {
      try { if (!this._process.killed) this._process.kill('SIGTERM'); } catch {}
      this._process = null;
    }
    for (const [id, pending] of this._pendingRequests) {
      clearTimeout(pending.timeout);
      pending.reject(new Error('Client disconnected'));
    }
    this._pendingRequests.clear();
  }
}

module.exports = { McpClient };
