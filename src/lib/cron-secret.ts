/** True when the request carries `Authorization: Bearer ${CRON_SECRET}`. */
export function isCronAuthorized(request: { headers: { get(name: string): string | null } }): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const auth = request.headers.get('authorization') || '';
  return auth === `Bearer ${secret}`;
}
