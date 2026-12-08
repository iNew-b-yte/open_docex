import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.S1_PORT ?? 4317);

export default defineConfig({
  testDir: 'tests',
  timeout: 120_000,
  workers: 1,
  fullyParallel: false,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 1,
    baseURL: `http://127.0.0.1:${port}`,
  },
  projects: [{ name: 'chromium' }],
  webServer: {
    command: 'node serve.mjs',
    url: `http://127.0.0.1:${port}/index.html`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: { S1_PORT: String(port) },
  },
});
