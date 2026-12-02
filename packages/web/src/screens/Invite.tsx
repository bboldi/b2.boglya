import { useParams } from 'react-router';
import { Enrollment } from './Enrollment';
export function Invite() { const { token } = useParams(); return <Enrollment key={token} kind="invite" token={token} />; }
