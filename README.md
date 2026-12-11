# ensemble

Several models, one task, best result shipped.

ensemble is the open-source AI coding agent with a multi-model team mode: pick up to five of your own models, mark one as the leader, and let it delegate pieces of the work to the others as sub-agents — up to ten running at once — then review everything and own the final answer.

It is a complete fork of [OpenCode](https://github.com/anomalyco/opencode) (MIT licensed, see `LICENSE`) with the name and theme colors changed. The terminal UI, agent engine, providers, sessions, skills, and every command behave exactly like OpenCode, plus the ensemble team mode below.

## Install

Download the binary for your platform from the [latest release](https://github.com/CyberRageAnonymous/ensemble/releases), or build from source:

```bash
git clone https://github.com/CyberRageAnonymous/ensemble
cd ensemble
bun install
bun run --cwd packages/cli script/build.ts --single --baseline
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
- `/ensemble` picks your team: up to five models, the same model may take several slots. Mark one leader with `ctrl+g`; that model becomes the session model and leads the team.
- `/agents` toggles build/plan modes, `ctrl+p` opens the command palette, `@file` attaches files to a prompt, `!command` runs a shell command.
- Esc interrupts a running task; Ctrl+C cancels and exits (twice quickly forces exit).

### Ensemble mode

With a team selected (`/ensemble`), the leader's system prompt names every selected model and tells it to delegate scoped pieces through the `subagent` tool, passing a worker model per piece. Workers run as leaf sub-agents on their own models — up to ten at a time — and the leader reviews their results, fixes gaps itself, and owns the final summary. Your API keys stay local; nothing is sent anywhere except the providers you configured.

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

MIT. ensemble is a fork of OpenCode by the OpenCode contributors; the original license and copyright notice are preserved in `LICENSE`. Theme colors and the wordmark differ from upstream; everything else is upstream's work.
