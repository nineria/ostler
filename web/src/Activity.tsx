import { ago, seconds, type Service, type Task } from "./api";
import { Lamp, serviceHref, useTasks } from "./shared";

const when = (t: number) => {
  const d = new Date(t);
  const clock = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  return d.toDateString() === new Date().toDateString()
    ? clock
    : `${d.toLocaleDateString([], { day: "numeric", month: "short" })}, ${clock}`;
};

function Item({ t, name, known }: { t: Task; name?: string; known: boolean }) {
  const running = t.end === 0;
  const took = t.end - t.start;
  return (
    <li className="flex items-start gap-3 border-t border-line px-4 py-2.5 first:border-t-0">
      <span className="flex h-[1.35em] items-center">
        <Lamp tone={t.error ? "bad" : running ? "warn" : "good"} busy={running} small />
      </span>
      <div className="min-w-0 flex-1">
        <p className="m-0">
          <span className="font-semibold">{t.what}</span>
          {name !== undefined && (
            <>
              {" "}
              {known ? (
                <a
                  href={serviceHref(t.service, t.error ? "log" : "summary")}
                  className="text-label-2 underline-offset-2 hover:underline"
                >
                  {name}
                </a>
              ) : (
                <span className="text-label-2">{name}</span>
              )}
            </>
          )}
          {t.count > 1 && (
            <span className="ml-2 rounded-full bg-bad/12 px-2 py-0.5 text-[12px] font-semibold text-bad">
              {t.count} times
            </span>
          )}
        </p>
        {t.error && <p className="m-0 mt-0.5 break-words text-bad">{t.error}</p>}
        <p className="m-0 mt-0.5 text-[12px] text-label-2">
          {t.by === "you" ? "From the page" : "By Ostler"}
          {running ? ", running now" : took >= 1000 ? `, took ${seconds(took)}` : ""}
        </p>
      </div>
      <time
        className="num flex-none text-[12px] text-label-2"
        dateTime={new Date(t.start).toISOString()}
        title={ago(t.start / 1000)}
      >
        {when(t.start)}
      </time>
    </li>
  );
}

/** What was done to the services. With `only`, to one of them; with `limit`, just the newest. */
export function Activity({
  services,
  only,
  limit,
}: {
  services: Service[];
  only?: string;
  limit?: number;
}) {
  const { data, isError } = useTasks();
  const tasks = (data ?? []).filter((t) => !only || t.service === only).slice(0, limit);
  if (tasks.length === 0) {
    return (
      <p className="card m-0 px-4 py-6 text-center text-label-2">
        {isError
          ? "Can't load the activity."
          : data
            ? "Nothing has happened since Ostler started."
            : "Loading…"}
      </p>
    );
  }
  return (
    <ol className="card m-0 list-none p-0">
      {tasks.map((t) => {
        const s = services.find((x) => x.id === t.service);
        return (
          <Item
            key={t.id}
            t={t}
            name={only || !t.service ? undefined : (s?.name ?? t.service)}
            known={!!s}
          />
        );
      })}
    </ol>
  );
}
