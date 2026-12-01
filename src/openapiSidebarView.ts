import * as vscode from 'vscode';
import { EndpointItem, OpenApiSpec } from './types';

export class OpenApiSidebarViewProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private spec: OpenApiSpec | undefined;
  private endpoints: EndpointItem[] = [];
  private currentServer: string | undefined;

  constructor(private readonly onOpenEndpoint: (endpoint: EndpointItem) => void) {}

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = { enableScripts: true };

    webviewView.webview.onDidReceiveMessage((msg) => {
      if (msg.type === 'openEndpoint' && typeof msg.id === 'string') {
        const ep = this.endpoints.find((e) => e.id === msg.id);
        if (ep) {
          this.onOpenEndpoint(ep);
        }
      }
    });

    this.render();
  }

  setSpec(spec: OpenApiSpec | undefined, endpoints: EndpointItem[], currentServer?: string): void {
    this.spec = spec;
    this.endpoints = endpoints;
    this.currentServer = currentServer;
    this.render();
  }

  setServer(server: string | undefined): void {
    this.currentServer = server;
    this.render();
  }

  focusSearch(): void {
    this.view?.webview.postMessage({ type: 'focusSearch' });
  }

  private render(): void {
    if (!this.view) {
      return;
    }
    this.view.webview.html = this.getHtml();
  }

  private getHtml(): string {
    const specInfo = this.spec
      ? {
          title: this.spec.info.title,
          version: this.spec.info.version,
          server: this.currentServer || 'No server selected',
        }
      : null;

    const endpointsJson = JSON.stringify(
      this.endpoints.map((ep) => ({
        id: ep.id,
        method: ep.method,
        path: ep.path,
        summary: ep.summary || '',
        description: ep.description || '',
        tags: ep.tags,
      }))
    );

    const specInfoJson = JSON.stringify(specInfo);

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 8px;
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      background: var(--vscode-sideBar-background);
    }
    .search-box {
      position: relative;
      display: flex;
      align-items: center;
      margin-bottom: 8px;
    }
    .search-box input {
      width: 100%;
      padding: 5px 26px 5px 8px;
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, transparent);
      border-radius: 2px;
      outline: none;
      font-family: inherit;
      font-size: inherit;
    }
    .search-box input:focus {
      border-color: var(--vscode-focusBorder);
    }
    .clear-btn {
      position: absolute;
      right: 4px;
      background: transparent;
      border: none;
      color: var(--vscode-input-foreground);
      opacity: 0.7;
      cursor: pointer;
      font-size: 14px;
      line-height: 1;
      padding: 2px 5px;
      display: none;
    }
    .clear-btn:hover { opacity: 1; }
    .clear-btn.visible { display: block; }
    .spec-info {
      font-size: 0.9em;
      padding: 4px 2px 8px 2px;
      border-bottom: 1px solid var(--vscode-sideBarSectionHeader-border, rgba(128,128,128,0.2));
      margin-bottom: 6px;
    }
    .spec-title { font-weight: 600; }
    .spec-server { opacity: 0.75; font-size: 0.9em; word-break: break-all; }
    .empty { opacity: 0.7; padding: 12px 4px; font-style: italic; }
    .tag-group { margin-bottom: 4px; }
    .tag-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 4px 4px;
      cursor: pointer;
      font-weight: 600;
      user-select: none;
      border-radius: 3px;
    }
    .tag-header:hover { background: var(--vscode-list-hoverBackground); }
    .tag-count { opacity: 0.65; font-size: 0.85em; font-weight: normal; }
    .endpoint {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 4px 6px 4px 14px;
      cursor: pointer;
      border-radius: 3px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .endpoint:hover { background: var(--vscode-list-hoverBackground); }
    .method {
      font-size: 0.78em;
      font-weight: 700;
      text-transform: uppercase;
      min-width: 44px;
      text-align: center;
      padding: 1px 4px;
      border-radius: 3px;
      flex-shrink: 0;
    }
    .m-get { color: #4ec9b0; }
    .m-post { color: #569cd6; }
    .m-put, .m-patch { color: #ce9178; }
    .m-delete { color: #f44747; }
    .ep-path { overflow: hidden; text-overflow: ellipsis; }
  </style>
</head>
<body>
  <div class="search-box">
    <input id="searchInput" type="text" placeholder="Search endpoints..." />
    <button id="clearBtn" class="clear-btn" title="Clear search">&times;</button>
  </div>
  <div id="content"></div>

  <script>
    const vscode = acquireVsCodeApi();
    const specInfo = ${specInfoJson};
    const endpoints = ${endpointsJson};
    const collapsedTags = new Set();

    const searchInput = document.getElementById('searchInput');
    const clearBtn = document.getElementById('clearBtn');
    const content = document.getElementById('content');

    function renderTree() {
      const q = searchInput.value.trim().toLowerCase();
      clearBtn.classList.toggle('visible', searchInput.value.length > 0);

      if (!specInfo) {
        content.innerHTML = '<div class="empty">No OpenAPI spec loaded. Use the toolbar icons above to load a URL or local file.</div>';
        return;
      }

      const filtered = q
        ? endpoints.filter((ep) => {
            const hay = (ep.method + ' ' + ep.path + ' ' + ep.summary + ' ' + ep.description + ' ' + ep.tags.join(' ')).toLowerCase();
            return hay.includes(q);
          })
        : endpoints;

      let html = '<div class="spec-info">' +
        '<div class="spec-title">' + escapeHtml(specInfo.title) + ' (' + escapeHtml(specInfo.version) + ')</div>' +
        '<div class="spec-server">' + escapeHtml(specInfo.server) + '</div>' +
        '</div>';

      if (filtered.length === 0) {
        html += '<div class="empty">No matching endpoints.</div>';
        content.innerHTML = html;
        return;
      }

      const tagMap = new Map();
      for (const ep of filtered) {
        for (const tag of ep.tags) {
          if (!tagMap.has(tag)) tagMap.set(tag, []);
          tagMap.get(tag).push(ep);
        }
      }

      for (const [tag, eps] of tagMap.entries()) {
        const isCollapsed = !q && collapsedTags.has(tag);
        html += '<div class="tag-group">';
        html += '<div class="tag-header" data-tag="' + escapeHtml(tag) + '">' +
          '<span>' + (isCollapsed ? '&#9654; ' : '&#9660; ') + escapeHtml(tag) + '</span>' +
          '<span class="tag-count">' + eps.length + '</span>' +
          '</div>';
        if (!isCollapsed) {
          for (const ep of eps) {
            html += '<div class="endpoint" data-id="' + escapeHtml(ep.id) + '" title="' + escapeHtml(ep.summary || ep.path) + '">' +
              '<span class="method m-' + escapeHtml(ep.method.toLowerCase()) + '">' + escapeHtml(ep.method) + '</span>' +
              '<span class="ep-path">' + escapeHtml(ep.path) + '</span>' +
              '</div>';
          }
        }
        html += '</div>';
      }

      content.innerHTML = html;

      content.querySelectorAll('.tag-header').forEach((el) => {
        el.addEventListener('click', () => {
          const tag = el.dataset.tag;
          if (collapsedTags.has(tag)) collapsedTags.delete(tag);
          else collapsedTags.add(tag);
          renderTree();
        });
      });

      content.querySelectorAll('.endpoint').forEach((el) => {
        el.addEventListener('click', () => {
          vscode.postMessage({ type: 'openEndpoint', id: el.dataset.id });
        });
      });
    }

    function escapeHtml(s) {
      return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    searchInput.addEventListener('input', renderTree);
    clearBtn.addEventListener('click', () => {
      searchInput.value = '';
      renderTree();
      searchInput.focus();
    });

    window.addEventListener('message', (event) => {
      if (event.data.type === 'focusSearch') {
        searchInput.focus();
      }
    });

    renderTree();
  </script>
</body>
</html>`;
  }
}
