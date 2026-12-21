# Navigation
Desktop and tablet use a top bar (`topnav`); phones use a bottom tab bar (`tabbar`); TVs use a top menu that hides once focus moves into the content.

- Tabs, in order: Start · Filme · Serien · Listen; Suchen is an icon on desktop and the fifth tab on phone. The current tab has `aria-current="page"`.
- Right side of the top bar: language chips (Home and Browse only), search, "Wünsche" with the managers' count badge, the profile avatar (opens profile switch, TV sign-in, settings, admin, sign out).
- TV menu, left: Start · Filme · Serien · Meine Liste · Sammlungen. Right: the language toggles as plain text in the menu style (`DE IT EN`, on = cream with a fixed 3px amber underline, off = sand; no icons, so nothing shifts when toggling), a divider, the search icon (icon only, `aria-label` "Suchen", opens the TV search) and the profile avatar (switch profile, only with more than one profile). The language toggles appear on Home and Browse, as in the app.
- Admin uses a grouped sidebar (Haushalt, Mediathek, Wiedergabe) instead of a tab row.
- Catodi Music: tab bar below 768, icon rail (`mrail`) from 768, rail plus top bar (`mtop`) from 1024, labelled sidebar (`mside`) from 1200, plus the queue column (`mqueue`) from 1440.
