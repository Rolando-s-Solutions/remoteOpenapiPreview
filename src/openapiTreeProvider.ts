import * as vscode from 'vscode';
import { EndpointItem, OpenApiSpec } from './types';

type TreeNode = TagNode | EndpointNode | InfoNode;

class TagNode extends vscode.TreeItem {
  constructor(
    public readonly tag: string,
    public readonly endpoints: EndpointItem[]
  ) {
    super(tag, vscode.TreeItemCollapsibleState.Expanded);
    this.contextValue = 'openapiTag';
    this.description = `${endpoints.length}`;
    this.iconPath = new vscode.ThemeIcon('symbol-folder');
  }
}

class EndpointNode extends vscode.TreeItem {
  constructor(public readonly endpoint: EndpointItem) {
    super(`${endpoint.method.toUpperCase()} ${endpoint.path}`, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'openapiEndpoint';
    this.description = endpoint.summary || '';
    this.tooltip = `${endpoint.method.toUpperCase()} ${endpoint.path}${endpoint.summary ? `\n${endpoint.summary}` : ''}`;
    this.iconPath = EndpointNode.getMethodIcon(endpoint.method);
    this.command = {
      command: 'remoteOpenapiPreview.openEndpoint',
      title: 'Open Endpoint',
      arguments: [endpoint],
    };
  }

  private static getMethodIcon(method: string): vscode.ThemeIcon {
    switch (method.toLowerCase()) {
      case 'get':
        return new vscode.ThemeIcon('arrow-down', new vscode.ThemeColor('charts.green'));
      case 'post':
        return new vscode.ThemeIcon('add', new vscode.ThemeColor('charts.blue'));
      case 'put':
      case 'patch':
        return new vscode.ThemeIcon('edit', new vscode.ThemeColor('charts.orange'));
      case 'delete':
        return new vscode.ThemeIcon('trash', new vscode.ThemeColor('charts.red'));
      default:
        return new vscode.ThemeIcon('symbol-method');
    }
  }
}

class InfoNode extends vscode.TreeItem {
  constructor(label: string, description?: string) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.description = description;
    this.iconPath = new vscode.ThemeIcon('info');
  }
}

export class OpenApiTreeProvider implements vscode.TreeDataProvider<TreeNode> {
  private _onDidChangeTreeData = new vscode.EventEmitter<TreeNode | undefined | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private spec: OpenApiSpec | undefined;
  private endpoints: EndpointItem[] = [];
  private currentServer: string | undefined;
  private filterText = '';

  setSpec(spec: OpenApiSpec | undefined, endpoints: EndpointItem[], currentServer?: string): void {
    this.spec = spec;
    this.endpoints = endpoints;
    this.currentServer = currentServer;
    this._onDidChangeTreeData.fire();
  }

  setServer(server: string | undefined): void {
    this.currentServer = server;
    this._onDidChangeTreeData.fire();
  }

  setFilter(filterText: string): void {
    this.filterText = filterText.trim().toLowerCase();
    this._onDidChangeTreeData.fire();
  }

  getFilter(): string {
    return this.filterText;
  }

  getTreeItem(element: TreeNode): vscode.TreeItem {
    return element;
  }

  getChildren(element?: TreeNode): TreeNode[] {
    if (!this.spec) {
      return [
        new InfoNode('No OpenAPI spec loaded', 'Use toolbar icons to load URL or File'),
      ];
    }

    if (!element) {
      const nodes: TreeNode[] = [
        new InfoNode(
          `${this.spec.info.title} (${this.spec.info.version})`,
          this.currentServer ? `Server: ${this.currentServer}` : 'No server selected'
        ),
      ];

      const filtered = this.filterText
        ? this.endpoints.filter((ep) => {
            const haystack = `${ep.method} ${ep.path} ${ep.summary || ''} ${ep.description || ''} ${ep.tags.join(' ')}`.toLowerCase();
            return haystack.includes(this.filterText);
          })
        : this.endpoints;

      if (this.filterText) {
        nodes.push(
          new InfoNode(
            `Filter: "${this.filterText}"`,
            `${filtered.length} matching (click search to clear)`
          )
        );
      }

      const tagMap = new Map<string, EndpointItem[]>();
      for (const ep of filtered) {
        for (const tag of ep.tags) {
          const list = tagMap.get(tag) || [];
          list.push(ep);
          tagMap.set(tag, list);
        }
      }

      for (const [tag, eps] of tagMap.entries()) {
        nodes.push(new TagNode(tag, eps));
      }

      return nodes;
    }

    if (element instanceof TagNode) {
      return element.endpoints.map((ep) => new EndpointNode(ep));
    }

    return [];
  }
}
