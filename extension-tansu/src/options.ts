import { Effect } from "effect";
import { errorMessage, requiredElement, setStatus } from "../../lib/extension-ui.ts";
import { type ClientScope, createTansuClient } from "./client.ts";
import {
  forgetTansuConnection,
  parseConnection,
  permissionPattern,
  readTansuConnection,
  saveTansuConnection,
  type TansuConnection,
} from "./settings.ts";

const everySite = { origins: ["https://*/*"] },
  optionsContext = "Tansu options",
  requiredScopes: readonly ClientScope[] = ["save", "import"];

export function mountTansuOptions(root: ParentNode): void {
  const server = requiredElement<HTMLInputElement>(root, "[data-tansu-server]", optionsContext),
    token = requiredElement<HTMLInputElement>(root, "[data-tansu-token]", optionsContext),
    connect = requiredElement<HTMLButtonElement>(root, "[data-tansu-connect]", optionsContext),
    disconnect = requiredElement<HTMLButtonElement>(root, "[data-tansu-disconnect]", optionsContext),
    images = requiredElement<HTMLInputElement>(root, "[data-tansu-images]", optionsContext),
    status = requiredElement<HTMLElement>(root, "[data-tansu-status]", optionsContext);

  void showSaved().catch(showError);
  connect.addEventListener("click", () => void connectServer().catch(showError));
  disconnect.addEventListener("click", () => void disconnectServer().catch(showError));

  images.addEventListener("change", () => void changeImageAccess().catch(showError));

  function showError(cause: unknown): void {
    setStatus(status, errorMessage(cause), true);
  }

  async function showSaved(): Promise<void> {
    images.checked = await chrome.permissions.contains(everySite);
    const connection = await readTansuConnection();
    disconnect.hidden = !connection;
    if (!connection) return;
    server.value = connection.origin;
    await check(connection);
  }

  async function connectServer(): Promise<void> {
    const connection = parseConnection(server.value, token.value);
    if (!(await requestServerAccess(connection))) throw new Error("Chrome did not grant access to the server.");
    const previous = await readTansuConnection().catch(() => undefined);
    try {
      await check(connection);
      await saveTansuConnection(connection);
    } catch (error) {
      await removeServerAccess(connection, previous);
      throw error;
    }
    await removeServerAccess(previous, connection);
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

  async function changeImageAccess(): Promise<void> {
    try {
      if (images.checked) await chrome.permissions.request(everySite);
      else {
        await chrome.permissions.remove(everySite);
        const connection = await readTansuConnection();
        if (connection && !(await requestServerAccess(connection))) {
          throw new Error("Chrome also removed access to the server. Connect again.");
        }
      }
    } finally {
      images.checked = await chrome.permissions.contains(everySite);
    }
  }

  async function disconnectServer(): Promise<void> {
    const connection = await readTansuConnection().catch(() => undefined);
    await forgetTansuConnection();
    await removeServerAccess(connection);
    disconnect.hidden = true;
    setStatus(status, "Disconnected. Revoke the token on the server with tansu client revoke.");
  }
}

async function requestServerAccess(connection: TansuConnection): Promise<boolean> {
  const pattern = permissionPattern(connection);
  return !pattern || await chrome.permissions.request({ origins: [pattern] });
}

async function removeServerAccess(unused: TansuConnection | undefined, used?: TansuConnection): Promise<void> {
  const pattern = unused && permissionPattern(unused);
  if (pattern && pattern !== (used && permissionPattern(used))) {
    await chrome.permissions.remove({ origins: [pattern] });
  }
}
