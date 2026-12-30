# @asodoctor/mcp-server

Free [ASO Doctor](https://asodoctor.app) tools for AI coding agents — grade an App
Store or Google Play listing, check live App Store search rank, optimize the iOS
100-character keyword field, and validate store character limits, right inside
Claude Code, Cursor, Claude Desktop, Windsurf, or any MCP client.

No account, no API key. The grade and rank tools call the public `asodoctor.app`
API (free, rate-limited); the keyword and character-limit tools run locally and
offline.

## Tools

| Tool | What it does | Source |
| --- | --- | --- |
| `audit_app_listing` | 0–100 ASO grade (AI estimate), verdict, top fixes, character-limit check. Takes a store URL or raw `title`/`subtitle`/`description`. | asodoctor.app |
| `check_live_app_store_rank` | Live App Store positions for an app's own core terms + the apps outranking it. Takes an App Store URL or numeric `appId` + optional `country`. | asodoctor.app (live) |
| `optimize_ios_keyword_field` | Dedupes, drops stop words and title/subtitle overlaps, removes wasted spaces, fits 100 chars. | local, deterministic |
| `validate_store_character_limits` | App Store (30/30/100/4000) and Google Play (30/80/4000) field checks for CI / pre-release. | local, deterministic |

The 0–100 grade is an AI estimate of listing quality, not a guarantee of store
performance.

## Install

### Claude Code

```bash
claude mcp add asodoctor -- npx -y @asodoctor/mcp-server
```

### Cursor — `.cursor/mcp.json`

```json
{
  "mcpServers": {
    "asodoctor": {
      "command": "npx",
      "args": ["-y", "@asodoctor/mcp-server"]
    }
  }
}
```

### Claude Desktop — `claude_desktop_config.json`

```json
{
  "mcpServers": {
    "asodoctor": {
      "command": "npx",
      "args": ["-y", "@asodoctor/mcp-server"]
    }
  }
}
```

## Example prompts

- "Audit my App Store listing: https://apps.apple.com/us/app/id284882215"
- "Grade this draft — title 'Focusly', subtitle 'Deep work timer & blocker', and this description…"
- "Check the live App Store rank for app id 284882215 in the US."
- "Clean up this iOS keyword field and tell me what you dropped: habit,habits,daily,free,tracker,goal,goals,app"
- "Validate these Google Play fields against the character limits before I submit."

## Configuration

`ASODOCTOR_BASE_URL` overrides the API base (default `https://asodoctor.app`).

## License

MIT
