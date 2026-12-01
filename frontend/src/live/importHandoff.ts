/** One file carried from the HouseBot chat to the timetable import page. In memory only, dropped once used or on logout. */
let held: { file: File; at: number } | null = null;
const TTL = 5 * 60_000;

if (typeof window !== 'undefined') window.addEventListener('stonehouse-session-expired', () => { held = null; });

export function handOffTimetableFile(file: File) {
  held = { file, at: Date.now() };
}

/** Read without clearing, so a double-invoked state initializer sees the same file; call `releaseTimetableFile` after mount. */
export function peekTimetableFile(): File | null {
  return held && Date.now() - held.at < TTL ? held.file : null;
}

export function releaseTimetableFile() {
  held = null;
}
