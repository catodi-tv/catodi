// core/identity: sign-in, sessions and devices, first run, invites, TV device codes, recovery, people
// (docs/specs/auth.md, core/identity/spec.md).
import { createRoute, z } from "@hono/zod-openapi";
import { Access, Flags, Libraries, Role } from "./access.ts";
import {
  admin,
  body,
  DeviceInput,
  id,
  json,
  lang,
  name,
  noContent,
  Platform,
  page,
  pageQuery,
  password,
  recoveryCode,
  time,
  totpCode,
} from "./common.ts";
import { Folders, LibraryInput } from "./files.ts";

const tags = ["auth"];

// --- Shapes -------------------------------------------------------------------------------------------------------

/** A kids profile's age limit; null on a grown-up profile (core/profiles/spec.md). */
export const KidsMaxAge = z
  .union([z.literal(0), z.literal(6), z.literal(12), z.literal(16)])
  .nullable()
  .openapi("KidsMaxAge");

export const PasswordMode = z.enum(["everyone", "admins", "blocked"]).openapi("PasswordMode");

export const Person = z
  .object({ id: id("us"), name: z.string(), language: lang(), email: z.email().nullable() })
  .openapi("Person");

/** A person's authenticator (auth spec §18). Admins without one are prompted to turn it on; nobody is forced. */
export const TotpState = z
  .object({
    on: z.boolean(),
    recoveryCodesLeft: z.int().min(0).max(10),
  })
  .openapi("TotpState");

export const Me = z
  .object({
    person: Person,
    role: Role,
    flags: Flags,
    libraries: Libraries,
    profile: z
      .object({ id: id("pr"), kidsMaxAge: KidsMaxAge })
      .nullable()
      .openapi({ description: "The session's active profile; null until the person has one." }),
    deviceId: id("dv").openapi({ description: "This session, as listed in the person's devices." }),
    totp: TotpState.optional().openapi({
      description:
        "The person's two-step sign-in (auth spec §18). Always sent by the server; optional only for guest views.",
    }),
    oidc: z
      .object({
        linked: z.boolean().openapi({ description: "An identity at the OIDC provider is linked." }),
        email: z
          .string()
          .nullable()
          .openapi({ description: "The linked provider account's e-mail (as at the link); null when unknown." }),
        notice: z.boolean().openapi({
          description:
            'A new link the person has not acknowledged: the app shows "<provider> account <email> was connected" until dismissed.',
        }),
      })
      .optional()
      .openapi({
        description:
          "The person's OIDC sign-in (auth spec §17): Settings → Security connects or unlinks it. Always sent by the server; optional only for guest views.",
      }),
    locked: z.boolean().optional().openapi({
      description:
        "An admin locked this account (a shared demo login): no password, two-step, sign-in link, agent token or connection changes; the apps hide those controls. Always sent by the server; optional only for guest views.",
    }),
  })
  .openapi("Me");

export const SignedIn = z
  .object({
    token: z
      .string()
      .optional()
      .openapi({ description: "ctk_s_…, for every platform but web; web gets the catodi_session cookie instead." }),
    me: Me,
  })
  .openapi("SignedIn");

export const SignInMethods = z
  .object({
    serverName: z.string(),
    setupNeeded: z.boolean().openapi({ description: "No person exists yet: open /setup." }),
    password: PasswordMode,
    proxy: z.boolean().openapi({ description: "Proxy SSO is configured." }),
    proxyHere: z
      .boolean()
      .openapi({ description: "This request came through the trusted proxy: show its button (not on a LAN address)." }),
    recovery: z.boolean().openapi({ description: "Forgot-password mail is offered." }),
    oidc: z
      .object({ name: z.string().openapi({ description: "The button's label, e.g. Authentik." }) })
      .nullable()
      .openapi({ description: "OIDC is on: show its button (auth spec §17); null when off." }),
  })
  .openapi("SignInMethods");

export const Device = z
  .object({
    id: id("dv"),
    name: z.string(),
    platform: Platform,
    appVersion: z.string(),
    createdAt: time(),
    lastSeenAt: time(),
    current: z.boolean().openapi({ description: "The session making this call." }),
  })
  .openapi("Device");

export const User = z
  .object({
    id: id("us"),
    name: z.string(),
    language: lang(),
    email: z.email().nullable(),
    access: Access,
    hasPassword: z.boolean(),
    proxyEmail: z.email().nullable(),
    oidc: z
      .object({
        email: z.email().nullable().openapi({ description: "Admin-linked e-mail still waiting for a first sign-in." }),
        linked: z.boolean().openapi({ description: "An (issuer, subject) is linked." }),
      })
      .openapi({ description: "OIDC sign-in of this person (auth spec §17)." }),
    totp: z.boolean().openapi({ description: "The person turned TOTP on." }),
    locked: z.boolean().openapi({ description: "Locked by an admin: the person cannot change how they sign in." }),
    devices: z.int(),
    lastSeenAt: time().nullable(),
    createdAt: time(),
  })
  .openapi("User");

export const Invite = z
  .object({
    id: id("iv"),
    role: z.enum(["viewer", "manager"]),
    flags: Flags,
    libraries: Libraries,
    usesLeft: z.int(),
    expiresAt: time(),
    createdAt: time(),
    createdBy: id("us").nullable(),
  })
  .openapi("Invite");

export const InvitePreview = z
  .object({
    serverName: z.string(),
    invitedBy: z.string().nullable(),
    role: z.enum(["viewer", "manager"]),
    expiresAt: time(),
    passwordAllowed: z.boolean(),
  })
  .openapi("InvitePreview");

export const OneTimeLink = z
  .object({
    url: z.url().openapi({ description: "Shown once; the token is in the fragment." }),
    expiresAt: time(),
  })
  .openapi("OneTimeLink");

export const DeviceCodeStarted = z
  .object({
    code: z
      .string()
      .regex(/^\d{8}$/)
      .openapi({ description: "Show as 1234 5678." }),
    pollToken: z.string().openapi({ description: "ctk_d_…; stays on the TV." }),
    verificationUrl: z.url(),
    expiresAt: time(),
    intervalS: z.int(),
  })
  .openapi("DeviceCodeStarted");

export const DeviceCodeState = z
  .discriminatedUnion("state", [
    z.object({ state: z.literal("pending") }),
    z.object({ state: z.literal("denied") }),
    z.object({ state: z.literal("expired") }),
    z.object({ state: z.literal("approved"), signedIn: SignedIn }),
  ])
  .openapi("DeviceCodeState");

export const PendingDevice = z
  .object({ code: z.string(), name: z.string(), platform: Platform, expiresAt: time() })
  .openapi("PendingDevice");

const token = z.string().min(20).max(200);
const code = z.object({ code: z.string().regex(/^\d{8}$/) });

// --- Sign-in ------------------------------------------------------------------------------------------------------

export const signInMethods = createRoute({
  method: "get",
  path: "/api/v1/auth/methods",
  operationId: "getSignInMethods",
  tags,
  summary: "Which sign-in ways this server offers, and whether it still needs setup",
  responses: { 200: json(SignInMethods, "The sign-in ways.") },
});

export const signInWithPassword = createRoute({
  method: "post",
  path: "/api/v1/auth/password",
  operationId: "signInWithPassword",
  tags,
  summary: "Sign in with name and password",
  description: "Every refusal is 401 auth.sign-in-failed (auth spec rule 7); throttled with 429 auth.throttled.",
  request: {
    body: body(
      z.object({
        name: z.string().max(100),
        password: z.string().max(256),
        device: DeviceInput,
        totpCode: totpCode(),
        recoveryCode: recoveryCode(),
      }),
    ),
  },
  responses: { 200: json(SignedIn, "Signed in.") },
});

export const signInWithProxy = createRoute({
  method: "post",
  path: "/api/v1/auth/proxy",
  operationId: "signInWithProxy",
  tags,
  summary: "Sign in as the person the household's sign-in proxy vouches for",
  description: "Only on the proxy-gated path; the proxy adds the identity and secret headers (auth spec §5).",
  request: { body: body(z.object({ device: DeviceInput })) },
  responses: { 200: json(SignedIn, "Signed in.") },
});

export const startProxySignIn = createRoute({
  method: "get",
  path: "/api/v1/auth/proxy/start",
  operationId: "startProxySignIn",
  tags,
  summary: "Browser start of a proxy sign-in (the button)",
  description:
    "With redirectUri and an S256 codeChallenge (native apps): 302 to redirectUri?code=…, exchanged at /api/v1/auth/code. Without: sets the cookie and 303 to /. Failures render an HTML page.",
  request: {
    query: z.object({
      redirectUri: z.string().optional(),
      codeChallenge: z.string().optional(),
      state: z.string().max(200).optional(),
    }),
  },
  responses: { 302: { description: "Back to the app with a one-time code." }, 303: { description: "Web: to /." } },
});

export const linkProxySignIn = createRoute({
  method: "get",
  path: "/api/v1/auth/proxy/link",
  operationId: "linkProxySignIn",
  tags,
  summary: "The proxy button of the /link page: signs the page's link session in",
  description: "Then 303 to /link/confirm. Failures render the /link page with a note (auth spec §10).",
  responses: { 303: { description: "To /link/confirm." } },
});

export const exchangeCode = createRoute({
  method: "post",
  path: "/api/v1/auth/code",
  operationId: "exchangeCode",
  tags,
  summary: "Exchange a one-time sign-in code and its PKCE verifier for a session",
  request: {
    body: body(z.object({ code: token, codeVerifier: z.string().min(43).max(128), device: DeviceInput })),
  },
  responses: { 200: json(SignedIn, "Signed in.") },
});

export const signOut = createRoute({
  method: "post",
  path: "/api/v1/auth/sign-out",
  operationId: "signOut",
  tags,
  summary: "End this session",
  responses: noContent("Signed out; the cookie is cleared."),
});

// --- Me and devices -----------------------------------------------------------------------------------------------

export const getMe = createRoute({
  method: "get",
  path: "/api/v1/me",
  operationId: "getMe",
  tags: ["me"],
  summary: "Who the caller is: person, role, flags, active profile, this device",
  responses: { 200: json(Me, "The caller.") },
});

export const updateMe = createRoute({
  method: "patch",
  path: "/api/v1/me",
  operationId: "updateMe",
  tags: ["me"],
  summary: "Change your own name, language or recovery e-mail",
  description:
    "A new recovery e-mail (it can reset the password) is refused on a kids profile and takes the step-up of " +
    "changeMyPassword: on a session older than 10 minutes of a person with two-step, auth.step-up-required with need " +
    "totp until totpCode is right.",
  request: {
    body: body(
      z.object({ name: name(), language: lang(), email: z.email().nullable(), totpCode: totpCode() }).partial(),
    ),
  },
  responses: { 200: json(Me, "The caller after the change.") },
});

export const deleteMe = createRoute({
  method: "delete",
  path: "/api/v1/me",
  operationId: "deleteMe",
  tags: ["me"],
  summary: "Delete your own account on this server and everything personal in it (step-up; cannot be undone)",
  description:
    "The same deletion as deleteUser: identities, sessions, devices, agent tokens, profiles with their play state, " +
    "lists, likes, queues and requests; the activity log keeps its entries without names or addresses. Step-up as " +
    "for links (auth spec §17): a fresh session passes; else auth.step-up-required with need totp (two-step on) or " +
    "sign-in (a usable password: the sign-in form over the page, reconfirmMe, then this call again); a proxy or OIDC " +
    "person without either is proven by the session. Refused with access.last-admin for the last enabled admin, " +
    "access.kids-profile on a kids profile and auth.account-locked for a shared account. Clears the cookie.",
  request: { body: body(z.object({ totpCode: totpCode() })) },
  responses: noContent("Deleted and signed out."),
});

export const changeMyPassword = createRoute({
  method: "put",
  path: "/api/v1/me/password",
  operationId: "changeMyPassword",
  tags: ["me"],
  summary: "Set or change your own password (step-up; never asks for the current one)",
  description: "Signs out every other device of yours.",
  request: { body: body(z.object({ password: password(), totpCode: totpCode() })) },
  responses: noContent("Changed."),
});

export const listMyDevices = createRoute({
  method: "get",
  path: "/api/v1/me/devices",
  operationId: "listMyDevices",
  tags: ["me"],
  summary: "Your signed-in devices",
  responses: { 200: json(z.object({ items: z.array(Device) }), "Your devices, last used first.") },
});

export const revokeMyOtherDevices = createRoute({
  method: "delete",
  path: "/api/v1/me/devices",
  operationId: "revokeMyOtherDevices",
  tags: ["me"],
  summary: "Sign out every device of yours except this one",
  responses: noContent("Signed out."),
});

export const revokeMyDevice = createRoute({
  method: "delete",
  path: "/api/v1/me/devices/{dv}",
  operationId: "revokeMyDevice",
  tags: ["me"],
  summary: "Sign one of your devices out",
  request: { params: z.object({ dv: id("dv") }) },
  responses: noContent("Signed out."),
});

// --- First run ----------------------------------------------------------------------------------------------------

// Any short text: a mistyped code (an O for a 0) is a wrong code (`setup.code-invalid`), not an invalid request.
const setupCode = z.string().max(100);

export const listSetupFolders = createRoute({
  method: "post",
  path: "/api/v1/setup/folders",
  operationId: "listSetupFolders",
  tags: ["setup"],
  summary: "Folders under the media root with their guessed language and the suggested libraries, for setup",
  request: { body: body(z.object({ code: setupCode })) },
  responses: { 200: json(Folders, "The folders and suggestions.") },
});

export const completeSetup = createRoute({
  method: "post",
  path: "/api/v1/setup",
  operationId: "completeSetup",
  tags: ["setup"],
  summary: "Make the first admin, add the first libraries and sign this device in",
  request: {
    body: body(
      z.object({
        code: setupCode,
        name: name(),
        password: password(),
        language: lang(),
        libraries: z.array(LibraryInput),
        device: DeviceInput,
      }),
    ),
  },
  responses: { 200: json(SignedIn, "Set up and signed in.") },
});

// --- Invites ------------------------------------------------------------------------------------------------------

export const listInvites = createRoute({
  method: "get",
  path: "/api/v1/invites",
  operationId: "listInvites",
  tags: ["invites"],
  summary: "Open invites (never their links)",
  responses: { 200: json(z.object({ items: z.array(Invite) }), "Open invites.") },
  ...admin,
});

export const createInvite = createRoute({
  method: "post",
  path: "/api/v1/invites",
  operationId: "createInvite",
  tags: ["invites"],
  summary: "Invite someone into the household; the link is shown once",
  request: {
    body: body(
      z.object({
        role: z.enum(["viewer", "manager"]).default("viewer"),
        flags: Flags.partial().optional(),
        libraries: Libraries.default(null),
        uses: z.int().min(1).max(20).default(1),
        expiresInDays: z.int().min(1).max(30).default(7),
      }),
    ),
  },
  responses: { 201: json(z.object({ invite: Invite, link: OneTimeLink }), "The invite and its link.") },
  ...admin,
});

export const revokeInvite = createRoute({
  method: "delete",
  path: "/api/v1/invites/{iv}",
  operationId: "revokeInvite",
  tags: ["invites"],
  summary: "Revoke an invite",
  request: { params: z.object({ iv: id("iv") }) },
  responses: noContent("Revoked."),
  ...admin,
});

export const inspectInvite = createRoute({
  method: "post",
  path: "/api/v1/invites/inspect",
  operationId: "inspectInvite",
  tags: ["invites"],
  summary: "What an invite link joins, before accepting it",
  request: { body: body(z.object({ token })) },
  responses: { 200: json(InvitePreview, "The invite.") },
});

export const acceptInvite = createRoute({
  method: "post",
  path: "/api/v1/invites/accept",
  operationId: "acceptInvite",
  tags: ["invites"],
  summary: "Join the household with an invite and sign this device in",
  request: {
    body: body(
      z.object({ token, name: name(), language: lang(), password: password().optional(), device: DeviceInput }),
    ),
  },
  responses: { 200: json(SignedIn, "Joined and signed in.") },
});

// --- TV device codes ----------------------------------------------------------------------------------------------

export const startDeviceCode = createRoute({
  method: "post",
  path: "/api/v1/device-codes",
  operationId: "startDeviceCode",
  tags: ["device-codes"],
  summary: "A TV asks for a code to show",
  request: { body: body(z.object({ device: DeviceInput })) },
  responses: { 201: json(DeviceCodeStarted, "The code and how to poll.") },
});

export const pollDeviceCode = createRoute({
  method: "post",
  path: "/api/v1/device-codes/poll",
  operationId: "pollDeviceCode",
  tags: ["device-codes"],
  summary: "The TV asks whether its code was approved; the session comes once",
  request: { body: body(z.object({ pollToken: token })) },
  responses: { 200: json(DeviceCodeState, "The code's state.") },
});

export const getDeviceCode = createRoute({
  method: "get",
  path: "/api/v1/device-codes/{code}",
  operationId: "getDeviceCode",
  tags: ["device-codes"],
  summary: "The device waiting behind a code, for the approve screen",
  request: { params: code },
  responses: { 200: json(PendingDevice, "The waiting device.") },
});

export const approveDeviceCode = createRoute({
  method: "post",
  path: "/api/v1/device-codes/{code}/approve",
  operationId: "approveDeviceCode",
  tags: ["device-codes"],
  summary: "Sign the waiting device in as you (step-up)",
  request: { params: code, body: body(z.object({ totpCode: totpCode() })) },
  responses: noContent("Approved; the TV gets its session on its next poll."),
});

export const denyDeviceCode = createRoute({
  method: "post",
  path: "/api/v1/device-codes/{code}/deny",
  operationId: "denyDeviceCode",
  tags: ["device-codes"],
  summary: "Refuse the waiting device",
  request: { params: code },
  responses: noContent("Denied."),
});

// --- Recovery -----------------------------------------------------------------------------------------------------

export const requestRecovery = createRoute({
  method: "post",
  path: "/api/v1/auth/recovery",
  operationId: "requestRecovery",
  tags,
  summary: "Forgot password: mail a recovery link when possible; always 202",
  request: { body: body(z.object({ name: z.string().max(100) })) },
  responses: { 202: { description: "Accepted, whether or not a mail goes out." } },
});

export const redeemRecovery = createRoute({
  method: "post",
  path: "/api/v1/auth/recovery/redeem",
  operationId: "redeemRecovery",
  tags,
  summary: "Sign this device in with a recovery link, optionally setting a new password",
  request: {
    body: body(
      z.object({
        token,
        password: password().optional(),
        device: DeviceInput,
        totpCode: totpCode(),
        recoveryCode: recoveryCode(),
      }),
    ),
  },
  responses: { 200: json(SignedIn, "Signed in.") },
});

// --- People (admin) -----------------------------------------------------------------------------------------------

const us = z.object({ us: id("us") });

export const listUsers = createRoute({
  method: "get",
  path: "/api/v1/users",
  operationId: "listUsers",
  tags: ["users"],
  summary: "Everyone in the household",
  request: { query: pageQuery },
  responses: { 200: json(page(User), "People, by name.") },
  ...admin,
});

export const getUser = createRoute({
  method: "get",
  path: "/api/v1/users/{us}",
  operationId: "getUser",
  tags: ["users"],
  summary: "One person",
  request: { params: us },
  responses: { 200: json(User, "The person.") },
  ...admin,
});

export const createUser = createRoute({
  method: "post",
  path: "/api/v1/users",
  operationId: "createUser",
  tags: ["users"],
  summary: "Add a person directly (households behind a sign-in proxy; others use invites)",
  request: {
    body: body(
      z.object({
        name: name(),
        language: lang(),
        email: z.email().nullable().default(null),
        proxyEmail: z.email().nullable().default(null),
        oidcEmail: z.email().nullable().default(null).openapi({ description: "Auth spec §17 match step 2." }),
        access: Access.omit({ disabled: true }),
      }),
    ),
  },
  responses: { 201: json(User, "The new person.") },
  ...admin,
});

export const updateUser = createRoute({
  method: "patch",
  path: "/api/v1/users/{us}",
  operationId: "updateUser",
  tags: ["users"],
  summary: "Rename a person, change their language, recovery e-mail or linked proxy e-mail, or lock them",
  description: "Role, flags, libraries and disabling are PUT /api/v1/users/{us}/access.",
  request: {
    params: us,
    body: body(
      z
        .object({
          name: name(),
          language: lang(),
          email: z.email().nullable(),
          proxyEmail: z.email().nullable(),
          oidcEmail: z
            .email()
            .nullable()
            .openapi({ description: "Link an OIDC e-mail; null also unlinks the (issuer, subject) (auth spec §17)." }),
          locked: z.boolean().openapi({
            description:
              "Lock the account (a shared demo login): no password, two-step, sign-in link, agent token or connection changes, no name or e-mail change, no signing out other devices.",
          }),
        })
        .partial(),
    ),
  },
  responses: { 200: json(User, "The person after the change.") },
  ...admin,
});

export const deleteUser = createRoute({
  method: "delete",
  path: "/api/v1/users/{us}",
  operationId: "deleteUser",
  tags: ["users"],
  summary: "Delete a person, their profiles, devices and watch history",
  request: { params: us },
  responses: noContent("Deleted."),
  ...admin,
});

export const listUserDevices = createRoute({
  method: "get",
  path: "/api/v1/users/{us}/devices",
  operationId: "listUserDevices",
  tags: ["users"],
  summary: "A person's signed-in devices",
  request: { params: us },
  responses: { 200: json(z.object({ items: z.array(Device) }), "Their devices.") },
  ...admin,
});

export const revokeUserDevice = createRoute({
  method: "delete",
  path: "/api/v1/users/{us}/devices/{dv}",
  operationId: "revokeUserDevice",
  tags: ["users"],
  summary: "Sign one of a person's devices out",
  request: { params: z.object({ us: id("us"), dv: id("dv") }) },
  responses: noContent("Signed out."),
  ...admin,
});

export const createRecoveryLink = createRoute({
  method: "post",
  path: "/api/v1/users/{us}/recovery-link",
  operationId: "createRecoveryLink",
  tags: ["users"],
  summary: "A one-time link that signs a device in as this person (24 hours)",
  request: { params: us },
  responses: { 201: json(OneTimeLink, "The link, shown once.") },
  ...admin,
});

// --- OIDC (auth spec §17; W5.2 mounts these) ---------------------------------------------------------------------

export const OidcError = z
  .enum([
    "oidc.off",
    "oidc.state-invalid",
    "oidc.provider-error",
    "oidc.not-allowed",
    "oidc.no-account",
    "oidc.disabled",
    "oidc.taken",
    "oidc.reauth-failed",
  ])
  .openapi("OidcError", {
    description: "Sent back to the app as ?error= (web: /sign-in, native: the redirectUri); the app translates it.",
  });

export const startOidcSignIn = createRoute({
  method: "get",
  path: "/api/v1/auth/oidc/start",
  operationId: "startOidcSignIn",
  tags,
  summary: "Browser start of an OIDC sign-in: 302 to the provider",
  description:
    "for=sign-in (default): web, or a native app with redirectUri and an S256 codeChallenge (code exchange, §6). " +
    "for=link: the /link page's button (needs its catodi_link cookie). for=connect and for=reauth: the path " +
    "connectMyOidc or reauthMyOidc answered, with its one-time grant (needs the same session cookie). Problems " +
    "before the provider render an HTML page; the callback reports its own as ?error=.",
  request: {
    query: z.object({
      for: z.enum(["sign-in", "link", "connect", "reauth"]).default("sign-in"),
      grant: z.string().max(100).optional(),
      redirectUri: z.string().max(500).optional(),
      codeChallenge: z.string().min(43).max(128).optional(),
      state: z.string().max(200).optional(),
    }),
  },
  responses: { 302: { description: "To the provider's authorization endpoint." } },
});

export const oidcCallback = createRoute({
  method: "get",
  path: "/api/v1/auth/oidc/callback",
  operationId: "oidcCallback",
  tags,
  summary: "The provider's redirect back (the redirect URI registered at the provider)",
  description:
    "Takes the transaction by state (bound to this browser by the catodi_oidc cookie), redeems the code, checks " +
    "the ID token and resolves the person (auth spec §17). Then like the proxy start: web cookie and 303 to /, " +
    "native 302 to redirectUri?code=, link 303 to /link/confirm, connect 303 to /settings/security.",
  request: {
    query: z.object({
      code: z.string().max(2000).optional(),
      state: z.string().max(200).optional(),
      error: z.string().max(200).optional(),
      iss: z.string().max(500).optional(),
    }),
  },
  responses: {
    302: { description: "Native: back to the app with a one-time code or ?error=." },
    303: { description: "Web, link or connect: on to the app, or /sign-in?error= with an OidcError." },
  },
});

/** The proof a link or unlink takes when the session is not fresh (auth spec §17 "Step-up for links"). */
const LinkProof = z.object({ totpCode: totpCode() });
const linkStepUp =
  "Step-up for links (auth spec §17): a fresh session passes; else auth.step-up-required with need totp (two-step on), " +
  "sign-in (a usable password, no two-step: the sign-in form over the page, reconfirmMe, then the next link step " +
  "of this session passes) or oidc (re-authenticate through the linked provider: reauthMyOidc).";

export const reconfirmMe = createRoute({
  method: "post",
  path: "/api/v1/me/reconfirm",
  operationId: "reconfirmMe",
  tags: ["me"],
  summary: "Confirm it's you on the sign-in form, without signing out (link step-up need: sign-in)",
  description:
    "The sign-in form shown over the page (auth spec §17, rule 3's named exception): the same checks as " +
    "signInWithPassword (rules 4 and 7, the throttles, two-step), for the signed-in person only. It makes no session: " +
    "the next link step of this session (connectMyOidc, disconnectMyOidc) within 10 minutes passes, once. Every " +
    "refusal is 401 auth.sign-in-failed (another person's name and password too).",
  request: {
    body: body(
      z.object({
        name: z.string().max(100),
        password: z.string().max(256),
        totpCode: totpCode(),
        recoveryCode: recoveryCode(),
      }),
    ),
  },
  responses: noContent("Confirmed for this session's next link step."),
});

export const connectMyOidc = createRoute({
  method: "post",
  path: "/api/v1/me/oidc/connect",
  operationId: "connectMyOidc",
  tags,
  summary: "Start linking an OIDC identity to you (step-up): the path the browser goes to",
  description: `${linkStepUp} The answer's path carries a one-time grant for this session; the provider round trip of the new identity is no proof.`,
  request: { body: body(LinkProof) },
  responses: { 200: json(z.object({ path: z.string() }), "Where the browser goes next (startOidcSignIn).") },
});

export const reauthMyOidc = createRoute({
  method: "post",
  path: "/api/v1/me/oidc/reauth",
  operationId: "reauthMyOidc",
  tags,
  summary: "Confirm it's you through the linked provider (a forced fresh login), then connect or unlink",
  description:
    "For a step-up that answered need: oidc. The provider is asked for a fresh login (prompt=login, max_age=0); the " +
    "callback checks it is the linked account and fresh (else ?error=oidc.reauth-failed), then goes on to the new " +
    "link (next: connect) or unlinks (next: unlink) and comes back to /settings/security.",
  request: { body: body(z.object({ next: z.enum(["connect", "unlink"]) })) },
  responses: { 200: json(z.object({ path: z.string() }), "Where the browser goes next (startOidcSignIn).") },
});

export const disconnectMyOidc = createRoute({
  method: "delete",
  path: "/api/v1/me/oidc",
  operationId: "disconnectMyOidc",
  tags,
  summary: "Unlink your OIDC identity (step-up)",
  description: `${linkStepUp} Refused with auth.last-way-in when it is your only way to sign in and passwords are off for you.`,
  request: { body: body(LinkProof) },
  responses: noContent("Unlinked."),
});

export const dismissMyOidcNotice = createRoute({
  method: "delete",
  path: "/api/v1/me/oidc/notice",
  operationId: "dismissMyOidcNotice",
  tags,
  summary: 'Acknowledge the "… was connected" notice of a new link',
  responses: noContent("Acknowledged."),
});

export const OidcTest = z
  .object({
    ok: z.boolean(),
    issuer: z.string().nullable(),
    error: OidcError.or(z.literal("oidc.issuer-mismatch")).nullable(),
    callbackUrl: z.url().openapi({ description: "Register this at the provider." }),
  })
  .openapi("OidcTest");

export const testOidc = createRoute({
  method: "post",
  path: "/api/v1/auth/oidc/test",
  operationId: "testOidc",
  tags,
  summary: "Fetch the provider's discovery document with the saved settings and check its issuer",
  responses: { 200: json(OidcTest, "What the provider answered.") },
  ...admin,
});

// --- TOTP (auth spec §18; W5.3 mounts these) ---------------------------------------------------------------------

export const TotpEnrolment = z
  .object({
    secret: z.string().openapi({ description: "Base32 (RFC 4648), 160 bits, to type in by hand." }),
    otpauthUrl: z.string().openapi({ description: "otpauth://totp/… for the QR code." }),
    expiresAt: time(),
  })
  .openapi("TotpEnrolment");

export const RecoveryCodes = z
  .object({ codes: z.array(z.string()).length(10).openapi({ description: "Shown once; each works once." }) })
  .openapi("RecoveryCodes");

export const startTotp = createRoute({
  method: "post",
  path: "/api/v1/me/totp",
  operationId: "startTotp",
  tags,
  summary: "Start turning TOTP on: a new secret, waiting for its first code (10 minutes)",
  description: "Step-up. Refused with auth.totp-on when it is already on (turn it off first).",
  request: { body: body(z.object({ totpCode: totpCode() })) },
  responses: { 201: json(TotpEnrolment, "The secret, shown once.") },
});

export const confirmTotp = createRoute({
  method: "post",
  path: "/api/v1/me/totp/confirm",
  operationId: "confirmTotp",
  tags,
  summary: "Turn TOTP on with the first code from the authenticator; answers the ten recovery codes",
  request: { body: body(z.object({ code: z.string().regex(/^\d{6}$/) })) },
  responses: { 200: json(RecoveryCodes, "On.") },
});

export const turnOffTotp = createRoute({
  method: "delete",
  path: "/api/v1/me/totp",
  operationId: "turnOffTotp",
  tags,
  summary: "Turn your TOTP off (step-up); the recovery codes go with it",
  request: { body: body(z.object({ totpCode: totpCode() })) },
  responses: noContent("Off."),
});

export const renewRecoveryCodes = createRoute({
  method: "post",
  path: "/api/v1/me/totp/recovery-codes",
  operationId: "renewRecoveryCodes",
  tags,
  summary: "Ten new recovery codes (step-up); the old ones stop working",
  request: { body: body(z.object({ totpCode: totpCode() })) },
  responses: { 200: json(RecoveryCodes, "The new codes.") },
});

export const resetUserTotp = createRoute({
  method: "delete",
  path: "/api/v1/users/{us}/totp",
  operationId: "resetUserTotp",
  tags: ["users"],
  summary: "Turn someone's TOTP off when they lost the authenticator and the codes (Tier 2 through MCP)",
  description: "Not your own (access.self): you turn yours off in Settings.",
  request: { params: z.object({ us: id("us") }) },
  responses: noContent("Off."),
  ...admin,
});
