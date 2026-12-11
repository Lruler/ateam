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
      <div className="auth-content grid w-full place-items-center px-6 py-12 min-[860px]:flex-1">
        <header className="auth-mobile-brand mb-8 hidden">
          <div className="flex items-center gap-3">
            <Brandmark className="h-8 w-10 shrink-0" />
            <h1 className="text-2xl font-semibold tracking-tight">Ateam</h1>
          </div>
        </header>
        {children}
      </div>
    </main>
  );
}

function BrandPanel(): JSX.Element {
  return (
    <section data-auth-brand className="auth-brand hidden min-[860px]:grid">
      <div className="auth-brand-lockup">
        <Brandmark className="h-8 w-10 shrink-0" />
        <span>Ateam</span>
      </div>
      <div className="auth-brand-scene">
        <div className="auth-brand-sky" aria-hidden="true">
          <span className="auth-brand-orbit" />
          <span className="auth-brand-star auth-brand-star--amber" />
          <span className="auth-brand-star auth-brand-star--blue" />
          <span className="auth-brand-star auth-brand-star--small" />
          <span className="auth-brand-meteor auth-brand-meteor--blue" />
          <span className="auth-brand-meteor auth-brand-meteor--amber" />
        </div>
        <AgentPortraitStage />
      </div>
    </section>
  );
}
