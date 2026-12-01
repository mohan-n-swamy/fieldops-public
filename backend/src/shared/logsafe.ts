// What the server may write to its log about an error. A PostgreSQL error carries the failing row (`detail`), the statement context (`where`), and often the value in its
// message ("invalid input syntax for type integer: \"...\""). Those rows hold coordinates and PAN / bank numbers, which must never reach a log (R10, R11). So a database
// error is reduced to its class, code and the names of the table and constraint; anything else keeps its own message, which is ours.
const isPg = (e: unknown): e is { severity?: string; code?: string; message?: string; constraint?: string; table?: string; schema?: string; routine?: string } =>
  typeof e === 'object' && e !== null && ('severity' in e || ('code' in e && 'routine' in e) || 'detail' in e || 'where' in e);

export function safeError(e: unknown): string {
  if (isPg(e)) {
    const msg = String(e.message ?? '').replace(/:\s.*$/s, '').slice(0, 160);   // cut at ": value": the part after the colon may be a value
    return ['db error', e.code, e.table && `table=${e.table}`, e.constraint && `constraint=${e.constraint}`, msg].filter(Boolean).join(' ');
  }
  return e instanceof Error ? (e.stack ?? e.message).replace(/\b[A-Z]{5}\d{4}[A-Z]\b/g, '[pan]').replace(/\d{7,}/g, '[n]') : String(e).slice(0, 300);   // a PAN, or a run of 7+ digits (coordinates x1e6, account numbers), is masked
}
