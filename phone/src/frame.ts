/** Space around the middle of the map, in pixels, that something has to fit into. */
export type Frame = { left: number; right: number; top: number; bottom: number };

/**
 * How large, and how far from the middle, a flat box can be drawn on a tilted
 * map and still fit the frame. Tilting squashes height much more than width and
 * makes the near side larger, which fitting it as if seen from above ignores.
 *
 * `width` and `height` are the size of the box at scale 1, `distance` is how far
 * the camera is from the middle in pixels, and x and y are where the middle of
 * the map should be from the middle of the box, at scale 1, with y pointing away.
 */
export function frameTilted(width: number, height: number, frame: Frame, pitch: number, distance: number) {
  const sin = Math.sin((pitch * Math.PI) / 180);
  const cos = Math.cos((pitch * Math.PI) / 180);
  const near = (y: number) => distance / (distance + y * sin);
  const across = frame.left + frame.right;

  /** Where the box ends up at this scale once centred in the frame, or null if it is too big. */
  const place = (scale: number) => {
    const halfHeight = (height * scale) / 2;
    const spread = (y: number) => ({ far: (y + halfHeight) * cos * near(y + halfHeight), close: (y - halfHeight) * cos * near(y - halfHeight) });
    // Slide the box away from the camera until its near edge sits on the bottom of the frame or it is centred.
    let low = halfHeight - (distance * 0.9) / Math.max(sin, 1e-6);
    let high = halfHeight + distance * 4;
    for (let i = 0; i < 50; i++) {
      const y = (low + high) / 2;
      const { far, close } = spread(y);
      if (far + close < frame.top - frame.bottom) low = y;
      else high = y;
    }
    const y = (low + high) / 2;
    const { far, close } = spread(y);
    if (far > frame.top + 0.5 || close < -frame.bottom - 0.5) return null;
    const widest = near(y - halfHeight);
    if (width * scale * widest > across) return null;
    return { x: -(frame.right - frame.left) / 2 / widest / scale, y: -y / scale };
  };

  let low = 1e-9;
  let high = 1e9;
  for (let i = 0; i < 80; i++) {
    const scale = Math.sqrt(low * high);
    if (place(scale)) low = scale;
    else high = scale;
  }
  return { scale: low, ...(place(low) ?? { x: 0, y: 0 }) };
}
