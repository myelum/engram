/**
 * Opt-in Pi extension: injects the read-only engram boot packet once per session.
 * Rendering and failure handling live in the shared `adapters/lib/engram-context.sh`.
 */
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const CUSTOM_TYPE = "engram-context";
// The shared script stops itself after about 8 s; this is the hard backstop.
const SCRIPT_TIMEOUT_MS = 12_000;
const MAX_OUTPUT_BYTES = 65_536;

/** Resolves the shared script through any symlink in `~/.pi/agent/extensions/`. */
function sharedScriptPath(): string | null {
	try {
		const self = realpathSync(fileURLToPath(import.meta.url));
		return join(dirname(self), "..", "lib", "engram-context.sh");
	} catch {
		return null;
	}
}

/** Runs the shared script for `cwd`; resolves to its `additionalContext` text or `null`. */
export function loadContext(script: string, cwd: string): Promise<string | null> {
	return new Promise((resolve) => {
		try {
			const child = execFile(
				"bash",
				[script],
				{ cwd, timeout: SCRIPT_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, killSignal: "SIGKILL" },
				(err, stdout) => {
					if (err) return resolve(null);
					try {
						const out = JSON.parse(stdout.trim()) as {
							hookSpecificOutput?: { additionalContext?: unknown };
						};
						const text = out.hookSpecificOutput?.additionalContext;
						resolve(typeof text === "string" && text.trim() ? text : null);
					} catch {
						resolve(null);
					}
				},
			);
			child.stdin?.on("error", () => {});
			child.stdin?.end(JSON.stringify({ hook_event_name: "SessionStart", cwd }));
		} catch {
			resolve(null);
		}
	});
}

/** True when the current branch already carries an injected packet (resume, fork, reload). */
function alreadyInjected(entries: readonly unknown[] | undefined): boolean {
	return (entries ?? []).some((entry) => {
		const e = entry as { type?: string; customType?: string };
		return e.type === "custom_message" && e.customType === CUSTOM_TYPE;
	});
}

export default function (pi: ExtensionAPI) {
	if (process.env.ENGRAM_CONTEXT === "off") return;
	const script = sharedScriptPath();
	if (!script) return;

	let pending: Promise<string | null> | null = null;

	pi.on("session_start", (_event, ctx) => {
		pending = null;
		try {
			if (alreadyInjected(ctx.sessionManager?.getBranch?.())) return;
		} catch {
			// An unreadable branch is treated as empty.
		}
		pending = loadContext(script, ctx.cwd || process.cwd());
	});

	pi.on("before_agent_start", async () => {
		const load = pending;
		pending = null;
		if (!load) return;
		const text = await load;
		if (!text) return;
		return { message: { customType: CUSTOM_TYPE, content: text, display: false } };
	});
}
