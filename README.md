# `@ajsai47/omp-claude-mem` — 1-Command Persistent Memory for Oh My Pi (`omp`)

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)

Install persistent cross-session memory, automatic lifecycle capture/recall hooks, the pinned **Claude-Mem** MCP server, and the progressive-disclosure recall skill into [Oh My Pi (`omp`)](https://github.com/can1357/oh-my-pi) in **one command** — with zero manual `~/.omp/agent/mcp.json` or hook file edits.

- **Claude-Mem Homepage:** [`https://github.com/thedotmack/claude-mem`](https://github.com/thedotmack/claude-mem)
- **Author:** [`ajsai47`](https://github.com/ajsai47)
- **Package Repository:** `https://github.com/ajsai47/omp-claude-mem`
- **Pinned Transports:**
  - Local stdio MCP (auto-registered via `.mcp.json`): `npx -y claude-mem@17.18.1 mcp` (Node.js `^20.19.0 || >=22.12.0` + Bun `>=1.2.16`; zero API key for local SQLite/FTS5 reads)
  - Hosted Streamable-HTTP MCP (optional override in `~/.omp/agent/mcp.json`): `https://cmem.ai/api/mcp` (OAuth 2.1 PKCE + RFC 7591 DCR at `https://cmem.ai/oauth/register`; authorize with `/mcp reauth claude-mem`)

---

## Why Claude-Mem for Oh My Pi Users

1. **Adoption proof:** [`https://github.com/thedotmack/claude-mem`](https://github.com/thedotmack/claude-mem) (Apache-2.0, **124k+ GitHub stars**) is the most widely adopted open-source persistent memory layer for AI coding agents.
2. **Concrete user value:** 3-step progressive disclosure recall (`search` -> `timeline` -> `get_observations`) avoids context bloat, tracks multi-revision decision updates across sessions, enforces strict per-project isolation, and requires **zero API key** for local SQLite/FTS5 MCP reads.
3. **Sealed held-out benchmark proof** (`gemini-2.5-flash`, `seed=20261222`, 4 unseen workspaces × 64 notes = 256 notes, 72 unseen questions):
   - **Claude-Mem Hybrid ranked #1 overall at 60/72 (83.3%)** — **87.5% Ret@k**, **12/12 prior-decision recall**, **12/12 workspace isolation**
   - vs. **56/72** Mem0 vector-only proxy
   - vs. **55/72** Cherry Studio memory proxy
   - vs. **45/72** static monorepo markdown file
   - vs. **12/72** 5-turn sliding window
   - *Proxy-baseline caveat: the Mem0 and Cherry Studio baselines in that sealed evaluation are retrieval proxy reconstructions evaluated on the identical 256-note corpus rather than live external vendor SaaS runs.*

---

## 1-Command Installation

```sh
# Install from GitHub today:
omp plugin install github:ajsai47/omp-claude-mem

# Or from npm once published:
omp plugin install @ajsai47/omp-claude-mem
```

For local checkout development:

```sh
omp plugin link .
```

### What Gets Wired Automatically

Oh My Pi's native `PluginManager` and `omp-plugins` discovery load three surfaces from this package with zero hand-edited config files:

1. **Lifecycle Memory Extension (`package.json#omp.extensions` -> `src/index.ts`):**
   - Captures `before_agent_start`, `tool_result`, `agent_end`, and `session_shutdown` / `session_switch` / `session_branch` / `session_compact` / `session_clear` events into your local Claude-Mem worker (or `CLAUDE_MEM_RUNTIME=server`), stripping `<private>` / `<claude-mem-context>` blocks and skipping `claude-mem` MCP recursion.
   - Injects cached project recall on `context` before the latest `user` turn (and skips injection if a standalone `hooks/pre/claude-mem.ts` hook already injected `claude-mem:context`).
   - Registers `/claude-mem` to inspect worker health (`GET /api/health`) and active project scope from the OMP prompt.
   - Includes a 5s request timeout and 3-failure / 30s circuit breaker so OMP never stalls when the worker is offline.
2. **Pinned MCP Server (`.mcp.json`):**
   - Registers `"claude-mem"` (`npx -y claude-mem@17.18.1 mcp`) at `omp-plugins` priority `90`.
   - Any explicit `"claude-mem"` entry you add to `~/.omp/agent/mcp.json` or `<cwd>/.omp/mcp.json` (priority `100`, such as hosted `https://cmem.ai/api/mcp`) automatically overrides the plugin default.
3. **Progressive Disclosure Skill (`skills/claude-mem/SKILL.md`):**
   - Teaches OMP agents 3-step `search` -> `timeline` -> `get_observations` recall, strict `project` scoping, and durable `save_memory` hygiene.

---

## Development & Verification

```sh
bun install
bun run typecheck
bun test
```
