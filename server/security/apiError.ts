import type { Response } from 'express';

export type ApiError = {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
};

/**
 * Sends a canonical error envelope `{ error: { code, message, details? } }`.
 */
export function fail(
  res: Response,
  status: number,
  code: string,
  message: string,
  details?: unknown,
): void {
  const payload: ApiError = {
    error: details !== undefined ? { code, message, details } : { code, message },
  };
  res.status(status).json(payload);
}

