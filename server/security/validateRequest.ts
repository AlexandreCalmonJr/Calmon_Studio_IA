import type { Request, Response } from 'express';
import { z } from 'zod';

export interface ValidationErrorPayload {
  error: {
    code: 'validation_error';
    fields: Record<string, string>;
  };
}

/**
 * Parses and validates `req.body` against a Zod schema.
 * On failure, sends HTTP 422 with `{ error: { code: 'validation_error', fields } }`
 * and returns `null`.
 */
export function parseBody<T extends z.ZodTypeAny>(
  schema: T,
  req: Request,
  res: Response,
): z.infer<T> | null {
  const parsed = schema.safeParse(req.body ?? {});
  if (parsed.success) {
    return parsed.data;
  }

  const fields: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const key = issue.path.length > 0 ? issue.path.join('.') : '_root';
    if (!fields[key]) {
      fields[key] = issue.message;
    }
  }

  const payload: ValidationErrorPayload = {
    error: {
      code: 'validation_error',
      fields,
    },
  };
  res.status(422).json(payload);
  return null;
}

