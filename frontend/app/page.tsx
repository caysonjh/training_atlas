"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import maplibregl, { GeoJSONSource, Map, StyleSpecification } from "maplibre-gl";
import ActivityCard, { MapActivity } from "./ActivityCard";
import DateFilter from "./DateFilter";
import { ALL_DATES, DateRange, coveragePath, isBackwards, isFiltered, isInRange, rangeParams } from "./dateRange";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";
const MAP_STYLE_URL = process.env.NEXT_PUBLIC_MAP_STYLE_URL || "https://tiles.openfreemap.org/styles/positron";
const PLAIN_MAP_STYLE: StyleSpecification = { version: 8, sources: {}, layers: [] };

const layers = [
  { key: "road_cycling", label: "Road cycling", color: "#c84e3c" },
  { key: "mountain_biking", label: "Mountain biking", color: "#497b57" },
  { key: "gravel_biking", label: "Gravel biking", color: "#b28747" },
  { key: "running", label: "Running", color: "#2d79a5" },
  { key: "trail_running", label: "Trail running", color: "#8f68b5" },
  { key: "open_water_swimming", label: "Open-water swimming", color: "#e67e22" }
];

// Every activity is drawn as its own see-through line, so ground covered again builds up color.
// The lighter layers fill in after a few passes; the darkest one only shows after many.
const heatmapLayers = [
  { id: "heatmap-glow", color: "#f0a05a", width: [4, 8, 14], blur: [3, 6, 10], opacity: 0.1 },
  { id: "heatmap-base", color: "#ec8a3c", width: [1.8, 3, 6], blur: [0.4, 0.8, 1.5], opacity: 0.4 },
  { id: "heatmap-mid", color: "#c4431a", width: [1.8, 3, 6], blur: [0.4, 0.8, 1.5], opacity: 0.12 },
  { id: "heatmap-core", color: "#5c1408", width: [1.5, 2.6, 5], blur: [0.4, 0.8, 1.5], opacity: 0.045 },
];

const byZoom = ([far, middle, near]: number[]): maplibregl.ExpressionSpecification => [
  "interpolate", ["linear"], ["zoom"], 6, far, 12, middle, 16, near,
];

type MapView = "atlas" | "heatmap";
type FeatureCollection = GeoJSON.FeatureCollection;
type Photo = { id: number; image_url: string; caption?: string | null; longitude: number; latitude: number };
type ImportJob = {
  id: number;
  status: "pending" | "running" | "completed" | "failed";
  activities_seen: number;
  activities_imported: number;
  activities_with_new_coverage: number;
  error?: string | null;
};
type StravaStatus = {
  connected: boolean;
  athlete_name?: string | null;
  athlete_id?: number | null;
};
type MapStats = {
  total_unique_distance_meters: number;
};

async function fetchJson<T>(path: string, fallback: T, options?: RequestInit): Promise<T> {
  try {
    const response = await fetch(`${API_URL}${path}`, { credentials: "include", ...options });
    return response.ok ? await response.json() : fallback;
  } catch {
    return fallback;
  }
}

const LINE_HIT_PIXELS = 6;

export default function Home() {
  const mapNode = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<Map | null>(null);
  const markerRefs = useRef<maplibregl.Marker[]>([]);
  const selectedMarkerRef = useRef<maplibregl.Marker | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [coverage, setCoverage] = useState<FeatureCollection>({ type: "FeatureCollection", features: [] });
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [selectedPhoto, setSelectedPhoto] = useState<Photo | null>(null);
  const [visibleLayers, setVisibleLayers] = useState<Record<string, boolean>>(
    Object.fromEntries(layers.map((layer) => [layer.key, true]))
  );
  const [view, setView] = useState<MapView>("atlas");
  const [heatmap, setHeatmap] = useState<FeatureCollection | null>(null);
  const [heatmapStale, setHeatmapStale] = useState(true);
  const [heatmapError, setHeatmapError] = useState(false);
  const [heatmapAttempt, setHeatmapAttempt] = useState(0);
  const [dateRange, setDateRange] = useState<DateRange>(ALL_DATES);
  const [coverageLoading, setCoverageLoading] = useState(true);
  const [coverageError, setCoverageError] = useState<string | null>(null);
  const coverageRequest = useRef<AbortController | null>(null);
  const [activityCard, setActivityCard] = useState<{ activities: MapActivity[] | null; error: string | null } | null>(null);
  const activityRequest = useRef<AbortController | null>(null);
  // Map event handlers outlive a render, so they read the current filters from here.
  const filtersRef = useRef({ dateRange, visibleLayers });
  filtersRef.current = { dateRange, visibleLayers };
  const [photosVisible, setPhotosVisible] = useState(true);
  const [importing, setImporting] = useState(false);
  const [importJob, setImportJob] = useState<ImportJob | null>(null);
  const [stravaStatus, setStravaStatus] = useState<StravaStatus | null>(null);
  const [mapStats, setMapStats] = useState<MapStats | null>(null);
  const [selectedPoint, setSelectedPoint] = useState<{ longitude: number; latitude: number } | null>(null);
  const [caption, setCaption] = useState("");
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [draggingPhoto, setDraggingPhoto] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [connectingStrava, setConnectingStrava] = useState(false);
  const [connectNotice, setConnectNotice] = useState<string | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [photoActionError, setPhotoActionError] = useState<string | null>(null);
  const [movingPhoto, setMovingPhoto] = useState(false);
  const [deletingPhoto, setDeletingPhoto] = useState(false);

  async function loadCoverage() {
    const range = filtersRef.current.dateRange;
    coverageRequest.current?.abort();
    const request = new AbortController();
    coverageRequest.current = request;
    setCoverageLoading(true);
    setCoverageError(null);
    try {
      const response = await fetch(`${API_URL}${coveragePath(range)}`, { credentials: "include", signal: request.signal });
      // Signed out is the normal state before connecting, and has no coverage to show.
      if (!response.ok && response.status !== 401) throw new Error(`Atlas returned ${response.status}`);
      const payload = response.ok ? await response.json() : { type: "FeatureCollection", features: [] };
      if (!request.signal.aborted) setCoverage(payload);
    } catch {
      if (!request.signal.aborted) setCoverageError("Could not load the map for these dates.");
    } finally {
      if (!request.signal.aborted) setCoverageLoading(false);
    }
  }

  useEffect(() => {
    if (isBackwards(dateRange)) return;
    loadCoverage();
  }, [dateRange]);

  function closeActivityCard() {
    activityRequest.current?.abort();
    setActivityCard(null);
  }

  // The card describes what is on the map, so it goes when the filters change.
  useEffect(closeActivityCard, [dateRange, visibleLayers]);

  useEffect(() => {
    async function loadAtlas() {
      const backendReachable = await fetch(`${API_URL}/health`, { credentials: "include" })
        .then((response) => response.ok)
        .catch(() => false);
      setApiError(backendReachable ? null : "Atlas backend is not reachable. Make sure the local backend is running on port 8000.");

      const [photoPayload, latestJob, statusPayload, statsPayload] = await Promise.all([
        fetchJson<Photo[]>("/photos", []),
        fetchJson<ImportJob | null>("/sync/strava/latest", null),
        fetchJson<StravaStatus>("/auth/strava/status", { connected: false }),
        fetchJson<MapStats>("/map/stats", { total_unique_distance_meters: 0 }),
      ]);
      setPhotos(photoPayload);
      if (latestJob) {
        setImportJob(latestJob);
        setImporting(latestJob.status === "pending" || latestJob.status === "running");
      }
      setStravaStatus(statusPayload);
      setMapStats(statsPayload);
    }

    loadAtlas().catch(() => {
      setApiError("Atlas backend is not reachable. Make sure the local backend is running on port 8000.");
      setStravaStatus({ connected: false });
      setMapStats({ total_unique_distance_meters: 0 });
    });
  }, []);

  useEffect(() => {
    if (view !== "heatmap" || !heatmapStale) return;
    let cancelled = false;
    setHeatmapError(false);
    fetchJson<FeatureCollection | null>("/map/heatmap", null).then((payload) => {
      if (cancelled) return;
      if (!payload) {
        setHeatmapError(true);
        return;
      }
      setHeatmap(payload);
      setHeatmapStale(false);
    });
    return () => {
      cancelled = true;
    };
  }, [view, heatmapStale, heatmapAttempt]);

  // Like the atlas, a backwards range leaves the last valid one on the map.
  const heatmapRange = useRef(dateRange);
  if (!isBackwards(dateRange)) heatmapRange.current = dateRange;
  const { from: heatmapFrom, to: heatmapTo } = heatmapRange.current;
  const shownHeatmap = useMemo<FeatureCollection | null>(() => {
    const range = { from: heatmapFrom, to: heatmapTo };
    if (!heatmap || !isFiltered(range)) return heatmap;
    // The heatmap's start times are UTC without a zone suffix.
    const features = heatmap.features.filter((feature) => isInRange(range, new Date(`${feature.properties?.started_at}Z`)));
    return { ...heatmap, features };
  }, [heatmap, heatmapFrom, heatmapTo]);
  const shownActivities = view === "heatmap" ? shownHeatmap : coverageLoading ? null : coverage;

  // Create the map once. Data and visibility are applied by the effects below,
  // so a sync never resets the camera, photo pins or hidden layers.
  useEffect(() => {
    if (!mapNode.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: mapNode.current,
      style: MAP_STYLE_URL,
      center: [-119.5, 39.5],
      zoom: 4,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
    map.on("click", (event) => {
      setSelectedPoint({ longitude: event.lngLat.lng, latitude: event.lngLat.lat });
    });
    map.on("error", (event) => {
      console.error(event.error);
      // Without a style the map never loads, so show the tracks on a plain background instead of nothing.
      if (!map.getStyle()) map.setStyle(PLAIN_MAP_STYLE, { diff: false });
    });
    map.on("load", () => {
      map.addSource("coverage", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      for (const layer of layers) {
        map.addLayer({
          id: layer.key,
          type: "line",
          source: "coverage",
          filter: ["==", ["get", "atlas_type"], layer.key],
          paint: {
            "line-color": layer.color,
            "line-width": 2.5,
            "line-opacity": 0.95,
          },
        });
      }
      map.addSource("heatmap", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      for (const layer of heatmapLayers) {
        map.addLayer({
          id: layer.id,
          type: "line",
          source: "heatmap",
          layout: { visibility: "none" },
          paint: {
            "line-color": layer.color,
            "line-width": byZoom(layer.width),
            "line-blur": byZoom(layer.blur),
            "line-opacity": layer.opacity,
          },
        });
      }
      setMapReady(true);
    });
    mapRef.current = map;
    return () => {
      selectedMarkerRef.current?.remove();
      selectedMarkerRef.current = null;
      map.remove();
      mapRef.current = null;
      setMapReady(false);
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const source = map.getSource("coverage") as GeoJSONSource | undefined;
    source?.setData(coverage);
  }, [coverage, mapReady]);

  useEffect(() => {
    if (!mapReady || !shownHeatmap) return;
    const source = mapRef.current?.getSource("heatmap") as GeoJSONSource | undefined;
    source?.setData(shownHeatmap);
  }, [shownHeatmap, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    for (const layer of layers) {
      const visible = view === "atlas" && visibleLayers[layer.key];
      map.setLayoutProperty(layer.key, "visibility", visible ? "visible" : "none");
    }
    const visibleSports = layers.map((layer) => layer.key).filter((key) => visibleLayers[key]);
    for (const layer of heatmapLayers) {
      map.setFilter(layer.id, ["in", ["get", "atlas_type"], ["literal", visibleSports]]);
      map.setLayoutProperty(layer.id, "visibility", view === "heatmap" ? "visible" : "none");
    }
  }, [view, visibleLayers, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    function lineAt(point: maplibregl.Point) {
      // Hidden layers never match, so this checks only the lines of the current view.
      const lineLayers = [...layers.map((layer) => layer.key), "heatmap-base"].filter((id) => map!.getLayer(id));
      if (!lineLayers.length) return false;
      const hits = map!.queryRenderedFeatures(
        [
          [point.x - LINE_HIT_PIXELS, point.y - LINE_HIT_PIXELS],
          [point.x + LINE_HIT_PIXELS, point.y + LINE_HIT_PIXELS],
        ],
        { layers: lineLayers }
      );
      return hits.length > 0;
    }

    async function showActivities(event: maplibregl.MapMouseEvent) {
      activityRequest.current?.abort();
      if (!lineAt(event.point)) {
        setActivityCard(null);
        return;
      }
      const request = new AbortController();
      activityRequest.current = request;
      setActivityCard({ activities: null, error: null });

      const filters = filtersRef.current;
      const edge = map!.unproject([event.point.x + LINE_HIT_PIXELS * Math.SQRT2, event.point.y]);
      const params = rangeParams(filters.dateRange);
      params.set("longitude", String(event.lngLat.wrap().lng));
      params.set("latitude", String(event.lngLat.lat));
      params.set("radius_meters", String(Math.min(Math.max(event.lngLat.distanceTo(edge), 5), 50000)));
      for (const layer of layers) {
        if (filters.visibleLayers[layer.key]) params.append("atlas_type", layer.key);
      }
      try {
        const response = await fetch(`${API_URL}/map/activities?${params}`, { credentials: "include", signal: request.signal });
        if (!response.ok) throw new Error(`Atlas returned ${response.status}`);
        const activities = await response.json();
        if (!request.signal.aborted) setActivityCard({ activities, error: null });
      } catch {
        if (!request.signal.aborted) setActivityCard({ activities: null, error: "Could not load the activities here." });
      }
    }

    function showPointer(event: maplibregl.MapMouseEvent) {
      map!.getCanvas().style.cursor = lineAt(event.point) ? "pointer" : "";
    }

    map.on("click", showActivities);
    map.on("mousemove", showPointer);
    return () => {
      map.off("click", showActivities);
      map.off("mousemove", showPointer);
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    selectedMarkerRef.current?.remove();
    selectedMarkerRef.current = null;
    if (!selectedPoint) return;

    const element = document.createElement("div");
    element.className = "selected-location-pin";
    element.setAttribute("aria-label", "Selected photo location");
    element.innerHTML = '<span class="selected-location-pin-head"></span><span class="selected-location-pin-tip"></span>';
    selectedMarkerRef.current = new maplibregl.Marker({ element, anchor: "bottom" })
      .setLngLat([selectedPoint.longitude, selectedPoint.latitude])
      .addTo(map);
  }, [selectedPoint]);

  const totalUniqueMiles = ((mapStats?.total_unique_distance_meters ?? 0) / 1609.344).toFixed(1);
  async function connectStrava() {
    if (connectingStrava) return;
    setConnectingStrava(true);
    setConnectError(null);
    setConnectNotice("Contacting the local Atlas backend…");

    const controller = new AbortController();
    const slowTimer = window.setTimeout(() => {
      setConnectNotice("Still working — check that the local backend is running on port 8000.");
    }, 8000);
    const timeoutTimer = window.setTimeout(() => controller.abort(), 75000);

    try {
      const response = await fetch(`${API_URL}/auth/strava/connect`, {
        method: "POST",
        credentials: "include",
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`Atlas returned ${response.status}`);
      }
      const payload = await response.json();
      if (!payload.url) {
        throw new Error("Atlas did not return a Strava authorization URL");
      }
      setConnectNotice("Opening Strava authorization…");
      window.location.assign(payload.url);
    } catch (error) {
      const aborted = error instanceof DOMException && error.name === "AbortError";
      setConnectError(
        aborted
          ? "Strava connection timed out. Check that the local backend is running, then try again."
          : error instanceof Error
            ? error.message
            : "Unable to start Strava connection."
      );
      setConnectNotice(null);
      setConnectingStrava(false);
    } finally {
      window.clearTimeout(slowTimer);
      window.clearTimeout(timeoutTimer);
    }
  }

  async function syncStrava() {
    setImporting(true);
    setApiError(null);
    try {
      const response = await fetch(`${API_URL}/sync/strava`, { method: "POST", credentials: "include" });
      const job = await response.json();
      setImportJob(job);
      if (!response.ok) {
        setImporting(false);
      }
    } catch {
      setImporting(false);
      setApiError("Atlas backend is not reachable. Make sure the local backend is running on port 8000.");
    }
  }

  useEffect(() => {
    if (!importing || !importJob) return;
    const timer = window.setInterval(async () => {
      try {
        const response = await fetch(`${API_URL}/sync/strava/latest`, { credentials: "include" });
        if (!response.ok) return;
        const job = await response.json();
        setImportJob(job);
        if (job.status === "completed" || job.status === "failed") {
          setImporting(false);
          await loadCoverage();
          setMapStats(await fetchJson<MapStats>("/map/stats", { total_unique_distance_meters: 0 }));
          setHeatmapStale(true);
        }
      } catch {
        setImporting(false);
        setApiError("Atlas backend is not reachable. Make sure the local backend is running on port 8000.");
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [importing, importJob?.id]);


  function selectPhotoFile(file: File | null) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setUploadError("Please choose an image file.");
      return;
    }
    setPhotoFile(file);
    setUploadError(null);
  }

  function handlePhotoDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDraggingPhoto(false);
    selectPhotoFile(event.dataTransfer.files?.[0] ?? null);
  }

  async function uploadPhoto() {
    if (!selectedPoint || !photoFile) return;
    setUploading(true);
    setUploadError(null);
    const form = new FormData();
    form.append("longitude", String(selectedPoint.longitude));
    form.append("latitude", String(selectedPoint.latitude));
    form.append("caption", caption);
    form.append("file", photoFile);
    try {
      const response = await fetch(`${API_URL}/photos`, {
        method: "POST",
        body: form,
        credentials: "include",
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(payload?.detail ?? `Atlas returned ${response.status}`);
      }
      const photo = await response.json();
      if (!photo?.image_url || typeof photo.longitude !== "number" || typeof photo.latitude !== "number") {
        throw new Error("Atlas returned an invalid photo marker.");
      }
      setPhotos((current) => [...current, photo]);
      setCaption("");
      setPhotoFile(null);
      if (photoInputRef.current) {
        photoInputRef.current.value = "";
      }
      setSelectedPoint(null);
    } catch (error) {
      setUploadError(
        error instanceof TypeError
          ? "Photo upload failed. Make sure the local backend is running and try again."
          : error instanceof Error
            ? error.message
            : "Photo upload failed. Make sure the local backend is running and try again."
      );
    } finally {
      setUploading(false);
    }
  }

  useEffect(() => {
    if (!mapRef.current) return;
    markerRefs.current.forEach((marker) => marker.remove());
    markerRefs.current = [];
    if (!photosVisible) return;

    for (const photo of photos) {
      const element = document.createElement("button");
      element.className = "photo-pin";
      element.title = photo.caption ?? "Training memory";
      element.addEventListener("click", (event) => {
        event.stopPropagation();
        setSelectedPhoto(photo);
        setPhotoActionError(null);
      });
      const image = document.createElement("img");
      image.src = photo.image_url;
      image.alt = photo.caption ?? "Training memory";
      element.appendChild(image);
      markerRefs.current.push(
        new maplibregl.Marker({ element }).setLngLat([photo.longitude, photo.latitude]).addTo(mapRef.current)
      );
    }
  }, [photos, photosVisible]);

  async function moveSelectedPhoto() {
    if (!selectedPhoto || !selectedPoint) return;
    setMovingPhoto(true);
    setPhotoActionError(null);
    try {
      const response = await fetch(`${API_URL}/photos/${selectedPhoto.id}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ longitude: selectedPoint.longitude, latitude: selectedPoint.latitude }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(payload?.detail ?? `Atlas returned ${response.status}`);
      }
      const updated = await response.json();
      setPhotos((current) => current.map((photo) => (photo.id === updated.id ? updated : photo)));
      setSelectedPhoto(updated);
      setSelectedPoint(null);
    } catch (error) {
      setPhotoActionError(error instanceof Error ? error.message : "Unable to move photo.");
    } finally {
      setMovingPhoto(false);
    }
  }

  async function deleteSelectedPhoto() {
    if (!selectedPhoto) return;
    setDeletingPhoto(true);
    setPhotoActionError(null);
    try {
      const response = await fetch(`${API_URL}/photos/${selectedPhoto.id}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(payload?.detail ?? `Atlas returned ${response.status}`);
      }
      setPhotos((current) => current.filter((photo) => photo.id !== selectedPhoto.id));
      setSelectedPhoto(null);
    } catch (error) {
      setPhotoActionError(error instanceof Error ? error.message : "Unable to delete photo.");
    } finally {
      setDeletingPhoto(false);
    }
  }

  return (
    <main className="atlas-shell">
      <aside className="sidebar">
        <div className="brand">Atlas</div>
        <section>
          <h2>Strava</h2>
          <div className="connection-status">
            <strong>{stravaStatus?.connected ? "Connected" : "Not connected"}</strong>
            {stravaStatus?.athlete_name && <span>{stravaStatus.athlete_name}</span>}
          </div>
        </section>
        <section>
          <h2>Activities</h2>
          {layers.map((layer) => (
            <label key={layer.key} className="toggle-row">
              <span style={{ color: view === "atlas" ? layer.color : "var(--muted)" }}>●</span>
              <span>{layer.label}</span>
              <input
                type="checkbox"
                checked={visibleLayers[layer.key]}
                onChange={() => setVisibleLayers((current) => ({ ...current, [layer.key]: !current[layer.key] }))}
              />
            </label>
          ))}
        </section>
        <DateFilter
          range={dateRange}
          onChange={setDateRange}
          count={
            shownActivities &&
            shownActivities.features.filter((feature) => visibleLayers[feature.properties?.atlas_type]).length
          }
          error={view === "atlas" ? coverageError : heatmapError ? "Could not load the heatmap." : null}
        />
        <section>
          <h2>Photos</h2>
          <label className="toggle-row">
            <span>◉</span>
            <span>Photos</span>
            <input type="checkbox" checked={photosVisible} onChange={() => setPhotosVisible((value) => !value)} />
          </label>
        </section>
        <section>
          <h2>Add memory</h2>
          <div className="memory-form">
            <p>{selectedPoint ? "Location selected — pending pin placed on the map." : "Click the map to choose a location."}</p>
            <input
              ref={photoInputRef}
              className="photo-file-input"
              type="file"
              accept="image/*"
              onChange={(event) => selectPhotoFile(event.target.files?.[0] ?? null)}
            />
            <div
              className={`photo-drop-zone${draggingPhoto ? " dragging" : ""}`}
              onDragEnter={(event) => {
                event.preventDefault();
                setDraggingPhoto(true);
              }}
              onDragOver={(event) => event.preventDefault()}
              onDragLeave={() => setDraggingPhoto(false)}
              onDrop={handlePhotoDrop}
            >
              <button type="button" className="secondary" onClick={() => photoInputRef.current?.click()}>
                Choose photo
              </button>
              <p className="file-selection">
                {photoFile ? photoFile.name : "Drop a photo here or choose one."}
              </p>
            </div>
            <input
              type="text"
              placeholder="Caption"
              value={caption}
              onChange={(event) => setCaption(event.target.value)}
            />
            <button disabled={!selectedPoint || !photoFile || uploading} onClick={uploadPhoto}>
              {uploading ? "Uploading…" : "Add photo"}
            </button>
            {uploadError && <p className="form-error" role="status">{uploadError}</p>}
          </div>
        </section>
        <dl className="stats">
          <div>
            <dt>Unique terrain{isFiltered(dateRange) && " · all dates"}</dt>
            <dd>{totalUniqueMiles} mi</dd>
          </div>
          <div>
            <dt>Photos</dt>
            <dd>{photos.length}</dd>
          </div>
          {importJob && (
            <div>
              <dt>Sync</dt>
              <dd className="import-status">
                {importJob.status === "failed"
                  ? importJob.error ?? "Failed"
                  : `${importJob.activities_imported} new / ${importJob.activities_seen || "…"} scanned`}
              </dd>
            </div>
          )}
        </dl>
      </aside>


      {selectedPhoto && (
        <div className="photo-viewer-backdrop" role="dialog" aria-modal="true" aria-label="Photo memory">
          <div className="photo-viewer">
            <button className="photo-viewer-close" type="button" onClick={() => setSelectedPhoto(null)} aria-label="Close photo viewer">
              ×
            </button>
            <img src={selectedPhoto.image_url} alt={selectedPhoto.caption ?? "Training memory"} />
            <div className="photo-viewer-body">
              <h2>Memory</h2>
              <p>{selectedPhoto.caption || "No caption."}</p>
              <p className="photo-viewer-hint">
                {selectedPoint ? "Selected map pin is ready for moving this photo." : "Click the map to choose a new location before moving."}
              </p>
              {photoActionError && <p className="form-error" role="status">{photoActionError}</p>}
              <div className="photo-viewer-actions">
                <button type="button" onClick={moveSelectedPhoto} disabled={!selectedPoint || movingPhoto || deletingPhoto}>
                  {movingPhoto ? "Moving…" : "Move to selected location"}
                </button>
                <button type="button" className="danger" onClick={deleteSelectedPhoto} disabled={movingPhoto || deletingPhoto}>
                  {deletingPhoto ? "Deleting…" : "Delete photo"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <section className="map-wrap">
        <header className="toolbar">
          <button onClick={syncStrava} disabled={importing || !stravaStatus?.connected}>
            {importing ? "Syncing…" : "Sync Strava"}
          </button>
          {apiError && <p className="connect-feedback error" role="status">{apiError}</p>}
          <div className="connect-action">
            <button className="primary" onClick={connectStrava} disabled={connectingStrava}>
              {connectingStrava ? "Connecting…" : stravaStatus?.connected ? "Reconnect Strava" : "Connect Strava"}
            </button>
            {(connectNotice || connectError) && (
              <p className={connectError ? "connect-feedback error" : "connect-feedback"} role="status" aria-live="polite">
                {connectError ?? connectNotice}
              </p>
            )}
          </div>
        </header>
        <div className="view-switch" role="group" aria-label="Map view">
          <button type="button" aria-pressed={view === "atlas"} onClick={() => setView("atlas")}>
            Atlas
          </button>
          <button type="button" aria-pressed={view === "heatmap"} onClick={() => setView("heatmap")}>
            Heatmap
          </button>
        </div>
        {view === "heatmap" && (
          <div className="heatmap-legend" role="status">
            {heatmapError ? (
              <button type="button" onClick={() => setHeatmapAttempt((attempt) => attempt + 1)}>
                Heatmap didn’t load. Try again
              </button>
            ) : !heatmap || !shownHeatmap ? (
              "Loading your tracks…"
            ) : heatmap.features.length === 0 ? (
              "No saved tracks yet."
            ) : shownHeatmap.features.length === 0 ? (
              "No tracks in these dates."
            ) : (
              <>
                <span>Once</span>
                <span className="heatmap-ramp" aria-hidden="true" />
                <span>Many times</span>
              </>
            )}
          </div>
        )}
        <div ref={mapNode} className="map" />
        {activityCard && <ActivityCard {...activityCard} sports={layers} onClose={closeActivityCard} />}
      </section>
    </main>
  );
}
