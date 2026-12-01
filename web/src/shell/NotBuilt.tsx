import { useParams } from 'react-router-dom';
import { Body, EmptyState, PageHead } from '@/ui';

/** Rail items for screens outside this slice (S1). They are in the rail so the shell matches the mocks. */
export default function NotBuilt() {
  const { id } = useParams();
  return <><PageHead title="Not built yet" subtitle={id} /><Body><EmptyState icon="hammer" title="This screen is not in the first slice">It is in the rail so the navigation matches the design. It has no route on the server yet.</EmptyState></Body></>;
}
