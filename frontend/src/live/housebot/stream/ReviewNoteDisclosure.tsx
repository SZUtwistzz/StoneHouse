import { Disclosure } from '../../../components/ui';
import type { ReviewNote } from './types';
import './stream.css';

/**
 * What was checked before a delivery went out, folded under it in one muted line. It never blocks reading:
 * closed by default, and opening it only adds a short list below.
 */
export function ReviewNoteDisclosure({ note }: { note: ReviewNote }) {
  if (!note.items.length) return null;
  return <Disclosure className="hb-review-note" summary={note.summary}>
    <ul className="hb-review-list">
      {note.items.map((item, i) => <li key={i}>{item}</li>)}
    </ul>
  </Disclosure>;
}
