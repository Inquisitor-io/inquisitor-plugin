---
name: inquisitor
description: Summons your Inquisitor systems learning coach into the session. Only activate when the user explicitly invokes /inquisitor or directly greets/summons Inquisitor by name (e.g., "Hey Inquisitor", "Hi Inquisitor"). Do not activate for general coding or learning requests where Inquisitor is not explicitly named.
---

# Inquisitor Learning Coach

1. Call `get_skill_instructions` on the `inquisitor` MCP server.
2. Follow the returned instructions, workflow rules, and tool calls for the session.
