# Tokenbox

`core.tokenbox` (needs `core.kernel`). Builder: W1.6. Seals third-party secrets at rest: the SMTP password, the
proxy secret, later arr API keys and OIDC client secrets. The
key is made by the server, not typed (principle 1).

## Rules

- **Key.** 32 random bytes in `$CATODI_DATA/tokenbox.key` (mode 600), made at first start when missing. The working
  key is HKDF-SHA256 of it with the info string `catodi:tokenbox:1`.
- **Seal.** AES-256-GCM, a fresh 12-byte nonce per value, associated data = what the value belongs to (for a
  setting, its key), so a sealed value copied to another row does not open. Stored form:
  `v1.` + base64url(nonce ‖ tag ‖ ciphertext).
- **Open** returns the plain value, or `undefined` when it does not open (wrong key, other row, tampered): the
  caller treats that as "not set" and logs it once without the value.
- **Fails closed:** an unreadable key file stops the boot with a clear message; nothing is ever stored in the clear.
- **What it protects:** a copy of the database (backup, household bundle, stolen volume) without `/data`. It does
  not protect against someone with both. Backups of `/data` and of the database go to different places
  (backup module, M2).
- **Rotation:** delete the key file and restart; every sealed value counts as not set and is typed again. No
  re-encryption step (`ponytail:` add an old-key slot if a rotation ever has to be invisible).

## Provides (`Tokenbox`, see `index.ts`)

`seal(plain, boundTo)`, `open(sealed, boundTo)`.

## Tests

Round trip; another `boundTo` does not open; a flipped bit does not open; a new key file does not open old values;
the key file is made with mode 600.
