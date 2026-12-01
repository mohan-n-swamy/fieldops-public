import { Badge } from './ds';
import { stateLabel, stateTone } from './aliases';

/** An integer state code shown as its alias. Always pass the code from the API (never a word). */
export function StateBadge({ code, dot = true }: { code: number; dot?: boolean }) {
  return <Badge tone={stateTone(code)} dot={dot}>{stateLabel(code)}</Badge>;
}
