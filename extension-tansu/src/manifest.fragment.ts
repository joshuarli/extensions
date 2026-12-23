export const tansuManifest = {
  permissions: ["storage", "alarms"],
  host_permissions: ["http://127.0.0.1/*", "http://localhost/*"],
  optional_host_permissions: ["https://*/*"],
} as const;
