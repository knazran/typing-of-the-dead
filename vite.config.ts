import { networkInterfaces } from 'node:os'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// First LAN IPv4 of this machine, so a QR shown on a localhost dev page still points somewhere a phone can reach.
const lanIp =
  Object.values(networkInterfaces())
    .flat()
    .find((n) => n && n.family === 'IPv4' && !n.internal)?.address ?? ''

export default defineConfig(({ command }) => ({
  plugins: [react()],
  server: { host: true },
  define: { __LAN_IP__: JSON.stringify(command === 'serve' ? lanIp : '') },
}))
