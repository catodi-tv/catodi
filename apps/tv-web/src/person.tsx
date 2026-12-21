// The TV person view (board TvPerson): the round photo at the left, what they are known for, the name, the life line
// and the bio (clamped), then their titles in the library as one row of posters with the role under each (the first
// takes focus, series with their episode band). What the library lacks is one quiet line: requests are made on a
// phone or in a browser, never on the TV. ES2019 only.
import "./person.css";
import type { S } from "./api.ts";
import { Card, type Ctx, Failed, Landing, Skeleton, useScreen } from "./library.tsx";
import { lifeLine, personOver, personPath, roleLine } from "./person.ts";
import { art } from "./screens.ts";
import { initials } from "./title.ts";

export function Person({ ctx, pe, landKey }: { ctx: Ctx; pe: string; landKey?: string }) {
  const { t } = ctx;
  const s = useScreen<S["PersonPage"]>(ctx.screens, personPath(pe));
  if (s.failed) return <Failed ctx={ctx} retry={s.retry} error={s.failed} />;
  const p = s.body;
  if (!p) return <Skeleton t={t} kind="page" />;
  const over = personOver(p, t);
  const life = lifeLine(p, t);
  return (
    <div class="person">
      <Landing ready landKey={landKey} />
      <header class="pehead">
        <span class="ph" aria-hidden="true">
          {p.photo ? <img src={art(ctx.base, p.photo)} alt="" width={240} height={240} /> : initials(p.name)}
        </span>
        <div class="pinfo">
          {over && <p class="over">{over}</p>}
          <h1 class="tv-hero">{p.name}</h1>
          {life && <p class="cap">{life}</p>}
          {p.bio && <p class="bio">{p.bio}</p>}
        </div>
      </header>
      {p.inLibrary.length > 0 && (
        <section>
          <h2 class="tv-title">
            {t("personInLibrary")} · {p.inLibrary.length}
          </h2>
          <div class="cards ptrack" data-focus-group>
            <div class="track">
              {p.inLibrary.map((c, i) => (
                <Card
                  key={c.title.id}
                  ctx={ctx}
                  card={c.title}
                  dataKey={`person/${c.title.id}`}
                  primary={i === 0}
                  meta={roleLine({ ...c.title, ...c }, t)}
                />
              ))}
            </div>
          </div>
        </section>
      )}
      {/* Nothing focusable without titles here: Back is the way out. */}
      {/* One quiet line under the row, so it stays inside the safe area: what the library lacks, and the source. */}
      <p class="cap pelse">
        {[p.notInLibrary.length > 0 ? t("tvPersonElsewhere", { n: p.notInLibrary.length }) : "", t("personSource")]
          .filter(Boolean)
          .join(" ")}
      </p>
    </div>
  );
}
