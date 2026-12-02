import { useState, type ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
export function TestRouter({ children, initialEntries = ['/home/'] }: { children: ReactNode; initialEntries?: string[] }) {
  const [router] = useState(() => createMemoryRouter([{ path: '*', element: children }], { initialEntries }));
  return <RouterProvider router={router} />;
}
