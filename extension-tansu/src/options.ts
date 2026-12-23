import { Effect } from "effect";
import { errorMessage, requiredElement, setStatus } from "../../lib/extension-ui.ts";
import { createTansuClient } from "./client.ts";
import {
  forgetTansuConnection,
  parseConnection,
  permissionPattern,
  readTansuConnection,
  saveTansuConnection,
  type TansuConnection,
} from "./settings.ts";

const optionsContext = "Tansu options",
  requiredScopes = ["save", "import"];

export function mountTansuOptions(root: ParentNode): void {
  const server = requiredElement<HTMLInputElement>(root, "[data-tansu-server]", optionsContext),
    token = requiredElement<HTMLInputElement>(root, "[data-tansu-token]", optionsContext),
    connect = requiredElement<HTMLButtonElement>(root, "[data-tansu-connect]", optionsContext),
    disconnect = requiredElement<HTMLButtonElement>(root, "[data-tansu-disconnect]", optionsContext),
    status = requiredElement<HTMLElement>(root, "[data-tansu-status]", optionsContext);

  void showSaved().catch(showError);
  connect.addEventListener("click", () => void connectServer().catch(showError));
  disconnect.addEventListener("click", () => void disconnectServer().catch(showError));

  function showError(cause: unknown): void {
    setStatus(status, errorMessage(cause), true);
  }

  async function showSaved(): Promise<void> {
    const connection = await readTansuConnection();
    disconnect.hidden = !connection;
    if (!connection) return;
    server.value = connection.origin;
    await check(connection);
  }

  async function connectServer(): Promise<void> {
    const connection = parseConnection(server.value, token.value),
      pattern = permissionPattern(connection);
    if (pattern && !(await chrome.permissions.request({ origins: [pattern] }))) {
      throw new Error("Chrome did not grant access to the server.");
    }
    await check(connection);
    await saveTansuConnection(connection);
    token.value = "";
    disconnect.hidden = false;
  }

  async function check(connection: TansuConnection): Promise<void> {
    setStatus(status, "Checking…");
    const client = await Effect.runPromise(createTansuClient(connection).info);
    if (!requiredScopes.every((scope) => client.scopes.includes(scope))) {
      throw new Error("The token needs the save and import scopes.");
    }
    setStatus(status, `Connected to ${client.vaultName} as ${client.name}.`);
  }

  async function disconnectServer(): Promise<void> {
    const connection = await readTansuConnection();
    await forgetTansuConnection();
    const pattern = connection && permissionPattern(connection);
    if (pattern) await chrome.permissions.remove({ origins: [pattern] });
    disconnect.hidden = true;
    setStatus(status, "Disconnected. Revoke the token on the server with tansu client revoke.");
  }
}
