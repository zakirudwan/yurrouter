// Port concept of filter::smart_truncate (rtk/src/core/filter.rs).
// Keep HEAD + TAIL lines, replace middle with "... +N lines truncated".
// Baris error di tengah dipertahankan (maks 20) supaya truncasi blob
// besar tidak membuang satu-satunya baris diagnostiknya.
import { SMART_TRUNCATE_HEAD, SMART_TRUNCATE_TAIL, SMART_TRUNCATE_MIN_LINES } from "../constants.js";

const SEVERITY_RE = /(error|failed|failure|exception|traceback|fatal|panic|critical|✖)/i;
const MAX_PRESERVED_ERROR_LINES = 20;

export function smartTruncate(input) {
  const lines = input.split("\n");
  if (lines.length < SMART_TRUNCATE_MIN_LINES) return input;

  const head = lines.slice(0, SMART_TRUNCATE_HEAD);
  const tail = lines.slice(lines.length - SMART_TRUNCATE_TAIL);
  const middle = lines.slice(head.length, lines.length - tail.length);
  const preserved = middle
    .filter((line) => line.trim() && SEVERITY_RE.test(line.slice(0, 512)))
    .slice(0, MAX_PRESERVED_ERROR_LINES);
  const cut = middle.length - preserved.length;
  return [...head, `... +${cut} lines truncated`, ...preserved, ...tail].join("\n");
}

smartTruncate.filterName = "smart-truncate";
