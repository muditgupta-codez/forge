const vscode = require('vscode');

class ForgeChatProvider {
  constructor() {
    this._onDidChange = new vscode.EventEmitter();
    this.onDidChange = this._onDidChange.event;
    this._messages = [];
    this._isLoading = false;
    this._streamingContent = '';
    this._view = null;
  }

  resolveWebviewView(webviewView) {
    this._view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [],
    };

    const welcome = 'Welcome to Forge! I\'m your AI coding assistant. I can help you write code, explain concepts, and debug issues. What are you working on?';
    this._messages = [{ role: 'assistant', content: welcome }];
    this._updateWebview();

    webviewView.webview.onDidReceiveMessage((msg) => {
      switch (msg.type) {
        case 'sendMessage':
          this._handleSend(msg.text);
          break;
        case 'clearChat':
          this._clearChat();
          break;
      }
    });
  }

  _updateWebview() {
    if (!this._view) return;
    const msgs = this._streamingContent
      ? [...this._messages, { role: 'assistant', content: this._streamingContent, streaming: true }]
      : this._messages;

    this._view.webview.html = this._getHtml(msgs, this._isLoading);
  }

  async _handleSend(text) {
    const trimmed = text.trim();
    if (!trimmed || this._isLoading) return;

    this._messages.push({ role: 'user', content: trimmed });
    this._isLoading = true;
    this._streamingContent = '';
    this._updateWebview();

    try {
      const config = vscode.workspace.getConfiguration('forge');
      const apiKey = config.get('apiKey', '');
      const apiUrl = config.get('apiUrl', 'https://api.opencode-zen.com/v1/chat/completions');
      const model = config.get('model', 'deepseek-v4-flash-free');

      if (!apiKey) {
        await this._simulateResponse(trimmed);
      } else {
        await this._fetchResponse(trimmed, apiKey, apiUrl, model);
      }
    } catch (err) {
      this._messages.push({ role: 'assistant', content: `Error: ${err.message}` });
    } finally {
      this._isLoading = false;
      this._streamingContent = '';
      this._updateWebview();
    }
  }

  async _fetchResponse(userMsg, apiKey, apiUrl, model) {
    const history = this._messages
      .filter(m => m.role !== 'system')
      .slice(-10)
      .map(m => ({ role: m.role, content: m.content }));

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: 'You are Forge AI, an expert programming assistant.' },
          ...history,
        ],
        stream: true,
        temperature: 0.7,
        max_tokens: 4096,
      }),
    });

    if (!response.ok) throw new Error(`API error ${response.status}`);

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let fullContent = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      const chunk = decoder.decode(value, { stream: true });
      const lines = chunk.split('\n').filter(l => l.trim());

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const data = line.slice(6);
        if (data === '[DONE]') continue;

        try {
          const parsed = JSON.parse(data);
          const content = parsed.choices?.[0]?.delta?.content || '';
          fullContent += content;
          this._streamingContent = fullContent;
          this._updateWebview();
        } catch {}
      }
    }

    this._messages.push({ role: 'assistant', content: fullContent });
  }

  async _simulateResponse(userMsg) {
    const lower = userMsg.toLowerCase();
    let response = '';

    await new Promise(resolve => setTimeout(resolve, 300));

    const responses = {
      hello: "Hello! I'm your AI coding assistant. How can I help you today?",
      code: "Here's an example:\n\n```typescript\nfunction fibonacci(n: number): number {\n  if (n <= 1) return n;\n  return fibonacci(n - 1) + fibonacci(n - 2);\n}\n```",
      debug: "I'd be happy to help debug your code. Could you share the error message?",
      react: "Here's a React component:\n\n```tsx\nfunction Hello({ name }: { name: string }) {\n  return <h1>Hello, {name}!</h1>;\n}\n```",
    };

    if (lower.includes('hello') || lower.includes('hi')) response = responses.hello;
    else if (lower.includes('function') || lower.includes('code')) response = responses.code;
    else if (lower.includes('debug') || lower.includes('error')) response = responses.debug;
    else if (lower.includes('react') || lower.includes('component')) response = responses.react;
    else response = `Great question! I can help with code, debugging, concepts, and more. Could you provide more details?`;

    this._streamingContent = '';
    for (let i = 0; i < response.length; i += 5) {
      this._streamingContent = response.slice(0, i + 5);
      this._updateWebview();
      await new Promise(r => setTimeout(r, 10));
    }
    this._messages.push({ role: 'assistant', content: response });
  }

  _clearChat() {
    this._messages = [{ role: 'assistant', content: 'Conversation cleared. How can I help you?' }];
    this._updateWebview();
  }

  _getHtml(messages, isLoading) {
    const theme = vscode.window.activeColorTheme.kind === vscode.ColorThemeKind.Dark ? 'dark' : 'light';
    const bg = theme === 'dark' ? '#1e1e1e' : '#ffffff';
    const fg = theme === 'dark' ? '#cccccc' : '#333333';
    const bubbleUser = theme === 'dark' ? '#2b2b2b' : '#e8e8e8';
    const bubbleAssistant = theme === 'dark' ? '#1e1e1e' : '#ffffff';

    return `<!DOCTYPE html>
<html>
<head>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: ${bg}; color: ${fg}; height: 100vh; display: flex; flex-direction: column; overflow: hidden; }
    .messages { flex: 1; overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 8px; }
    .msg { display: flex; flex-direction: column; max-width: 100%; }
    .msg.user { align-items: flex-end; }
    .msg.assistant { align-items: flex-start; }
    .bubble { padding: 8px 12px; border-radius: 8px; font-size: 13px; line-height: 1.5; max-width: 95%; white-space: pre-wrap; word-wrap: break-word; }
    .msg.user .bubble { background: #007acc; color: #fff; border-bottom-right-radius: 2px; }
    .msg.assistant .bubble { background: ${bubbleAssistant}; color: ${fg}; border: 1px solid var(--border, #3c3c3c); border-bottom-left-radius: 2px; }
    .input-area { padding: 8px; border-top: 1px solid #3c3c3c; display: flex; gap: 6px; }
    textarea { flex: 1; padding: 8px 12px; font-size: 13px; background: #3c3c3c; border: 1px solid #5a5a5a; border-radius: 6px; color: #fff; resize: none; outline: none; min-height: 36px; max-height: 120px; font-family: inherit; }
    textarea:focus { border-color: #007acc; }
    button { width: 36px; height: 36px; border: none; background: #007acc; color: #fff; border-radius: 6px; cursor: pointer; flex-shrink: 0; display: flex; align-items: center; justify-content: center; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    button:hover:not(:disabled) { background: #1a8ad4; }
    .loading { display: flex; align-items: center; gap: 6px; padding: 4px 0; font-size: 12px; color: #6e6e6e; }
    .dots { display: flex; gap: 3px; }
    .dots span { width: 5px; height: 5px; border-radius: 50%; background: #6e6e6e; animation: bounce 1.4s infinite ease-in-out both; }
    .dots span:nth-child(1) { animation-delay: -0.32s; }
    .dots span:nth-child(2) { animation-delay: -0.16s; }
    @keyframes bounce { 0%,80%,100% { transform: scale(0); } 40% { transform: scale(1); } }
    code { background: rgba(0,0,0,0.2); padding: 1px 4px; border-radius: 3px; font-size: 12px; }
    pre { background: rgba(0,0,0,0.3); padding: 8px; border-radius: 4px; overflow-x: auto; margin: 4px 0; }
    pre code { background: none; padding: 0; }
  </style>
</head>
<body>
  <div class="messages" id="messages">
    ${messages.map(m => `
      <div class="msg ${m.role}">
        <div class="bubble">${this._escapeHtml(m.content)}</div>
      </div>
    `).join('')}
    ${isLoading && messages.every(m => !m.streaming) ? `
      <div class="loading">
        <span>Thinking</span>
        <div class="dots"><span></span><span></span><span></span></div>
      </div>
    ` : ''}
  </div>
  <div class="input-area">
    <textarea id="input" rows="1" placeholder="Ask AI..." ${isLoading ? 'disabled' : ''}></textarea>
    <button id="sendBtn" ${isLoading ? 'disabled' : ''}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z"/></svg>
    </button>
  </div>
  <script>
    const vscode = acquireVsCodeApi();
    const input = document.getElementById('input');
    const sendBtn = document.getElementById('sendBtn');
    const messages = document.getElementById('messages');

    function send() {
      const text = input.value.trim();
      if (!text) return;
      vscode.postMessage({ type: 'sendMessage', text });
      input.value = '';
      input.style.height = 'auto';
    }

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
    });
    input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 120) + 'px'; });
    sendBtn.addEventListener('click', send);
    messages.scrollTop = messages.scrollHeight;

    // Auto-scroll when messages change
    const observer = new MutationObserver(() => { messages.scrollTop = messages.scrollHeight; });
    observer.observe(messages, { childList: true, subtree: true, characterData: true });
  </script>
</body>
</html>`;
  }

  _escapeHtml(text) {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
}

function activate(context) {
  const provider = new ForgeChatProvider();

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('forgeChat', provider),

    vscode.commands.registerCommand('forge.chat.focus', () => {
      vscode.commands.executeCommand('workbench.view.extension.forge-sidebar');
    }),

    vscode.commands.registerCommand('forge.chat.clear', () => {
      provider._clearChat();
    })
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
