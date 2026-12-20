import { defineConfig } from '@playwright/test'
// REC1. Needs the local demo API first: `cd server && npx tsx src/scripts/recruitmentDemo.ts` (throwaway DB, sample data).
export default defineConfig({
  testDir: './tests/e2e', testMatch: 'applications*.spec.ts', workers: 1, timeout: 90000,
  use: { baseURL: 'http://localhost:3531', serviceWorkers: 'block', trace: 'retain-on-failure' },
  webServer: { command: 'npx vite preview --host 127.0.0.1 --port 3531 --strictPort', url: 'http://localhost:3531/taskwise/', timeout: 60000, reuseExistingServer: true },
})
