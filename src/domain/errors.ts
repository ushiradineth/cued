export class Problem extends Error {
  constructor(
    message: string,
    public readonly status:
      400 | 401 | 403 | 404 | 409 | 413 | 422 | 503 | 507 = 400,
  ) {
    super(message);
  }
}

export function requireValue<T>(
  value: T | undefined | null,
  message: string,
): T {
  if (value == null) throw new Problem(message, 404);
  return value;
}
