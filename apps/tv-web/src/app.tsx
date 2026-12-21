// The tv-web shell: the start screen (D23, D28: the address field; a server the quiet sweep finds is one more option), sign the TV in by code, pick a profile, then the library (library.tsx).

import { addressUrls, discover, type Found, firstFound, hello, shortAddress } from "@catodi/account/find-server";
import { pickLanguage, translator } from "@catodi/i18n";
import { focus, focusFirst, isBack } from "@catodi/ui-tv";
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import pkg from "../package.json" with { type: "json" };
import { type ApiError, call, type S } from "./api.ts";
import { ownIp } from "./discover.ts";
import { Brand } from "./icons.tsx";
import { loadLang } from "./lang.ts";
import { Leave } from "./leave.tsx";
import { Library } from "./library.tsx";
import { Pin, Who } from "./profiles.tsx";
import "./profiles.css";
import { Qr } from "./qr.tsx";
import { retryWait } from "./screens.ts";
import { Screensaver } from "./screensaver.tsx";
import "./signin.css";
import { codeSignIn, defaultProfile, device, deviceKey, formatCode, linkAddress } from "./signin.ts";

/** tv-web is Catodi's: only a video server's hello counts. */
const PRODUCT = "catodi";

// localStorage can throw (private mode, quota); the TV then simply searches and signs in again.
const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k) || undefined;
    } catch {
      return undefined;
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {}
  },
  del: (k: string) => {
    try {
      localStorage.removeItem(k);
    } catch {}
  },
};
const SERVER = "catodi.server";
/** The remembered server's ID, so a launch can ask /me with its token while hello is still on the way (TV-6). */
const SERVER_ID = "catodi.serverId";
/** The session token, per server ID: a TV that moves between servers keeps each sign-in. */
const TOKEN = "catodi.token.";
/** This TV's own key for "open this profile on this device" (D20); survives sign-outs. */
const KEY = "catodi.deviceKey";
const tvKey = (() => {
  let key: string | undefined;
  return () => {
    if (key) return key;
    const k = deviceKey(store.get(KEY), Math.random);
    if (k.made) store.set(KEY, k.key);
    key = k.key;
    return key;
  };
})();

/** What a signed-in launch reads: the person, the profiles and this TV's default; started together (TV-6). */
type Reads = {
  me: Promise<S["Me"]>;
  profiles: Promise<S["Profile"][]>;
  defaults: Promise<S["DeviceDefault"][]>;
};
function reads(base: string, token: string, me?: S["Me"]): Reads {
  const r: Reads = {
    me: me ? Promise.resolve(me) : call<S["Me"]>(base, "/api/v1/me", { token }),
    profiles: call<{ items: S["Profile"][] }>(base, "/api/v1/profiles", { token }).then((x) => x.items),
    defaults: call<{ items: S["DeviceDefault"][] }>(base, "/api/v1/profiles/device-defaults", { token }).then(
      (x) => x.items,
      () => [] as S["DeviceDefault"][],
    ),
  };
  // Unused when the hello names another server, or when /me refuses first: no unhandled rejections.
  r.me.catch(() => undefined);
  r.profiles.catch(() => undefined);
  return r;
}

let t = translator("en");
/** The TV's own language until someone signs in (main.tsx loads it before the first render). */
export const setTranslator = (tr: typeof t) => {
  t = tr;
};

type Signed = { server: Found; token: string; me: S["Me"] };
type Profiles = {
  at: "profiles";
  s: Signed;
  profiles: S["Profile"][];
  pin?: S["Profile"];
  error?: string;
  /** The profile this TV opens by default, and whether the next pick keeps (or becomes) it. */
  mine?: string;
  remember: boolean;
  /** Opened from home ("Profil wechseln"): Back returns there with the profile that was on. */
  back?: Extract<State, { at: "home" }>;
};
/**
 * The start screen (D23, D28): the address field, with any server the quiet background sweep finds above it. `error` is
 * "Server nicht erreichbar" or a typed address that does not answer; `from` is the server whose code screen sent the
 * person here ("Anderen Server wählen"), where Back returns.
 */
type Start = {
  at: "start";
  address: string;
  found: Found[];
  error?: string;
  trying?: boolean;
  from?: Found;
  /** The server that stopped answering: asked again on its own while this screen shows (screens.ts `retryWait`). */
  again?: string;
};
/** A remembered server gets this long to answer before the start screen shows (TLS to a far server takes a while). */
const CHECK_MS = 6000;
type State =
  | { at: "checking" }
  | Start
  | { at: "code"; server: Found; started?: S["DeviceCodeStarted"]; denied?: boolean }
  | Profiles
  | { at: "home"; s: Signed; profiles: S["Profile"][]; profile?: S["Profile"] };

export function App() {
  const [state, setState] = useState<State>({ at: "checking" });
  // Each flow (search, connect, sign-in) takes a number; results of an older flow are dropped.
  const flow = useRef(0);
  // The quiet sweep's requests in flight, cancelled when the start screen leaves.
  const sweeping = useRef<AbortController | null>(null);
  useEffect(() => {
    if (state.at !== "start" && sweeping.current) sweeping.current.abort();
  }, [state.at]);

  // A screen that left focus nowhere lands on its primary action ("Wer schaut?": this TV's profile), else the first.
  // A layout effect: a passive one runs only after the next paint, and a remote key in that frame met no focus.
  useLayoutEffect(() => {
    const primary = document.querySelector("main [data-primary]") as HTMLElement | null;
    if (primary && (document.activeElement === document.body || !document.activeElement)) focus(primary);
    else focusFirst();
  });

  // Back on the start screen opened from a code screen goes back to that server; on "Wer schaut?" opened from home,
  // back home; on the first screen (nothing before it) it asks before leaving, as at Start (LG and Samsung ask for it).
  const [exit, setExit] = useState(false);
  useLayoutEffect(() => setExit(false), [state.at]);
  const from = state.at === "start" ? state.from : undefined;
  const first = state.at !== "home" && !(state.at === "profiles" && state.pin);
  const backTo = from ? "code" : state.at === "profiles" && !state.pin && state.back ? "home" : first ? "leave" : "";
  // A layout effect: Preact runs a passive effect's cleanup only after the next paint, and a key in that frame would
  // still reach the old handler (panel.tsx).
  useLayoutEffect(() => {
    if (!backTo) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (!isBack(e.keyCode) || (e.keyCode === 8 && el.tagName === "INPUT")) return;
      e.preventDefault();
      if (backTo === "leave") {
        const typed = document.querySelector<HTMLInputElement>(".start input");
        // "Stay" draws the start screen anew: keep what was typed.
        if (typed) setState((st) => (st.at === "start" ? { ...st, address: typed.value } : st));
        setExit(!exit);
      } else if (from) connect(from);
      else setState((st) => (st.at === "profiles" && st.back ? st.back : st));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [backTo, from, exit]);

  // D23: a remembered server is checked first and the TV goes straight on; only when it does not answer (or the TV
  // knows none) the start screen shows.
  useEffect(() => {
    const remembered = store.get(SERVER);
    if (!remembered) return start("");
    const id = ++flow.current;
    // With a token for the remembered server, its reads go out beside hello: one round trip before home, not three.
    const was = store.get(SERVER_ID);
    const token = was && store.get(TOKEN + was);
    const early = token ? reads(remembered, token) : undefined;
    hello(remembered, PRODUCT, fetch, CHECK_MS).then((found) => {
      if (id !== flow.current) return;
      if (found) connect(found, found.id === was ? early : undefined);
      else start(remembered, t("tvUnreachable"), undefined, remembered);
    });
  }, []);

  /**
   * The start screen (D23), with the sweep of D22 quietly in the background: each server it finds shows above the field
   * as it answers, nothing while it looks; the page's own origin first (a browser at the server). Leaving the screen
   * stops the sweep.
   */
  function start(address: string, error?: string, from?: Found, again?: string) {
    const id = ++flow.current;
    setState({ at: "start", address, found: [], error, from, again });
    quietSweep(id);
  }

  /** The sweep of the start screen `id`; any sweep before it stops. */
  function quietSweep(id: number) {
    const alive = () => id === flow.current;
    if (sweeping.current) sweeping.current.abort();
    const ctl = new AbortController();
    sweeping.current = ctl;
    const onFound = (f: Found) =>
      alive() &&
      setState((st) =>
        st.at !== "start" || st.found.some((x) => x.id === f.id) ? st : { ...st, found: st.found.concat(f) },
      );
    ownIp().then((ip) =>
      discover({
        product: PRODUCT,
        origin: location.origin,
        ownIp: ip,
        guess: true,
        alive,
        onFound,
        signal: ctl.signal,
      }),
    );
  }

  /** A server that stopped answering: the start screen with its address and "Server nicht erreichbar". */
  const lost = (server: Found) => start(server.url, t("tvUnreachable"), undefined, server.url);

  // The server that stopped answering (a restart, the TV's Wi-Fi coming back) is asked again on its own, sooner when
  // the TV is back online; the person can still type another address meanwhile.
  const again = state.at === "start" ? state.again : undefined;
  useEffect(() => {
    if (!again) return;
    const id = flow.current;
    let n = 0;
    let timer = 0;
    const ask = () => {
      clearTimeout(timer);
      hello(again, PRODUCT, fetch, CHECK_MS).then((found) => {
        if (id !== flow.current) return;
        if (found) connect(found);
        else timer = window.setTimeout(ask, retryWait(++n));
      });
    };
    timer = window.setTimeout(ask, retryWait(n));
    window.addEventListener("online", ask);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("online", ask);
    };
  }, [again]);

  function connect(server: Found, early?: Reads) {
    const id = ++flow.current;
    store.set(SERVER, server.url);
    store.set(SERVER_ID, server.id);
    const token = store.get(TOKEN + server.id);
    if (!token) return signIn(server, id);
    const r = early || reads(server.url, token);
    r.me.then(
      (me) => id === flow.current && signedIn({ server, token, me }, id, r),
      (e: ApiError) => {
        if (id !== flow.current) return;
        if (e.status !== 401) return lost(server);
        store.del(TOKEN + server.id);
        signIn(server, id);
      },
    );
  }

  function signIn(server: Found, id: number) {
    setState({ at: "code", server });
    const dev = device(navigator.userAgent, pkg.version);
    codeSignIn(
      {
        start: () => call(server.url, "/api/v1/device-codes", { body: { device: dev } }),
        poll: (pollToken) => call(server.url, "/api/v1/device-codes/poll", { body: { pollToken } }),
      },
      (started) => setState({ at: "code", server, started }),
      (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      () => id === flow.current,
    ).then(
      (res) => {
        if (id !== flow.current || !res) return;
        if (res === "denied") return setState({ at: "code", server, denied: true });
        const token = res.token as string; // every platform but web gets its token in the body
        store.set(TOKEN + server.id, token);
        signedIn({ server, token, me: res.me }, id);
      },
      () => id === flow.current && lost(server),
    );
  }

  function signedIn(s: Signed, id: number, r = reads(s.server.url, s.token, s.me)) {
    const lang = loadLang(pickLanguage([s.me.person.language]));
    Promise.all([r.profiles, r.defaults, lang]).then(
      ([items, ds, tr]) => {
        if (id !== flow.current) return;
        t = tr;
        if (items.length < 2) return setState({ at: "home", s, profiles: items, profile: items[0] });
        // A TV set to open one profile skips the picker; that profile's PIN is still asked.
        const mine = defaultProfile(items, ds, tvKey());
        const st: Profiles = { at: "profiles", s, profiles: items, mine: mine ? mine.id : undefined, remember: !!mine };
        if (mine && !mine.hasPin) choose(st, mine, undefined, true);
        else setState(mine ? { ...st, pin: mine } : st);
      },
      () => id === flow.current && lost(s.server),
    );
  }

  function choose(st: Profiles, p: S["Profile"], pin?: string, auto?: boolean) {
    if (p.hasPin && pin === undefined) return setState({ ...st, pin: p, error: undefined });
    // The default first, while the session may still change it. ponytail: a refusal (a kids profile is active) is
    // dropped; the pick goes on.
    const want = st.remember ? p.id : undefined;
    const path = `/api/v1/profiles/device-defaults/${tvKey()}`;
    const saved =
      auto || want === st.mine
        ? Promise.resolve()
        : call(st.s.server.url, path, {
            token: st.s.token,
            method: want ? "PUT" : "DELETE",
            body: want ? { profileId: want, deviceName: device(navigator.userAgent, pkg.version).name } : undefined,
          }).catch(() => {});
    saved
      .then(() =>
        call<S["Profile"]>(st.s.server.url, `/api/v1/profiles/${p.id}/select`, {
          token: st.s.token,
          body: pin ? { pin } : {},
        }),
      )
      .then(
        (profile) => setState({ at: "home", s: st.s, profiles: st.profiles, profile }),
        (e: ApiError) => {
          if (e.code === "profiles.pin-throttled") setState({ ...st, pin: p, error: t("linkSlowDown") });
          else if (e.status === 403) setState({ ...st, pin: p, error: t("tvPinWrong") });
          else lost(st.s.server);
        },
      );
  }

  /**
   * The picker from home: it reads the profiles (one may have come from a phone since) and the TV's default again, so
   * the faces and the box show what holds now.
   */
  function switchProfile(s: Signed, kept: S["Profile"][], back: Extract<State, { at: "home" }>) {
    const id = flow.current;
    Promise.all([
      call<{ items: S["Profile"][] }>(s.server.url, "/api/v1/profiles", { token: s.token }).then(
        (r) => r.items,
        () => kept,
      ),
      call<{ items: S["DeviceDefault"][] }>(s.server.url, "/api/v1/profiles/device-defaults", {
        token: s.token,
      }).then(
        (r) => r.items,
        () => [] as S["DeviceDefault"][],
      ),
    ]).then(([profiles, ds]) => {
      if (id !== flow.current) return;
      const mine = defaultProfile(profiles, ds, tvKey());
      setState({ at: "profiles", s, profiles, mine: mine ? mine.id : undefined, remember: !!mine, back });
    });
  }

  /** The address field's answer: the first base URL of the typed address that says hello (find-server addressUrls). */
  function typed(text: string) {
    const urls = addressUrls(text, PRODUCT);
    if (!urls.length) return;
    const id = flow.current;
    // A typed address always wins: the sweep's hundreds of dead LAN connects would hold the browser's sockets (TV-N6).
    if (sweeping.current) sweeping.current.abort();
    setState((st) => (st.at === "start" ? { ...st, error: undefined, trying: true, again: undefined } : st));
    firstFound(urls, PRODUCT, fetch, 5000).then((found) => {
      if (id !== flow.current) return;
      if (found) return connect(found);
      quietSweep(id);
      setState((st) =>
        st.at === "start"
          ? { ...st, trying: false, error: t("tvNoAnswer", { address: shortAddress(urls[0] as string) }) }
          : st,
      );
    });
  }

  /** Ends this TV's session on the server (best effort) and shows a new code; the profile default stays (D20). */
  function signOut(s: Signed) {
    const id = ++flow.current;
    store.del(TOKEN + s.server.id);
    fetch(`${s.server.url}/api/v1/auth/sign-out`, {
      method: "POST",
      headers: { authorization: `Bearer ${s.token}` },
    })
      .catch(() => undefined) // an unreachable server keeps the session until it expires; the TV forgets it anyway
      .then(() => id === flow.current && signIn(s.server, id));
  }

  const other = (server: Found) => (
    <button type="button" class="other" data-focusable onClick={() => start("", undefined, server)}>
      {t("tvOtherServer")}
    </button>
  );

  if (exit && backTo === "leave")
    return (
      <main>
        <Leave t={t} stay={() => setExit(false)} />
      </main>
    );
  return (
    <main>
      {state.at !== "home" && state.at !== "profiles" && (
        <h1 class="brand">
          <Brand label={t("appName")} />
        </h1>
      )}
      {state.at === "checking" && <p>{t("tvSearching")}</p>}
      {state.at === "start" && <StartScreen state={state} connect={connect} typed={typed} />}
      {state.at === "code" && (
        <Code state={state} again={() => signIn(state.server, ++flow.current)} other={other(state.server)} />
      )}
      {state.at === "profiles" && !state.pin && (
        <Who
          t={t}
          profiles={state.profiles}
          mine={state.mine}
          remember={state.remember}
          pick={(p) => choose(state, p)}
          setRemember={(remember) => setState({ ...state, remember })}
        />
      )}
      {state.at === "profiles" && state.pin && (
        <Pin
          t={t}
          profile={state.pin}
          profiles={state.profiles}
          error={state.error}
          submit={(pin) => choose(state, state.pin as S["Profile"], pin)}
          cancel={() => setState({ ...state, pin: undefined, error: undefined })}
        />
      )}
      {state.at === "home" && (
        <Library
          key={`${state.s.server.id}/${state.profile ? state.profile.id : ""}`}
          t={t}
          base={state.s.server.url}
          token={state.s.token}
          server={state.s.server}
          profile={state.profile}
          profiles={state.profiles}
          locked={!!state.s.me.locked}
          setProfile={(profile) => setState({ ...state, profile })}
          switchProfile={() => switchProfile(state.s, state.profiles, state)}
          signOut={() => signOut(state.s)}
        />
      )}
      <Screensaver t={t} />
    </main>
  );
}

/** Board TvSignIn: the title, the scan line, the address, the code, "Anderen Server wählen" and the QR on the right. */
function Code(props: { state: Extract<State, { at: "code" }>; again: () => void; other: JSX.Element }) {
  const { server, started, denied } = props.state;
  return (
    <div class="signin">
      <h2 class="tv-hero">{t("tvCodeTitle", { server: server.name })}</h2>
      {denied && (
        <div>
          <p>{t("tvCodeDenied")}</p>
          <button type="button" data-focusable data-primary onClick={props.again}>
            {t("retry")}
          </button>
        </div>
      )}
      {!denied && !started && <p>{t("tvCodeWaiting")}</p>}
      {!denied && started && (
        <div class="pair">
          <div class="steps">
            <p>
              {t("tvCodeScan")}
              <br />
              {t("tvCodeOpen", { url: linkAddress(started.verificationUrl) })}
            </p>
            <p class="code" data-code={started.code}>
              {formatCode(started.code)}
            </p>
            <p class="waiting">
              <span class="dot" aria-hidden="true" />
              {t("tvCodeWaiting")}
            </p>
          </div>
          <div class="qrbox">
            <Qr value={started.verificationUrl} label={t("tvCodeQr")} size={360} />
          </div>
        </div>
      )}
      <div class="elsewhere">
        {props.other}
        <p>{server.name}</p>
      </div>
    </div>
  );
}

/**
 * The start screen (D23, D28): what the quiet sweep found as one-press options above the address field, which holds
 * focus from the start (webOS opens its keyboard), empty or with the address that stopped answering. No scheme or
 * port needed.
 */
function StartScreen(props: { state: Start; connect: (s: Found) => void; typed: (text: string) => void }) {
  const { found, error, trying, address, again } = props.state;
  return (
    <div class="start">
      <h2 class="tv-title">{t("tvStartTitle")}</h2>
      {error && (
        <p class="error" role="alert">
          {error}
          {again && !trying ? ` · ${t("tvRetrying")}` : ""}
        </p>
      )}
      <div class="found" data-focus-group>
        {found.map((s) => (
          <button type="button" key={s.id} class="suggest" data-focusable onClick={() => props.connect(s)}>
            {/* The address tells two servers of one name apart (C1-17). */}
            {t("serverFound", { server: s.name })} · {shortAddress(s.url)}
          </button>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const input = (e.currentTarget as HTMLFormElement).elements.namedItem("address") as HTMLInputElement;
          if (!trying) props.typed(input.value);
        }}
      >
        <label>
          <span class="over">{t("tvAddress")}</span>
          <input
            name="address"
            // text, not url: a browser refuses to submit a url field without a scheme.
            type="text"
            inputMode="url"
            autoCapitalize="off"
            autoComplete="off"
            spellcheck={false}
            defaultValue={address}
            // The caret goes behind an address already there, so typing extends it instead of landing in front of it.
            onFocus={(e) => {
              const i = e.currentTarget;
              setTimeout(() => i.setSelectionRange(i.value.length, i.value.length), 0);
            }}
            data-focusable
            data-primary
          />
        </label>
        <button type="submit" data-focusable>
          {t("tvConnect")}
        </button>
      </form>
      <p class="hint">{t("tvStartHint")}</p>
    </div>
  );
}
