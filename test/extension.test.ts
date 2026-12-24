import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import { createClaudeMemExtension } from "../src/index.ts";
import { isProjectExcluded, stripPrivateBlocks } from "../src/runtime.ts";
import type { ExtensionAPI, ExtensionContext, ExtensionEventHandler, ExtensionMessage } from "../src/types.ts";

const PACKAGE_ROOT = resolve(import.meta.dir, "..");

function createHarness() {
	const handlers = new Map<string, ExtensionEventHandler<any, any>[]>();
	const commands = new Map<string, { description?: string; handler: (args: string, ctx: ExtensionContext) => Promise<void> | void }>();

	const pi: ExtensionAPI = {
		on(event: string, handler: ExtensionEventHandler<any, any>) {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
		},
		registerCommand(name, options) {
			commands.set(name, options);
		},
	};

	async function emit(event: string, payload: unknown = {}, ctx: ExtensionContext = {}) {
		const list = handlers.get(event) ?? [];
		let lastResult: unknown;
		for (const handler of list) {
			lastResult = await handler(payload, ctx);
		}
		return lastResult;
	}

	return { pi, handlers, commands, emit };
}

interface RecordedRequest {
	method: string;
	url: string;
	headers: Record<string, string | string[] | undefined>;
	body: unknown;
}

const servers: Array<ReturnType<typeof createServer>> = [];

afterEach(async () => {
	for (const server of servers.splice(0)) {
		await new Promise<void>(resolveClose => server.close(() => resolveClose()));
	}
});

async function startMockWorker(
	responder: (req: RecordedRequest) => { status?: number; body?: unknown; contentType?: string },
) {
	const requests: RecordedRequest[] = [];
	const server = createServer((req: IncomingMessage, res: ServerResponse) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			const raw = Buffer.concat(chunks).toString("utf8");
			let parsed: unknown = raw;
			if (raw) {
				try {
					parsed = JSON.parse(raw);
				} catch {
					parsed = raw;
				}
			}
			const recorded: RecordedRequest = {
				method: req.method ?? "GET",
				url: req.url ?? "/",
				headers: req.headers,
				body: parsed,
			};
			requests.push(recorded);
			const reply = responder(recorded);
			const status = reply.status ?? 200;
			const contentType = reply.contentType ?? "application/json";
			res.writeHead(status, { "content-type": contentType });
			if (typeof reply.body === "string") {
				res.end(reply.body);
			} else {
				res.end(JSON.stringify(reply.body ?? { ok: true }));
			}
		});
	});
	servers.push(server);
	await new Promise<void>(resolveListen => server.listen(0, "127.0.0.1", () => resolveListen()));
	const addr = server.address();
	if (!addr || typeof addr === "string") throw new Error("Failed to bind mock worker");
	return { baseUrl: `http://127.0.0.1:${addr.port}`, requests };
}

describe("@ajsai47/omp-claude-mem package manifest & discovery assets", () => {
	test("package.json declares valid omp extension entrypoint and zero runtime deps", () => {
		const pkg = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8"));
		expect(pkg.name).toBe("@ajsai47/omp-claude-mem");
		expect(pkg.author).toBe("ajsai47");
		expect(pkg.homepage).toBe("https://github.com/thedotmack/claude-mem");
		expect(pkg.dependencies).toBeUndefined();
		expect(pkg.omp?.extensions).toEqual(["./src/index.ts"]);
	});

	test(".mcp.json pins claude-mem@17.18.1 local stdio transport", () => {
		const mcp = JSON.parse(readFileSync(join(PACKAGE_ROOT, ".mcp.json"), "utf8"));
		expect(mcp.mcpServers["claude-mem"]).toEqual({
			enabled: true,
			type: "stdio",
			command: "npx",
			args: ["-y", "claude-mem@17.18.1", "mcp"],
		});
	});

	test("skills/claude-mem/SKILL.md defines progressive disclosure and transport pins", () => {
		const skill = readFileSync(join(PACKAGE_ROOT, "skills/claude-mem/SKILL.md"), "utf8");
		expect(skill).toContain("name: claude-mem");
		expect(skill).toContain("search");
		expect(skill).toContain("timeline");
		expect(skill).toContain("get_observations");
		expect(skill).toContain("save_memory");
		expect(skill).toContain("npx -y claude-mem@17.18.1 mcp");
		expect(skill).toContain("https://cmem.ai/api/mcp");
	});
});

describe("claudeMemExtension lifecycle & HTTP integration", () => {
	test("factory registration performs zero network I/O and registers lifecycle hooks + command", () => {
		const { pi, handlers, commands } = createHarness();
		createClaudeMemExtension({
			fetchFn: () => {
				throw new Error("network must not run during registration");
			},
		})(pi);

		expect(handlers.has("session_start")).toBe(true);
		expect(handlers.has("before_agent_start")).toBe(true);
		expect(handlers.has("tool_result")).toBe(true);
		expect(handlers.has("context")).toBe(true);
		expect(handlers.has("session_shutdown")).toBe(true);
		expect(commands.has("claude-mem")).toBe(true);
	});

	test("records prompts, tool observations (stripping private tags), injects context, and summarizes", async () => {
		const mock = await startMockWorker(req => {
			if (req.url.startsWith("/api/context/inject")) {
				return { status: 200, contentType: "text/plain", body: "#42 Always use UTC timestamps." };
			}
			if (req.url === "/api/health") {
				return { status: 200, body: { status: "ok", version: "17.18.1" } };
			}
			return { status: 200, body: { ok: true } };
		});

		const { pi, emit, commands } = createHarness();
		createClaudeMemExtension({
			resolveRuntime: () => ({ mode: "worker", baseUrl: mock.baseUrl, token: "local-secret-token" }),
			readSettings: () => ({}),
		})(pi);

		const ctx: ExtensionContext = { cwd: "/tmp/demo-repo", hasUI: true, ui: { notify: () => {} } };
		await emit("session_start", {}, ctx);
		await emit("before_agent_start", { prompt: "Check recent decisions" }, ctx);

		// First context call injects claude-mem:context before latest user message
		const userMsg: ExtensionMessage = { role: "user", content: "Check recent decisions" };
		const ctxResult1 = (await emit("context", { messages: [userMsg] }, ctx)) as { messages?: ExtensionMessage[] };
		expect(ctxResult1?.messages?.length).toBe(2);
		expect(ctxResult1?.messages?.[0]?.customType).toBe("claude-mem:context");
		expect(String(ctxResult1?.messages?.[0]?.content)).toContain("#42 Always use UTC timestamps.");
		expect(ctxResult1?.messages?.[1]?.role).toBe("user");

		// Duplicate-hook protection: if claude-mem:context is already present, do not inject twice
		const ctxResultDup = await emit("context", { messages: ctxResult1.messages }, ctx);
		expect(ctxResultDup).toBeUndefined();

		// Recursion guard: claude-mem MCP tools must not be recorded as observations
		await emit("tool_result", { toolName: "mcp__claude-mem__search", content: "ignored" }, ctx);
		// Normal tool call strips <private> blocks
		await emit(
			"tool_result",
			{
				toolName: "bash",
				toolCallId: "call-1",
				input: { command: "pwd" },
				content: [{ type: "text", text: "ok <private>top-secret</private> done" }],
			},
			ctx,
		);
		await emit("agent_end", { messages: [{ role: "assistant", content: "All checked." }] }, ctx);
		await emit("session_shutdown", {}, ctx);

		// Allow detached finalize promise chain to flush
		await new Promise(r => setTimeout(r, 80));

		const urls = mock.requests.map(r => r.url);
		expect(urls.some(u => u === "/api/sessions/init")).toBe(true);
		expect(urls.some(u => u.startsWith("/api/context/inject"))).toBe(true);
		expect(urls.some(u => u === "/api/sessions/observations")).toBe(true);
		expect(urls.some(u => u === "/api/sessions/summarize")).toBe(true);

		const obsReq = mock.requests.find(r => r.url === "/api/sessions/observations");
		expect(obsReq?.headers["x-claude-mem-token"]).toBe("local-secret-token");
		expect((obsReq?.body as { tool_name?: string; tool_response?: string }).tool_name).toBe("Bash");
		expect((obsReq?.body as { tool_response?: string }).tool_response).toBe("ok  done");
		expect(mock.requests.filter(r => r.url === "/api/sessions/observations").length).toBe(1);

		// /claude-mem slash command notifies status cleanly
		const notices: Array<{ msg: string; level?: string }> = [];
		await commands.get("claude-mem")?.handler("", {
			cwd: "/tmp/demo-repo",
			hasUI: true,
			ui: { notify: (msg, level) => notices.push({ msg, level }) },
		});
		expect(notices[0]?.level).toBe("info");
		expect(notices[0]?.msg).toContain("worker=ok");
	});

	test("degrades gracefully when worker is offline or returns 503", async () => {
		const mock = await startMockWorker(() => ({ status: 503, body: { error: "degraded" } }));
		const { pi, emit, commands } = createHarness();
		createClaudeMemExtension({
			resolveRuntime: () => ({ mode: "worker", baseUrl: mock.baseUrl, token: "" }),
			readSettings: () => ({}),
		})(pi);

		const ctx: ExtensionContext = { cwd: "/tmp/demo-repo" };
		await emit("session_start", {}, ctx);
		await emit("before_agent_start", { prompt: "hello" }, ctx);
		const ctxResult = await emit("context", { messages: [{ role: "user", content: "hello" }] }, ctx);
		expect(ctxResult).toBeUndefined();

		const notices: Array<{ msg: string; level?: string }> = [];
		await commands.get("claude-mem")?.handler("", {
			cwd: "/tmp/demo-repo",
			hasUI: true,
			ui: { notify: (msg, level) => notices.push({ msg, level }) },
		});
		expect(notices[0]?.level).toBe("warning");
		expect(notices[0]?.msg).toContain("npx -y claude-mem@17.18.1 mcp");
	});

	test("privacy stripper and project exclusion globs behave safely", () => {
		expect(stripPrivateBlocks("a <private>secret <private>nested</private></private> b")).toBe("a  b");
		expect(isProjectExcluded("/work/secret-repo", "**/secret-repo")).toBe(true);
		expect(isProjectExcluded("/work/public-repo", "**/secret-repo")).toBe(false);
	});
});
