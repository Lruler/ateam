import type { ReactNode } from "react";
import { AgentPortraitStage } from "./agent-portrait-stage";
import { Brandmark } from "./brandmark";

/** Shared by sign-in and initial profile setup. */
export function AuthSplitLayout({ children }: { children: ReactNode }): JSX.Element {
  return (
    <main
      className="auth-layout flex h-screen w-screen overflow-y-auto bg-bg-base text-text-primary"
      style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
    >
      <BrandPanel />
      <div className="auth-content grid w-full place-items-center px-6 py-12">
        <header className="auth-mobile-brand mb-8 hidden">
          <div className="auth-brand-lockup">
            <Brandmark className="size-8 shrink-0" />
            <span>Ateam</span>
          </div>
        </header>
        {children}
      </div>
    </main>
  );
}

function BrandPanel(): JSX.Element {
  return (
    <section data-auth-brand className="auth-brand">
      <div className="auth-brand-lockup">
        <Brandmark className="size-9 shrink-0" />
        <span>Ateam</span>
      </div>
      <div className="auth-brand-scene">
        <AgentPortraitStage />
      </div>
    </section>
  );
}
