export default {
  webServer: {
    command: "npm start",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: true,
  },
  use: {
    browserName: process.env.SW_WEBKIT ? "webkit" : "chromium",
    launchOptions: {
      executablePath:
        (process.env.SW_WEBKIT
          ? process.env.WEBKIT_PATH
          : process.env.CHROMIUM_PATH) || undefined,
    },
  },
  testMatch: "*.spec.js",
};
