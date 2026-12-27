import { useId } from "react";
import { MAX_EXAGGERATION, MIN_EXAGGERATION } from "./map";

const WIDTH = 320;
const HEIGHT = 56;

type Props = { heights: number[] | null; value: number; onChange: (value: number) => void };

/**
 * The terrain slider. Behind the track is the real skyline across the middle of
 * the screen, which rises and falls with the setting.
 */
export function Ridge({ heights, value, onChange }: Props) {
  const id = useId();
  const low = heights ? Math.min(...heights) : 0;
  const relief = heights ? Math.max(...heights) - low : 0;
  // Gentle country should look gentle: full height needs about 1,000 ft of relief.
  const scale = ((HEIGHT - 6) / Math.max(relief, 300)) * (value / MAX_EXAGGERATION);
  const points = (heights ?? [0, 0]).map(
    (height, index, all) => `${((index / (all.length - 1)) * WIDTH).toFixed(1)},${(HEIGHT - 4 - (height - low) * scale).toFixed(1)}`,
  );

  return (
    <div className="ridge">
      <div className="ridge-text">
        <label htmlFor={id}>Terrain height</label>
        <output htmlFor={id}>{value === 1 ? "True to life" : `${value.toFixed(1)} times`}</output>
      </div>
      <div className="ridge-control">
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">
          <polygon points={`0,${HEIGHT} ${points.join(" ")} ${WIDTH},${HEIGHT}`} />
          <polyline points={points.join(" ")} />
        </svg>
        <input
          id={id}
          type="range"
          min={MIN_EXAGGERATION}
          max={MAX_EXAGGERATION}
          step={0.1}
          value={value}
          aria-valuetext={`${value.toFixed(1)} times real height`}
          onChange={(event) => onChange(Number(event.target.value))}
        />
      </div>
    </div>
  );
}
