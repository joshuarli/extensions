import { Effect } from "effect";
import { errorMessage, requiredElement, setStatus } from "../../lib/extension-ui.ts";
import { type ClientScope, createTansuClient, type SourceStatus } from "./client.ts";
import {
  everySite,
  forgetTansuConnection,
  hasEverySiteAccess,
  parseConnection,
  permissionPattern,
  readEnabledSources,
  readTansuConnection,
  saveTansuConnection,
  setSourceEnabled,
  type TansuConnection,
} from "./settings.ts";

const optionsContext = "Tansu options",
  requiredScopes: readonly ClientScope[] = ["save", "import"];

export function mountTansuOptions(root: ParentNode): void {
  const server = requiredElement<HTMLInputElement>(root, "[data-tansu-server]", optionsContext),
    token = requiredElement<HTMLInputElement>(root, "[data-tansu-token]", optionsContext),
    connect = requiredElement<HTMLButtonElement>(root, "[data-tansu-connect]", optionsContext),
    disconnect = requiredElement<HTMLButtonElement>(root, "[data-tansu-disconnect]", optionsContext),
    everySiteAccess = requiredElement<HTMLInputElement>(root, "[data-tansu-every-site]", optionsContext),
    status = requiredElement<HTMLElement>(root, "[data-tansu-status]", optionsContext),
    sources = [...root.querySelectorAll<HTMLInputElement>("[data-tansu-source]")];

  void showSaved().catch(showError);
  connect.addEventListener("click", () => void connectServer().catch(showError));
  disconnect.addEventListener("click", () => void disconnectServer().catch(showError));

  everySiteAccess.addEventListener("change", () => void changeSiteAccess().catch(showError));
  for (const source of sources) {
    source.addEventListener("change", () => void changeSource(source).catch(showError));
  }

  function showError(cause: unknown): void {
    setStatus(status, errorMessage(cause), true);
  }

  async function showSaved(): Promise<void> {
    everySiteAccess.checked = await hasEverySiteAccess();
    const enabled = await readEnabledSources(),
      connection = await readTansuConnection();
    for (const source of sources) source.checked = enabled.includes(source.value);
    disconnect.hidden = !connection;
    if (!connection) return;
    server.value = connection.origin;
    await check(connection);
    await showSourceHealth(connection);
  }

  async function showSourceHealth(connection: TansuConnection): Promise<void> {
    const statuses = await Effect.runPromise(createTansuClient(connection).sources);
    for (const source of sources) {
      const known = statuses.find(({ name }) => name === source.value),
        output = requiredElement<HTMLElement>(root, `[data-tansu-source-status="${source.value}"]`, optionsContext);
      setStatus(output, source.checked ? healthText(known) : "", known !== undefined && known.health.kind !== "healthy");
    }
  }

  /** The server forgets the position of a source that is turned off, so turning it on starts from the beginning. */
  async function changeSource(source: HTMLInputElement): Promise<void> {
    const connection = await readTansuConnection();
    await setSourceEnabled(source.value, source.checked);
    if (!connection) return;
    if (!source.checked) {
      try {
        await Effect.runPromise(createTansuClient(connection).forgetSource(source.value));
      } catch (error) {
        source.checked = true;
        await setSourceEnabled(source.value, true);
        throw error;
      }
    }
    await showSourceHealth(connection);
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

  async function changeSiteAccess(): Promise<void> {
    try {
      if (everySiteAccess.checked) await chrome.permissions.request(everySite);
      else {
        await chrome.permissions.remove(everySite);
        const connection = await readTansuConnection();
        if (connection && !(await requestServerAccess(connection))) {
          throw new Error("Chrome also removed access to the server. Connect again.");
        }
      }
    } finally {
      everySiteAccess.checked = await hasEverySiteAccess();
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

function healthText(status: SourceStatus | undefined): string {
  if (!status) return "Starts within a minute.";
  const { health, lastSuccessAtMs } = status;
  switch (health.kind) {
    case "healthy":
      return lastSuccessAtMs === null ? "The first import is running." : `Up to date as of ${new Date(lastSuccessAtMs).toLocaleString()}.`;
    case "failing":
      return `${health.error} ${health.action}`;
    case "overdue":
      return health.action;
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
