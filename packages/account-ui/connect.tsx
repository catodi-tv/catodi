// Native: connect to the server (principle 1, D28), the same flow in both apps. One field takes the invite link (the
// address and the person's sign-in in one), a recovery, setup or TV link, or the server's address typed like a
// website (no scheme or port needed: packages/account readField). A server the quiet network sweep finds shows as one
// more option under the field, never announced; nothing found, nothing shows. The web never comes here: its server is
// its origin.
import { ApiError, type Found, firstFound, handedLink, type Link, readField, shortAddress } from "@catodi/account";
import {
  Button,
  color,
  Field,
  Focusable,
  Icon,
  isTV,
  type PressState,
  radius,
  size,
  space,
  type,
} from "@catodi/ui-core";
import { useEffect, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { config } from "./config.ts";
import { useAction } from "./hooks.tsx";
import { t } from "./i18n.ts";
import { Frame, H1 } from "./look.tsx";
import { sweepNetwork } from "./native.ts";
import { isWeb, loadSaved, serverBase, setServer } from "./server.ts";
import { useSession } from "./session.tsx";

/** How long each candidate address gets to answer hello (TLS to a far server takes a while). */
const ANSWER_MS = 5000;

/** The page a link goes on to once its server answered. */
function nextOf(
  link: Link | null,
): { pathname: "/join" | "/recover" | "/setup"; params: Record<string, string> } | null {
  if (link?.kind === "invite") return { pathname: "/join", params: { t: link.token } };
  if (link?.kind === "recover") return { pathname: "/recover", params: { t: link.token } };
  if (link?.kind === "setup") return { pathname: "/setup", params: { code: link.code } };
  return null;
}

/**
 * `link`: a server link handed over by the app's own deep link (`catodi://connect?link=…`). Only an http or https
 * link counts (`handedLink`); on first run it is used as if pasted, but it never swaps a server this device already
 * has (that would end its session): then it only fills the field and the person presses Continue.
 */
export function Connect({ link }: { link?: string }) {
  const [found, setFound] = useState<Found[]>([]);
  const [text, setText] = useState("");
  const { refresh } = useSession();
  const act = useAction();
  useEffect(() => sweepNetwork((f) => setFound((all) => (all.some((x) => x.id === f.id) ? all : [...all, f]))), []);

  /** Use the first of `urls` whose hello names this product, then go on to the link's page or home. */
  const use = (urls: string[], next: ReturnType<typeof nextOf> = null) =>
    act.run(async () => {
      const server = await firstFound(urls, config().product, fetch, ANSWER_MS);
      if (!server) throw new ApiError("network", 0);
      await setServer(server.url);
      await refresh();
      config().go(next ?? "/");
    });

  const fromText = (value: string) => {
    const read = readField(value, config().product);
    if (!read) return act.setError(t("connectBadAddress"));
    use(read.urls, nextOf(read.link));
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: once per handed-over link
  useEffect(() => {
    if (!link) return;
    const handed = handedLink(link);
    if (!handed) return act.setError(t("connectBadAddress"));
    // The remembered server, read afresh: this screen can mount before the session has read it.
    loadSaved().then(() => (serverBase() ? setText(handed) : fromText(handed)));
  }, [link]);

  if (isWeb) return null;
  return (
    // A TV: centred in the safe area at TV width, TV type (the code sign-in's frame); the field and buttons are TV-sized.
    <Frame width={isTV ? 1040 : 560} middle={isTV} keepEnd>
      <H1 text={t("connectTitle")} />
      <Field
        label={t("connectPaste")}
        hint={t("connectPasteHint")}
        value={text}
        onChangeText={setText}
        autoCapitalize="none"
        keyboardType="url"
        error={act.error}
        onSubmitEditing={() => fromText(text)}
        // Android TV: something focused from the start, or the remote's first press only finds the field (ATV-1).
        autoFocus={isTV && Platform.OS === "android"}
      />
      <Button label={t("continue")} onPress={() => fromText(text)} primary large disabled={act.busy || !text.trim()} />
      {found.length > 0 && (
        <View style={styles.group}>
          {found.map((f, i) => (
            <Focusable
              key={f.id}
              accessibilityRole="button"
              aria-label={`${t("serverFound", { server: f.name })}, ${shortAddress(f.url)}`}
              onPress={() => use([f.url])}
              disabled={act.busy}
              style={(s: PressState) => [
                styles.li,
                isTV && styles.liTV,
                i > 0 && styles.line,
                (s.pressed || s.hovered || s.focused) && { backgroundColor: color.ink3 },
              ]}
            >
              <View style={styles.grow}>
                <Text style={type.button}>{t("serverFound", { server: f.name })}</Text>
                {/* The address tells two servers of one name apart (C1-17). */}
                <Text style={[type.caption, { color: color.dust }]}>{shortAddress(f.url)}</Text>
              </View>
              <Icon name="next" tint={color.dust} />
            </Focusable>
          ))}
        </View>
      )}
    </Frame>
  );
}

const styles = StyleSheet.create({
  group: { backgroundColor: color.ink2, borderRadius: radius.md, overflow: "hidden" },
  li: {
    minHeight: 56,
    paddingVertical: 10,
    paddingHorizontal: space[4],
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  liTV: { minHeight: size.tvButton, paddingHorizontal: space[6], gap: space[5] },
  line: { boxShadow: `inset 0 1px 0 ${color.line}` },
  grow: { flex: 1 },
});
