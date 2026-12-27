import { defineConfig } from '@playwright/test'

// The "Choose your company" screen, with a mocked API: npm run build && npm run test:companies
export default defineConfig({
  testDir: './tests/e2e', testMatch: 'companyCards.spec.ts', workers: 2,
  use: { baseURL: 'http://localhost:3537', viewport: { width: 390, height: 844 }, serviceWorkers: 'block', trace: 'retain-on-failure' },
  webServer: { command: 'npx vite preview --host 127.0.0.1 --port 3537 --strictPort', url: 'http://localhost:3537/taskwise/', timeout: 60000 },
})
