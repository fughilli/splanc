/** Compare RGB relative to visible light so sparse effects can match a cycle too. */
export function thumbnailDifference(a: ImageData, b: ImageData): number {
  let difference = 0;
  let light = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    for (let channel = i; channel < i + 3; channel++) {
      const x = a.data[channel]!;
      const y = b.data[channel]!;
      difference += Math.abs(x - y);
      light += Math.max(x, y);
    }
  }
  return light ? difference / light : 0;
}

/** Check three samples and the direction through them. A breathing effect
 * passes its starting brightness twice, but only one pass ends the cycle. */
export function repeatsThumbnailStart(frames: ImageData[], current: ImageData, travelled: number): boolean {
  const first = frames[0]!;
  const third = frames[2]!;
  const preceding = frames.at(-2)!;
  const tolerance = Math.min(0.035, travelled * 0.12);
  if (thumbnailDifference(third, current) > tolerance ||
    thumbnailDifference(first, preceding) > tolerance ||
    thumbnailDifference(frames[1]!, frames.at(-1)!) > tolerance) return false;

  let dot = 0;
  let startEnergy = 0;
  let endEnergy = 0;
  for (let i = 0; i < first.data.length; i += 4) {
    for (let channel = i; channel < i + 3; channel++) {
      const start = third.data[channel]! - first.data[channel]!;
      const end = current.data[channel]! - preceding.data[channel]!;
      dot += start * end;
      startEnergy += start * start;
      endEnergy += end * end;
    }
  }
  return dot > 0.5 * Math.sqrt(startEnergy * endEnergy);
}

/** Fade the tail onto the opening frames in place. The frame after the fade
 * is the next opening frame, so the wrap itself stays in sequence. */
export function blendThumbnailFrame(tail: ImageData, head: ImageData, fraction: number): void {
  const mix = fraction * fraction * (3 - 2 * fraction);
  for (let i = 0; i < tail.data.length; i++) {
    tail.data[i] = tail.data[i]! + (head.data[i]! - tail.data[i]!) * mix;
  }
}
