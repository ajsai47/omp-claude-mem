/**
 * Structural TypeScript contracts matching Oh My Pi's ExtensionAPI and runtime events
 * (`packages/coding-agent/src/extensibility/extensions/types.ts`).
 *
 * Kept self-contained so `@ajsai47/omp-claude-mem` typechecks cleanly standalone
 * without requiring the full OMP monorepo at install time.
 */

export interface ExtensionMessage {
	role: string;
	customType?: string;
	content: unknown;
	display?: boolean;
	attribution?: "user" | "agent";
	timestamp?: number;
}

export interface SessionManagerLike {
	getSessionFile?(): string | undefined;
}

export interface ExtensionUIContextLike {
	notify?(message: string, type?: "info" | "warning" | "error"): void;
}

export interface ExtensionContext {
	cwd?: string;
	hasUI?: boolean;
	ui?: ExtensionUIContextLike;
	sessionManager?: SessionManagerLike;
}

export interface SessionSwitchEvent {
	previousSessionFile?: string | undefined;
}

export interface BeforeAgentStartEvent {
	prompt?: string;
}

export interface ToolResultEvent {
	toolName?: string;
	toolCallId?: string;
	input?: unknown;
	content?: unknown;
	details?: unknown;
	isError?: boolean;
}

export interface AgentEndEvent {
	messages?: unknown[];
}

export interface ContextEvent {
	messages?: ExtensionMessage[];
}

export interface ContextEventResult {
	messages?: ExtensionMessage[];
}

export type ExtensionEventHandler<TEvent = unknown, TResult = unknown> = (
	event: TEvent,
	ctx: ExtensionContext,
) => Promise<TResult | void> | TResult | void;

export interface ExtensionAPI {
	on(event: "session_start", handler: ExtensionEventHandler<Record<string, never>>): void;
	on(event: "session_switch", handler: ExtensionEventHandler<SessionSwitchEvent>): void;
	on(event: "session_branch", handler: ExtensionEventHandler<SessionSwitchEvent>): void;
	on(event: "session_compact", handler: ExtensionEventHandler<Record<string, unknown>>): void;
	on(event: "session_clear", handler: ExtensionEventHandler<Record<string, never>>): void;
	on(event: "before_agent_start", handler: ExtensionEventHandler<BeforeAgentStartEvent>): void;
	on(event: "tool_result", handler: ExtensionEventHandler<ToolResultEvent>): void;
	on(event: "agent_end", handler: ExtensionEventHandler<AgentEndEvent>): void;
	on(event: "context", handler: ExtensionEventHandler<ContextEvent, ContextEventResult>): void;
	on(event: "session_shutdown", handler: ExtensionEventHandler<Record<string, never>>): void;
	registerCommand?(
		name: string,
		options: {
			description?: string;
			handler: (args: string, ctx: ExtensionContext) => Promise<void> | void;
		},
	): void;
}
