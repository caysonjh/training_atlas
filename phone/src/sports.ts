/** Same keys and colours as the desktop atlas, so a line means the same thing in both. */
export const SPORTS = [
  { key: "road_cycling", label: "Road cycling", color: "#c84e3c" },
  { key: "mountain_biking", label: "Mountain biking", color: "#497b57" },
  { key: "gravel_biking", label: "Gravel biking", color: "#b28747" },
  { key: "running", label: "Running", color: "#2d79a5" },
  { key: "trail_running", label: "Trail running", color: "#8f68b5" },
  { key: "open_water_swimming", label: "Open-water swimming", color: "#c2317f" },
] as const;

export type SportKey = (typeof SPORTS)[number]["key"];

export const sportFor = (key: string) => SPORTS.find((sport) => sport.key === key);
