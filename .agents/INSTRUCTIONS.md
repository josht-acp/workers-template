# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Structure & Module Organization
- `src/index.ts` — entry point; defines the worker and all capabilities.
- `.examples/` — reference implementations: `sync-example.ts`, `tool-example.ts`, `oauth-example.ts`, `automation-example.ts`, `webhook-example.ts`.
- `.agents/skills/` — shared agent skills. `.claude/skills` is a compatibility symlink.
- Generated: `dist/` build output, `workers.json` CLI config.

## Build, Test, and Development Commands
- `npm run build` — compile TypeScript to `dist/`.
- `npm run check` — type-check only (no emit).
- `ntn login` — connect to a Notion workspace.
- `ntn workers deploy` — build and publish capabilities. Does **not** reset sync state.
- `ntn workers exec <capability> --local -d '{"key":"value"}'` — run a tool or sync locally (auto-loads `.env`).
- `ntn workers sync status` — live-updating sync health monitor.
- `ntn workers sync trigger <key> --preview` — preview sync output without writing to Notion.
- `ntn workers sync trigger <key>` — trigger a real sync immediately (writes to Notion).
- `ntn workers sync state reset <key>` — clear cursor and restart from scratch.
- `ntn workers capabilities list/enable/disable <key>` — manage capability state.
- `ntn workers runs list` — list recent runs.
- `ntn workers runs logs <runId>` — fetch logs for a specific run.

**Get logs for the latest run of a specific capability:**
```shell
ntn workers runs list --plain | grep <key> | head -n1 | cut -f1 | xargs -I{} ntn workers runs logs {}
```

## Secrets & Environment
```shell
ntn workers env set API_KEY=your-secret   # store a secret in the remote worker
ntn workers env pull                       # pull secrets to local .env
ntn workers env push                       # push local .env to remote
```
Access via `process.env.API_KEY`. Secrets in `.env` are automatically loaded during `--local` execution.

## Coding Style & Naming Conventions
- TypeScript with `strict` enabled; keep types explicit when shaping I/O.
- Use tabs for indentation; capability keys in lowerCamelCase.

## Worker & Capability API (SDK)

A worker is a single `Worker` instance exported as default from `src/index.ts`. Capability types: **tool**, **sync**, **oauth**, and (alpha) **automation**, **webhook**.

```ts
import { Worker } from "@notionhq/workers";
import * as Builder from "@notionhq/workers/builder";   // build Notion property values
import * as Schema from "@notionhq/workers/schema";     // define database schemas
import { j } from "@notionhq/workers/schema-builder";   // define tool input/output schemas

const worker = new Worker();
export default worker;
```

All `execute` handlers receive an authenticated Notion SDK client as `context.notion`.

### Tools

Use `j` (schema-builder) for tool input and output schemas — it auto-sets `required` and `additionalProperties` and provides TypeScript type inference. Use `.nullable()` to mark a field as optional; `.describe()` to explain it to the agent.

```ts
worker.tool("myTool", {
	title: "My Tool",
	description: "What this tool does — shown to the AI agent",
	schema: j.object({
		query: j.string().describe("Search query"),
		limit: j.number().describe("Max results").nullable(),
	}),
	outputSchema: j.object({    // optional — shapes what the agent sees
		results: j.array(j.string()),
	}),
	execute: async ({ query, limit = 10 }, { notion }) => {
		return { results: [] };
	},
});
```

### Syncs

Three declarations required: database → pacer → sync.

```ts
const tasks = worker.database("tasks", {
	type: "managed",
	initialTitle: "Tasks",
	primaryKeyProperty: "Task ID",   // property used as unique key
	schema: {
		properties: {
			"Task Name": Schema.title(),
			"Task ID": Schema.richText(),
			Status: Schema.select([{ name: "Open" }, { name: "Done", color: "green" }]),
		},
	},
});

const taskApi = worker.pacer("taskApi", { allowedRequests: 10, intervalMs: 1000 });

worker.sync("tasksSync", {
	database: tasks,
	mode: "replace",    // "replace" | "incremental" (default: "incremental")
	schedule: "30m",    // "continuous" | "manual" | interval like "5m", "1h", "1d"
	execute: async (state) => {
		const page = state?.page ?? 1;
		await taskApi.wait();          // always call wait() before every API request
		const { items, hasMore } = await fetchTasks(page);
		return {
			changes: items.map((item) => ({
				type: "upsert" as const,
				key: item.id,
				properties: {
					"Task Name": Builder.title(item.name),
					"Task ID": Builder.richText(item.id),
					Status: Builder.select(item.status),
				},
			})),
			hasMore,
			nextState: hasMore ? { page: page + 1 } : undefined,
		};
	},
});
```

**Sync modes:**
- `replace` — full dataset each cycle; records not returned are deleted via mark-and-sweep.
- `incremental` — only changes each cycle; absent records are left untouched; deletions must be explicit (`{ type: "delete", key }`).

**Pagination:** Always paginate (~100 changes per execution). Return `hasMore: true` + `nextState` to continue; `hasMore: false` to end the cycle. `nextState` can be any serializable value.

**Pacers:** Always declare a pacer for any sync that calls an external API. Research the API's rate limits first. If limits are variable (e.g. Salesforce), ask the user what budget to allocate. Multiple syncs sharing a pacer split the budget evenly.

#### Choosing a Sync Strategy

**Simple replace sync** — For small data sources (<1k records) or APIs with no change-tracking. One sync, `mode: "replace"`. Every cycle returns the full dataset.

**Backfill + delta pair** — Recommended for most real integrations.
- **Backfill** (`mode: "replace"`, `schedule: "manual"`): Paginates the full dataset. Triggered manually. Cleans drift, backfills new schema properties, catches deletes the delta can't detect.
- **Delta** (`mode: "incremental"`, frequent schedule like `"5m"`): Fetches only recent changes. Keeps Notion current with minimal API usage.

Use backfill + delta whenever the upstream API supports any change tracking (`updated_since`, `modified_after`, change feeds, etc.). To re-run a backfill:
```shell
ntn workers sync state reset tasksBackfill && ntn workers sync trigger tasksBackfill
```

#### Delete Handling

- **API reports deletes**: Emit `{ type: "delete", key }` in the delta sync.
- **Deletes are rare or irrelevant** (e.g. Stripe subscriptions are canceled, not deleted): No action needed.
- **Deletes matter but API doesn't report them**: The backfill's replace-mode mark-and-sweep handles it.

#### Relations

```ts
// In the tasks database schema:
Project: Schema.relation("projectsSync", { twoWay: true, relatedPropertyName: "Tasks" }),

// In the tasksSync execute:
Project: [Builder.relation(item.projectId)],   // array of relation refs
```

`Schema.relation` takes the **sync key** that populates the related database.

### OAuth

**Notion-managed provider (alpha):**
```ts
const googleAuth = worker.oauth("googleAuth", { name: "google-calendar", provider: "google" });
```

**User-managed provider:**
```ts
const myAuth = worker.oauth("myAuth", {
	name: "my-provider",
	authorizationEndpoint: "https://provider.example.com/oauth/authorize",
	tokenEndpoint: "https://provider.example.com/oauth/token",
	clientId: process.env.MY_CLIENT_ID ?? "",
	clientSecret: process.env.MY_CLIENT_SECRET ?? "",
	scope: "read write",
});
```

After deploying any OAuth capability, get the redirect URL and configure it in the provider's OAuth app settings:
```shell
ntn workers oauth show-redirect-url
ntn workers oauth start <capabilityKey>
```
**Always remind the user to complete this step after deploying an OAuth capability.**

Use the token in an execute handler: `const token = await myAuth.accessToken()`.

### Automations (alpha)

Triggered by Notion database page events. Receives `event.pageId`, `event.pageData`, and `context.notion`.

```ts
worker.automation("myAutomation", {
	title: "My Automation",
	description: "...",
	execute: async (event, { notion }) => {
		const { pageId, pageData } = event;
		// read properties from pageData, call notion SDK, etc.
	},
});
```

### Webhooks (alpha)

Receives batched external HTTP events. Throw `WebhookVerificationError` to reject; after 5 consecutive throws the platform rejects all requests until next deploy.

```ts
import { Worker, WebhookVerificationError } from "@notionhq/workers";

worker.webhook("onPush", {
	title: "Push Webhook",
	description: "...",
	execute: async (events) => {
		for (const event of events) {
			// event.rawBody, event.headers, event.body
			verifySignature(event.rawBody, event.headers); // throw WebhookVerificationError on failure
		}
	},
});
```

## Testing Guidelines
No test runner configured. Validate with `npm run check` and end-to-end testing via `ntn workers exec`.

Write a test script (`test.sh` or `test.ts`) that exercises each capability:
```shell
#!/usr/bin/env bash
set -euo pipefail
ntn workers exec myTool --local -d '{"query": "hello"}'
```

```ts
import { execSync } from "child_process";
const result = execSync(`ntn workers exec myTool --local -d '${JSON.stringify({ query: "hello" })}'`, { encoding: "utf-8" });
console.log(result);
```

## Commit & Pull Request Guidelines
- Messages typically use `feat(scope): ...`, `TASK-123: ...`, or version bumps.
- PRs should describe changes, list commands run, and update examples if behavior changes.
