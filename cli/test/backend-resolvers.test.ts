import { describe, expect, it } from "vitest";
import * as chatgpt from "../../chatgpt-client-core/src/backend.ts";
import * as chatgptLegacy from "../../chatgpt-archive-cli/src/backend.ts";
import * as instagram from "../../instagram-client-core/src/backend.ts";
import * as instagramLegacy from "../../instagram-archive-cli/src/backend.ts";
import * as x from "../../x-client-core/src/backend.ts";
import * as xLegacy from "../../x-archive-cli/src/backend.ts";

describe.each([
  { name: "chatgpt", envPrefix: "CHATGPT_ARCHIVE", session: "chatgpt-archive", core: chatgpt, legacy: chatgptLegacy },
  { name: "instagram", envPrefix: "INSTAGRAM_ARCHIVE", session: "instagram-archive", core: instagram, legacy: instagramLegacy },
  { name: "x", envPrefix: "X_ARCHIVE", session: "xarchive", core: x, legacy: xLegacy },
])("$name backend ownership", ({ envPrefix, session, core, legacy }) => {
  it("keeps the legacy import path as the same resolver", () => {
    expect(legacy.planBackend).toBe(core.planBackend);
    expect(legacy.resolveBackend).toBe(core.resolveBackend);
    expect(legacy.HELIUM_BACKEND).toBe(core.HELIUM_BACKEND);
  });

  it("keeps defaults and attaches without launching a browser", () => {
    expect(core.planBackend({}, {})).toEqual({ kind: "helium", session, explicitCdpUrl: null });
    expect(core.planBackend({ backend: "bctl" }, {})).toEqual({ kind: "bctl", session, explicitCdpUrl: null });
    expect(core.resolveBackend({}, {})).toEqual({ backend: core.HELIUM_BACKEND, cdpUrl: "http://127.0.0.1:9222" });
  });

  it("keeps application-specific environment and explicit override precedence", () => {
    const env = {
      [envPrefix + "_BACKEND"]: "bctl", [envPrefix + "_SESSION"]: "fixture-session",
      [envPrefix + "_CDP_URL"]: "http://fixture.invalid:1234",
    };
    expect(core.planBackend({}, env)).toEqual({
      kind: "bctl", session: "fixture-session", explicitCdpUrl: "http://fixture.invalid:1234",
    });
    expect(core.resolveBackend({ session: "explicit", cdpUrl: "http://fixture.invalid:5678" }, env)).toEqual({
      backend: { kind: "bctl", session: "explicit" }, cdpUrl: "http://fixture.invalid:5678",
    });
    expect(() => core.planBackend({ backend: "unsupported" }, env)).toThrow('Unknown backend "unsupported"');
  });
});
