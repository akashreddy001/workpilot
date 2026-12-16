import { ButtonLink } from "@/components/ui/button";

export default function Home() {
  return (
    <main className="ui-solo text-center">
      <div className="max-w-xl!">
        <span aria-hidden className="mx-auto mb-6 grid size-16 place-items-center rounded-[18px] bg-accent-solid text-3xl font-bold text-accent-fg">W</span>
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
