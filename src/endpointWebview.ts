import * as vscode from 'vscode';
import { buildExampleFromSchema } from './openapiLoader';
import { AuthConfig, EndpointItem, OpenApiSpec } from './types';

export interface WebviewContext {
  spec: OpenApiSpec;
  endpoint: EndpointItem;
  getServer: () => string | undefined;
  getAuth: () => Promise<AuthConfig>;
  onSelectServer: () => Promise<void>;
  onConfigureAuth: () => Promise<void>;
  outputChannel: vscode.OutputChannel;
}

const openPanels = new Map<string, vscode.WebviewPanel>();

export function openEndpointWebview(ctx: WebviewContext): void {
  const existing = openPanels.get(ctx.endpoint.id);
  if (existing) {
    existing.reveal(vscode.ViewColumn.One);
    return;
  }

  const panel = vscode.window.createWebviewPanel(
    'openapiEndpoint',
    `${ctx.endpoint.method.toUpperCase()} ${ctx.endpoint.path}`,
    vscode.ViewColumn.One,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
    }
  );

  openPanels.set(ctx.endpoint.id, panel);
  panel.onDidDispose(() => {
    openPanels.delete(ctx.endpoint.id);
  });

  const defaultBody = getDefaultRequestBody(ctx.spec, ctx.endpoint);

  const render = async () => {
    const server = ctx.getServer() || '';
    const auth = await ctx.getAuth();
    panel.webview.html = getWebviewHtml(ctx.endpoint, server, auth, defaultBody);
  };

  void render();

  panel.webview.onDidReceiveMessage(async (message) => {
    if (message.type === 'selectServer') {
      await ctx.onSelectServer();
      await render();
      return;
    }

    if (message.type === 'configureAuth') {
      await ctx.onConfigureAuth();
      await render();
      return;
    }

    if (message.type === 'askCopilot') {
      const server = ctx.getServer() || '(not set)';
      const params = message.params && Object.keys(message.params).length
        ? JSON.stringify(message.params, null, 2)
        : 'none';
      const body = message.body?.trim() ? message.body : 'none';
      const responsePart = message.lastResponse
        ? `\n\nLast Response:\n\`\`\`\n${message.lastResponse}\n\`\`\``
        : '';

      const query = [
        `Help me with this OpenAPI request:`,
        `- Endpoint: ${ctx.endpoint.method.toUpperCase()} ${ctx.endpoint.path}`,
        `- Server: ${server}`,
        `- Parameters: ${params}`,
        `- Request Body:\n\`\`\`json\n${body}\n\`\`\`${responsePart}`,
      ].join('\n');

      try {
        await vscode.commands.executeCommand('workbench.action.chat.open', {
          query,
          isPartialQuery: true,
        });
      } catch {
        vscode.window.showWarningMessage(
          'Could not open Copilot Chat. Make sure GitHub Copilot Chat is installed and enabled.'
        );
      }
      return;
    }

    if (message.type === 'sendRequest') {
      const server = ctx.getServer();
      if (!server) {
        panel.webview.postMessage({
          type: 'response',
          error: 'No server URL configured. Click "Change Server" first.',
        });
        return;
      }

      const auth = await ctx.getAuth();
      const result = await executeHttpRequest(
        server,
        ctx.endpoint,
        message.params || {},
        message.body || '',
        auth,
        ctx.outputChannel
      );
      panel.webview.postMessage({ type: 'response', result });
    }
  });
}

function getDefaultRequestBody(spec: OpenApiSpec, endpoint: EndpointItem): string {
  const content = endpoint.requestBody?.content;
  if (!content) {
    return '';
  }
  const jsonContent = content['application/json'] || Object.values(content)[0];
  if (!jsonContent) {
    return '';
  }
  if (jsonContent.example !== undefined) {
    return JSON.stringify(jsonContent.example, null, 2);
  }
  if (jsonContent.schema) {
    const example = buildExampleFromSchema(spec, jsonContent.schema);
    return JSON.stringify(example, null, 2);
  }
  return '';
}

function maskSensitiveHeaders(
  headers: Record<string, string>,
  auth: AuthConfig
): Record<string, string> {
  const masked: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase();
    if (lower === 'authorization') {
      const parts = v.split(' ');
      masked[k] = parts.length > 1 ? `${parts[0]} ****` : '****';
    } else if (auth.type === 'apiKey' && auth.in === 'header' && lower === auth.keyName.toLowerCase()) {
      masked[k] = '****';
    } else {
      masked[k] = v;
    }
  }
  return masked;
}

function maskUrl(fullUrl: string, auth: AuthConfig): string {
  if (auth.type === 'apiKey' && auth.in === 'query' && auth.keyName) {
    try {
      const u = new URL(fullUrl);
      if (u.searchParams.has(auth.keyName)) {
        u.searchParams.set(auth.keyName, '****');
      }
      return u.toString();
    } catch {
      return fullUrl;
    }
  }
  return fullUrl;
}

async function executeHttpRequest(
  serverUrl: string,
  endpoint: EndpointItem,
  params: Record<string, string>,
  bodyText: string,
  auth: AuthConfig,
  outputChannel: vscode.OutputChannel
): Promise<{
  status: number;
  statusText: string;
  durationMs: number;
  headers: Record<string, string>;
  body: string;
}> {
  let resolvedPath = endpoint.path;
  const queryParams = new URLSearchParams();
  const headers: Record<string, string> = {};

  for (const param of endpoint.parameters) {
    const val = params[param.name];
    if (!val) {
      continue;
    }
    if (param.in === 'path') {
      resolvedPath = resolvedPath.replace(`{${param.name}}`, encodeURIComponent(val));
    } else if (param.in === 'query') {
      queryParams.set(param.name, val);
    } else if (param.in === 'header') {
      headers[param.name] = val;
    }
  }

  // Apply authentication
  if (auth.type === 'bearer' && auth.token) {
    headers['Authorization'] = `Bearer ${auth.token}`;
  } else if (auth.type === 'basic' && auth.username) {
    const encoded = Buffer.from(`${auth.username}:${auth.password}`).toString('base64');
    headers['Authorization'] = `Basic ${encoded}`;
  } else if (auth.type === 'apiKey' && auth.keyName && auth.keyValue) {
    if (auth.in === 'header') {
      headers[auth.keyName] = auth.keyValue;
    } else {
      queryParams.set(auth.keyName, auth.keyValue);
    }
  }

  const base = serverUrl.replace(/\/+$/, '');
  const path = resolvedPath.startsWith('/') ? resolvedPath : `/${resolvedPath}`;
  const qs = queryParams.toString();
  const fullUrl = `${base}${path}${qs ? `?${qs}` : ''}`;

  const method = endpoint.method.toUpperCase();
  const hasBody = !['GET', 'HEAD'].includes(method) && bodyText.trim().length > 0;
  if (hasBody && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const start = Date.now();
  const safeUrl = maskUrl(fullUrl, auth);
  const safeHeaders = maskSensitiveHeaders(headers, auth);
  outputChannel.appendLine(`[${new Date().toISOString()}] --> ${method} ${safeUrl}`);
  outputChannel.appendLine(`Request Headers: ${JSON.stringify(safeHeaders)}`);
  if (hasBody) {
    outputChannel.appendLine(`Request Body:\n${bodyText}`);
  }

  try {
    const response = await fetch(fullUrl, {
      method,
      headers,
      body: hasBody ? bodyText : undefined,
    });
    const durationMs = Date.now() - start;
    const rawBody = await response.text();
    let formattedBody = rawBody;
    try {
      formattedBody = JSON.stringify(JSON.parse(rawBody), null, 2);
    } catch {
      // Keep raw text if not JSON
    }

    const resHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      resHeaders[key] = value;
    });

    outputChannel.appendLine(`[${new Date().toISOString()}] <-- ${response.status} ${response.statusText} (${durationMs} ms)`);
    outputChannel.appendLine(`Response Headers: ${JSON.stringify(resHeaders)}`);
    if (formattedBody) {
      outputChannel.appendLine(`Response Body:\n${formattedBody}`);
    }
    outputChannel.appendLine('---');

    return {
      status: response.status,
      statusText: response.statusText,
      durationMs,
      headers: resHeaders,
      body: formattedBody,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    outputChannel.appendLine(`[${new Date().toISOString()}] <-- Network Error (${Date.now() - start} ms): ${errMsg}`);
    outputChannel.appendLine('---');
    return {
      status: 0,
      statusText: 'Network Error',
      durationMs: Date.now() - start,
      headers: {},
      body: errMsg,
    };
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDescription(raw: string): string {
  // Strip dangerous tags/attributes while keeping safe HTML formatting
  let html = raw
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe[\s\S]*?>[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');

  // Convert basic Markdown: **bold**, `code`, and newlines
  html = html
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\r?\n/g, '<br>');

  return html;
}

function getWebviewHtml(
  endpoint: EndpointItem,
  server: string,
  auth: AuthConfig,
  defaultBody: string
): string {
  const authLabel =
    auth.type === 'none'
      ? 'None'
      : auth.type === 'bearer'
      ? 'Bearer Token'
      : auth.type === 'basic'
      ? `Basic (${auth.username})`
      : `API Key (${auth.in}: ${auth.keyName})`;

  const paramsHtml = endpoint.parameters.length
    ? endpoint.parameters
        .map(
          (p) => `
      <div class="param-row">
        <label>
          <strong>${escapeHtml(p.name)}</strong>
          <span class="badge">${escapeHtml(p.in)}</span>
          ${p.required ? '<span class="req">*</span>' : ''}
        </label>
        <input type="text" data-param="${escapeHtml(p.name)}" placeholder="${escapeHtml(p.description || p.in)}" />
      </div>`
        )
        .join('')
    : '<p class="muted">No parameters defined.</p>';

  const showBody = !['get', 'head'].includes(endpoint.method.toLowerCase());

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <style>
    body {
      font-family: var(--vscode-font-family);
      color: var(--vscode-foreground);
      background-color: var(--vscode-editor-background);
      padding: 16px;
      line-height: 1.5;
    }
    .header { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; }
    .method {
      font-weight: bold;
      padding: 3px 8px;
      border-radius: 4px;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
      text-transform: uppercase;
    }
    .path { font-family: var(--vscode-editor-font-family); font-size: 1.1em; }
    .toolbar {
      display: flex; flex-wrap: wrap; gap: 12px; align-items: center;
      padding: 10px; border: 1px solid var(--vscode-panel-border);
      border-radius: 4px; margin-bottom: 16px;
    }
    .section { margin-bottom: 18px; }
    .section h3 { margin: 0 0 8px 0; font-size: 0.95em; text-transform: uppercase; opacity: 0.85; }
    .param-row { display: grid; grid-template-columns: 200px 1fr; gap: 8px; align-items: center; margin-bottom: 8px; }
    input, textarea {
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border);
      padding: 6px 8px;
      border-radius: 3px;
      font-family: var(--vscode-editor-font-family);
    }
    textarea { width: 100%; min-height: 140px; box-sizing: border-box; }
    button {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border: none; padding: 6px 14px; border-radius: 3px; cursor: pointer;
    }
    button:hover { background: var(--vscode-button-hoverBackground); }
    button.secondary {
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
    }
    .badge { font-size: 0.8em; opacity: 0.75; margin-left: 4px; }
    .req { color: var(--vscode-errorForeground); }
    .muted { opacity: 0.7; font-style: italic; }
    .description { opacity: 0.9; margin-bottom: 14px; line-height: 1.55; }
    .description code {
      background: var(--vscode-textCodeBlock-background);
      padding: 1px 4px;
      border-radius: 3px;
      font-family: var(--vscode-editor-font-family);
    }
    pre {
      background: var(--vscode-textCodeBlock-background);
      padding: 12px; border-radius: 4px; overflow-x: auto;
      font-family: var(--vscode-editor-font-family);
    }
  </style>
</head>
<body>
  <div class="header">
    <span class="method">${escapeHtml(endpoint.method)}</span>
    <span class="path">${escapeHtml(endpoint.path)}</span>
  </div>
  ${endpoint.summary ? `<p><strong>${escapeHtml(endpoint.summary)}</strong></p>` : ''}
  ${endpoint.description ? `<div class="description">${formatDescription(endpoint.description)}</div>` : ''}

  <div class="toolbar">
    <div><strong>Server:</strong> <code>${escapeHtml(server || 'Not set')}</code></div>
    <button class="secondary" id="btnServer">Change Server</button>
    <div><strong>Auth:</strong> <code>${escapeHtml(authLabel)}</code></div>
    <button class="secondary" id="btnAuth">Configure Auth</button>
  </div>

  <div class="section">
    <h3>Parameters</h3>
    ${paramsHtml}
  </div>

  ${
    showBody
      ? `<div class="section">
    <h3>Request Body</h3>
    <textarea id="bodyInput">${escapeHtml(defaultBody)}</textarea>
  </div>`
      : ''
  }

  <div class="section" style="display:flex; gap:8px;">
    <button id="btnSend">Send Request</button>
    <button id="btnCopilot" class="secondary">Ask Copilot</button>
  </div>

  <div class="section" id="responseSection" style="display:none;">
    <h3>Response <span id="responseMeta" class="badge"></span></h3>
    <pre id="responseBody"></pre>
  </div>

  <script>
    const vscode = acquireVsCodeApi();

    document.getElementById('btnServer').addEventListener('click', () => {
      vscode.postMessage({ type: 'selectServer' });
    });

    document.getElementById('btnAuth').addEventListener('click', () => {
      vscode.postMessage({ type: 'configureAuth' });
    });

    document.getElementById('btnSend').addEventListener('click', () => {
      const params = {};
      document.querySelectorAll('input[data-param]').forEach((el) => {
        if (el.value) params[el.dataset.param] = el.value;
      });
      const bodyEl = document.getElementById('bodyInput');
      vscode.postMessage({
        type: 'sendRequest',
        params,
        body: bodyEl ? bodyEl.value : ''
      });
    });

    document.getElementById('btnCopilot').addEventListener('click', () => {
      const params = {};
      document.querySelectorAll('input[data-param]').forEach((el) => {
        if (el.value) params[el.dataset.param] = el.value;
      });
      const bodyEl = document.getElementById('bodyInput');
      const resBody = document.getElementById('responseBody');
      const resMeta = document.getElementById('responseMeta');
      const lastResponse = resBody && resBody.textContent
        ? (resMeta ? resMeta.textContent + '\\n' : '') + resBody.textContent
        : '';
      vscode.postMessage({
        type: 'askCopilot',
        params,
        body: bodyEl ? bodyEl.value : '',
        lastResponse
      });
    });

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg.type === 'response') {
        const sec = document.getElementById('responseSection');
        const meta = document.getElementById('responseMeta');
        const body = document.getElementById('responseBody');
        sec.style.display = 'block';
        if (msg.error) {
          meta.textContent = 'Error';
          body.textContent = msg.error;
        } else {
          const r = msg.result;
          meta.textContent = r.status + ' ' + r.statusText + ' (' + r.durationMs + ' ms)';
          body.textContent = r.body;
        }
      }
    });
  </script>
</body>
</html>`;
}
