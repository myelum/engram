/** Pi hooks for file-scoped Engram context and best-effort shutdown checkpoints. */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFile, chmod, lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const MAX_OUTPUT = 65_536, MATCH_TIMEOUT_MS = 3_000, CHECKPOINT_TIMEOUT_MS = 5_000;
const SENT_REVS = 64, KEPT_LINES = 512, MAX_ITEMS = 8, MAX_BYTES = 2_000, MAX_HEADER_PATH_BYTES = 512;
const LOG_ROTATE_BYTES = 1_048_576, LOG_MAX_LINE_BYTES = 2_048;
const FILE_TOOLS = new Set(["read", "edit", "write"]);
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/, LOG_SESSION = /^[A-Za-z0-9_.:-]{1,128}$/;
const MEMORY_ID = /^[A-Za-z0-9._:-]{1,128}$/, LOG_MEM_ID = /^[A-Z]{1,4}-[0-9a-f]{8}$/;
const HEX64 = /^[0-9a-f]{64}$/, QUIRK_ID = /^Q-[0-9a-f]{8}$/;
const SEEN_LINE = /^[A-Za-z0-9._:-]{1,128} [0-9a-f]{64}$/, QUIRK_SEEN_LINE = /^Q-[0-9a-f]{8} f{56}[0-9a-f]{8}$/;
const EMPTY_REASON = /^(off|no_jq|no_binary|unregistered|timeout|no_data|error:[A-Za-z0-9_.-]{1,64})$/;
const CONTROL_CHARS = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u2028\u2029]/g;
const CONTROL_TAGS = new RegExp(
	"<(\\/?)(?=(?:system-reminder|system|assistant|user|human|task-notification|agent-message"
	+ "|antml|function_calls|invoke|parameter|tool_use|command-name|pasted_content)(?![A-Za-z0-9_-]))",
	"gi",
);

type HookOptions = { cwd: string; signal: AbortSignal; env?: NodeJS.ProcessEnv; input?: string };

// Change directory in the child so a stalled mount cannot block spawn in Pi.
const RUN_IN_CWD = 'cd -- "$1" || exit; shift; exec -- "$@"';
// Keep timeout in the hook's process group. Only supply a grace period if the script omitted
// one: uutils timeout rejects duplicate --kill-after options (GNU accepts the last one).
const FOREGROUND_TIMEOUT = `() {
	local arg
	for arg; do
		case "$arg" in
			-k|-k?*|--kill-after|--kill-after=*) command timeout --foreground "$@"; return ;;
			--) break ;;
			-*) ;;
			*) break ;;
		esac
	done
	command timeout --foreground --kill-after=0.25 "$@";
}`;

function spawnBounded(
	command: string, args: string[], signal: AbortSignal, env: NodeJS.ProcessEnv, input?: string,
): Promise<string | null> {
	if (signal.aborted) return Promise.resolve(null);
	return new Promise<string | null>((resolvePromise) => {
		const child = spawn(command, args, {
			detached: true, env, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
		});
		let size = 0;
		let done = false;
		const stdout: Buffer[] = [];
		const finish = (text: string | null) => {
			done = true;
			signal.removeEventListener("abort", stop);
			resolvePromise(text);
		};
		const stop = () => {
			if (done) return;
			try {
				if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
			} catch {
				child.kill("SIGKILL");
			}
			for (const pipe of [child.stdin, child.stdout, child.stderr]) pipe?.destroy();
			child.unref();
			finish(null);
		};
		const count = (chunk: Buffer) => { size += chunk.length; if (size > MAX_OUTPUT) stop(); };
		child.stdout?.on("data", (chunk: Buffer) => { count(chunk); if (!done) stdout.push(chunk); });
		child.stderr?.on("data", count);
		child.stdin?.on("error", stop);
		child.once("error", stop);
		child.once("close", (code) => { if (!done) finish(code === 0 ? Buffer.concat(stdout).toString("utf8") : null); });
		signal.addEventListener("abort", stop, { once: true });
		child.stdin?.end(input);
	}).catch(() => null);
}

/** Runs an isolated hook process group with bounded output and best-effort cancellation. */
export function runHookCommand(command: string, args: string[], options: HookOptions): Promise<string | null> {
	const { cwd, signal, env, input } = options;
	return spawnBounded("bash", ["-c", RUN_IN_CWD, "engram-pi", cwd, command, ...args], signal,
		{ ...process.env, ...env, "BASH_FUNC_timeout%%": FOREGROUND_TIMEOUT }, input);
}

/** Stop waiting at the deadline even if a filesystem operation cannot be cancelled. */
function untilAbort<T>(pending: Promise<T>, signal: AbortSignal): Promise<T | null> {
	return new Promise((resolvePromise) => {
		const abort = () => finish(null);
		const finish = (value: T | null) => { signal.removeEventListener("abort", abort); resolvePromise(value); };
		pending.then(finish, abort); // Observe failures even after the hook has returned.
		signal.addEventListener("abort", abort, { once: true });
		if (signal.aborted) abort();
	});
}

/** Resolve a subdirectory to the same registered root the match command would bind. */
async function registeredRoot(
	binary: string, cwd: string, signal: AbortSignal, cache: Map<string, string>,
): Promise<string | null> {
	const cached = cache.get(cwd);
	if (cached !== undefined) return cached;
	if (await lstat(join(cwd, ".git")).catch(() => null)) {
		cache.set(cwd, cwd);
		return cwd;
	}
	const stdout = await runHookCommand(binary, ["--read-only", "status"], { cwd, signal });
	if (!stdout) return null;
	try {
		const out = JSON.parse(stdout) as { ok?: boolean; data?: { rootId?: string; roots?: Record<string, unknown> } };
		const id = out.data?.rootId;
		const root = typeof id === "string" ? out.data?.roots?.[id] : undefined;
		if (out.ok === true && typeof root === "string" && isAbsolute(root)) {
			cache.set(cwd, root);
			return root;
		}
		return null;
	} catch {
		return null;
	}
}

/** Resolve Pi's @ and ~/ paths and confine the physical file to the ledger root. */
async function matchTarget(
	binary: string, cwd: string, path: string, signal: AbortSignal, cache: Map<string, string>,
) {
	const name = path.replace(/^@/, "");
	if (!name || name.includes("\0")) return null;
	const file = await realpath(name.startsWith("~/") ? join(homedir(), name.slice(2)) : resolve(cwd, name));
	if (signal.aborted) return null;
	const realCwd = await realpath(cwd);
	if (signal.aborted) return null;
	const root = await registeredRoot(binary, realCwd, signal, cache);
	if (!root) return null;
	const rel = relative(root, file);
	return !rel || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`) ? null : { root, rel };
}

function cleanText(value: unknown): string {
	return String(value ?? "").replace(/\r\n?/g, "\n").replace(CONTROL_CHARS, " ").replace(CONTROL_TAGS, "\u2039$1");
}

function capBytes(text: string, maxBytes: number): string {
	if (maxBytes <= 0) return "";
	if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
	let out = "";
	let bytes = 0;
	for (const ch of text) {
		const len = Buffer.byteLength(ch, "utf8");
		if (bytes + len > maxBytes) break;
		out += ch;
		bytes += len;
	}
	return out;
}

function firstLine(value: unknown): string {
	for (const line of cleanText(value).split("\n")) {
		if (/\S/.test(line)) return line;
	}
	return "";
}

/** Renders one `engram match` JSON envelope with exact parity to `adapters/lib/engram-match.jq`. */
export function renderMatchEnvelope(
	envelope: unknown, relPath: string, oldSeenLines: readonly string[],
): { text: string; shown: string[]; ids: string[]; cut: boolean } | null {
	if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) return null;
	const obj = envelope as { ok?: unknown; data?: unknown };
	if (obj.ok !== true || !obj.data || typeof obj.data !== "object" || Array.isArray(obj.data)) return null;
	const data = obj.data as { items?: unknown; quirks?: unknown };

	const oldRevs = new Set(oldSeenLines.map((line) => line.split(" ")[1]).filter(Boolean));
	const rows: Array<{ id: string; rev: string; line: string }> = [];

	if (Array.isArray(data.items)) {
		for (const raw of data.items) {
			if (rows.length >= MAX_ITEMS) break;
			if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
			const item = raw as { id?: unknown; rev?: unknown; reason?: unknown; title?: unknown; text?: unknown };
			if (typeof item.id !== "string" || !MEMORY_ID.test(item.id)) continue;
			if (typeof item.rev !== "string" || !HEX64.test(item.rev) || oldRevs.has(item.rev)) continue;
			const label = firstLine(item.title ?? "") || firstLine(item.text ?? "");
			rows.push({ id: item.id, rev: item.rev, line: `  [${firstLine(item.reason ?? "")}] ${item.id}: ${label}` });
		}
	}

	if (Array.isArray(data.quirks)) {
		for (const raw of data.quirks) {
			if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
			const q = raw as { id?: unknown; text?: unknown };
			if (typeof q.id !== "string" || !QUIRK_ID.test(q.id)) continue;
			const rev = "f".repeat(56) + q.id.slice(2);
			if (oldRevs.has(rev)) continue;
			rows.push({ id: q.id, rev, line: `  [quirk] ${q.id}: ${firstLine(q.text ?? "")}` });
		}
	}

	const header = `engram memories for ${capBytes(cleanText(relPath).replace(/\n/g, " "), MAX_HEADER_PATH_BYTES)}:`;
	let bytes = Buffer.byteLength(header, "utf8");
	let cut = false;
	const lines = [header];
	const shown: string[] = [];
	const ids: string[] = [];

	for (const item of rows) {
		const next = bytes + 1 + Buffer.byteLength(item.line, "utf8");
		if (next > MAX_BYTES) { cut = true; break; }
		lines.push(item.line);
		shown.push(`${item.id} ${item.rev}`);
		ids.push(item.id);
		bytes = next;
	}
	return shown.length === 0 ? { text: "", shown: [], ids: [], cut: false } : { text: lines.join("\n"), shown, ids, cut };
}

function isOwned(st: { uid: number }): boolean {
	const uid = process.getuid?.();
	return uid === undefined || st.uid === uid;
}

async function resolveStateDir(): Promise<string | null> {
	const xdg = process.env.XDG_STATE_HOME || "";
	const base = xdg.startsWith("/") ? xdg : join(homedir(), ".local", "state");
	if (!isAbsolute(base)) return null;
	const dir = join(base, "engram", "match");
	try {
		await mkdir(dir, { recursive: true, mode: 0o700 });
		const st = await lstat(dir);
		if (st.isSymbolicLink() || !st.isDirectory() || !isOwned(st)) return null;
		await chmod(dir, 0o700);
		return dir;
	} catch { return null; }
}

async function isSafeRegularOrAbsent(filePath: string): Promise<boolean> {
	try {
		const st = await lstat(filePath);
		return !st.isSymbolicLink() && st.isFile() && isOwned(st);
	} catch (err) { return (err as NodeJS.ErrnoException)?.code === "ENOENT"; }
}

async function writeSeenLines(seenPath: string, oldLines: readonly string[], newLines: readonly string[]): Promise<boolean> {
	const kept = [...oldLines, ...newLines].filter((line) => SEEN_LINE.test(line)).slice(-KEPT_LINES);
	const tmp = `${seenPath}.${process.pid}.${randomBytes(4).toString("hex")}`;
	try {
		await writeFile(tmp, kept.length > 0 ? `${kept.join("\n")}\n` : "", { mode: 0o600 });
		await rename(tmp, seenPath);
		return true;
	} catch { await unlink(tmp).catch(() => {}); return false; }
}

type DirectMatchOutcome = { text: string; reason: string; truncation: "none" | "block_cap"; ids: string[] };

async function runDirectMatch(
	binary: string, root: string, session: string, rel: string,
	signal: AbortSignal, deadline: AbortSignal, isCurrentSession: () => boolean,
): Promise<DirectMatchOutcome> {
	const empty = (reason: string): DirectMatchOutcome => ({ text: "", reason, truncation: "none", ids: [] });
	if (deadline.aborted) return empty("timeout");
	if (signal.aborted || !isCurrentSession()) return empty("no_data");
	const dir = await resolveStateDir();
	if (!dir) return empty("error:state");
	const seenPath = join(dir, `${session}.seen`);
	if (!(await isSafeRegularOrAbsent(seenPath))) return empty("error:state");

	const oldRaw = await readFile(seenPath, "utf8").catch(() => "");
	const oldLines = oldRaw.split("\n").filter((line) => SEEN_LINE.test(line)).slice(-KEPT_LINES);
	const excludeRevs = oldLines.filter((line) => !QUIRK_SEEN_LINE.test(line)).slice(-SENT_REVS)
		.map((line) => line.split(" ")[1]).filter((rev): rev is string => Boolean(rev));

	const args = ["--root", root, "--read-only", "match", `--path=${rel}`];
	for (const rev of excludeRevs) args.push("--exclude", rev);

	const stdout = await spawnBounded(binary, args, signal, { ...process.env, ENGRAM_SESSION: session });
	if (deadline.aborted) return empty("timeout");
	if (signal.aborted || !isCurrentSession()) return empty("no_data");
	if (stdout === null) return empty("error:match");

	let parsed: unknown;
	try { parsed = JSON.parse(stdout); } catch { return empty("error:match"); }
	const rendered = renderMatchEnvelope(parsed, rel, oldLines);
	if (!rendered) return empty("error:match");
	if (!rendered.text || signal.aborted || !isCurrentSession()) return empty("no_data");

	// Record before showing so a block that cannot be remembered never repeats on every file call.
	if (!(await writeSeenLines(seenPath, oldLines, rendered.shown))) return empty("error:state");
	return { text: rendered.text, reason: "", truncation: rendered.cut ? "block_cap" : "none", ids: rendered.ids };
}

function resolveDataDir(): string | null {
	const raw = process.env.ENGRAM_DATA_DIR ?? "";
	if (raw.trim()) return raw;
	if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "engram");
	const xdg = process.env.XDG_DATA_HOME ?? "";
	if (xdg.startsWith("/")) return join(xdg, "engram");
	return join(homedir(), ".local", "share", "engram");
}

/** Appends one content-free JSON line to `<data_dir>/logs/hooks.jsonl` when `ENGRAM_CMDLOG=on`. */
async function logHook(
	hook: string, bytes: number, reason: string, truncation = "none", rawIds: readonly string[] = [],
): Promise<void> {
	if (process.env.ENGRAM_CMDLOG !== "on") return;
	const dataDir = resolveDataDir();
	if (!dataDir) return;
	const sess = process.env.ENGRAM_LOG_SESSION || process.env.ENGRAM_SESSION || "";
	const sessionVal = LOG_SESSION.test(sess) ? sess : null;
	const emptyReason = EMPTY_REASON.test(reason) ? reason : null;
	const ids = rawIds.filter((id) => LOG_MEM_ID.test(id)).slice(0, 64);
	const t = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
	const build = (list: string[]) => JSON.stringify({
		t, harness: "pi", hook, session: sessionVal, subagent: null,
		bytes: Number.isFinite(bytes) && bytes >= 0 ? Math.floor(bytes) : 0,
		emptyReason, truncation, ids: list,
	});
	let line = build(ids);
	if (Buffer.byteLength(line, "utf8") > LOG_MAX_LINE_BYTES) line = build([]);
	if (Buffer.byteLength(line, "utf8") > LOG_MAX_LINE_BYTES) return;

	const logDir = join(dataDir, "logs");
	const logFile = join(logDir, "hooks.jsonl");
	try {
		const dirStat = await lstat(logDir).catch(() => null);
		if (dirStat) {
			if (dirStat.isSymbolicLink() || !dirStat.isDirectory() || !isOwned(dirStat) || (dirStat.mode & 0o077) !== 0) return;
		} else {
			await mkdir(logDir, { recursive: true, mode: 0o700 });
			await chmod(logDir, 0o700).catch(() => {});
		}
		const fileStat = await lstat(logFile).catch(() => null);
		let existed = false;
		if (fileStat) {
			if (fileStat.isSymbolicLink() || !fileStat.isFile() || !isOwned(fileStat) || (fileStat.mode & 0o077) !== 0) return;
			existed = true;
			if (fileStat.size >= LOG_ROTATE_BYTES) {
				const rot = `${logFile}.1`;
				const rotStat = await lstat(rot).catch(() => null);
				if (rotStat && (rotStat.isSymbolicLink() || rotStat.isDirectory())) return;
				await rename(logFile, rot);
				existed = false;
			}
		}
		await appendFile(logFile, `${line}\n`, { mode: 0o600 });
		if (!existed) await chmod(logFile, 0o600).catch(() => {});
	} catch {
		// Logging never changes hook output or exit codes.
	}
}

/** Register independent match and checkpoint hooks; neither claims nor releases a lease. */
export default function (pi: ExtensionAPI) {
	process.env.ENGRAM_HARNESS = "pi";
	const scriptOverride = process.env.ENGRAM_MATCH_SCRIPT ? resolve(process.env.ENGRAM_MATCH_SCRIPT) : null;
	const binary = process.env.ENGRAM_BIN || "engram";
	let session: string | null = null;
	const rootCache = new Map<string, string>();
	const sessionQueue = new Map<string, Promise<void>>();

	function serializeSession<T>(id: string, task: () => Promise<T>): Promise<T> {
		const prev = sessionQueue.get(id) ?? Promise.resolve();
		const next = prev.then(task, task);
		const settled = next.then(() => undefined, () => undefined);
		sessionQueue.set(id, settled);
		settled.then(() => { if (sessionQueue.get(id) === settled) sessionQueue.delete(id); });
		return next;
	}

	pi.on("session_start", (_event, ctx) => {
		rootCache.clear();
		const id = ctx.sessionManager.getSessionId();
		session = SESSION_ID.test(id) ? id : null;
		if (session) process.env.ENGRAM_SESSION = session;
		else delete process.env.ENGRAM_SESSION;
	});

	pi.on("tool_result", async (event, ctx) => {
		const cwd = ctx.cwd;
		const id = session;
		const path = event.input.path;
		if (!id || !FILE_TOOLS.has(event.toolName) || event.isError || typeof path !== "string") return;
		if (process.env.ENGRAM_MATCH === "off") {
			await logHook("PostToolUse:match", 0, "off");
			return;
		}
		const abort = ctx.signal;
		const deadline = AbortSignal.timeout(MATCH_TIMEOUT_MS);
		const signal = abort ? AbortSignal.any([abort, deadline]) : deadline;
		const target = await untilAbort(matchTarget(binary, cwd, path, signal, rootCache), signal);

		let text = "";
		let reason = "no_data";
		let truncation: "none" | "block_cap" = "none";
		let ids: string[] = [];
		if (target) {
			if (scriptOverride) {
				const out = await runHookCommand("bash", [scriptOverride, target.root, id, target.rel], { cwd, signal });
				text = out?.trimEnd() ?? "";
				reason = deadline.aborted ? "timeout" : out === null ? "error:match" : text ? "" : "no_data";
			} else {
				const outcome = await untilAbort(
					serializeSession(id, () => runDirectMatch(binary, target.root, id, target.rel, signal, deadline, () => session === id)),
					signal,
				);
				if (outcome) ({ text, reason, truncation, ids } = outcome);
				else reason = deadline.aborted ? "timeout" : "no_data";
			}
		} else if (deadline.aborted) {
			reason = "timeout";
		}

		const appended = !signal.aborted && session === id && text ? text : undefined;
		await untilAbort(logHook("PostToolUse:match", Buffer.byteLength(appended ?? ""), reason, truncation, ids), signal);
		if (!appended || abort?.aborted || session !== id) return;
		return {
			content: [...event.content, { type: "text" as const, text: appended }],
			...(event.structuredContent !== undefined && { structuredContent: event.structuredContent }),
		};
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		const id = session;
		session = null;
		rootCache.clear();
		if (!id) return;
		const cwd = ctx.cwd;
		if (process.env.ENGRAM_AUTO_CHECKPOINT === "off") {
			await logHook("SessionEnd:lifecycle", 0, "off");
			return;
		}
		const signal = AbortSignal.timeout(CHECKPOINT_TIMEOUT_MS);
		const out = await runHookCommand(binary, ["handoff", "save", "--auto", "--session", id], { cwd, signal });
		const reason = out === null ? (signal.aborted ? "timeout" : "error:checkpoint") : "";
		await logHook("SessionEnd:lifecycle", 0, reason);
	});
}
