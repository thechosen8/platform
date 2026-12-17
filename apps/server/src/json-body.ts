/**
 * The JSON object a request carries, or null. Only a body that says it is JSON is read as JSON:
 * the authentication library reads a body by its `Content-Type`, as a form when that says so,
 * and one text can be a JSON object and a form with other fields at once. Read here without
 * looking at the type, such a body was counted against one account and checked against another
 * (review of PR #38, finding 1). The platform's own routes follow the same rule.
 */
export async function jsonObject(request: Request): Promise<Record<string, unknown> | null> {
  const type = (request.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/json') return null;
  try {
    const parsed: unknown = await request.clone().json();
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
