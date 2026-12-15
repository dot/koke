import path from 'node:path'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(import.meta.dirname, 'migrations'))
  // A throwaway VAPID key per run; tests never reach a push service.
  const vapid = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])
  const jwk = await crypto.subtle.exportKey('jwk', vapid.privateKey)
  return {
    plugins: [
      cloudflareTest({
        config: './cloudflare.config.ts',
        miniflare: {
          bindings: { TEST_MIGRATIONS: migrations, VAPID_PRIVATE_JWK: JSON.stringify(jwk), VAPID_SUBJECT: 'https://koke.test',
            GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'test-secret' },
        },
      }),
    ],
    test: { include: ['test/**/*.test.ts'], setupFiles: ['./test/apply-migrations.ts'] },
  }
})
