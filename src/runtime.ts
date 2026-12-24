import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, normalize, resolve, win32 } from "node:path";

export const REQUEST_TIMEOUT_MS = 5_000;
export const MAX_TOOL_RESPONSE_LEN = 1_000;

const PRIVATE_TAGS = new Set([
	"private",
	"claude-mem-context",
	"system_instruction",
	"system-instruction",
	"persisted-output",
	"system-reminder",
]);
const OPEN_TAG_NAME_RE = /<([A-Za-z_][A-Za-z0-9_-]*)/y;
const CLOSE_TAG_RE = /<\/([A-Za-z_][A-Za-z0-9_-]*)\s*>/y;

export type ServerTarget = {
	mode: "server";
	baseUrl: string;
	apiKey: string;
	projectId: string;
	excludedProjects: string;
	skipTools: Set<string>;
};

export type WorkerTarget = {
	mode: "worker";
	baseUrl: string;
	token: string;
};

export type RuntimeTarget = WorkerTarget | ServerTarget;

export function stripPrivateBlocks(input: string): string {
	if (!input.includes("<")) return input;
	const len = input.length;
	const nextGt = new Int32Array(len + 1);
	nextGt[len] = len;
	for (let j = len - 1; j >= 0; j--) nextGt[j] = input.charCodeAt(j) === 0x3e ? j : nextGt[j + 1];

	const opens = new Map<string, { items: Array<{ start: number; attrEnd: number }>; head: number }>();
	const removed: Array<[number, number]> = [];
	let i = 0;
	while (i < len) {
		if (input.charCodeAt(i) !== 0x3c) {
			i += 1;
			continue;
		}
		CLOSE_TAG_RE.lastIndex = i;
		const close = CLOSE_TAG_RE.exec(input);
		if (close) {
			const entry = opens.get(close[1]);
			const open = entry && entry.head < entry.items.length ? entry.items[entry.head] : undefined;
			if (entry && open && i >= open.attrEnd) {
				entry.head += 1;
				removed.push([open.start, i + close[0].length]);
			}
			i += close[0].length;
			continue;
		}
		OPEN_TAG_NAME_RE.lastIndex = i;
		const open = OPEN_TAG_NAME_RE.exec(input);
		if (open && PRIVATE_TAGS.has(open[1])) {
			const nameEnd = i + open[0].length;
			const item = { start: i, attrEnd: nextGt[nameEnd] };
			const entry = opens.get(open[1]);
			if (entry) entry.items.push(item);
			else opens.set(open[1], { items: [item], head: 0 });
			i = nameEnd;
			continue;
		}
		i += 1;
	}

	removed.sort((a, b) => a[0] - b[0]);
	let out = "";
	let cursor = 0;
	for (const [start, end] of removed) {
		if (start > cursor) out += input.slice(cursor, start);
		if (end > cursor) cursor = end;
	}
	return out + input.slice(cursor);
}

export function stripPrivateFromValue(value: unknown): unknown {
	if (typeof value === "string") return stripPrivateBlocks(value);
	if (Array.isArray(value)) return value.map(stripPrivateFromValue);
	if (value && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			out[k] = stripPrivateFromValue(v);
		}
		return out;
	}
	return value;
}

export function claudeMemDataDir(configured = process.env.CLAUDE_MEM_DATA_DIR): string {
	const dataDir = configured || join(homedir(), ".claude-mem");
	if (dataDir === "~") return homedir();
	return dataDir.startsWith("~/") || (process.platform === "win32" && dataDir.startsWith("~\\"))
		? join(homedir(), dataDir.slice(2))
		: dataDir;
}

export function readClaudeMemSettings(dataDir = claudeMemDataDir()): Record<string, unknown> {
	try {
		const doc = JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8").replace(/^\ufeff/, "")) as Record<
			string,
			unknown
		> | null;
		const env = doc?.env;
		const nested =
			env !== null &&
			typeof env === "object" &&
			!Array.isArray(env) &&
			Object.keys(env).some(key => key.startsWith("CLAUDE_MEM_"));
		return nested ? (env as Record<string, unknown>) : (doc ?? {});
	} catch {
		return {};
	}
}

export function setting(settings: Record<string, unknown>, key: string, fallback: string): string {
	const fromEnv = process.env[key];
	if (fromEnv) return fromEnv;
	const fromFile = settings[key];
	if (typeof fromFile === "number" && Number.isFinite(fromFile)) return String(fromFile);
	return typeof fromFile === "string" && fromFile ? fromFile : fallback;
}

function firstSetting(settings: Record<string, unknown>, ...keys: string[]): string {
	for (const key of keys) {
		const fromEnv = process.env[key];
		if (typeof fromEnv === "string" && fromEnv.trim()) return fromEnv.trim();
		const fromFile = settings[key];
		if (typeof fromFile === "string" && fromFile.trim()) return fromFile.trim();
	}
	return "";
}

export function defaultWorkerPort(): number {
	const uid = process.getuid?.() ?? null;
	if (uid !== null) return 37700 + (((uid % 100) + 100) % 100);
	const expanded = claudeMemDataDir();
	const folder = process.platform === "win32" ? win32.resolve(expanded).toLowerCase() : resolve(expanded);
	return 37700 + (createHash("sha256").update(folder, "utf8").digest().readUInt32BE(0) % 100);
}

export function resolveWorkerBase(settings: Record<string, unknown>): string {
	const defaultPort = String(defaultWorkerPort());
	const port = setting(settings, "CLAUDE_MEM_WORKER_PORT", defaultPort);
	const bindHost = setting(settings, "CLAUDE_MEM_WORKER_HOST", "127.0.0.1");
	const host = bindHost === "0.0.0.0" ? "127.0.0.1" : bindHost === "::" ? "::1" : bindHost;
	const urlHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
	return `http://${urlHost}:${port}`;
}

export function resolveWorkerToken(settings: Record<string, unknown>, baseUrl: string): string {
	if (!/^http:\/\/((?:[\w-]+\.)*localhost|127(?:\.\d{1,3}){3}|\[::1\]):\d+$/i.test(baseUrl)) return "";
	const redirected = process.env.CLAUDE_MEM_DATA_DIR ? undefined : settings.CLAUDE_MEM_DATA_DIR;
	const saved =
		typeof redirected === "string" && redirected ? readClaudeMemSettings(claudeMemDataDir(redirected)) : settings;
	const token = saved.CLAUDE_MEM_LOCAL_API_TOKEN;
	return typeof token === "string" ? token.trim() : "";
}

export function resolveRuntime(): RuntimeTarget {
	const settings = readClaudeMemSettings();
	const selected = setting(settings, "CLAUDE_MEM_RUNTIME", "worker").trim().toLowerCase();
	if (selected === "server" || selected === "server-beta") {
		const baseUrl = firstSetting(settings, "CLAUDE_MEM_SERVER_URL", "CLAUDE_MEM_SERVER_BETA_URL").replace(
			/\/+$/,
			"",
		);
		const apiKey = firstSetting(settings, "CLAUDE_MEM_SERVER_API_KEY", "CLAUDE_MEM_SERVER_BETA_API_KEY");
		const projectId = firstSetting(settings, "CLAUDE_MEM_SERVER_PROJECT_ID", "CLAUDE_MEM_SERVER_BETA_PROJECT_ID");
		if (baseUrl && apiKey && projectId) {
			const skipTools = new Set(
				setting(settings, "CLAUDE_MEM_SKIP_TOOLS", "")
					.split(",")
					.map(tool => tool.trim().toLowerCase())
					.filter(Boolean),
			);
			return {
				mode: "server",
				baseUrl,
				apiKey,
				projectId,
				excludedProjects: setting(settings, "CLAUDE_MEM_EXCLUDED_PROJECTS", ""),
				skipTools,
			};
		}
	}
	const baseUrl = resolveWorkerBase(settings);
	return { mode: "worker", baseUrl, token: resolveWorkerToken(settings, baseUrl) };
}

function projectLabelFromCwd(cwd: string | undefined): string {
	if (!cwd) return "";
	const trimmed = cwd.replace(/[\\/]+$/, "");
	const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
	return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

function globToRegex(pattern: string, ignoreCase: boolean): RegExp {
	let expanded = pattern.replace(/\\/g, "/");
	if (expanded === "~") expanded = homedir();
	else if (expanded.startsWith("~/")) expanded = join(homedir(), expanded.slice(2));
	expanded = expanded.replace(/\\/g, "/");
	const regex = expanded
		.replace(/[.+^${}()|[\]\\]/g, "\\$&")
		.replace(/(^|\/)\*\*(?=\/)/g, "$1<<<GLOBSTAR_DIR>>>")
		.replace(/\*\*/g, "<<<GLOBSTAR>>>")
		.replace(/\*/g, "[^/]*")
		.replace(/\?/g, "[^/]")
		.replace(/<<<GLOBSTAR>>>/g, ".*")
		.replace(/<<<GLOBSTAR_DIR>>>\//g, "(?:.*/)?");
	return new RegExp(`^${regex}$`, ignoreCase ? "is" : "s");
}

export function isProjectExcluded(cwd: string, patterns: string): boolean {
	if (!cwd || !patterns.trim()) return false;
	const pathStr = cwd.replace(/\\/g, "/");
	const name = projectLabelFromCwd(pathStr);
	const ignoreCase = /^[A-Za-z]:(?:\/|$)/.test(pathStr);
	for (const raw of patterns.split(",")) {
		const pattern = raw.trim();
		if (!pattern) continue;
		try {
			const regex = globToRegex(pattern, ignoreCase);
			if (regex.test(pathStr) || regex.test(name)) return true;
			if (
				pattern.replace(/\\/g, "/").endsWith("/**") &&
				globToRegex(pattern.slice(0, -3), ignoreCase).test(pathStr.replace(/\/+$/, ""))
			) {
				return true;
			}
		} catch {
			continue;
		}
	}
	return false;
}

export function serverExcludes(rt: ServerTarget, cwd: string | undefined): boolean {
	if (process.env.CLAUDE_MEM_INTERNAL === "1") return true;
	return !!cwd && isProjectExcluded(cwd, rt.excludedProjects);
}

export function serverSkipsTool(rt: ServerTarget, toolName: string, nativeToolName: string): boolean {
	if (rt.skipTools.has(toolName.toLowerCase())) return true;
	const native = nativeToolName.toLowerCase();
	return !native.startsWith("mcp__") && rt.skipTools.has(native);
}

const GIT_TIMEOUT_MS = 2_000;
const PROJECT_KEY_TTL_MS = 300_000;
const projectKeys = new Map<string, { key: string; expiresAt: number }>();

export function checkoutProject(cwd: string | undefined): string {
	if (!cwd) return "";
	const now = Date.now();
	const cached = projectKeys.get(cwd);
	if (cached && cached.expiresAt > now) return cached.key;
	let key = projectLabelFromCwd(cwd);
	try {
		const out = execFileSync(
			"git",
			["-C", cwd, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir"],
			{ encoding: "utf8", timeout: GIT_TIMEOUT_MS, stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
		);
		const [top, gitDir, common] = out.split("\n").map(line => line.trim());
		if (top && gitDir && common) {
			key = basename(normalize(top));
			const commonDir = normalize(common);
			if (normalize(gitDir) !== commonDir && basename(commonDir) === ".git") {
				const parent = basename(dirname(commonDir));
				key = key === parent ? parent : `${parent}/${key}`;
			}
		}
	} catch {
		// Fall back to folder basename outside git checkouts.
	}
	projectKeys.set(cwd, { key, expiresAt: now + PROJECT_KEY_TTL_MS });
	return key;
}

export function sendsSavedRules(settings = readClaudeMemSettings()): boolean {
	return setting(settings, "CLAUDE_MEM_RULES_INJECT_MODE", "file").trim().toLowerCase() === "smart";
}
