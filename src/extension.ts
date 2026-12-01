import * as vscode from 'vscode';
import { openEndpointWebview } from './endpointWebview';
import { extractEndpoints, loadOpenApiSpec } from './openapiLoader';
import { OpenApiSidebarViewProvider } from './openapiSidebarView';
import { AuthConfig, EndpointItem, OpenApiSpec, SpecSource } from './types';

const AUTH_SECRET_KEY = 'remoteOpenapiPreview.authConfig';

export function activate(context: vscode.ExtensionContext): void {
  const outputChannel = vscode.window.createOutputChannel('Remote OpenAPI Explorer');
  context.subscriptions.push(outputChannel);

  let currentSource: SpecSource | undefined;
  let currentSpec: OpenApiSpec | undefined;
  let currentServer: string | undefined;

  const treeProvider = new OpenApiSidebarViewProvider((endpoint) => {
    void vscode.commands.executeCommand('remoteOpenapiPreview.openEndpoint', endpoint);
  });
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('openapiExplorer', treeProvider)
  );

  const getAuth = async (): Promise<AuthConfig> => {
    const raw = await context.secrets.get(AUTH_SECRET_KEY);
    if (!raw) {
      return { type: 'none' };
    }
    try {
      return JSON.parse(raw) as AuthConfig;
    } catch {
      return { type: 'none' };
    }
  };

  const setAuth = async (auth: AuthConfig): Promise<void> => {
    await context.secrets.store(AUTH_SECRET_KEY, JSON.stringify(auth));
  };

  const loadSpecFromSource = async (source: SpecSource): Promise<void> => {
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Loading OpenAPI spec from ${source.location}...`,
      },
      async () => {
        try {
          const spec = await loadOpenApiSpec(source);
          currentSource = source;
          currentSpec = spec;
          currentServer = spec.servers?.[0]?.url || currentServer;
          const endpoints = extractEndpoints(spec);
          treeProvider.setSpec(spec, endpoints, currentServer);
          vscode.window.showInformationMessage(
            `Loaded "${spec.info.title}" (${endpoints.length} endpoints)`
          );
        } catch (err) {
          vscode.window.showErrorMessage(
            `Failed to load OpenAPI spec: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    );
  };

  const selectServer = async (): Promise<void> => {
    const specServers = currentSpec?.servers?.map((s) => ({
      label: s.url,
      description: s.description || '',
    })) || [];

    const customOption = { label: '$(edit) Enter custom server URL...', description: '' };
    const picked = await vscode.window.showQuickPick([...specServers, customOption], {
      placeHolder: 'Select target server URL',
    });

    if (!picked) {
      return;
    }

    if (picked.label === customOption.label) {
      const customUrl = await vscode.window.showInputBox({
        prompt: 'Enter base server URL (e.g. https://api.example.com/v1)',
        value: currentServer || '',
        validateInput: (val) => (val.startsWith('http://') || val.startsWith('https://') ? null : 'URL must start with http:// or https://'),
      });
      if (customUrl) {
        currentServer = customUrl;
        treeProvider.setServer(currentServer);
      }
    } else {
      currentServer = picked.label;
      treeProvider.setServer(currentServer);
    }
  };

  const configureAuth = async (): Promise<void> => {
    const choice = await vscode.window.showQuickPick(
      [
        { label: 'None', value: 'none' },
        { label: 'Bearer Token', value: 'bearer' },
        { label: 'API Key (Header or Query)', value: 'apiKey' },
        { label: 'Basic Auth', value: 'basic' },
      ],
      { placeHolder: 'Select authentication type' }
    );

    if (!choice) {
      return;
    }

    if (choice.value === 'none') {
      await setAuth({ type: 'none' });
      vscode.window.showInformationMessage('Authentication cleared.');
      return;
    }

    if (choice.value === 'bearer') {
      const token = await vscode.window.showInputBox({
        prompt: 'Enter Bearer token',
        password: true,
      });
      if (token !== undefined) {
        await setAuth({ type: 'bearer', token });
        vscode.window.showInformationMessage('Bearer token saved.');
      }
      return;
    }

    if (choice.value === 'apiKey') {
      const keyIn = await vscode.window.showQuickPick(['header', 'query'], {
        placeHolder: 'Where should the API key be sent?',
      });
      if (!keyIn) {
        return;
      }
      const keyName = await vscode.window.showInputBox({
        prompt: 'Enter API key parameter/header name (e.g. X-API-Key)',
        value: 'X-API-Key',
      });
      if (!keyName) {
        return;
      }
      const keyValue = await vscode.window.showInputBox({
        prompt: 'Enter API key value',
        password: true,
      });
      if (keyValue !== undefined) {
        await setAuth({
          type: 'apiKey',
          keyName,
          keyValue,
          in: keyIn as 'header' | 'query',
        });
        vscode.window.showInformationMessage('API Key saved.');
      }
      return;
    }

    if (choice.value === 'basic') {
      const username = await vscode.window.showInputBox({ prompt: 'Enter username' });
      if (username === undefined) {
        return;
      }
      const password = await vscode.window.showInputBox({
        prompt: 'Enter password',
        password: true,
      });
      if (password !== undefined) {
        await setAuth({ type: 'basic', username, password });
        vscode.window.showInformationMessage('Basic Auth credentials saved.');
      }
    }
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('remoteOpenapiPreview.loadUrl', async () => {
      const url = await vscode.window.showInputBox({
        prompt: 'Enter OpenAPI specification URL (JSON or YAML)',
        placeHolder: 'https://petstore3.swagger.io/api/v3/openapi.json',
        validateInput: (val) =>
          val.startsWith('http://') || val.startsWith('https://')
            ? null
            : 'Please enter a valid http:// or https:// URL',
      });
      if (url) {
        await loadSpecFromSource({ kind: 'url', location: url });
      }
    }),

    vscode.commands.registerCommand('remoteOpenapiPreview.loadFile', async () => {
      const uris = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { 'OpenAPI Specs': ['json', 'yaml', 'yml'] },
        openLabel: 'Load OpenAPI Spec',
      });
      if (uris && uris[0]) {
        await loadSpecFromSource({ kind: 'file', location: uris[0].fsPath });
      }
    }),

    vscode.commands.registerCommand('remoteOpenapiPreview.selectServer', selectServer),

    vscode.commands.registerCommand('remoteOpenapiPreview.configureAuth', configureAuth),

    vscode.commands.registerCommand('remoteOpenapiPreview.refresh', async () => {
      if (!currentSource) {
        vscode.window.showWarningMessage('No OpenAPI spec loaded yet.');
        return;
      }
      await loadSpecFromSource(currentSource);
    }),

    vscode.commands.registerCommand('remoteOpenapiPreview.search', () => {
      treeProvider.focusSearch();
    }),

    vscode.commands.registerCommand('remoteOpenapiPreview.openEndpoint', (endpoint: EndpointItem) => {
      if (!currentSpec || !endpoint) {
        return;
      }
      openEndpointWebview({
        spec: currentSpec,
        endpoint,
        getServer: () => currentServer,
        getAuth,
        onSelectServer: selectServer,
        onConfigureAuth: configureAuth,
        outputChannel,
      });
    })
  );

  // Register Language Model Tools for VS Code AI Agent / Copilot Chat
  const lm = (vscode as unknown as { lm?: { registerTool?: (name: string, tool: unknown) => vscode.Disposable } }).lm;
  if (lm && typeof lm.registerTool === 'function') {
    context.subscriptions.push(
      lm.registerTool('remoteOpenapiExplorer_listEndpoints', {
        async invoke(options: { input?: { url?: string; query?: string } }) {
          const url = options.input?.url;
          if (url) {
            await loadSpecFromSource({ kind: 'url', location: url });
          }
          if (!currentSpec) {
            return { content: [{ value: 'No OpenAPI spec is currently loaded.' }] };
          }
          const q = (options.input?.query || '').trim().toLowerCase();
          const eps = extractEndpoints(currentSpec).filter((ep) => {
            if (!q) {
              return true;
            }
            return `${ep.method} ${ep.path} ${ep.summary || ''} ${ep.tags.join(' ')}`.toLowerCase().includes(q);
          });
          const summary = eps.map((e) => `${e.method.toUpperCase()} ${e.path}${e.summary ? ` - ${e.summary}` : ''}`).join('\n');
          return { content: [{ value: summary || 'No matching endpoints found.' }] };
        },
      }),
      lm.registerTool('remoteOpenapiExplorer_executeRequest', {
        async invoke(options: { input: { method: string; path: string; body?: string } }) {
          if (!currentServer) {
            return { content: [{ value: 'No server URL is configured in Remote OpenAPI Explorer.' }] };
          }
          const auth = await getAuth();
          const headers: Record<string, string> = {};
          const queryParams = new URLSearchParams();
          if (auth.type === 'bearer' && auth.token) {
            headers['Authorization'] = `Bearer ${auth.token}`;
          } else if (auth.type === 'basic' && auth.username) {
            headers['Authorization'] = `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}`;
          } else if (auth.type === 'apiKey' && auth.keyName && auth.keyValue) {
            if (auth.in === 'header') {
              headers[auth.keyName] = auth.keyValue;
            } else {
              queryParams.set(auth.keyName, auth.keyValue);
            }
          }
          const base = currentServer.replace(/\/+$/, '');
          const reqPath = options.input.path.startsWith('/') ? options.input.path : `/${options.input.path}`;
          const qs = queryParams.toString();
          const fullUrl = `${base}${reqPath}${qs ? `?${qs}` : ''}`;
          const method = options.input.method.toUpperCase();
          const hasBody = !['GET', 'HEAD'].includes(method) && Boolean(options.input.body);
          if (hasBody) {
            headers['Content-Type'] = 'application/json';
          }
          const res = await fetch(fullUrl, {
            method,
            headers,
            body: hasBody ? options.input.body : undefined,
          });
          const text = await res.text();
          return { content: [{ value: `Status: ${res.status} ${res.statusText}\n\n${text}` }] };
        },
      })
    );
  }
}

export function deactivate(): void {}
