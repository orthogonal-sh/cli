import { requireApiKey } from "./config.js";

const BASE_URL = process.env.ORTH_API_URL || "https://api.orthogonal.com/v1";

interface ApiResponse<T = unknown> {
  success?: boolean;
  data?: T;
  error?: unknown;
  price?: string;
  // Top-level response fields (some endpoints return data at root)
  results?: unknown[];
  [key: string]: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function formatErrorValue(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value.trim() ? value : undefined;
  }
  if (value !== null && typeof value === "object") {
    if (Array.isArray(value)) {
      return value.length > 0 ? JSON.stringify(value) : undefined;
    }
    const obj = value as Record<string, unknown>;
    const msg =
      typeof obj.message === "string" && obj.message.trim()
        ? obj.message
        : undefined;
    const code =
      (typeof obj.code === "string" && obj.code.trim()) ||
      typeof obj.code === "number"
        ? String(obj.code)
        : typeof obj.type === "string" && obj.type.trim()
          ? obj.type
          : undefined;
    if (msg && code) return `${msg} (${code})`;
    if (msg) return msg;
    if (code && obj.message === undefined) return code;
    return Object.keys(obj).length > 0 ? JSON.stringify(obj) : undefined;
  }
  return undefined;
}

export async function apiRequest<T = unknown>(
  endpoint: string,
  options: {
    method?: string;
    body?: unknown;
  } = {},
): Promise<T> {
  const apiKey = requireApiKey();

  const res = await fetch(`${BASE_URL}${endpoint}`, {
    method: options.method || "GET",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "x-orthogonal-source": "cli",
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  // Parse defensively: error responses (e.g. a bare 404) may return an empty
  // or non-JSON body, which would otherwise throw here and lose the status.
  const rawBody = await res.text();
  let parsed: unknown = {};
  let bodyParsed = false;
  try {
    parsed = rawBody ? JSON.parse(rawBody) : {};
    bodyParsed = rawBody.length > 0;
  } catch {
    parsed = {};
  }

  const data = isPlainObject(parsed) ? (parsed as ApiResponse<T>) : undefined;

  if (!res.ok || data?.success === false) {
    // Include more details in error message
    let errorMsg =
      formatErrorValue(data?.error) ||
      (typeof parsed === "string" && parsed.trim() ? parsed : undefined) ||
      `API request failed with status ${res.status}`;

    // Add any additional error details from the response
    const topMessage = formatErrorValue(data?.message);
    if (topMessage) {
      errorMsg += `: ${topMessage}`;
    }

    const nestedData = isPlainObject(data?.data) ? data.data : undefined;
    const nestedError = formatErrorValue(nestedData?.error);
    const nestedMessage = formatErrorValue(nestedData?.message);
    if (nestedError) {
      errorMsg += ` - ${nestedError}`;
      if (nestedMessage) {
        errorMsg += `: ${nestedMessage}`;
      }
    } else if (nestedData?.error && nestedMessage) {
      errorMsg += ` - ${nestedMessage}`;
    }

    // Handle Hunter-style errors array
    if (Array.isArray(nestedData?.errors)) {
      for (const item of nestedData.errors) {
        if (typeof item === "string" && item.trim()) {
          errorMsg += `\n  → ${item}`;
        } else if (isPlainObject(item)) {
          const itemDetails = formatErrorValue(item.details);
          if (itemDetails) {
            errorMsg += `\n  → ${itemDetails}`;
          } else if (
            (typeof item.id === "string" && item.id.trim()) ||
            typeof item.id === "number"
          ) {
            const itemCode =
              typeof item.code === "string" || typeof item.code === "number"
                ? String(item.code)
                : "";
            errorMsg += `\n  → ${item.id}: ${itemCode}`;
          } else {
            const itemMsg = formatErrorValue(item);
            if (itemMsg) {
              errorMsg += `\n  → ${itemMsg}`;
            }
          }
        }
      }
    }
    if (data?.details) {
      errorMsg += `\n  Details: ${JSON.stringify(data.details)}`;
    }

    // Attach the HTTP status so callers can branch on it reliably instead of
    // string-matching the message (e.g. whoami treating 404 as "no /me").
    const err = new Error(errorMsg) as Error & {
      status?: number;
      orthogonal?: unknown;
      responseBody?: unknown;
    };
    err.status = res.status;
    // Surface the self-correction hint the API attaches on contract violations
    // (missing/out-of-range params, upstream 4xx). Without this the run command
    // only sees `error.message` and the expected-schema diagnostics are lost.
    if (data?._orthogonal) {
      err.orthogonal = data._orthogonal;
    }
    // Keep the full parsed error body too, so callers can render structured
    // diagnostics (missing / out_of_range) and emit machine-readable JSON.
    // Only when the body actually parsed as a non-null JSON object/array —
    // otherwise a non-JSON or bare `null`/primitive body would mask the real error message.
    if (bodyParsed && parsed !== null && typeof parsed === "object") {
      err.responseBody = parsed;
    }
    throw err;
  }

  // Return the whole response, not just data field
  return parsed as T;
}

export interface SearchResponse {
  results: Array<{
    name: string;
    slug: string;
    endpoints: Array<{
      path: string;
      method: string;
      description: string;
      price?: number;
      hasDynamicPricing?: boolean;
      pricing_formula?: string;
      // Set when this endpoint belongs to a group member whose upstream path
      // collides with siblings (e.g. AbstractAPI's many products all on "/v1").
      // The callable identifier for that specific member, e.g. "abstractapi/avatars" —
      // distinct from the card's flat `slug` above.
      apiSlug?: string;
    }>;
  }>;
  count: number;
  apisCount: number;
}

export interface DetailsResponse {
  /** How to call the endpoint; x402 is the server's pay-per-call URL. */
  usage?: { runApi?: string; x402?: string };
  api?: string | { name: string; slug: string; description?: string };
  path?: string;
  method?: string;
  description?: string;
  price?: number | string;
  hasDynamicPricing?: boolean;
  pricing_formula?: string;
  parameters?: {
    query?: Array<{
      name: string;
      type: string;
      required: boolean;
      description?: string;
    }>;
    body?: Array<{
      name: string;
      type: string;
      required: boolean;
      description?: string;
    }>;
  };
  endpoint?: {
    path: string;
    method: string;
    description?: string;
    price?: number | string;
    queryParams?: Array<{
      name: string;
      type: string;
      required: boolean;
      description?: string;
    }>;
    bodyParams?: Array<{
      name: string;
      type: string;
      required: boolean;
      description?: string;
    }>;
  };
  action?: {
    description?: string;
    parameters?: Array<{
      name: string;
      type: string;
      required: boolean;
      description?: string;
    }>;
  };
}

export interface RunResponse {
  success: boolean;
  data: unknown;
  price?: string;
  priceCents?: number;
  requestId?: string;
  dryRun?: boolean;
  estimatedPrice?: string;
  estimatedPriceCents?: number;
}

export interface IntegrateResponse {
  api: string;
  path: string;
  snippets: Record<string, string>;
}

export interface ListApisResponse {
  success: boolean;
  apis: Array<{
    name: string;
    slug: string;
    description?: string;
    baseUrl: string;
    verified: boolean;
    endpoints: Array<{
      path: string;
      method: string;
      description?: string;
      price?: number;
      isPayable?: boolean;
    }>;
  }>;
  count: number;
  hasMore: boolean;
}

export async function listApis(limit = 100, offset = 0): Promise<ListApisResponse> {
  return apiRequest<ListApisResponse>(`/list-endpoints?limit=${limit}&offset=${offset}`);
}

export async function search(
  prompt: string,
  limit = 10,
): Promise<SearchResponse> {
  return apiRequest<SearchResponse>("/search", {
    method: "POST",
    body: { prompt, limit },
  });
}

export interface ApiBySlugResponse {
  success: boolean;
  api: {
    name: string;
    slug: string;
    description?: string;
    baseUrl: string;
    verified: boolean;
  };
  endpoints: Array<{
    id: string;
    path: string;
    method: string;
    description?: string;
    price?: number;
    isPayable?: boolean;
    hasDynamicPricing?: boolean;
    pricing_formula?: string;
    docsUrl?: string;
    queryParams?: Array<{ name: string; type: string; required: boolean; description?: string }>;
    bodyParams?: Array<{ name: string; type: string; required: boolean; description?: string }>;
    // Set when `slug` resolved to a group: the callable identifier for the
    // specific member that owns this endpoint (e.g. "abstractapi/avatars"),
    // needed because group members commonly collide on the same upstream path.
    apiSlug?: string;
  }>;
  count: number;
}

export async function getApiBySlug(slug: string): Promise<ApiBySlugResponse> {
  return apiRequest<ApiBySlugResponse>(`/api-directory/${encodeURIComponent(slug)}`);
}

export async function getDetails(
  api: string,
  path: string,
): Promise<DetailsResponse> {
  return apiRequest<DetailsResponse>("/details", {
    method: "POST",
    body: { api, path },
  });
}

export async function run(
  api: string,
  path: string,
  options: {
    method?: string;
    query?: Record<string, string>;
    body?: unknown;
    dryRun?: boolean;
  } = {},
): Promise<RunResponse> {
  return apiRequest<RunResponse>("/run", {
    method: "POST",
    body: {
      api,
      path,
      method: options.method || "GET",
      query: options.query,
      body: options.body,
      dryRun: options.dryRun,
    },
  });
}


export async function integrate(
  api: string,
  path: string,
  format = "orth-sdk",
): Promise<IntegrateResponse> {
  return apiRequest<IntegrateResponse>("/integrate", {
    method: "POST",
    body: { api, path, format },
  });
}

export interface MeResponse {
  type: "user" | "organization";
  name?: string | null;
  email?: string | null;
  organizationId?: string;
  apiKeyName?: string;
}

export async function getMe(): Promise<MeResponse> {
  return apiRequest<MeResponse>("/me");
}
