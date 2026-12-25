import { allowRightClickManifest } from "../../extension-allow-right-click/src/manifest.fragment.ts";
import { chatgptManifest } from "../../extension-chatgpt/src/manifest.fragment.ts";
import { hackerNewsArchiveManifest } from "../../extension-hackernews-archive/src/manifest.fragment.ts";
import { xThreadArchiveManifest } from "../../extension-x-thread-archive/src/manifest.fragment.ts";
import { onefileManifest } from "../../extension-onefile/src/manifest.fragment.ts";
import { tansuManifest } from "../../extension-tansu/src/manifest.fragment.ts";
import { xArchiveManifest } from "../../extension-x-archive/src/manifest.fragment.ts";
import { youtubeTranscriptManifest } from "../../extension-youtube-transcript/src/manifest.fragment.ts";
import {
  suiteDescription,
  suiteName,
  suiteVersion,
} from "./identity.ts";

interface FeatureManifest {
  readonly permissions: readonly chrome.runtime.ManifestPermission[];
  readonly host_permissions?: readonly string[];
  readonly optional_host_permissions?: readonly string[];
}

export const featureManifests: readonly FeatureManifest[] = [
  allowRightClickManifest,
  onefileManifest,
  youtubeTranscriptManifest,
  xArchiveManifest,
  chatgptManifest,
  hackerNewsArchiveManifest,
  xThreadArchiveManifest,
  tansuManifest,
];

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

function featurePermissions(): chrome.runtime.ManifestPermission[] {
  return unique(featureManifests.flatMap((feature) => [...feature.permissions]));
}

function featureHostPermissions(): string[] {
  return unique(
    featureManifests.flatMap((feature) =>
      "host_permissions" in feature ? [...feature.host_permissions] : [],
    ),
  );
}

export const manifest = {
  manifest_version: 3,
  name: suiteName,
  short_name: suiteName,
  version: suiteVersion,
  key: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEArFL/QTrfC+AcyT+0t24vxifVsJmjTlq3INmy0yjig9NRyqaLY97MfZGUBKWvfiYGLsTZOCrFO1WTVbodZwcBXu4pcL8p+KMQtzMEsXlmCz8P04mjh7PWrLZjxDqqMnqGqgrtfLRSFeMdKS2TuFugbl5uFQKGH3pdYJLVG6PIXURzMGeigLOfWa/3IYadWhKmb2r36VDkngfykYO//cTxHztk+o5sxty3eqWTLKebhleVNfDGOM5G28OxNAaZ1m/vtnQnnMwkfZQCZopXu/gCtZ+YQMyByjePafOXB09qmXS11T4GtXDp0e9vf6vgYZKHFJHZa4bfUVQvJjlNiDgAFwIDAQAB",
  description: suiteDescription,
  minimum_chrome_version: "120",
  icons: {
    "16": "icons/16.png",
    "32": "icons/32.png",
    "48": "icons/48.png",
    "128": "icons/128.png",
  },
  action: {
    default_title: suiteName,
    default_popup: "popup.html",
    default_icon: {
      "16": "icons/16.png",
      "32": "icons/32.png",
      "48": "icons/48.png",
    },
  },
  background: {
    service_worker: "service-worker.js",
    type: "module",
  },
  options_page: "options.html",
  permissions: featurePermissions(),
  host_permissions: featureHostPermissions(),
  optional_host_permissions: unique(
    featureManifests.flatMap((feature) => [...(feature.optional_host_permissions ?? [])]),
  ),
  content_security_policy: tansuManifest.content_security_policy,
  commands: tansuManifest.commands,
  externally_connectable: {
    matches: [...youtubeTranscriptManifest.externally_connectable.matches],
  },
  declarative_net_request: {
    rule_resources: youtubeTranscriptManifest.declarative_net_request.rule_resources.map(
      (rule) => ({ ...rule }),
    ),
  },
} satisfies chrome.runtime.ManifestV3;
