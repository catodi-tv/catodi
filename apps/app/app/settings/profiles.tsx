// Settings → Profile verwalten (D20: the editor in the scope core/profiles' routes allow): name, kids age, an
// optional PIN, the languages and subtitles of each profile; add one, delete one (never the last or the active one).
import { SidePage } from "../../src/admin-ui";
import { t } from "../../src/i18n";
import { ProfileEditor } from "../../src/profile-ui";

export default function Profiles() {
  return (
    <SidePage kind="settings" title={t("profilesManage")} subtitle={t("profilesManageIntro")}>
      <ProfileEditor />
    </SidePage>
  );
}
