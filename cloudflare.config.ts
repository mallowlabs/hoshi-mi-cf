import { bindings, defineConfig } from 'cf/config';

// The D1 database ID is account-specific, so it is supplied via the environment
// instead of being committed. The placeholder is only meaningful for local
// simulations; deploying with it fails because no such database exists.
const LOCAL_D1_DATABASE_ID = '00000000-0000-4000-8000-000000000000';

export default defineConfig({
  worker: {
    name: 'hoshi-mi-cf',
    compatibilityDate: '2026-07-29',
    entrypoint: 'src/index.tsx',
    observability: {
      enabled: true,
    },
    env: {
      DB: bindings.d1({
        name: 'hoshi-mi',
        id: process.env.D1_DATABASE_ID ?? LOCAL_D1_DATABASE_ID,
      }),
      API_TOKEN: bindings.secret(),
    },
  },
});
