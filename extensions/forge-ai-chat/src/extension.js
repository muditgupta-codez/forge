const vscode = require('vscode');
const path = require('path');
const { getMcpManager } = require('./mcp/manager.js');

// ── Configuration ──

const API_URL = 'https://opencode.ai/zen/go/v1/chat/completions';
const DEFAULT_MODEL = 'deepseek-v4-flash';

function getConfig() {
  const config = vscode.workspace.getConfiguration('forge');
  return {
    apiKey: config.get('apiKey', ''),
    apiUrl: config.get('apiUrl', API_URL),
    model: config.get('model', DEFAULT_MODEL),
  };
}

// ── Tool Definitions ──

const TOOLS = [
  {
    name: 'read_file',
    description: 'Read file contents. Include offset and limit to read a specific range of lines.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute file path' },
        offset: { type: 'number', description: 'Starting line (1-indexed)' },
        limit: { type: 'number', description: 'Number of lines to read' },
      },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description: 'Write content to a file (overwrites existing). Creates parent directories if needed.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute file path' },
        content: { type: 'string', description: 'Full file content' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description: 'Apply a search-and-replace edit. The oldString must match exactly. Use this instead of write_file for small changes.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute file path' },
        oldString: { type: 'string', description: 'Exact text to find and replace' },
        newString: { type: 'string', description: 'Replacement text' },
      },
      required: ['path', 'oldString', 'newString'],
    },
  },
  {
    name: 'create_file',
    description: 'Create a new file with the given content. Fails if the file already exists.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute file path' },
        content: { type: 'string', description: 'File content' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'run_terminal',
    description: 'Run a shell command in the workspace directory. Returns stdout and stderr.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to execute' },
      },
      required: ['command'],
    },
  },
  {
    name: 'search_files',
    description: 'Find files by glob pattern (e.g. **/*.ts, src/**/*.js).',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Glob pattern to match files' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'grep_search',
    description: 'Search file contents using a regular expression.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Regex pattern to search' },
        include: { type: 'string', description: 'File glob pattern to narrow search' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'list_dir',
    description: 'List files and directories at a given path.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute directory path' },
      },
      required: ['path'],
    },
  },
  {
    name: 'get_workspace_info',
    description: 'Get workspace folder structure and metadata.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
];

// ── Tool Handlers ──

async function executeTool(toolCall) {
  const { name, arguments: args } = toolCall.function;
  const parsed = JSON.parse(args);

  switch (name) {
    case 'read_file': {
      const doc = await vscode.workspace.openTextDocument(parsed.path);
      const text = doc.getText();
      if (parsed.offset || parsed.limit) {
        const lines = text.split('\n');
        const start = (parsed.offset || 1) - 1;
        const end = parsed.limit ? start + parsed.limit : lines.length;
        return lines.slice(start, end).join('\n');
      }
      return text;
    }
    case 'write_file': {
      const uri = vscode.Uri.file(parsed.path);
      await vscode.workspace.fs.createDirectory(uri.with({ path: path.dirname(uri.path) }));
      const edit = new vscode.WorkspaceEdit();
      const doc = await vscode.workspace.openTextDocument(uri).catch(() => null);
      if (doc) {
        edit.replace(uri, new vscode.Range(0, 0, doc.lineCount, 0), parsed.content);
      } else {
        edit.createFile(uri, { ignoreIfExists: false });
        edit.insert(uri, new vscode.Position(0, 0), parsed.content);
      }
      await vscode.workspace.applyEdit(edit);
      return `Written ${parsed.path}`;
    }
    case 'edit_file': {
      const uri = vscode.Uri.file(parsed.path);
      const doc = await vscode.workspace.openTextDocument(uri);
      const text = doc.getText();
      const idx = text.indexOf(parsed.oldString);
      if (idx === -1) throw new Error(`Could not find exact match for oldString in ${parsed.path}`);
      const before = text.slice(0, idx);
      const prefixLines = before.split('\n').length;
      const prefixCol = before.length - before.lastIndexOf('\n') - 1;
      const oldLines = parsed.oldString.split('\n');
      const range = new vscode.Range(
        new vscode.Position(prefixLines - 1, prefixCol),
        new vscode.Position(prefixLines - 1 + oldLines.length - 1, oldLines[oldLines.length - 1].length)
      );
      const edit = new vscode.WorkspaceEdit();
      edit.replace(uri, range, parsed.newString);
      await vscode.workspace.applyEdit(edit);
      return `Edited ${parsed.path}`;
    }
    case 'create_file': {
      const uri = vscode.Uri.file(parsed.path);
      await vscode.workspace.fs.createDirectory(uri.with({ path: path.dirname(uri.path) }));
      const edit = new vscode.WorkspaceEdit();
      edit.createFile(uri, { ignoreIfExists: true });
      edit.insert(uri, new vscode.Position(0, 0), parsed.content);
      await vscode.workspace.applyEdit(edit);
      return `Created ${parsed.path}`;
    }
    case 'run_terminal': {
      const output = await new Promise((resolve, reject) => {
        const cp = require('child_process');
        const cwd = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath || process.cwd();
        cp.exec(parsed.command, { cwd, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
          if (err && !stdout) reject(new Error(stderr || err.message));
          else resolve(stdout + (stderr ? '\n' + stderr : ''));
        });
      });
      return output || '(no output)';
    }
    case 'search_files': {
      const result = await vscode.workspace.findFiles(parsed.pattern, undefined, 200);
      return result.map(f => f.fsPath).join('\n');
    }
    case 'grep_search': {
      const include = parsed.include ? `**/${parsed.include}` : '**';
      const result = await vscode.workspace.findFiles(include, undefined, 200);
      const matches = [];
      const regex = new RegExp(parsed.pattern, 'gi');
      for (const file of result) {
        try {
          const doc = await vscode.workspace.openTextDocument(file);
          const text = doc.getText();
          let match;
          while ((match = regex.exec(text)) !== null) {
            const line = text.slice(0, match.index).split('\n').length;
            matches.push(`${file.fsPath}:${line}: ${match[0].slice(0, 120)}`);
            if (matches.length >= 100) break;
          }
        } catch {}
        if (matches.length >= 100) break;
      }
      return matches.join('\n') || '(no matches)';
    }
    case 'list_dir': {
      const entries = await vscode.workspace.fs.readDirectory(vscode.Uri.file(parsed.path));
      return entries.map(([name, type]) => (type === vscode.FileType.Directory ? name + '/' : name)).join('\n');
    }
    case 'get_workspace_info': {
      const folders = vscode.workspace.workspaceFolders || [];
      return JSON.stringify({ folders: folders.map(f => f.uri.fsPath) }, null, 2);
    }
    default:
      // MCP tool routing
      if (name && name.includes('::')) {
        const separatorIdx = name.indexOf('::');
        const serverName = name.slice(0, separatorIdx);
        const toolName = name.slice(separatorIdx + 2);
        try {
          const manager = getMcpManager();
          const result = await manager.callTool(serverName, toolName, parsed);
          if (result && result.content) {
            if (Array.isArray(result.content)) {
              return result.content.map(c => c.text || JSON.stringify(c)).join('\n');
            }
            return typeof result.content === 'string' ? result.content : JSON.stringify(result.content);
          }
          return JSON.stringify(result);
        } catch (mcpErr) {
          throw new Error(`MCP tool "${name}" failed: ${mcpErr.message}`);
        }
      }
      throw new Error(`Unknown tool: ${name}`);
  }
}

// ── Context Management ──

function resolveMentions(text) {
  const mentions = [];
  const regex = /@(\S+)/g;
  let match;
  while ((match = regex.exec(text)) !== null) {
    mentions.push(match[1]);
  }
  return mentions;
}

async function buildContext(userText) {
  const contextParts = [];

  const mentions = resolveMentions(userText);
  for (const mention of mentions) {
    try {
      const uris = await vscode.workspace.findFiles(`**/${mention}*`, undefined, 5);
      for (const uri of uris.slice(0, 3)) {
        const doc = await vscode.workspace.openTextDocument(uri);
        contextParts.push(`<file path="${uri.fsPath}">\n${doc.getText()}\n</file>`);
      }
    } catch {}
  }

  const editor = vscode.window.activeTextEditor;
  if (editor && !mentions.length) {
    const doc = editor.document;
    const selection = editor.selection;
    if (!selection.isEmpty) {
      contextParts.push(`<selection file="${doc.uri.fsPath}">\n${doc.getText(selection)}\n</selection>`);
    }
    if (vscode.workspace.getConfiguration('forge').get('autoContext', true)) {
      contextParts.push(`<active_file path="${doc.uri.fsPath}">\n${doc.getText().slice(0, 4000)}\n</active_file>`);
    }
  }

  return contextParts.join('\n\n');
}

// ── AI Streaming with Tool Calling ──

async function* streamAI(messages, options = {}) {
  const { apiKey, apiUrl, model } = getConfig();
  const cfg = { apiKey, apiUrl: apiUrl || options.apiUrl || API_URL, model: model || options.model || DEFAULT_MODEL };

  if (!cfg.apiKey) {
    yield* simulateResponse(messages[messages.length - 1]?.content || '');
    return;
  }

  const body = {
    model: cfg.model,
    messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...messages],
    stream: true,
    temperature: 0.7,
    max_tokens: 8192,
  };

  if (options.useTools !== false) {
    body.tools = TOOLS;
    body.tool_choice = 'auto';
  }

  const response = await fetch(cfg.apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${cfg.apiKey}` },
    body: JSON.stringify(body),
  });

  if (!response.ok) throw new Error(`API error ${response.status}`);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentToolCalls = {};

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const data = line.slice(6).trim();
      if (!data || data === '[DONE]') continue;
      try {
        const parsed = JSON.parse(data);
        const delta = parsed.choices?.[0]?.delta;
        if (!delta) continue;

        if (delta.tool_calls) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            if (!currentToolCalls[idx]) {
              currentToolCalls[idx] = {
                id: tc.id || `call_${idx}_${Date.now()}`,
                type: 'function',
                function: { name: tc.function?.name || '', arguments: '' },
              };
            }
            if (tc.id) currentToolCalls[idx].id = tc.id;
            if (tc.function?.name) currentToolCalls[idx].function.name += tc.function.name;
            if (tc.function?.arguments) currentToolCalls[idx].function.arguments += tc.function.arguments;
          }
          continue;
        }

        if (delta.content) {
          if (Object.keys(currentToolCalls).length > 0) {
            yield { type: 'tool_calls', toolCalls: Object.values(currentToolCalls) };
            currentToolCalls = {};
          }
          yield { type: 'content', text: delta.content };
        }
      } catch {}
    }
  }

  if (Object.keys(currentToolCalls).length > 0) {
    yield { type: 'tool_calls', toolCalls: Object.values(currentToolCalls) };
  }
}

async function* simulateResponse(userMsg) {
  const lower = userMsg.toLowerCase();
  const responses = {
    hello: "Hello! I'm your AI coding assistant. How can I help you today?",
    code: "Here's an example:\n\n```typescript\nfunction fibonacci(n: number): number {\n  if (n <= 1) return n;\n  return fibonacci(n - 1) + fibonacci(n - 2);\n}\n```",
    debug: "I'd be happy to help debug your code. Could you share the error message?",
    react: "Here's a React component:\n\n```tsx\nfunction Hello({ name }: { name: string }) {\n  return <h1>Hello, {name}!</h1>;\n}\n```",
  };

  let response = "Great question! I can help with code, debugging, concepts, and more. Could you provide more details?";
  if (lower.includes('hello') || lower.includes('hi')) response = responses.hello;
  else if (lower.includes('function') || lower.includes('code')) response = responses.code;
  else if (lower.includes('debug') || lower.includes('error')) response = responses.debug;
  else if (lower.includes('react') || lower.includes('component')) response = responses.react;

  await new Promise(r => setTimeout(r, 300));
  for (let i = 0; i < response.length; i += 5) {
    yield { type: 'content', text: response.slice(i, i + 5) };
    await new Promise(r => setTimeout(r, 10));
  }
}

async function callAI(messages, options = {}) {
  let full = '';
  for await (const chunk of streamAI(messages, { ...options, useTools: false })) {
    if (chunk.type === 'content') full += chunk.text;
  }
  return full;
}

// ── Slash Commands ──

const SLASH_COMMANDS = {
  fix: { description: 'Fix bugs in the selected code', prompt: 'Fix any bugs or issues in the following code. Return only the corrected code with a brief explanation of what was fixed:\n\n{{input}}' },
  explain: { description: 'Explain how the selected code works', prompt: 'Explain the following code in detail:\n\n{{input}}' },
  test: { description: 'Generate unit tests for the selected code', prompt: 'Generate comprehensive unit tests for the following code. Include edge cases:\n\n{{input}}' },
  edit: { description: 'Edit code using a natural language instruction', prompt: 'Apply the following change instruction to the code:\n\nInstruction: {{input}}' },
  review: { description: 'Review code for issues and improvements', prompt: 'Review the following code for bugs, performance issues, style problems, and security concerns:\n\n{{input}}' },
  doc: { description: 'Generate documentation for the selection', prompt: 'Generate documentation comments and a brief README-style description for:\n\n{{input}}' },
};

function resolveSlashCommand(text) {
  const match = text.match(/^\/(\w+)\s*(.*)/s);
  if (!match) return null;
  const [, cmd, rest] = match;
  const command = SLASH_COMMANDS[cmd.toLowerCase()];
  if (!command) return null;
  return { command: cmd.toLowerCase(), prompt: command.prompt.replace('{{input}}', rest.trim() || '(selection)'), input: rest.trim() };
}

const SYSTEM_PROMPT = `You are Forge AI, an expert programming assistant built into the Forge IDE.

You have access to tools that let you read, write, and edit files, run terminal commands, search code, and explore the workspace.

GUIDELINES:
- Use tools proactively when they help answer the user's question
- When editing files, prefer edit_file over write_file for targeted changes
- After creating or editing files, summarize what was changed
- When running terminal commands, prefer non-interactive commands
- Read relevant files before making changes to understand the codebase
- Use grep_search to find relevant code before editing
- Be concise but thorough in your explanations`;

// ── Chat Provider ──

class ForgeChatProvider {
  constructor(extensionContext) {
    this._onDidChange = new vscode.EventEmitter();
    this.onDidChange = this._onDidChange.event;
    this._context = extensionContext;
    this._messages = extensionContext?.globalState.get('forgeChat.messages', []) || [];
    this._isLoading = false;
    this._streamingContent = '';
    this._currentToolCalls = [];
    this._view = null;
  }

  resolveWebviewView(webviewView) {
    this._view = webviewView;
    webviewView.webview.options = { enableScripts: true, localResourceRoots: [] };
    this._update();
    webviewView.webview.onDidReceiveMessage(msg => {
      switch (msg.type) {
        case 'sendMessage': this._handleSend(msg.text); break;
        case 'clearChat': this._clear(); break;
        case 'applyEdit': this._applyEdit(msg); break;
        case 'ready': break;
      }
    });
  }

  _update() {
    if (!this._view) return;
    const msgs = this._streamingContent
      ? [...this._messages, { role: 'assistant', content: this._streamingContent, streaming: true, toolCalls: this._currentToolCalls.length > 0 ? this._currentToolCalls : undefined }]
      : this._messages;
    this._view.webview.html = getChatHtml(msgs, this._isLoading);
    if (!this._isLoading && !this._streamingContent && this._context) {
      const toStore = this._messages.map(m => ({ role: m.role, content: m.content }));
      this._context.globalState.update('forgeChat.messages', toStore.slice(-50));
    }
  }

  async _handleSend(text) {
    const trimmed = text.trim();
    if (!trimmed || this._isLoading) return;

    const slashCmd = resolveSlashCommand(trimmed);
    const displayText = slashCmd
      ? `/${slashCmd.command}${slashCmd.input ? ` ${slashCmd.input}` : ''}`
      : trimmed;

    this._messages.push({ role: 'user', content: displayText });
    this._isLoading = true;
    this._streamingContent = '';
    this._currentToolCalls = [];
    this._update();

    try {
      const context = await buildContext(trimmed);
      let apiMsgs = this._messages
        .filter(m => m.role !== 'system')
        .slice(-20)
        .map(m => ({ role: m.role || 'assistant', content: m.toolResults ? undefined : (m.content || '') }))
        .filter(m => m.content !== undefined || m.role === 'assistant');

      if (slashCmd) {
        apiMsgs = [{ role: 'system', content: slashCmd.prompt }, ...apiMsgs];
      }

      let currentMsgs = [...apiMsgs];
      if (context) {
        currentMsgs[0] = { ...currentMsgs[0], content: currentMsgs[0].content + '\n\n<context>\n' + context + '\n</context>' };
      }

      let toolRound = 0;
      const maxToolRounds = 10;

      while (toolRound < maxToolRounds) {
        const stream = streamAI(currentMsgs);
        let hasToolCalls = false;

        for await (const chunk of stream) {
          if (chunk.type === 'content') {
            this._streamingContent += chunk.text;
            this._update();
          } else if (chunk.type === 'tool_calls') {
            hasToolCalls = true;
            this._currentToolCalls = chunk.toolCalls.map(tc => ({
              ...tc,
              status: 'running',
              result: null,
            }));
            this._update();
          }
        }

        if (!hasToolCalls) break;

        const toolResults = [];
        for (const tc of this._currentToolCalls) {
          try {
            const result = await executeTool(tc);
            tc.status = 'done';
            tc.result = result;
            toolResults.push({ role: 'tool', content: result, tool_call_id: tc.id });
          } catch (err) {
            tc.status = 'error';
            tc.result = err.message;
            toolResults.push({ role: 'tool', content: `Error: ${err.message}`, tool_call_id: tc.id });
          }
          this._update();
        }

        const assistantMsg = { role: 'assistant', content: this._streamingContent || null, tool_calls: this._currentToolCalls.map(tc => ({ id: tc.id, type: 'function', function: { name: tc.function.name, arguments: tc.function.arguments } })) };
        currentMsgs = [...currentMsgs, assistantMsg, ...toolResults];
        this._streamingContent = '';
        this._currentToolCalls = [];
        toolRound++;
      }

      this._messages.push({ role: 'assistant', content: this._streamingContent || '(Done)' });
    } catch (err) {
      this._messages.push({ role: 'assistant', content: `Error: ${err.message}` });
    } finally {
      this._isLoading = false;
      this._streamingContent = '';
      this._currentToolCalls = [];
      this._update();
    }
  }

  async _applyEdit(msg) {
    const { path: filePath, oldString, newString } = msg;
    try {
      const uri = vscode.Uri.file(filePath);
      const doc = await vscode.workspace.openTextDocument(uri);
      const text = doc.getText();
      const idx = text.indexOf(oldString);
      if (idx === -1) { vscode.window.showErrorMessage('Could not apply edit: text not found'); return; }
      const before = text.slice(0, idx);
      const line = before.split('\n').length - 1;
      const col = before.length - before.lastIndexOf('\n') - 1;
      const oldLines = oldString.split('\n');
      const range = new vscode.Range(line, col, line + oldLines.length - 1, oldLines[oldLines.length - 1].length);
      const edit = new vscode.WorkspaceEdit();
      edit.replace(uri, range, newString);
      await vscode.workspace.applyEdit(edit);
      vscode.window.showTextDocument(uri);
    } catch (err) {
      vscode.window.showErrorMessage(`Failed to apply edit: ${err.message}`);
    }
  }

  _clear() {
    this._messages = [];
    if (this._context) this._context.globalState.update('forgeChat.messages', []);
    this._update();
  }
}

// ── Code Actions ──

const CODE_ACTION_KINDS = ['explain', 'fix', 'optimize'];

class ForgeCodeActionProvider {
  provideCodeActions(document, range) {
    const selection = document.getText(range);
    if (!selection.trim()) return;
    return CODE_ACTION_KINDS.map(kind => {
      const action = new vscode.CodeAction(`Forge AI: ${kind.charAt(0).toUpperCase() + kind.slice(1)}`, vscode.CodeActionKind.RefactorExtract);
      action.command = { command: 'forge.runCodeAction', title: '', arguments: [kind, selection] };
      return action;
    });
  }
}

async function handleCodeAction(kind, selectedText) {
  const prompts = {
    explain: `Explain the following code briefly:\n\n${selectedText}`,
    fix: `Find and fix any bugs or issues in the following code. Show only the fixed version with a short explanation:\n\n${selectedText}`,
    optimize: `Optimize the following code for performance and readability. Show only the optimized version with a short explanation:\n\n${selectedText}`,
  };

  const doc = await vscode.workspace.openTextDocument({ content: `# Forge AI: ${kind.charAt(0).toUpperCase() + kind.slice(1)}\n\n` });
  const editor = await vscode.window.showTextDocument(doc, { preview: true, preserveFocus: true });
  const edit = new vscode.WorkspaceEdit();

  try {
    const result = await callAI([{ role: 'user', content: prompts[kind] }]);
    edit.insert(doc.uri, new vscode.Position(0, 0), `# Forge AI: ${kind.charAt(0).toUpperCase() + kind.slice(1)}\n\n${result}`);
    await vscode.workspace.applyEdit(edit);
  } catch (err) {
    edit.insert(doc.uri, new vscode.Position(0, 0), `Error: ${err.message}`);
    await vscode.workspace.applyEdit(edit);
  }
}

// ── Inline Completions ──

class ForgeInlineCompletionProvider {
  async provideInlineCompletionItems(document, position) {
    const config = vscode.workspace.getConfiguration('forge');
    if (!config.get('inlineCompletions.enabled', true)) return;

    const line = document.lineAt(position.line).text;
    const prefix = line.slice(0, position.character);
    const trimmed = prefix.trim();

    if (trimmed.length < 2) return;
    if (/^[}\])\]"'`]+$/.test(trimmed)) return;

    const maxLines = config.get('inlineCompletions.maxLines', 10);
    const linesBefore = Math.min(position.line, 15);
    const startLine = Math.max(0, position.line - linesBefore);
    const contextRange = new vscode.Range(startLine, 0, position.line, position.character);
    const contextText = document.getText(contextRange);

    const prompt = `Continue the following code. Only return the continuation, no explanation:\n\n${contextText}`;

    try {
      const result = await callAI([{ role: 'user', content: prompt }], { maxTokens: maxLines * 20 });
      const filtered = result.split('\n').slice(0, maxLines).join('\n').trimEnd();
      if (!filtered) return;

      const item = new vscode.InlineCompletionItem(filtered);
      item.range = new vscode.Range(position, position);
      return [item];
    } catch {
      return;
    }
  }
}

// ── Activation ──

function activate(context) {
  const chatProvider = new ForgeChatProvider(context);

  // One-time window reload to clear cached view error state
  const hasReloaded = context.globalState.get('forgeChat.hasReloaded');
  if (!hasReloaded) {
    context.globalState.update('forgeChat.hasReloaded', true).then(() => {
      setTimeout(() => {
        vscode.commands.executeCommand('workbench.action.reloadWindow');
      }, 1000);
    });
  }

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('forgeChatPanel', chatProvider, {
      webviewOptions: { retainContextWhenHidden: true }
    }),

    vscode.commands.registerCommand('forge.chat.focus', () => {
      vscode.commands.executeCommand('workbench.view.extension.forge-sidebar');
    }),

    vscode.commands.registerCommand('forge.chat.clear', () => {
      chatProvider._clear();
    }),

    vscode.commands.registerCommand('forge.runCodeAction', (kind, text) => {
      handleCodeAction(kind, text);
    }),

    vscode.languages.registerCodeActionsProvider(
      { scheme: 'file', pattern: '**' },
      new ForgeCodeActionProvider(),
      { providedCodeActionKinds: [vscode.CodeActionKind.RefactorExtract] }
    ),

    vscode.languages.registerInlineCompletionItemProvider(
      { pattern: '**' },
      new ForgeInlineCompletionProvider()
    ),
  );

  // ── MCP Initialization ──
  const mcpManager = getMcpManager();
  mcpManager.initialize();
  mcpManager.startAll().catch(err => {
    console.error('Forge MCP: Error starting servers:', err.message);
  });
  chatProvider._mcpManager = mcpManager;

  // ── MCP Commands ──
  context.subscriptions.push(
    vscode.commands.registerCommand('forge.mcp.add', async () => {
      const name = await vscode.window.showInputBox({ prompt: 'Enter a name for the MCP server', placeHolder: 'e.g., my-filesystem' });
      if (!name) return;
      const transport = await vscode.window.showQuickPick(['stdio', 'http'], { placeHolder: 'Select transport type' });
      if (!transport) return;
      let config = { name: name.trim(), transport };
      if (transport === 'stdio') {
        const command = await vscode.window.showInputBox({ prompt: 'Enter the command to start the server', placeHolder: 'e.g., npx -y @anthropic/mcp-filesystem /path' });
        if (!command) return;
        const parts = command.trim().split(/\s+/);
        config.command = parts[0];
        config.args = parts.slice(1);
      } else {
        const url = await vscode.window.showInputBox({ prompt: 'Enter the server URL', placeHolder: 'e.g., http://localhost:3000/mcp' });
        if (!url) return;
        config.url = url;
      }
      const enabled = await vscode.window.showQuickPick(['Yes', 'No'], { placeHolder: 'Enable on startup?' });
      config.enabled = enabled === 'Yes';
      const cfg = vscode.workspace.getConfiguration('forge');
      const servers = cfg.get('mcpServers', []);
      servers.push(config);
      await cfg.update('mcpServers', servers, vscode.ConfigurationTarget.Global);
      vscode.window.showInformationMessage(`MCP server "${name}" added.`);
    }),

    vscode.commands.registerCommand('forge.mcp.remove', async () => {
      const cfg = vscode.workspace.getConfiguration('forge');
      const servers = cfg.get('mcpServers', []);
      if (servers.length === 0) { vscode.window.showInformationMessage('No MCP servers configured.'); return; }
      const items = servers.map(s => ({ label: s.name, description: s.transport }));
      const selected = await vscode.window.showQuickPick(items, { placeHolder: 'Select server to remove' });
      if (!selected) return;
      await mcpManager.stopServer(selected.label);
      const updated = servers.filter(s => s.name !== selected.label);
      await cfg.update('mcpServers', updated, vscode.ConfigurationTarget.Global);
      vscode.window.showInformationMessage(`MCP server "${selected.label}" removed.`);
    }),

    vscode.commands.registerCommand('forge.mcp.list', () => {
      const statuses = mcpManager.getServerStatuses();
      const cfg = vscode.workspace.getConfiguration('forge');
      const servers = cfg.get('mcpServers', []);
      if (servers.length === 0) { vscode.window.showInformationMessage('No MCP servers configured.'); return; }
      const statusMap = {};
      for (const s of statuses) statusMap[s.name] = s;
      const lines = servers.map(s => {
        const st = statusMap[s.name];
        const icon = st?.status === 'connected' ? '✅' : st?.status === 'error' ? '❌' : '⏹️';
        return `${icon} ${s.name} (${s.transport}) — ${st?.status || 'disconnected'}${st?.toolCount ? ', ' + st.toolCount + ' tools' : ''}`;
      });
      vscode.window.showQuickPick(lines, { placeHolder: 'MCP Servers' });
    }),

    vscode.commands.registerCommand('forge.mcp.restart', async () => {
      vscode.window.showInformationMessage('Restarting MCP servers...');
      try {
        const results = await mcpManager.restartAll();
        const connected = results.filter(r => r.status === 'connected');
        vscode.window.showInformationMessage(`MCP servers restarted: ${connected.length} connected.`);
      } catch (err) {
        vscode.window.showErrorMessage('Failed to restart MCP servers: ' + err.message);
      }
    }),
  );

  // Reveal the chat view automatically on activation
  setTimeout(() => {
    vscode.commands.executeCommand('workbench.view.extension.forge-sidebar');
  }, 1000);
}

function deactivate() {}

// ── HTML Template ──

function getChatHtml(messages, isLoading) {
  try {
    const theme = vscode.window.activeColorTheme.kind === vscode.ColorThemeKind.Dark ? 'dark' : 'light';
    const isDark = theme === 'dark';
    const bg = isDark ? '#1e1e1e' : '#ffffff';
    const fg = isDark ? '#d4d4d4' : '#333333';
    const inputBg = isDark ? '#3c3c3c' : '#f0f0f0';
    const border = isDark ? '#3c3c3c' : '#e0e0e0';
    const accent = '#007acc';
    const toolBg = isDark ? '#2d2d2d' : '#f5f5f5';
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:${bg};color:${fg};height:100vh;display:flex;flex-direction:column;overflow:hidden;font-size:13px}
#messages{flex:1;overflow-y:auto;padding:8px;display:flex;flex-direction:column;gap:6px}
.msg{display:flex;flex-direction:column;max-width:100%}
.msg.user{align-items:flex-end}
.msg.assistant{align-items:flex-start}
.bubble{padding:8px 12px;border-radius:8px;line-height:1.5;max-width:100%;white-space:pre-wrap;word-wrap:break-word}
.msg.user .bubble{background:${accent};color:#fff;border-bottom-right-radius:2px;font-size:13px}
.msg.assistant .bubble{background:${bg};color:${fg};border:1px solid ${border};border-bottom-left-radius:2px;font-size:13px;width:100%}
.msg.assistant .bubble.streaming{border-color:${accent}}
.msg.system{align-items:center;font-size:11px;color:#888;padding:2px}
.bubble img{max-width:100%}
.bubble h1,.bubble h2,.bubble h3{margin:8px 0 4px}
.bubble p{margin:4px 0}
.bubble ul,.bubble ol{padding-left:20px;margin:4px 0}
.bubble li{margin:2px 0}
.bubble pre{background:${isDark?'#1e1e1e':'#f5f5f5'};padding:8px;border-radius:4px;overflow-x:auto;margin:6px 0;border:1px solid ${border}}
.bubble pre code{background:none;padding:0;font-size:12px;color:${fg};display:block}
.bubble code{background:${isDark?'rgba(255,255,255,0.1)':'rgba(0,0,0,0.08)'};padding:1px 4px;border-radius:3px;font-size:12px}
.bubble table{border-collapse:collapse;margin:6px 0}
.bubble th,.bubble td{border:1px solid ${border};padding:4px 8px;text-align:left}
.bubble th{background:${isDark?'#2d2d2d':'#f0f0f0'}}
.tool-calls{margin:4px 0;font-size:12px}
.tool-call{border:1px solid ${border};border-radius:4px;margin:3px 0;font-size:12px;overflow:hidden}
.tool-call summary{cursor:pointer;padding:6px 8px;display:flex;align-items:center;gap:6px;user-select:none}
.tool-call summary:hover{background:${isDark?'rgba(255,255,255,0.05)':'rgba(0,0,0,0.02)'}}
.tool-call summary .name{font-weight:600;color:${accent}}
.tool-call summary .status{font-size:10px;color:#888;margin-left:auto}
.tool-call .details{padding:4px 8px 8px;border-top:1px solid ${border}}
.tool-call .args{color:#888;font-family:monospace;font-size:11px;white-space:pre-wrap;margin-bottom:4px}
.tool-call .result{margin-top:4px;padding:4px;background:${isDark?'#252526':'#fafafa'};border-radius:3px;font-family:monospace;font-size:11px;white-space:pre-wrap;max-height:300px;overflow-y:auto}
.tool-call .result.error{color:#f48771}
.tool-call.done{border-left:3px solid #4ec9b0}
.tool-call.running{border-left:3px solid ${accent}}
.tool-call.error{border-left:3px solid #f48771}
.result-details{margin-top:4px;font-size:11px}
.result-details summary{cursor:pointer;padding:2px 4px;color:${accent};font-size:11px;background:${isDark?'rgba(0,0,0,0.2)':'rgba(0,0,0,0.03)'};border-radius:3px}
.result-details .result{margin-top:2px}
.apply-btn{display:inline-block;margin:4px 2px;padding:3px 8px;background:${accent};color:#fff;border:none;border-radius:3px;cursor:pointer;font-size:11px}
.apply-btn:hover{opacity:0.9}
.diff{margin:4px 0;font-family:monospace;font-size:11px;line-height:1.5}
.diff-add{color:#4ec9b0;background:${isDark?'rgba(78,201,176,0.12)':'rgba(78,201,176,0.12)'};padding:0 4px}
.diff-remove{color:#f48771;background:${isDark?'rgba(244,135,113,0.12)':'rgba(244,135,113,0.12)'};padding:0 4px}
.diff-context{padding:0 4px;color:${fg};opacity:0.7}
.diff-summary{font-size:11px;color:#888;margin:4px 0}
.copy-btn{float:right;padding:1px 6px;background:${isDark?'#3c3c3c':'#e8e8e8'};border:1px solid ${border};border-radius:3px;cursor:pointer;font-size:10px;color:${fg}}
.copy-btn:hover{background:${accent};color:#fff}
#input-area{padding:8px;border-top:1px solid ${border};display:flex;flex-direction:column;gap:4px}
#input-wrap{display:flex;gap:6px;align-items:flex-end}
textarea{flex:1;padding:8px 12px;font-size:13px;background:${inputBg};border:1px solid ${border};border-radius:6px;color:${fg};resize:none;outline:none;min-height:36px;max-height:120px;font-family:inherit}
textarea:focus{border-color:${accent}}
#sendBtn{width:36px;height:36px;border:none;background:${accent};color:#fff;border-radius:6px;cursor:pointer;flex-shrink:0;display:flex;align-items:center;justify-content:center}
#sendBtn:disabled{opacity:.5;cursor:not-allowed}
#sendBtn:hover:not(:disabled){background:#1a8ad4}
#context-bar{display:flex;gap:4px;flex-wrap:wrap;font-size:11px;color:#888;min-height:0}
.context-tag{background:${isDark?'#2d2d2f':'#f0f0f0'};padding:2px 6px;border-radius:3px;border:1px solid ${border};display:flex;align-items:center;gap:3px}
.context-tag .remove{cursor:pointer;color:#888;font-size:14px;line-height:1;margin-left:2px}
.context-tag .remove:hover{color:${fg}}
.loading{display:flex;align-items:center;gap:6px;padding:8px 0;font-size:12px;color:#888}
.dots{display:flex;gap:3px}
.dots span{width:5px;height:5px;border-radius:50%;background:#888;animation:bounce 1.4s infinite ease-in-out both}
.dots span:nth-child(1){animation-delay:-.32s}
.dots span:nth-child(2){animation-delay:-.16s}
@keyframes bounce{0%,80%,100%{transform:scale(0)}40%{transform:scale(1)}}
.welcome{text-align:center;padding:20px;color:#888}
.welcome h2{color:${fg};margin-bottom:8px}
.welcome p{font-size:12px;line-height:1.6}
.shortcuts{margin-top:12px;font-size:11px}
.shortcuts kbd{background:${isDark?'#3c3c3c':'#f0f0f0'};padding:1px 4px;border-radius:3px;border:1px solid ${border}}
</style>
</head>
<body>
<div id="messages">
${messages.length === 0 ? getWelcomeHtml(fg) : messages.map(m => renderMessage(m, isDark)).join('')}
${isLoading ? '<div class="loading"><span>Thinking</span><div class="dots"><span></span><span></span><span></span></div></div>' : ''}
</div>
<div id="input-area">
  <div id="context-bar"></div>
  <div id="input-wrap">
    <textarea id="input" rows="1" placeholder="Ask AI... (@ to mention files)" ${isLoading ? 'disabled' : ''}></textarea>
    <button id="sendBtn" ${isLoading ? 'disabled' : ''}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z"/></svg>
    </button>
  </div>
</div>
<script>
(function(){
const a=acquireVsCodeApi();
const input=document.getElementById('input');
const sendBtn=document.getElementById('sendBtn');
const msgs=document.getElementById('messages');
const ctxBar=document.getElementById('context-bar');
let justSent=false;

function send(){const t=input.value.trim();if(!t)return;a.postMessage({type:'sendMessage',text:t});input.value='';input.style.height='auto';ctxBar.innerHTML='';justSent=true}

input.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();send()}});
input.addEventListener('input',()=>{input.style.height='auto';input.style.height=Math.min(input.scrollHeight,120)+'px';checkMentions()});
sendBtn.addEventListener('click',send);

function checkMentions(){const t=input.value;const m=t.match(/@(\\S*)$/);if(m){ctxBar.innerHTML='<span style="color:#888;font-size:11px">Mention files: type filename after @</span>';return}const s=t.match(/^\/(\w*)$/);if(s&&s[1].length>0){const cmds=['fix','explain','test','edit','review','doc'].filter(c=>c.startsWith(s[1]));if(cmds.length){ctxBar.innerHTML='<span style="color:#888;font-size:11px">Commands: '+cmds.map(c=>'/'+c).join(', ')+'</span>';return}}ctxBar.innerHTML=''}

document.addEventListener('click',e=>{const btn=e.target.closest('.apply-btn');if(btn){a.postMessage({type:'applyEdit',path:btn.dataset.path,oldString:btn.dataset.old,newString:btn.dataset.new})}});

const obs=new MutationObserver(()=>{msgs.scrollTop=msgs.scrollHeight;if(justSent){input.focus();justSent=false}});
obs.observe(msgs,{childList:true,subtree:true,characterData:true});
msgs.scrollTop=msgs.scrollHeight;
input.focus();
})();
</script>
</body>
</html>`;
  } catch (e) {
    return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>Forge AI</title></head><body style="padding:20px;font-family:sans-serif"><h2>Forge AI</h2><p style="color:red">Error: ${escapeHtml(e?.message || e)}</p><p>Chat view ready.</p></body></html>`;
  }
}

function getWelcomeHtml(fg) {
  return '<div class="welcome">' +
    '<h2>Forge AI</h2>' +
    '<p>I can help you write code, explain concepts, debug issues, and more.</p>' +
    '<p>Use <kbd>@file</kbd> to reference files, or just ask a question.</p>' +
    '</div>';
}

function renderMessage(m, isDark) {
  if (m.role === 'user') {
    return `<div class="msg user"><div class="bubble">${escapeHtml(m.content)}</div></div>`;
  }
  if (m.role === 'assistant' || m.role === 'system') {
    const streaming = m.streaming ? ' streaming' : '';
    let toolHtml = '';
    if (m.toolCalls && m.toolCalls.length > 0) {
      toolHtml = '<div class="tool-calls">' + m.toolCalls.map(tc => renderToolCall(tc)).join('') + '</div>';
    }
    const content = m.content ? renderMarkdown(m.content) : '';
    return `<div class="msg assistant"><div class="bubble${streaming}">${toolHtml}${content}</div></div>`;
  }
  return '';
}

function renderToolCall(tc) {
  let name = tc.function?.name || tc.name || 'tool';
  let argsStr = '';
  try { argsStr = JSON.stringify(JSON.parse(tc.function?.arguments || '{}'), null, 2); } catch { argsStr = tc.function?.arguments || ''; }

  const isRunning = tc.status === 'running';
  const isError = tc.status === 'error';
  const statusIcon = isRunning ? '⏳' : isError ? '❌' : '✅';
  const statusText = isRunning ? 'running' : isError ? 'error' : 'done';

  let bodyHtml = `<div class="args">${escapeHtml(argsStr)}</div>`;

  if (tc.result !== null && tc.result !== undefined) {
    const resultStr = String(tc.result);
    if (name === 'edit_file' && resultStr.startsWith('Edited ')) {
      try {
        const parsed = JSON.parse(tc.function?.arguments || '{}');
        if (parsed.oldString && parsed.newString) {
          bodyHtml += renderDiff(parsed.oldString, parsed.newString);
        } else {
          bodyHtml += renderResult(resultStr, isError);
        }
      } catch {
        bodyHtml += renderResult(resultStr, isError);
      }
    } else {
      bodyHtml += renderResult(resultStr, isError);
    }
  }

  return `<details class="tool-call ${tc.status || ''}">
    <summary><span class="name">${statusIcon} ${name}</span> <span class="status">${statusText}</span></summary>
    <div class="details">${bodyHtml}</div>
  </details>`;
}

function renderResult(resultStr, isError) {
  const maxLen = 500;
  if (resultStr.length > maxLen) {
    return `<details class="result-details"><summary>Output (${resultStr.length} chars)</summary><div class="result${isError ? ' error' : ''}">${escapeHtml(resultStr)}</div></details>`;
  }
  return `<div class="result${isError ? ' error' : ''}">${escapeHtml(resultStr)}</div>`;
}

function renderDiff(oldStr, newStr) {
  const oldLines = oldStr.split('\n');
  const newLines = newStr.split('\n');
  let addedLines = 0, removedLines = 0;

  let html = '<div class="diff">';
  const maxLen = Math.max(oldLines.length, newLines.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < oldLines.length && i < newLines.length && oldLines[i] === newLines[i]) {
      html += `<div class="diff-context"> ${escapeHtml(oldLines[i])}</div>`;
    } else {
      if (i < oldLines.length) { removedLines++; html += `<div class="diff-remove">-${escapeHtml(oldLines[i])}</div>`; }
      if (i < newLines.length) { addedLines++; html += `<div class="diff-add">+${escapeHtml(newLines[i])}</div>`; }
    }
  }
  html += '</div>';

  const summary = [];
  if (addedLines) summary.push(`+${addedLines} added`);
  if (removedLines) summary.push(`-${removedLines} removed`);
  return `<div class="diff-summary">${summary.join(', ')}</div>${html}`;
}

function renderMarkdown(text) {
  let html = escapeHtml(text);

  html = html.replace(/```(\w*)\n([\s\S]*?)```/g, (_, lang, code) => {
    const trimmed = code.replace(/\\n$/, '');
    const langLabel = lang ? ` ${lang}` : '';
    return `<div style="position:relative"><button class="copy-btn" onclick="(function(){const t=this.nextElementSibling.textContent;navigator.clipboard.writeText(t).then(()=>{const o=this.textContent;this.textContent='Copied!';setTimeout(()=>{this.textContent=o},1500)})})()">Copy${langLabel}</button><pre><code>${escapeHtml(trimmed)}</code></pre></div>`;
  });

  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');

  html = html.replace(/^### (.+)$/gm, '<h3>$1</h3>');
  html = html.replace(/^## (.+)$/gm, '<h2>$1</h2>');
  html = html.replace(/^# (.+)$/gm, '<h1>$1</h1>');

  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');

  html = html.replace(/^- (.+)$/gm, '<li>$1</li>');
  html = html.replace(/(<li>.*<\/li>\n?)+/g, '<ul>$&</ul>');

  html = html.replace(/^(\d+)\. (.+)$/gm, '<li value="$1">$2</li>');

  html = html.replace(/\n\n/g, '</p><p>');
  html = '<p>' + html + '</p>';
  html = html.replace(/<p><\/p>/g, '');

  return html;
}

function escapeHtml(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

module.exports = { activate, deactivate };
