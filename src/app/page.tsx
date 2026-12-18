import { ButtonLink } from "@/components/ui/button";
import { LogoMark } from "@/components/brand/logo-mark";

export default function Home() {
  return (
    <main className="ui-solo text-center">
      <div className="max-w-xl!">
        <LogoMark size={64} className="mx-auto mb-6 drop-shadow-md" />
        <h1 className="text-[44px] font-bold leading-none tracking-[-0.035em] text-fg">WorkPilot</h1>
        <p className="mt-4 text-lg tracking-[-0.015em] text-muted">Projects and tasks for your whole team, in one place.</p>
        <div className="mt-8 flex justify-center gap-2.5">
          <ButtonLink href="/signup">Get started</ButtonLink>
          <ButtonLink href="/login" variant="secondary">Sign in</ButtonLink>
        </div>
      </div>
    </main>
  );
}
