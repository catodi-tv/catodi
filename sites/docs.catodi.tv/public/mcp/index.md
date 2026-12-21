# Ask an AI assistant

Every admin task in Catodi is also a tool an assistant can use: scan a library, find why a film did not play, invite someone.

## Connect

In Settings → Manage agents, choose New agent token, give it a name and a lifetime (30 or 90 days; 365 when it may neither change the server nor ask for secrets), then Make token. Copy it into your assistant right away: it is shown only once.

Point the assistant at your server's MCP address with the token:

```
URL:    http://192.168.1.20:7787/mcp
Header: Authorization: Bearer ctk_a_…
```

Assistants that sign in with OAuth can use the same address and ask you for consent instead.

## You stay in charge

A token can only do what you ticked for it. Changes that matter come back to you first: the assistant shows what it will do and waits for your yes, or gives you a link to approve. Passwords and other secrets are never sent through the assistant: it gives you a page to type them yourself. No tool deletes media files.

## From the command line

```
docker compose exec catodi bun cli.js agent-token create my-assistant
```
