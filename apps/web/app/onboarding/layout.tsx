import { AppShell } from '../_shell/app-shell';
import { requireWorkspace } from '../autoqa-server';

// Suscripción inactiva va a /billing. Todo lo que cuelga de este layout
// pasa por WorkspaceGuard en la API, que la rechaza igual.
export default async function OnboardingLayout({ children }: { children: React.ReactNode }) {
  const account = await requireWorkspace();
  return <AppShell account={account ?? undefined}>{children}</AppShell>;
}
