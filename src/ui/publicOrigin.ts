/**
 * Origin to put in links and QR codes that another device will open.
 * VITE_PUBLIC_URL wins. On a localhost dev page the hostname is swapped for this machine's LAN IP,
 * because a phone cannot reach "localhost". Otherwise the page's own origin.
 */
export function publicOrigin(): string {
  const fixed = import.meta.env.VITE_PUBLIC_URL as string | undefined
  if (fixed) return fixed.replace(/\/+$/, '')
  const { protocol, hostname, port, origin } = window.location
  const local = hostname === 'localhost' || hostname === '127.0.0.1'
  if (local && __LAN_IP__) return `${protocol}//${__LAN_IP__}${port ? `:${port}` : ''}`
  return origin
}
