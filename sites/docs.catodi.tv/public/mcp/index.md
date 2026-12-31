# Ask an AI assistant

Every admin task in Catodi is also a tool an assistant can use: scan a library, find why a film did not play, invite someone.

## Connect

In Settings → Agents (AI agents in Catodi Music), choose New agent token, give it a name and a lifetime (30 or 90 days; 365 when it may neither change the server nor ask for secrets), then Make token. Copy it into your assistant right away: it is shown only once.

An agent that may change the server or ask for secrets needs two-step sign-in on your account. Turn it on first in Settings → Security.

Copy setup gives you a ready configuration that most assistants take. Or enter your server's MCP address and the token yourself:

```
URL:    http://192.168.1.20:7787/mcp
Header: Authorization: Bearer ctk_a_…
```

Assistants that sign in with OAuth can use the same address and ask you for consent instead.

## You stay in charge

A token can only do what you ticked for it. Changes that matter come back to you first: the assistant shows what it will do and waits for your yes, or gives you a link to approve. Passwords and other secrets are never sent through the assistant: it gives you a page to type them yourself. A film it deletes waits 30 days in the trash, and deleting it for good needs your approval by link.

## From the command line

```
docker compose exec catodi bun cli.js agent-token create my-assistant
```

This token can see the admin pages, but it can't change anything.
