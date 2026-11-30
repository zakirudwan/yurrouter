// Five-color ribbon (plan v3.7): the five sweet pastels, one solid segment
// each — pink, lavender, mint, peach, butter. Used at the top edge of the
// dashboard and the login page. Solid bands only, no gradient.
const SEGMENTS = ["#FFA8C5", "#C4B5FD", "#7ED3A6", "#FFB59E", "#FFD166"];

export default function Ribbon5({ className = "" }) {
  return (
    <div aria-hidden="true" className={`flex w-full shrink-0 ${className}`}>
      {SEGMENTS.map((color) => (
        <div key={color} className="h-1 flex-1" style={{ backgroundColor: color }} />
      ))}
    </div>
  );
}
