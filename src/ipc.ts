// The one door to the backend: every module imports `invoke` from here, not from Tauri directly.
// It lets the tour's Sample storage (sample.ts) answer the commands that name it, so a made-up
// account can be browsed and dropped on without a profile, a network or a single byte leaving.

import { invoke as tauriInvoke, type InvokeArgs, type InvokeOptions } from "@tauri-apps/api/core";
import { timed } from "./perf";

/** Answers a command itself (a Promise), or leaves it to the backend (undefined). */
type Shim = (cmd: string, args: Record<string, unknown>) => Promise<unknown> | undefined;
let shim: Shim | null = null;

export const setInvokeShim = (s: Shim | null) => void (shim = s);

/** `options.headers` carry the words beside a body of raw bytes (a picture being saved). */
export function invoke<T>(cmd: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> {
  const a = (args ?? {}) as Record<string, unknown>;
  const r = shim?.(cmd, a);
  return timed(cmd, a, (r ?? tauriInvoke<T>(cmd, args, options)) as Promise<T>);
}
