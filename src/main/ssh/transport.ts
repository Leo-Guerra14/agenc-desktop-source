import type { JsonObject } from "../../vendor/agenc-sdk/protocol.js";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { PipeTransport } from "../daemon/pipeTransport.js";
import { posix, win32 } from "node:path";
import { z } from "zod";
import type { SshHostInput } from "../../shared/ssh.js";

export const sshHostInput = z.object({
  label: z.string().trim().min(1).max(80).regex(/^[^\u0000-\u001f\u007f]+$/u),
  // Literal OpenSSH alias or user@hostname, never options, a URL, or shell syntax.
  target: z.string().max(320).regex(/^(?:[A-Za-z_][A-Za-z0-9_-]{0,63}@)?[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/u),
  port: z.number().int().min(1).max(65535).optional(),
  coreHome: z.string().min(1).max(4096).refine(value => Buffer.byteLength(value) <= 4096 && Buffer.from(value, "utf8").toString("utf8") === value && !/[\x00-\x1f\x7f]/u.test(value)
    && !/^[\\/]{2}[?.][\\/]/u.test(value)
    && (posix.isAbsolute(value) || (win32.isAbsolute(value) && (/^[A-Za-z]:[\\/]/u.test(value) || /^\\\\[^\\/]+[\\/][^\\/]+/u.test(value)))), "Use an absolute remote Core home path").optional(),
}).strict();
export type SshSpawn = typeof spawn;
export function sshArguments(host: SshHostInput): string[] {
  const checked = sshHostInput.parse(host);
  return ["-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ForwardAgent=no",
    "-o", "ClearAllForwardings=yes", "-o", "PermitLocalCommand=no", "-o", "RemoteCommand=none",
    "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=2",
    ...(checked.port ? ["-p", String(checked.port)] : []), "--", checked.target, "agenc", "daemon", "proxy", "--stdio",
    ...(checked.coreHome ? ["--home-b64", Buffer.from(checked.coreHome, "utf8").toString("base64url")] : [])];
}
export function sshEnvironment(source: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "HOME", "USER", "LOGNAME", "SSH_AUTH_SOCK", "SystemRoot", "WINDIR", "USERPROFILE", "LOCALAPPDATA", "PROGRAMDATA"]) {
    const sourceKey = platform === "win32" ? Object.keys(source).find(name => name.toLowerCase() === key.toLowerCase()) : key;
    if (sourceKey && source[sourceKey] !== undefined) env[sourceKey] = source[sourceKey];
  }
  return env;
}
export function sshFailure(stderr: string): string {
  if (/host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED|No .* host key is known/iu.test(stderr)) return "SSH_HOST_KEY";
  if (/Permission denied|authentication failed/iu.test(stderr)) return "SSH_AUTH";
  if (/SSH_PROXY_DAEMON_UNAVAILABLE/iu.test(stderr)) return "SSH_CORE_OFFLINE";
  if (/SSH_PROXY_FRAME_LIMIT|SSH_PROXY_BUFFER_LIMIT/iu.test(stderr)) return "SSH_MESSAGE_LIMIT";
  if (/not found|not recognized|No such file|usage:.*daemon/iu.test(stderr)) return "SSH_CORE_VERSION";
  return "SSH_DISCONNECTED";
}

export class SshTransport extends PipeTransport {
  constructor(host: SshHostInput, onNotification: (value: JsonObject) => void,
    onClose: (code: string) => void,
    options: { spawn?: SshSpawn; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {}) {
    const child = (options.spawn ?? spawn)((options.platform ?? process.platform) === "win32" ? "ssh.exe" : "ssh", sshArguments(host), {
      shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: sshEnvironment(options.env ?? process.env, options.platform),
    }) as ChildProcessWithoutNullStreams;
    super(child, onNotification, onClose, {
      maxLine: 1024 * 1024,
      failure: sshFailure,
      stop: () => { child.kill(); },
      stream: false,
    });
  }
}
