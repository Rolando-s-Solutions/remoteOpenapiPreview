import * as fs from 'fs/promises';
import * as yaml from 'js-yaml';
import {
  EndpointItem,
  HttpMethod,
  OpenApiParameter,
  OpenApiRequestBody,
  OpenApiSpec,
  SpecSource,
} from './types';

const HTTP_METHODS: HttpMethod[] = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];

export async function loadOpenApiSpec(source: SpecSource): Promise<OpenApiSpec> {
  let rawText: string;

  if (source.kind === 'url') {
    const response = await fetch(source.location);
    if (!response.ok) {
      throw new Error(`Failed to fetch OpenAPI spec (${response.status} ${response.statusText})`);
    }
    rawText = await response.text();
  } else {
    rawText = await fs.readFile(source.location, 'utf-8');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    parsed = yaml.load(rawText);
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid OpenAPI document: expected JSON or YAML object.');
  }

  const spec = parsed as OpenApiSpec;
  if (!spec.openapi || !spec.paths) {
    throw new Error('Document does not appear to be a valid OpenAPI 3.x specification (missing "openapi" or "paths").');
  }

  return spec;
}

/**
 * Resolves local JSON pointer references like "#/components/schemas/User".
 */
export function resolveRef(spec: OpenApiSpec, ref: string, visited = new Set<string>()): unknown {
  if (!ref.startsWith('#/') || visited.has(ref)) {
    return undefined;
  }
  visited.add(ref);

  const parts = ref.slice(2).split('/').map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  let current: unknown = spec;
  for (const part of parts) {
    if (current && typeof current === 'object' && part in (current as Record<string, unknown>)) {
      current = (current as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }

  if (current && typeof current === 'object' && '$ref' in (current as Record<string, unknown>)) {
    const nestedRef = (current as Record<string, unknown>).$ref;
    if (typeof nestedRef === 'string') {
      return resolveRef(spec, nestedRef, visited);
    }
  }

  return current;
}

export function extractEndpoints(spec: OpenApiSpec): EndpointItem[] {
  const endpoints: EndpointItem[] = [];

  for (const [pathKey, pathItem] of Object.entries(spec.paths || {})) {
    if (!pathItem || typeof pathItem !== 'object') {
      continue;
    }

    const pathParams = Array.isArray((pathItem as Record<string, unknown>).parameters)
      ? ((pathItem as Record<string, unknown>).parameters as unknown[])
      : [];

    for (const method of HTTP_METHODS) {
      const opRaw = (pathItem as Record<string, unknown>)[method];
      if (!opRaw || typeof opRaw !== 'object') {
        continue;
      }

      const op = opRaw as Record<string, unknown>;
      const opParams = Array.isArray(op.parameters) ? (op.parameters as unknown[]) : [];
      const mergedParams = [...pathParams, ...opParams]
        .map((p) => {
          if (p && typeof p === 'object' && '$ref' in (p as Record<string, unknown>)) {
            return resolveRef(spec, String((p as Record<string, unknown>).$ref));
          }
          return p;
        })
        .filter((p): p is OpenApiParameter => Boolean(p && typeof p === 'object' && 'name' in p));

      let requestBody = op.requestBody as OpenApiRequestBody | undefined;
      if (requestBody && typeof requestBody === 'object' && '$ref' in (requestBody as Record<string, unknown>)) {
        requestBody = resolveRef(spec, String((requestBody as Record<string, unknown>).$ref)) as OpenApiRequestBody;
      }

      const tags = Array.isArray(op.tags) && op.tags.length > 0
        ? op.tags.map(String)
        : ['Default'];

      endpoints.push({
        id: `${method.toUpperCase()} ${pathKey}`,
        method,
        path: pathKey,
        summary: typeof op.summary === 'string' ? op.summary : undefined,
        description: typeof op.description === 'string' ? op.description : undefined,
        tags,
        parameters: mergedParams,
        requestBody,
        responses: op.responses as EndpointItem['responses'],
      });
    }
  }

  return endpoints;
}

/**
 * Generates a simple JSON example from an OpenAPI schema object.
 */
export function buildExampleFromSchema(
  spec: OpenApiSpec,
  schema: Record<string, unknown> | undefined,
  depth = 0
): unknown {
  if (!schema || depth > 5) {
    return {};
  }

  if ('$ref' in schema && typeof schema.$ref === 'string') {
    const resolved = resolveRef(spec, schema.$ref);
    if (resolved && typeof resolved === 'object') {
      return buildExampleFromSchema(spec, resolved as Record<string, unknown>, depth + 1);
    }
  }

  if ('example' in schema) {
    return schema.example;
  }

  const type = schema.type;
  if (type === 'object' || schema.properties) {
    const result: Record<string, unknown> = {};
    const props = (schema.properties || {}) as Record<string, Record<string, unknown>>;
    for (const [key, propSchema] of Object.entries(props)) {
      result[key] = buildExampleFromSchema(spec, propSchema, depth + 1);
    }
    return result;
  }

  if (type === 'array') {
    const items = schema.items as Record<string, unknown> | undefined;
    return [buildExampleFromSchema(spec, items, depth + 1)];
  }

  if (type === 'integer' || type === 'number') {
    return 0;
  }
  if (type === 'boolean') {
    return false;
  }
  if (type === 'string') {
    if (schema.format === 'date-time') {
      return new Date().toISOString();
    }
    return 'string';
  }

  return null;
}
