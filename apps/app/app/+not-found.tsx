// A path no screen answers (StatesDesk "Titel weg"): the empty state with one way back to the start.
import { t } from "../src/i18n";
import { Gone } from "../src/ui";

export default function NotFound() {
  return <Gone title={t("notFoundTitle")} body={t("notFoundBody")} />;
}
