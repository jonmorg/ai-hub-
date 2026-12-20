import { defineConfig, devices } from "@playwright/test";

// On GitHub the iPhone tests run in WebKit, the engine inside Safari on iPhone.
// On a computer they use the Chrome that is already installed, at iPhone size.
const ci = Boolean(process.env.CI);
const { defaultBrowserType, ...iphone } = devices["iPhone 15"];

export default defineConfig({
  testDir: ".",
  forbidOnly: ci,
  retries: 0,
  workers: ci ? 2 : 3,
  reporter: ci ? [["list"], ["github"]] : "list",
  use: { baseURL: "http://127.0.0.1:8799", trace: "off" },
  projects: [
    { name: "iphone", use: ci ? { ...iphone, browserName: "webkit" } : { ...iphone, channel: "chrome" } },
    { name: "desktop", use: { ...devices["Desktop Chrome"], channel: "chrome" } },
  ],
  webServer: { command: "node server.js 8799", url: "http://127.0.0.1:8799", reuseExistingServer: !ci },
});
