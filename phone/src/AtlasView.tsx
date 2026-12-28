import maplibregl, { type Map } from "maplibre-gl";
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { findAreas, nameArea, type Area } from "./areas";
import { matches, openingBounds, tracksNear, type Atlas, type Filters, type Track } from "./data";
import { boundsOf, formatMiles, type Bounds, type Position } from "./geo";
import {
  HEAT_COLORS,
  createMap,
  fit,
  move,
  reserveDock,
  ridgeAcross,
  setExaggeration,
  setThreeD,
  showCoverage,
  showHeat,
  showMode,
  showRoute,
  type Mode,
} from "./map";
import { Ridge } from "./Ridge";
import { savedFilters, saveFilters } from "./saved";
import { SPORTS, sportFor } from "./sports";
import { useGround } from "./useGround";
import { useHeat } from "./useHeat";

type Spot = { at: Position; tracks: Track[] };

const DEMO = import.meta.env.VITE_DEMO === "1";
const TAP_PIXELS = 18;
const MIN_TAP_METERS = 25;
const MESSAGE_MS = 8000;
const LOCATION_OFF = "Location is off for Atlas. Turn it on in your phone’s settings.";
const LOCATION_NOT_FOUND = "Your phone couldn’t find where you are. Try again with a clearer view of the sky.";
/** More visits than this to one spot are grouped by year. */
const LONG_LIST = 12;

const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const plural = (count: number, one: string, many: string) => `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

export function AtlasView({ atlas, onSignOut }: { atlas: Atlas; onSignOut: () => void }) {
  const mapNode = useRef<HTMLDivElement>(null);
  const dockNode = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<Map | null>(null);
  const [mode, setMode] = useState<Mode>("atlas");
  const [threeD, setThreeDOn] = useState(false);
  const [exaggeration, setExaggerationValue] = useState(2);
  const [ridge, setRidge] = useState<number[] | null>(null);
  const [bearing, setBearing] = useState(0);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  const [filters, setFilters] = useState<Filters>(() => savedFilters(atlas.years));
  const [spot, setSpot] = useState<Spot | null>(null);
  const [selected, setSelected] = useState<Track | null>(null);
  const [locationError, setLocationError] = useState<string | null>(null);
  const located = useRef(false);
  /** Where the map was before a chosen route moved it. */
  const viewBefore = useRef<maplibregl.CameraOptions | null>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  const placed = useRef<Map | null>(null);
  const locator = useRef<maplibregl.GeolocateControl | null>(null);

  const tracks = useMemo(() => atlas.tracks.filter((track) => matches(track, filters)), [atlas, filters]);
  const { bySport, totalMeters } = useGround(atlas.tracks, filters);
  const ground = useMemo(() => {
    if (bySport) return SPORTS.filter(({ key }) => filters.sports.has(key)).map(({ key }) => ({ sport: key, lines: bySport[key].lines }));
    // Show the ground worked out on the computer while the phone counts. It only suits all years together.
    return filters.year === null ? atlas.ground.filter((item) => matches(item, filters)) : null;
  }, [atlas, filters, bySport]);
  const areas = useMemo(() => findAreas(tracks), [tracks]);
  const heat = useHeat(atlas.tracks, filters, mode === "heat");

  useEffect(() => {
    const created = createMap(mapNode.current!);
    const geolocate = new maplibregl.GeolocateControl({
      positionOptions: { enableHighAccuracy: true, timeout: 15_000 },
      trackUserLocation: true,
      fitBoundsOptions: { maxZoom: 14 },
    });
    geolocate.on("geolocate", () => {
      located.current = true;
      setLocationError(null);
    });
    geolocate.on("error", (error: GeolocationPositionError) => {
      if (error.code === error.PERMISSION_DENIED) setLocationError(LOCATION_OFF);
      // Once found, losing the signal for a moment is normal and the dot stays put.
      else if (!located.current) setLocationError(LOCATION_NOT_FOUND);
    });
    created.addControl(geolocate, "top-left");
    locator.current = geolocate;
    // Moving the map yourself means you no longer want to be taken back.
    created.on("movestart", (event) => {
      if (event.originalEvent) viewBefore.current = null;
    });
    created.on("rotate", () => setBearing(created.getBearing()));
    created.once("style.load", () => setMap(created));
    return () => {
      setMap(null);
      created.remove();
    };
  }, []);

  useEffect(() => {
    if (!map) return;
    const dock = dockNode.current!;
    reserveDock(map, dock.offsetHeight, false);
    const observer = new ResizeObserver(() => reserveDock(map, dock.offsetHeight, true));
    observer.observe(dock);
    return () => observer.disconnect();
  }, [map]);

  useEffect(() => {
    // Newer activities can arrive while the map is open, and must not move it.
    if (!map || placed.current === map) return;
    const bounds = openingBounds(tracks.length ? tracks : atlas.tracks);
    if (!bounds) return;
    placed.current = map;
    fit(map, bounds, false);
  }, [map, atlas, tracks]);

  useEffect(() => {
    if (map) showMode(map, mode);
    document.documentElement.dataset.mode = mode;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", mode === "atlas" ? "#d9e5c8" : "#14283a");
  }, [map, mode]);
  useEffect(() => {
    if (map && ground) showCoverage(map, ground);
  }, [map, ground]);
  useEffect(() => {
    if (map && heat) showHeat(map, heat.features, heat.max);
  }, [map, heat]);
  useEffect(() => {
    if (map) showRoute(map, selected?.line ?? null);
  }, [map, selected]);

  // A changed filter can hide what the card is describing.
  useEffect(() => {
    setSpot(null);
    setSelected(null);
    saveFilters(filters);
  }, [filters]);

  useEffect(() => {
    if (!locationError) return;
    const timer = setTimeout(() => setLocationError(null), MESSAGE_MS);
    return () => clearTimeout(timer);
  }, [locationError]);

  useEffect(() => {
    if (!map) return;
    const onClick = (event: maplibregl.MapMouseEvent) => {
      const at: Position = [event.lngLat.lng, event.lngLat.lat];
      const metersPerPixel = (40_075_016 * Math.cos((at[1] * Math.PI) / 180)) / (512 * 2 ** map.getZoom());
      const found = tracksNear(tracks, at, Math.max(MIN_TAP_METERS, TAP_PIXELS * metersPerPixel));
      viewBefore.current = null;
      setSelected(null);
      setSpot(found.length ? { at, tracks: found } : null);
      setFiltersOpen(false);
    };
    map.on("click", onClick);
    return () => void map.off("click", onClick);
  }, [map, tracks]);

  useEffect(() => {
    if (!map || !spot) return;
    const element = document.createElement("div");
    element.className = "spot-pin";
    const marker = new maplibregl.Marker({ element }).setLngLat(spot.at).addTo(map);
    return () => void marker.remove();
  }, [map, spot]);

  // The skyline follows the map, and is measured at real height whatever the slider says.
  const exaggerationRef = useRef(exaggeration);
  exaggerationRef.current = exaggeration;
  useEffect(() => {
    if (!map || !threeD) return;
    const measure = () => setRidge(ridgeAcross(map, exaggerationRef.current));
    map.on("moveend", measure);
    map.on("idle", measure);
    return () => {
      map.off("moveend", measure);
      map.off("idle", measure);
    };
  }, [map, threeD]);

  function toggleThreeD() {
    if (!map) return;
    setThreeD(map, !threeD, exaggeration);
    setThreeDOn(!threeD);
  }

  function changeExaggeration(value: number) {
    setExaggerationValue(value);
    if (map) setExaggeration(map, value);
  }

  function showMyLocation() {
    setLocationError(null);
    located.current = false;
    // The control refuses to start when the phone has already said no.
    if (!locator.current?.trigger()) setLocationError(LOCATION_OFF);
  }

  function chooseTrack(track: Track) {
    setSelected(track);
    if (!map) return;
    viewBefore.current ??= { center: map.getCenter(), zoom: map.getZoom() };
    fit(map, track.bounds);
  }

  function closeSpot() {
    setSpot(null);
    setSelected(null);
    if (!map) return;
    if (viewBefore.current) move(map, viewBefore.current, 900);
    viewBefore.current = null;
    map.getCanvas().focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!filtersOpen && !spot) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (!filtersOpen) return closeSpot();
      setFiltersOpen(false);
      filterButton.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  function toggleFullScreen() {
    setFiltersOpen(false);
    setSpot(null);
    setSelected(null);
    setFullScreen(!fullScreen);
  }

  function goTo(bounds: Bounds | null) {
    // Close first: the map is framed for the space the closed dock leaves.
    flushSync(() => setFiltersOpen(false));
    if (!map || !bounds) return;
    reserveDock(map, dockNode.current!.offsetHeight, false);
    fit(map, bounds);
  }

  const allSports = filters.sports.size === SPORTS.length;
  const filtered = !allSports || filters.year !== null;

  return (
    <main className="atlas">
      <div ref={mapNode} className="map" aria-label="Map of your training" />

      <div className="tools">
        <button className="tool" aria-label="Full screen map" aria-pressed={fullScreen} onClick={toggleFullScreen}>
          <svg viewBox="0 0 24 24" aria-hidden="true" className="stroked">
            <path d={fullScreen ? "M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" : "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"} />
          </svg>
        </button>
        {!fullScreen && <button className={threeD ? "tool on" : "tool"} aria-pressed={threeD} onClick={toggleThreeD}>
          3D<span className="visually-hidden"> terrain</span>
        </button>}
        {!fullScreen && "geolocation" in navigator && window.isSecureContext && (
          <button className="tool" aria-label="Show where I am" onClick={showMyLocation}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 3.5 3.8 10.6l7 2.6 2.6 7Z" /></svg>
          </button>
        )}
        {!fullScreen && Math.abs(bearing) > 1 && (
          <button className="tool" aria-label="Turn north up" onClick={() => map && move(map, { bearing: 0 }, 500)}>
            <svg viewBox="0 0 24 24" aria-hidden="true" style={{ transform: `rotate(${-bearing}deg)` }}>
              <path d="M12 2.5 16 12H8Z" /><path className="faint" d="M12 21.5 8 12h8Z" />
            </svg>
          </button>
        )}
      </div>

      <div role="status">
        {locationError && (
          <div className="toast">
            <p>{locationError}</p>
            <button onClick={() => setLocationError(null)}>Close</button>
          </div>
        )}
      </div>

      {/* In full screen the dock only comes back to describe a route you tap. */}
      <div className="dock" ref={dockNode} hidden={fullScreen && !spot}>
        {threeD && !filtersOpen && !spot && <Ridge heights={ridge} value={exaggeration} onChange={changeExaggeration} />}

        {spot && !filtersOpen ? (
          <SpotCard spot={spot} selected={selected} onChoose={chooseTrack} onClose={closeSpot} />
        ) : (
          <section className="panel">
            <div className="summary">
              {mode === "atlas" ? (
                <MileCount meters={tracks.length ? totalMeters : 0} year={filters.year} empty={!tracks.length} />
              ) : (
                <HeatLegend max={heat?.max ?? null} />
              )}
              {filtersOpen && filtered && (
                <button className="filter-button clear" onClick={() => setFilters({ sports: new Set(SPORTS.map((sport) => sport.key)), year: null })}>
                  Clear
                </button>
              )}
              <button ref={filterButton} className={filtered && !filtersOpen ? "filter-button active" : "filter-button"} aria-expanded={filtersOpen} aria-controls="filters" onClick={() => setFiltersOpen(!filtersOpen)}>
                {filtersOpen ? "Done" : filtered ? "Filtered" : "Filter"}
              </button>
            </div>

            {filtersOpen && (
              <div className="filters" id="filters">
                {tracks.length > 0 && (
                  <fieldset>
                    <legend>Go to</legend>
                    <div className="chips">
                      {areas.map((area) => (
                        <AreaButton key={area.center.join()} area={area} onChoose={() => goTo(area.bounds)} />
                      ))}
                      {areas.length > 1 && <button onClick={() => goTo(boundsOf(tracks.map((track) => track.line)))}>Everywhere</button>}
                    </div>
                  </fieldset>
                )}
                <fieldset>
                  <legend>Year</legend>
                  <div className="chips">
                    {[null, ...atlas.years].map((year) => (
                      <button key={year ?? "all"} aria-pressed={filters.year === year} onClick={() => setFilters({ ...filters, year })}>
                        {year ?? "All years"}
                      </button>
                    ))}
                  </div>
                </fieldset>
                <fieldset className="sports">
                  <legend><span>Sports</span><span>Unique miles</span></legend>
                  {SPORTS.map((sport) => {
                    // Every sport keeps its numbers, ticked or not, so they can be compared.
                    const only: Filters = { sports: new Set([sport.key]), year: filters.year };
                    const count = atlas.tracks.filter((track) => matches(track, only)).length;
                    return (
                      <label key={sport.key} className="sport">
                        <input
                          type="checkbox"
                          checked={filters.sports.has(sport.key)}
                          onChange={() => {
                            const sports = new Set(filters.sports);
                            if (!sports.delete(sport.key)) sports.add(sport.key);
                            setFilters({ ...filters, sports });
                          }}
                        />
                        <span className="swatch" style={{ background: sport.color }} />
                        <span>
                          {sport.label}
                          <span className="count">{plural(count, "activity", "activities")}</span>
                        </span>
                        <span className="sport-miles">{bySport ? formatMiles(bySport[sport.key].meters) : "…"}</span>
                      </label>
                    );
                  })}
                </fieldset>
                <p className="note">Ground you cover in two sports counts once in the total.</p>
                <div className="filter-actions">
                  {!DEMO && <button onClick={onSignOut}>Sign out</button>}
                </div>
                {DEMO ? (
                  <p className="updated">These are made-up sample routes.</p>
                ) : (
                  atlas.generatedAt && <p className="updated">Updated {dateFormat.format(atlas.generatedAt)}</p>
                )}
              </div>
            )}
          </section>
        )}

        {!fullScreen && <div className="modes" role="group" aria-label="Map type">
          <button aria-pressed={mode === "atlas"} onClick={() => setMode("atlas")}>Atlas</button>
          <button aria-pressed={mode === "heat"} onClick={() => setMode("heat")}>Heatmap</button>
        </div>}
      </div>
    </main>
  );
}

function MileCount({ meters, year, empty }: { meters: number | null; year: number | null; empty: boolean }) {
  if (empty) return <p>Nothing matches this filter</p>;
  if (meters === null) return <p>Counting unique miles</p>;
  return <p><strong>{formatMiles(meters)}</strong> unique miles{year ? ` in ${year}` : ""}</p>;
}

function AreaButton({ area, onChoose }: { area: Area; onChoose: () => void }) {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    if (!DEMO) void nameArea(area).then((found) => current && setName(found));
    return () => void (current = false);
  }, [area]);
  const count = plural(area.count, "activity", "activities");
  return <button onClick={onChoose} aria-label={name ? `${name}, ${count}` : undefined}>{name ?? count}</button>;
}

function HeatLegend({ max }: { max: number | null }) {
  if (max === null) return <p>Counting repeats</p>;
  if (max === 0) return <p>Nothing matches this filter</p>;
  return (
    <div className="legend">
      <span>Once</span>
      <span className="ramp" style={{ background: `linear-gradient(90deg, ${HEAT_COLORS.join(",")})` }} />
      <span>{plural(max, "time", "times")}</span>
    </div>
  );
}

type SpotCardProps = { spot: Spot; selected: Track | null; onChoose: (track: Track) => void; onClose: () => void };

function SpotCard({ spot, selected, onChoose, onClose }: SpotCardProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  // Takes keyboard and screen reader users to the card, which would otherwise open unannounced.
  useEffect(() => heading.current?.focus({ preventScroll: true }), [spot]);
  const years = [...new Set(spot.tracks.map((track) => track.startedAt.getFullYear()))];
  const list = (tracks: Track[]) => (
    <ul>
      {tracks.map((track) => (
        <li key={track.id}>
          <button aria-pressed={selected?.id === track.id} onClick={() => onChoose(track)}>
            <span className="swatch" style={{ background: sportFor(track.sport)?.color }} />
            <span className="track-name">{track.name}</span>
            <span className="track-miles">{formatMiles(track.meters)} mi</span>
            <span className="track-date">{dateFormat.format(track.startedAt)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
  return (
    <section className="panel spot">
      <div className="summary">
        <h2 ref={heading} tabIndex={-1}>{spot.tracks.length === 1 ? "You’ve been here once" : `You’ve been here ${spot.tracks.length.toLocaleString("en-US")} times`}</h2>
        <button className="filter-button" onClick={onClose}>Close</button>
      </div>
      <div className="visits">
        {spot.tracks.length <= LONG_LIST || years.length === 1
          ? list(spot.tracks)
          : years.map((year) => {
              const visits = spot.tracks.filter((track) => track.startedAt.getFullYear() === year);
              return (
                <details key={`${spot.at.join()} ${year}`}>
                  <summary><span>{year}</span><span className="count">{plural(visits.length, "time", "times")}</span></summary>
                  {list(visits)}
                </details>
              );
            })}
      </div>
    </section>
  );
}
