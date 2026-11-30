/** The Engram mark: a small engraved rosette. */

const PETALS = [0, 1, 2].map((strand) => {
  const points = Array.from({ length: 121 }, (_, k) => {
    const theta = (k / 120) * Math.PI * 2;
    const radius = 11 + 4.4 * Math.sin(9 * theta + (strand * Math.PI * 2) / 3);
    return `${(radius * Math.cos(theta)).toFixed(2)},${(radius * Math.sin(theta)).toFixed(2)}`;
  });
  return `M${points.join(" ")}Z`;
});

export function Mark({ size = 28 }: { readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="-17 -17 34 34" aria-hidden="true" className="mark">
      {PETALS.map((d) => (
        <path key={d.slice(0, 24)} d={d} />
      ))}
      <circle r="3.4" />
    </svg>
  );
}
