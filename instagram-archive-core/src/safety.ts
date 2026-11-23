import { AcquisitionFailure } from "./parser.ts";

export function permitsRequest(method: string, path: string, queryName: string): boolean {
  if (method === "GET") return !/\/(?:like|unlike|follow|unfollow|comment|save|unsave)\/?(?:$|\?)/i.test(path);
  return method === "POST" && path === "/api/graphql" && /^Polaris[A-Za-z0-9_]*Query$/.test(queryName);
}

export class SafetyGate {
  #failure: AcquisitionFailure | null = null;
  #notify: (error: AcquisitionFailure) => void = () => {};
  readonly #stopped = new Promise<AcquisitionFailure>((resolve) => { this.#notify = resolve; });

  stop(reason: string): void {
    if (!this.#failure) {
      this.#failure = new AcquisitionFailure(reason);
      this.#notify(this.#failure);
    }
  }

  guard<T>(operation: Promise<T>): Promise<T> {
    return Promise.race([operation, this.#stopped.then((error) => { throw error; })]);
  }

  observe(status: number, url: string, location: string): void {
    if (status === 429) this.stop("Instagram HTTP 429");
    else if (/\/(?:accounts\/login|challenge|checkpoint)(?:\/|\?|\s|$)/i.test(`${url} ${location}`)) this.stop("Instagram login or security challenge");
    else if (status >= 400) this.stop(`Instagram HTTP ${status}`);
  }

  check(): void { if (this.#failure) throw this.#failure; }
}
