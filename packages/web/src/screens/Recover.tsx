import { useParams } from 'react-router';
import { Enrollment } from './Enrollment';
export function Recover() { const { token } = useParams(); return <Enrollment key={token} kind="recover" token={token} />; }
