---
name: claude-mem
description: Persistent cross-session project memory via Claude-Mem MCP. Use when recalling prior decisions, searching past timelines, or saving durable project facts.
license: Apache-2.0
---

# Claude-Mem Persistent Memory Skill

Use the `claude-mem` MCP tools (`search`, `timeline`, `get_observations`,
`save_memory`) for project-scoped cross-session recall without bloating the
context window.

## 3-Step Progressive Disclosure Recall

1. **Search index first (`search`):** Call `search` with a concise `query`,
   explicit `project`, and bounded `limit` (for example `10`–`20`) to inspect
   compact IDs, titles, and dates before loading full text.
2. **Inspect surrounding timeline (`timeline`):** Call `timeline` with either
   `anchor` (observation ID) or `query` — never both — plus `project`,
   `depth_before`, and `depth_after` to verify multi-revision decision updates
   across sessions.
3. **Fetch full records only for selected IDs (`get_observations`):** Call
   `get_observations` with `ids` and `project` only for the entries needed to
   answer the task.

## Strict Per-Project Isolation

- Always pass an explicit `project` key matching the active repository or
  workspace on every `search`, `timeline`, `get_observations`, and
  `save_memory` call.
- Never omit `project` when working across separate repositories on the same
  host store.

## Durable Memory Saving (`save_memory`)

- Save only verified, durable facts (architectural decisions, user preferences,
  resolved root causes) with `save_memory(text, title, project)`.
- Never store API keys, tokens, credentials, secrets, or `<private>` blocks.
- Never re-save recalled historical observations verbatim.

## Transport Reference

- **Local stdio MCP (default in plugin `.mcp.json`):** `npx -y claude-mem@17.18.1 mcp`
  (Node.js `^20.19.0 || >=22.12.0` + Bun `>=1.2.16`; zero API key for local
  SQLite/FTS5 reads).
- **Hosted Streamable HTTP MCP (optional override in `~/.omp/agent/mcp.json`):**
  `https://cmem.ai/api/mcp` with OAuth 2.1 PKCE + RFC 7591 Dynamic Client
  Registration (`https://cmem.ai/oauth/register`), authorized via
  `/mcp reauth claude-mem`.
