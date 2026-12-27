import { ALL_DATES, DateRange, isBackwards, isFiltered } from "./dateRange";

type Props = {
  range: DateRange;
  onChange: (range: DateRange) => void;
  /** Activities shown for the range, or null while loading. */
  count: number | null;
  error: string | null;
};

export default function DateFilter({ range, onChange, count, error }: Props) {
  const backwards = isBackwards(range);
  return (
    <section>
      <h2>Dates</h2>
      <div className="date-filter">
        <label>
          <span>From</span>
          <input
            type="date"
            value={range.from}
            aria-invalid={backwards}
            onChange={(event) => onChange({ ...range, from: event.target.value })}
          />
        </label>
        <label>
          <span>To</span>
          <input
            type="date"
            value={range.to}
            aria-invalid={backwards}
            onChange={(event) => onChange({ ...range, to: event.target.value })}
          />
        </label>
        <p role="status" className={backwards || error ? "form-error" : undefined}>
          {backwards
            ? "The start date is after the end date."
            : error
              ? error
              : !isFiltered(range)
                ? "Showing all dates."
                : count === null
                  ? "Loading…"
                  : `${count} ${count === 1 ? "activity" : "activities"} in these dates.`}
        </p>
        {isFiltered(range) && (
          <button type="button" onClick={() => onChange(ALL_DATES)}>
            Show all dates
          </button>
        )}
      </div>
    </section>
  );
}
