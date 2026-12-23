export const tansuManifest = {
  permissions: ["storage", "alarms", "activeTab", "scripting"],
  host_permissions: ["http://127.0.0.1/*", "http://localhost/*"],
  optional_host_permissions: ["https://*/*"],
  content_security_policy: {
    extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'none'",
  },
  commands: {
    "save-to-tansu": {
      suggested_key: { default: "Ctrl+Shift+S", mac: "Command+Shift+S" },
      description: "Save this page to Tansu",
    },
  },
} as const;
