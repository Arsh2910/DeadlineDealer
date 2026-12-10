type Provider = "google" | "model";
type HeadersWithRetry = {
  get?: (name: string) => string | null;
  "retry-after"?: string;
  "Retry-After"?: string;
};

export class ProviderError extends Error {
  constructor(
    readonly provider: Provider,
    readonly status: number | undefined,
    readonly code: string,
    readonly retryAt?: number,
  ) {
    super(code);
  }
}

function retryAt(headers: HeadersWithRetry | undefined): number | undefined {
  const value = (headers?.get?.("retry-after") ??
    headers?.["retry-after"] ?? headers?.["Retry-After"])?.trim();
  if (!value) return undefined;
  const time = /^\d+$/.test(value)
    ? Date.now() + Number(value) * 1000
    : Date.parse(value);
  return Number.isFinite(time) ? time : undefined;
}

export async function callProvider<T>(provider: Provider, call: () => Promise<T>) {
  try {
    return await call();
  } catch (error) {
    const upstream = error as {
      code?: string;
      status?: number;
      headers?: HeadersWithRetry;
      response?: {
        status?: number;
        headers?: HeadersWithRetry;
        data?: { error?: string | { errors?: Array<{ reason?: string }> } };
      };
    } | null | undefined;
    const status = upstream?.response?.status ?? upstream?.status;
    const details = upstream?.response?.data?.error;
    const name = error instanceof Error ? error.name : undefined;
    let code = "PROVIDER_ERROR";
    if (
      status === 429 ||
      (provider === "google" && status === 403 && typeof details === "object" &&
        details?.errors?.some(({ reason }) =>
          reason === "rateLimitExceeded" || reason === "userRateLimitExceeded"
        ))
    ) {
      code = "PROVIDER_RATE_LIMIT";
    } else if (provider === "google" && (details === "invalid_grant" || status === 401)) {
      code = "GOOGLE_RECONNECT_REQUIRED";
    } else if (status === 401 || status === 403) {
      code = provider === "google" ? "GOOGLE_PERMISSION_DENIED" : "MODEL_ACCESS_DENIED";
    } else if (status === 404) {
      code = "RESOURCE_NOT_FOUND";
    } else if (name === "AbortError" || name === "TimeoutError" || upstream?.code === "ETIMEDOUT") {
      code = provider === "google" ? "GOOGLE_TIMEOUT" : "MODEL_TIMEOUT";
    } else if (provider === "model" && name === "ZodError") {
      code = "INVALID_MODEL_OUTPUT";
    } else if (provider === "model" && (error instanceof SyntaxError ||
      (error instanceof Error && error.message.includes("invalid JSON")))) {
      code = "INVALID_MODEL_JSON";
    } else if (error instanceof TypeError) {
      code = "NETWORK_ERROR";
    }
    const retry = code === "PROVIDER_RATE_LIMIT"
      ? retryAt(upstream?.response?.headers ?? upstream?.headers)
      : undefined;
    throw new ProviderError(provider, status, code, retry);
  }
}
