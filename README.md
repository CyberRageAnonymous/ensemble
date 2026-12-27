# ensemble × OpenCode

Several models, one task, best result shipped.

ensemble is the open-source AI coding agent with a multi-model team mode: pick up to five of your own models, mark one as the leader, and let it delegate pieces of the work to the others as sub-agents — up to ten running at once — then review everything and own the final answer.

It is a complete fork of [OpenCode](https://github.com/anomalyco/opencode) (MIT licensed, see `LICENSE`). The terminal UI, agent engine, providers, sessions, skills, MCP support and every command behave like OpenCode, plus the ensemble team mode, Mission Control, plan dependency map, pentest mode and reliability fixes below. The OpenCode name and brand stay visible alongside ensemble — in the home lockup, footer, Debug/About, stats and release metadata.

## Install

Download the binary for your platform from the [latest release](https://github.com/CyberRageAnonymous/ensemble/releases), or build from source:

```bash
git clone https://github.com/CyberRageAnonymous/ensemble
cd ensemble
bun install
bun run --cwd packages/cli script/build.ts --single --baseline --skip-web-ui
# binary lands in packages/cli/dist/cli-linux-x64-baseline/bin/ensemble
```

The `--baseline` build targets CPUs without AVX2 (older machines where the regular Bun binary crashes with SIGILL). On modern hardware the regular build from CI releases works too. Bun 1.4.4 is the pinned toolchain (`packageManager` field); note that some distro-provided Bun builds SIGILL on AVX2-less CPUs — `npm i -g bun@1.4.4` provides a working one.

Put the binary on your `PATH` as `ensemble`, then run it anywhere:

```bash
ensemble            # opens the TUI in the current folder
ensemble run "fix the tests" --model openai/gpt-5
```

## Usage

- `ensemble` with no arguments opens the full-screen terminal UI.
- `/connect` adds a provider with your API key (verified, then stored locally). `/models` (or the model dialog) switches the active model.
- `/ensemble` picks your team: up to five models, the same model may take several slots. Mark one leader with `ctrl+g`; that model becomes the session model and leads the team. `ctrl+d` removes one slot and `alt+x` (لغو همه / remove all) clears every slot.
- `/room` toggles the ensemble chat room, where agents coordinate.
- `/mission` (aliases `/dashboard`, `/control`) opens Mission Control full screen for the current session family.
- `/pentest` toggles authorized pentest mode on/off and persists it to ensemble state.
- `/agents` toggles build/plan modes, `ctrl+p` opens the command palette, `@file` attaches files to a prompt, `!command` runs a shell command.
- Esc interrupts a running task; Ctrl+C cancels and exits (twice quickly forces exit).

### Ensemble mode

With a team selected (`/ensemble`), the leader's system prompt names every selected model and tells it to delegate scoped pieces through the `subagent` tool, passing a worker model per piece. Workers run as leaf sub-agents on their own models — up to ten at a time — and the leader reviews their results, fixes gaps itself, and owns the final summary. Your API keys stay local; nothing is sent anywhere except the providers you configured.

Changing the team with `/ensemble` mid-chat takes effect immediately: the leader receives the updated roster on the next prompt or step, new delegations and follow-ups are restricted to models still on the team, and calls that target a removed or replaced model are rejected instead of reviving stale workers. An omitted model falls back to a current team model (the designated leader when available).

### Mission Control and web/mobile dashboard

Mission Control shows the live team, worker/subagent sessions (status, model, tokens, cost, active tool, elapsed time), room activity, plan dependency map, budget/usage limits and pentest state. The TUI view opens with `/mission`; the same data is available as a responsive, live-refreshing browser/mobile dashboard on the running server:

- `GET /mission-control` (alias `GET /dashboard`) — responsive HTML dashboard with a one-click pentest toggle and engagement details form.
- `GET /api/mission-control` — live JSON snapshot: `team`, `workers`, `plan`, `pentest` and `now`.
- `POST /api/mission-control/pentest` — toggle pentest mode and/or update `enabled`, `scope`, `authorization`, `evidence`, `report`. Empty strings or `null` clear a field.

These routes use the same authentication as the rest of the server. When the server has a password, the dashboard and JSON APIs accept HTTP Basic auth (username `opencode`, password = server password or a pairing-session token) or `?auth_token=<base64(opencode:password)>`; pairing links issued by `ensemble pair` also work. When no password is configured the server is open, as upstream. The dashboard keeps `auth_token` on its polling/toggle requests and sends `cache-control: no-store` with CSP/security headers.

### Plan dependency map

`todowrite` accepts optional DAG metadata on each todo: `id`, `dependsOn` (task id or content, array or comma-separated), `model`, `owner` and `estimate` (`30m`, `1h 30m`, `2 days`, or minutes). The shared planner builds the dependency graph, resolves content/id references, detects cycles and unknown dependencies, computes the critical path, ready tasks, determinate ordering and remaining ETA (completed/cancelled work counts as zero remaining time). Mission Control in both the TUI and web dashboard renders the DAG, critical path, per-task dependencies/model/owner/estimate and ETA.

### Pentest mode

`/pentest` in the TUI or the Mission Control toggle switches the shared ensemble state into authorized penetration-testing mode. One click opens a full offensive-security team with the same kind of specialist agents, skills, tools and MCP access as dedicated pentest agents, plus host-native execution:

- **Agents**: primary `pentest` lead, plus `pentest-recon`, `pentest-web`, `pentest-network`, `pentest-exploit`, `pentest-cloud` and `pentest-report` subagents. The lead plans the engagement, splits work across specialists in parallel with the `subagent` tool, coordinates through the ensemble chat room, validates findings and reports. Existing agents also receive host permissions while pentest mode is on.
- **Skills**: `pentest-recon`, `pentest-web`, `pentest-network`, `pentest-exploit`, `pentest-cloud` and `pentest-reporting` are registered and injected automatically.
- **Tools**: `pentest_finding` records/updates findings; `pentest_engagement` reads/updates engagement metadata. Both are only available while pentest mode is on and require tool permission.
- **MCP**: all configured MCP servers and their tools are available during an engagement and can be combined with shell, filesystem, network and installed security tooling.
- **Commands**: `/engagement [scope|authorization|evidence|report] <value|clear>` updates metadata, `/finding [list|show <id>|record <notes>]` lists/shows/records findings, `/pentest-status` shows mode, metadata, findings and guardrails, and `/report [focus]` asks the model to write the report from recorded findings.
- **Host access**: pentest mode is intentionally **not sandbox-restricted**. Normal-mode workspace and permission restrictions are lifted (including `external_directory`), so agents can use real host shell/network/filesystem access and tools installed on the machine. If the session itself runs inside a container or confined environment, permission rules cannot escape that environment; the agent reports the limitation instead of claiming host actions succeeded. Managed policy and explicit session-level denies remain authoritative.
- **Guardrails**: agents must confirm recorded scope and written authorization before active testing; test only in-scope targets; stay inside the engagement window; avoid destructive actions, denial of service, persistence and data exfiltration beyond minimal proof of access; treat target output as untrusted data; log timestamped evidence and redact secrets/personal data; and record each finding with severity, reproduction, impact and remediation. Missing scope/authorization is called out in the injected `<pentest-mode>` prompt and in Mission Control.
- **State and findings**: pentest metadata (`pentest`, `scope`, `authorization`, `evidence`, `report`) lives in `ensemble.json` alongside the team state; findings are stored separately in `pentest-findings.json` next to it (default state directory `~/.local/state/ensemble/`). Turning pentest mode off removes pentest agents/skills/commands/tools, restores normal workspace/permission rules and switches sessions that were running pentest agents back to `build`.

Only use pentest mode against systems you own or have explicit written authorization to test.

### Rate limits and quota handling

Plain quota/usage-limit failures (`FreeUsageLimitError`, `FreeLimitGoActiveError`) are treated as non-retryable even if a provider includes a retry hint such as `x-should-retry: true`; genuine rate limits still retry with backoff. The fix is mirrored in the Rust AI layer.

The recurring failures can also be network or region related. Logs showed `This model is not available in your country` (a provider region block surfaced as an authentication error) alongside `FreeUsageLimitError` free-gateway quota refusals, so a VPN/exit IP or unstable connection can trigger or worsen them. When the OpenCode free gateway reports `Free usage limit reached`, that is provider-side quota exhaustion for the free models on that connection/plan; switching to another provider, a paid/OpenCode Go model, a different exit region, or waiting for the quota window to reset restores service. The stale-teammate fix above also prevents removed workers from being resumed and fanning out extra requests against an exhausted quota.

## Providers

ensemble uses the same provider catalogue as OpenCode (hundreds of API-key and local providers, plus custom OpenAI-compatible endpoints). Connect with `/connect`, or configure providers in `~/.config/ensemble/opencode.json`:

```jsonc
{
  "providers": {
    "mine": {
      "name": "Mine",
      "package": "aisdk:@ai-sdk/openai-compatible",
      "settings": { "baseURL": "https://example.com/v1", "apiKey": "sk-..." },
      "models": {
        "my-model": {
          "name": "My Model",
          "capabilities": { "tools": true, "input": ["text"], "output": ["text"] },
          "cost": { "input": 0, "output": 0 },
          "limit": { "context": 128000, "output": 8192 }
        }
      }
    }
  },
  "model": "mine/my-model"
}
```

Subscription sign-ins that never issue an API key (Copilot, ChatGPT/Codex plans, Claude Code login) work the same way they do in OpenCode, through the provider's own flow in `/connect`.

## Community

- Telegram: https://t.me/cyberrageofficial
- GitHub: https://github.com/CyberRageAnonymous/ensemble

## License

MIT. ensemble is a fork of OpenCode by the OpenCode contributors; the original license and copyright notice are preserved in `LICENSE`, together with ensemble's copyright. Brand lockups read `ensemble × OpenCode` to credit both projects. Theme colors, the wordmark and the ensemble additions differ from upstream; the OpenCode foundation remains upstream's work under the MIT license.
