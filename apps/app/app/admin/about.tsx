// Admin → About (W14.8): the server's and the app's version, TMDB's credit (its terms ask for it, the logo and a link) and the
// main software Catodi stands on, the source code and every licence. No "new version" notice on purpose (owner, 27 Nov).
import { LICENCES, TMDB_URL } from "@catodi/account";
import { SourceLinks } from "@catodi/account-ui";
import { Notice, Row, Section, TmdbLogo, type } from "@catodi/ui-core";
import { Linking, Text } from "react-native";
import pkg from "../../package.json" with { type: "json" };
import { AdminPage } from "../../src/admin-ui";
import { api, call } from "../../src/api";
import { useLoad } from "../../src/hooks";
import { t } from "../../src/i18n";

export default function About() {
  const server = useLoad(() => call(api().GET("/api/v1/version")), []);
  return (
    <AdminPage title={t("adminAbout")} loading={!server.data && !server.error}>
      <Section title={t("appName")}>
        {server.data ? (
          // The build's commit tells two builds of one version apart (VAPP-26: every build says 0.0.0 before v1).
          <Row
            title={t("aboutServer", { version: server.data.version })}
            detail={t("aboutBuild", { commit: server.data.commit })}
          />
        ) : null}
        <Row title={t("aboutApp", { version: pkg.version })} />
      </Section>
      <Section title="TMDB">
        <TmdbLogo />
        <Text style={type.body}>{t("tmdbNotice")}</Text>
        <Row title="themoviedb.org" onPress={() => Linking.openURL(TMDB_URL)} />
      </Section>
      <Section title={t("aboutLicences")}>
        <Text style={type.meta}>{t("aboutLicencesBody")}</Text>
        {LICENCES.map((l) => (
          <Row key={l.name} title={l.name} detail={l.licence} />
        ))}
        <SourceLinks />
      </Section>
      <Notice text={server.error ?? null} danger />
    </AdminPage>
  );
}
