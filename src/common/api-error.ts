import { HttpException } from '@nestjs/common';

/**
 * An error whose message is safe to show to the user. The JSON body is always
 * `{ error: string, ...extra }`, the shape the frontend already understands.
 */
export class ApiError extends HttpException {
  constructor(
    status: number,
    message: string,
    readonly extra: Record<string, unknown> = {},
    readonly headers: Record<string, string> = {},
  ) {
    super({ error: message, ...extra }, status);
  }
}
