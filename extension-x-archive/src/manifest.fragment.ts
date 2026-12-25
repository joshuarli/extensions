export const xArchiveManifest = {
  permissions: ["activeTab", "scripting", "downloads", "offscreen", "notifications", "cookies", "storage", "webRequest"],
  host_permissions: ["https://x.com/*", "https://pbs.twimg.com/*"],
} as const;
