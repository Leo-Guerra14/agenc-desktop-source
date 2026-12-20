import { randomBytes } from "node:crypto";

export const secret = () => randomBytes(32).toString("base64url");
const local = ["127.0.0.1", "localhost"];
export function hostName(value: string): boolean {
  return value.length <= 253 && value.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

// Compare the wire spelling, before URL parsing could normalize an IP alias,
// userinfo or a trailing slash. Only a public static GET may omit Origin.
export function requestOrigin(host: string, origin: string | undefined, post: boolean, port: number, hosts: string[]): string | null {
  const [name, number, extra] = host.toLowerCase().split(":");
  if (extra !== undefined || !hostName(name)) return null;
  const loopback = local.includes(name);
  if (!loopback && !hosts.includes(name)) return null;
  if (number !== undefined && (!/^[1-9]\d{0,4}$/.test(number) || Number(number) > 65535)) return null;
  const authority = host.toLowerCase();
  if (!post && origin === undefined) return "http://" + authority;
  // A private preview can replace Host while retaining the browser's Origin.
  // Only that rewrite needs the listening port. SSH can forward to another port.
  if (name === "localhost" && number === String(port) && origin &&
      hosts.some(allowed => origin === "https://" + allowed)) return origin;
  if (origin === "https://" + authority || (loopback && origin === "http://" + authority)) return origin;
  return null;
}

interface Identity { origin: string; proof: string; cookie: string }
export class Access {
  #code?: { value: string; expires: number };
  #paired?: Identity;
  #active?: { identity: Identity; lease: string; close: () => void };

  issue(): string {
    this.#code = { value: secret(), expires: Date.now() + 600_000 };
    return this.#code.value;
  }

  pair(code: string, origin: string) {
    if (!this.#code || this.#code.expires <= Date.now() || code !== this.#code.value) return null;
    this.#code = undefined;
    const secure = origin.startsWith("https:");
    const cookie = (secure ? "__Host-" : "") + "agenc_" + new URL(origin).port + "=" + secret();
    const proof = secret();
    this.#paired = { origin, proof, cookie };
    return { proof, cookie: cookie + "; Path=/; HttpOnly; SameSite=Strict" + (secure ? "; Secure" : "") };
  }

  // Cookies alone also go to other ports. A page on one of them does not have
  // this origin's second half. Keep the existing stream until takeover is explicit.
  authorize(origin: string, cookie: string | undefined, proof: string | undefined): Identity | null {
    const cookies = cookie?.split(/;\s*/);
    for (const id of [this.#paired, this.#active?.identity]) {
      if (id && id.origin === origin && id.proof === proof && cookies?.includes(id.cookie)) return id;
    }
    return null;
  }

  connect(identity: Identity, takeover: boolean, close: () => void): string | null {
    if (this.#active && !takeover) return null;
    if (identity !== this.#paired) return null;
    this.#active?.close();
    const lease = secret();
    this.#active = { identity, lease, close };
    return lease;
  }

  owns(identity: Identity, lease?: string): boolean {
    return this.#active?.identity === identity && this.#active.lease === lease;
  }

  disconnect(lease: string): boolean {
    if (this.#active?.lease !== lease) return false;
    this.#active = undefined;
    return true;
  }
}
