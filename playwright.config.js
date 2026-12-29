export default {
  webServer: {
    command: "npm start",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: true,
  },
  use: {
    launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined },
  },
  testMatch: "*.spec.js",
};
