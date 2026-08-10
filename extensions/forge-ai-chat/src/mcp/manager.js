const vscode = require('vscode');
const { McpClient } = require('./client.js');

/**
 * MCP Manager — Centralized lifecycle and discovery for MCP servers.
 */
class McpManager {
  constructor() {
    this._clients = new Map();
    this._configs = [];
    this._started = false;
    this._settingsListener = null;
    this._toolsChangeHandler = null;
    this._disposed = false;
  }

  initialize() {
    if (this._started) return;
    this._started = true;
    this._loadConfigs();
    this._settingsListener = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('forge.mcpServers')) {
        this._loadConfigs();
        this._syncServers().catch(err => {
          console.error('Forge MCP: Error syncing servers:', err.message);
        });
      }
    });
    console.log('Forge MCP: Manager initialized with', this._configs.length, 'server(s)');
  }

  onToolsChange(handler) { this._toolsChangeHandler = handler; }

  async startAll() {
    if (!this._started) this.initialize();
    const results = [];
    for (const config of this._configs) {
      if (config.enabled !== false) {
        results.push(await this._startServer(config));
      }
    }
    return results;
  }

  stopAll() {
    for (const [name, client] of this._clients) {
      try { client.disconnect(); } catch {}
    }
    this._clients.clear();
    this._notifyToolsChange();
  }

  async stopServer(name) {
    const client = this._clients.get(name);
    if (client) {
      try { client.disconnect(); } catch {}
      this._clients.delete(name);
      this._notifyToolsChange();
    }
  }

  async _startServer(config) {
    const existing = this._clients.get(config.name);
    if (existing) {
      try { existing.disconnect(); } catch {}
      this._clients.delete(config.name);
    }
    const client = new McpClient(config);
    client.onDisconnect(() => this._notifyToolsChange());
    try {
      await client.connect();
      this._clients.set(config.name, client);
      console.log('Forge MCP: Connected to "' + config.name + '" with', client.toolCount, 'tool(s)');
      this._notifyToolsChange();
      return { name: config.name, status: 'connected', toolCount: client.toolCount };
    } catch (err) {
      console.error('Forge MCP: Failed to connect to "' + config.name + '":', err.message);
      this._notifyToolsChange();
      return { name: config.name, status: 'error', error: err.message };
    }
  }

  getAllTools() {
    const allTools = [];
    for (const [name, client] of this._clients) {
      if (!client.connected) continue;
      for (const tool of client.tools) {
        allTools.push({
          name: name + '::' + tool.name,
          originalName: tool.name,
          description: tool.description || '',
          inputSchema: tool.inputSchema || {},
          serverName: name,
        });
      }
    }
    return allTools;
  }

  async callTool(serverName, toolName, args = {}) {
    const client = this._clients.get(serverName);
    if (!client) throw new Error('MCP server not found: "' + serverName + '"');
    if (!client.connected) throw new Error('MCP server "' + serverName + '" is not connected');
    return await client.callTool(toolName, args);
  }

  async discoverServers() {
    if (!this._started) this.initialize();
    this._loadConfigs();
    await this._syncServers();
  }

  getServerStatuses() {
    const statuses = [];
    for (const config of this._configs) {
      const client = this._clients.get(config.name);
      if (client && client.connected) {
        statuses.push({ name: config.name, transport: config.transport, status: 'connected', toolCount: client.toolCount, connectedAt: client.connectTime });
      } else if (client) {
        statuses.push({ name: config.name, transport: config.transport, status: 'disconnected' });
      } else {
        statuses.push({ name: config.name, transport: config.transport || 'stdio', status: 'disconnected' });
      }
    }
    return statuses;
  }

  resolveTool(toolName) {
    const separator = '::';
    const separatorIdx = toolName.indexOf(separator);
    if (separatorIdx !== -1) {
      const serverName = toolName.slice(0, separatorIdx);
      const originalName = toolName.slice(separatorIdx + 2);
      if (this._clients.has(serverName)) return { serverName, toolName: originalName };
    }
    for (const [serverName, client] of this._clients) {
      if (!client.connected) continue;
      for (const tool of client.tools) {
        if (tool.name === toolName) return { serverName, toolName };
      }
    }
    return null;
  }

  async restartAll() {
    this.stopAll();
    await new Promise(resolve => setTimeout(resolve, 500));
    return await this.startAll();
  }

  dispose() {
    this._disposed = true;
    this.stopAll();
    if (this._settingsListener) {
      this._settingsListener.dispose();
      this._settingsListener = null;
    }
    this._started = false;
  }

  _loadConfigs() {
    const config = vscode.workspace.getConfiguration('forge');
    this._configs = config.get('mcpServers', []);
  }

  async _syncServers() {
    const configuredNames = new Set(this._configs.map(c => c.name));
    const connectedNames = new Set(this._clients.keys());
    for (const name of connectedNames) {
      if (!configuredNames.has(name)) await this.stopServer(name);
    }
    for (const config of this._configs) {
      if (config.enabled !== false && !this._clients.has(config.name)) {
        await this._startServer(config);
      }
    }
  }

  _notifyToolsChange() {
    if (this._toolsChangeHandler) this._toolsChangeHandler(this.getAllTools());
  }
}

let _instance = null;
function getMcpManager() {
  if (!_instance) _instance = new McpManager();
  return _instance;
}

module.exports = { McpManager, getMcpManager };
