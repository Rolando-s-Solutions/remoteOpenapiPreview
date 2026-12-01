# Remote OpenAPI Preview

A Visual Studio Code extension for loading **local or remote OpenAPI 3.0 / 3.1** specifications (JSON or YAML), browsing endpoints, configuring target servers and authentication, and executing live HTTP requests directly inside VS Code.

## Features

- **Load Local or Remote Specs**: Open an OpenAPI 3.0/3.1 definition from a remote `http(s)://` URL or a local `.json` / `.yaml` / `.yml` file.
- **Interactive Endpoints Sidebar**:
  - Groups endpoints by OpenAPI tags.
  - Includes an inline search input with an `×` clear button to filter endpoints live by HTTP method, path, summary, description, or tag.
- **Server Selection**: Pick from the servers defined in the OpenAPI `servers` list or enter a custom base URL.
- **Authentication**: Configure **Bearer Token**, **API Key** (header or query parameter), or **Basic Auth**, stored securely using VS Code `SecretStorage`.
- **Request Runner & Response Viewer**:
  - Displays endpoint summary and formatted descriptions (supporting HTML and Markdown).
  - Provides inputs for path, query, and header parameters, plus a JSON request body editor pre-populated from schema examples.
  - Executes requests from the extension host (avoiding browser CORS restrictions) and displays status code, response time, and pretty-printed JSON/text responses.

## Usage

1. Click the **OpenAPI Preview** globe icon in the VS Code Activity Bar.
2. Use the toolbar icons in the **Endpoints** view to:
   - **Load from URL** (`$(cloud-download)`)
   - **Load from Local File** (`$(folder-opened)`)
   - **Select Server** (`$(server)`)
   - **Configure Authentication** (`$(key)`)
   - **Refresh Spec** (`$(refresh)`)
3. Use the inline search box to filter endpoints, and click any endpoint to open its request runner panel.

## Development

```bash
make install   # Install npm dependencies
make compile   # Compile TypeScript
make watch     # Watch mode
make clean     # Remove dist/ and *.vsix
make package   # Build .vsix package
```

Press **F5** in VS Code to launch the Extension Development Host.

## License

[GPL-3.0](LICENSE)
