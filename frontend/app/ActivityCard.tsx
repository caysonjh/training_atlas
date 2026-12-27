export type MapActivity = { id: number; name: string; atlas_type: string; started_at: string };

type Props = {
  /** Null while loading. */
  activities: MapActivity[] | null;
  error: string | null;
  sports: { key: string; label: string; color: string }[];
  onClose: () => void;
};

const dateFormat = new Intl.DateTimeFormat(undefined, { weekday: "short", year: "numeric", month: "short", day: "numeric" });

export default function ActivityCard({ activities, error, sports, onClose }: Props) {
  return (
    <div className="activity-card" role="region" aria-label="Activities at this spot">
      <div className="activity-card-header">
        <h2>{activities && activities.length > 1 ? `${activities.length} activities here` : "Activity here"}</h2>
        <button type="button" onClick={onClose} aria-label="Close activity details">
          ×
        </button>
      </div>
      {error ? (
        <p className="form-error" role="status">{error}</p>
      ) : !activities ? (
        <p role="status">Loading…</p>
      ) : activities.length === 0 ? (
        <p role="status">No activities found at this spot.</p>
      ) : (
        <ul>
          {activities.map((activity) => {
            const sport = sports.find((item) => item.key === activity.atlas_type);
            return (
              <li key={activity.id}>
                <span style={{ color: sport?.color }} aria-hidden="true">●</span>
                <div>
                  <strong>{activity.name}</strong>
                  <span>
                    <time dateTime={activity.started_at}>{dateFormat.format(new Date(activity.started_at))}</time>
                    {sport && ` · ${sport.label}`}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
