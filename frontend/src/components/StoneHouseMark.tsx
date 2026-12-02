/**
 * The Stone House mark, inline so it follows the theme: the house is drawn in the current ink colour on a
 * transparent ground, and only the threshold keeps the brand terracotta. Same geometry as public/icons.
 */
export function StoneHouseMark({ size = 32, className = '' }: { size?: number; className?: string }) {
  return <svg className={`stone-house-mark${className ? ' ' + className : ''}`} viewBox="4 2.5 120 120" width={size} height={size} aria-hidden="true">
    <path className="stone-house-mark-house" d={HOUSE} />
    <path className="stone-house-mark-door" d={THRESHOLD} />
  </svg>;
}

const HOUSE = 'M19.6 98.4Q17 98.4 17 95.8V55.2Q17 52.8 19.1 51.5L58.9 26.6Q61.1 25.2 62.9 25.2H65.1Q66.9 25.2 69.1 26.6L108.9 51.5Q111 52.8 111 55.2V95.8Q111 98.4 108.4 98.4H83Q82.1 98.4 81.4 97.9L77.5 94.9Q76.4 94.1 76.4 92.8V75.6Q76.4 74.8 77.1 74.3L84 69.4Q85 68.7 85 69.9V81.8L97.6 85.4V61.7L64 40.8 30.4 61.7V85.4L43 81.8V69.9Q43 68.7 44 69.4L50.9 74.3Q51.6 74.8 51.6 75.6V92.8Q51.6 94.1 50.5 94.9L46.6 97.9Q45.9 98.4 45 98.4Z';
const THRESHOLD = 'M51.5 99.6Q50.8 99.6 51.1 98.9L55.8 89Q56.2 88.2 57.1 88.2H70.9Q71.8 88.2 72.2 89L76.9 98.9Q77.2 99.6 76.5 99.6Z';
