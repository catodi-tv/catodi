# Mail

`core.mail` (needs `core.settings`). Builder: W1.6. SMTP for the forgot-password link,
and (28 Nov, the one exception to D6) the informational mail when an OIDC account is linked (auth spec §17 "Mail on
every new link"). No other notifications (D6), no newsletters, no HTML templates beyond one plain layout.

## Settings

| Key | Default | Why |
|---|---|---|
| `mail.host` | empty (mail off) | Only the household knows its mail server |
| `mail.port` | 587 | Providers use 465 or 587 |
| `mail.security` | `starttls` | `tls` for port 465; `none` only for a relay on the local network |
| `mail.username` | empty | Most providers need a login |
| `mail.password` | not set (secret) | The login's password, typed on the secret page |
| `mail.from` | empty (then `catodi@<host of server.publicUrl>`) | Providers accept only their own sender addresses |

Changing host, port, security or username clears the password (core/settings).

## Rules

- Mail is **configured** when `mail.host` is set. `configured()` tells core/identity whether forgot-password is
  offered; nothing else changes.
- `send({ to, kind, params, language })`: `kind` is `recovery`. Subject and body come from
  `packages/i18n` in the recipient's language, plain text plus a
  minimal HTML part, with the link as the only link. The link is never logged; the log says kind and success.
- SMTP through the platform socket (`node:net` / `node:tls`), with a 15 s timeout. **Decided (W1.6): no
  dependency.** `smtp.ts` is about 150 lines: EHLO, STARTTLS, AUTH PLAIN, MAIL, RCPT, DATA,
  QUIT. With `starttls` a server that does not offer STARTTLS is refused before AUTH; AUTH LOGIN is not spoken.
- A third kind, `test`, is the admin's test mail (no link). A fourth, `oidc-linked`, is the link mail (params
  `provider`, `account`, `when`; no link): core/identity sends it after a link, only when `configured()`, and only
  logs a failure. The sender name is the product's ("Catodi", "Catodi Music"); the EHLO name is the host of
  `server.publicUrl`, else the host name.
- A failed send is logged and returns `502 mail.send-failed` to an admin's test; to a forgot-password request it is
  silent (the route always answers 202).

## Provides (`Mail`, see `index.ts`)

`configured()`, `send(message)`.

## Routes and tools

`POST /api/v1/mail/test { to }` (`testMail`, admin): sends a test mail, answers `204`, `409 mail.not-configured`
or `502 mail.send-failed` with the SMTP reply code in `params`. MCP tool `mail_test` (`admin.write`).

## Tests

Against a fake SMTP server in the test (a `Bun.listen` socket that records the dialogue): STARTTLS skipped for
`none`, AUTH sent, the link in the body, the password never in a log line.
