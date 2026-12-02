import { useSearchParams } from 'react-router';
import { Enrollment } from './Enrollment';
export function Setup() {
  const [params] = useSearchParams();
  return <Enrollment kind="setup" token={params.get('token') ?? ''} />;
}
