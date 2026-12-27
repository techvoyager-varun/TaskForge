export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export async function api<T>(
  token: string,
  path: string,
  body?: unknown,
  extra: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch('/api/v1' + path, {
    signal,
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...extra,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => {
    throw new ApiError(response.status, 'Unexpected API response. Check the server connection.');
  });
  if (!response.ok) {
    const issue = data.error?.details?.[0];
    const field = issue?.path?.join('.');
    const message = issue?.message ?? data.error?.message ?? 'Request failed';
    throw new ApiError(response.status, field ? field + ' — ' + message : message);
  }
  return data as T;
}

export function get<T>(token: string, path: string, signal: AbortSignal) {
  return api<T>(token, path, undefined, {}, signal);
}
