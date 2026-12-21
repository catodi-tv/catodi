// The server's source code and its third-party licences, for everyone who uses it (AGPL-3.0 section 13, D31): two
// links in Settings, the same in both apps. The links come from the server (GET /api/v1/version), so a changed
// server offers its own source; no source row while the server reports none (the repository is still private). The
// licences are served by the server itself. Each app draws the frame around them.
import { call } from "@catodi/account";
import { Row } from "@catodi/ui-core";
import { Linking } from "react-native";
import { useLoad } from "./hooks.tsx";
import { t } from "./i18n.ts";
import { api, serverBase } from "./server.ts";

export function SourceLinks() {
  const v = useLoad(() => call(api().GET("/api/v1/version")), []).data;
  if (!v) return null;
  const source = v.source;
  return (
    <>
      {source ? (
        <Row
          title={t("sourceCode")}
          detail={t("sourceVersion", { version: v.version, commit: v.commit })}
          onPress={() => Linking.openURL(source)}
        />
      ) : null}
      <Row title={t("licences")} onPress={() => Linking.openURL(serverBase() + v.notices)} />
    </>
  );
}
