import type { ErrorEnvelope } from '@backend/shared/wire';

/** Typed API error: status + the server's { error: { code, message, details } } envelope. */
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details: Record<string, unknown> = {}) { super(message); this.name = 'ApiError'; }
}
export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError;

export function fromEnvelope(status: number, body: unknown): ApiError {
  const e = (body as Partial<ErrorEnvelope> | null)?.error;
  if (e && typeof e.code === 'string') return new ApiError(status, e.code, typeof e.message === 'string' ? e.message : e.code, e.details ?? {});
  return new ApiError(status, status >= 500 ? 'internal' : 'http_' + status, 'request failed');
}

// code -> sentence a person can act on. Unmapped codes fall back by status, then to the server message.
const BY_CODE: Record<string, string> = {
  unauthorized: 'Your session ended. Sign in again.',
  bad_credentials: 'That email and password do not match.',
  locked: 'This account is locked after too many wrong passwords. Ask an owner to unlock it.',
  not_active: 'This account is not active. Ask an owner.',
  setting_missing: 'Sign-in is not set up yet. Ask an owner.',
  link_invalid: 'This link is not valid. It may have been used already, or a newer link replaced it. Open the newest link, or ask an owner for a new one.',
  link_expired: 'This link has expired. Ask an owner for a new one.',
  forbidden: 'Your role may not do this.',
  permission_denied: 'Your role may not do this.',
  out_of_scope: 'That record is outside your branches.',
  self_action: 'You cannot decide an item about yourself.',
  reason_required: 'Write a reason first.',
  validation_failed: 'Some fields are not valid.',
  idempotency_key_required: 'The request was not sent correctly. Try again.',
  body_too_large: 'That upload is too large.',
  not_found: 'That record was not found.',
  scope_needed: 'A supervisor sees only the branches in their scope. Give a sign-in name and pick the branches.',
  network: 'Cannot reach the server. Check the connection and try again.',
};
const BY_STATUS: Record<number, string> = { 401: BY_CODE.unauthorized!, 403: BY_CODE.forbidden!, 404: BY_CODE.not_found!, 409: 'That changed since you opened it. Reload and try again.', 423: BY_CODE.locked!, 429: 'Too many tries. Wait a moment.', 503: 'The service is not ready. Try again shortly.' };

/** "no_show_not_possible: the date is outside the assignment" -> "No show not possible: the date is outside the assignment". A bare id after the code is dropped. */
function refusal(e: ApiError): string {
  const word = e.code.replace(/_/g, ' '); const head = word.charAt(0).toUpperCase() + word.slice(1);
  const m = e.message.startsWith(e.code + ':') ? e.message.slice(e.code.length + 1).trim() : '';
  return m && !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(m) ? `${head}: ${m}.` : `${head}.`;
}
export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    const f = typeof e.details.field === 'string' ? ` (${e.details.field})` : '';
    if (e.code === 'validation_failed') return e.message ? e.message + f : BY_CODE.validation_failed!;
    if (!BY_CODE[e.code] && (e.status === 409 || e.status === 422) && !e.code.startsWith('http_')) return refusal(e);
    return BY_CODE[e.code] ?? BY_STATUS[e.status] ?? (e.status >= 500 ? 'The server had a problem. Try again.' : e.message);
  }
  return e instanceof Error && e.message ? e.message : 'Something went wrong.';
}
