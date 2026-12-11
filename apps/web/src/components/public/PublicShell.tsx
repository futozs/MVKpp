import Link from "next/link";
import type { ReactNode } from "react";

/**
 * A nyilvános (szerveren renderelt) oldalak kerete. A gyökér-elrendezés a teljes
 * képernyős apphoz készült (a body nem görget), ezért itt saját görgető réteg van.
 */
export function PublicShell({ children, appHref, appLabel }: { children: ReactNode; appHref: string; appLabel: string }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-color:hsl(var(--border))_transparent] selection:bg-primary/30">
      <header className="sticky top-0 z-10 border-b border-border/70 bg-background/90 pt-[env(safe-area-inset-top)] backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between gap-3 px-4 sm:px-6">
          <Link
            href="/"
            className="rounded-md text-base font-extrabold tracking-tight text-foreground outline-hidden transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
          >
            MVK<span className="text-primary">++</span>
          </Link>
          <Link
            href={appHref}
            className="inline-flex h-9 items-center rounded-lg bg-primary px-3.5 text-sm font-semibold text-primary-foreground shadow-sm outline-hidden transition-[filter,transform,translate,scale,rotate] hover:brightness-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background active:scale-[0.97]"
          >
            {appLabel}
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 pb-16 pt-8 sm:px-6 sm:pt-12">{children}</main>
      <footer className="mx-auto max-w-3xl border-t border-border/70 px-4 pb-[calc(2rem+env(safe-area-inset-bottom))] pt-6 text-xs leading-relaxed text-muted-foreground sm:px-6">
        Az MVK menetrendje és a járművek élő helyzete alapján. Nem hivatalos oldal, az MVK++ része.
      </footer>
    </div>
  );
}

/** Szakaszcím: a szakaszok között több hely van, mint a cím és a tartalma között. */
export function SectionTitle({ id, children, aside }: { id?: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-3 mt-12 flex items-baseline justify-between gap-3">
      <h2 id={id} className="scroll-mt-20 text-lg font-bold tracking-tight">
        {children}
      </h2>
      {aside ? <div className="shrink-0 text-xs text-muted-foreground">{aside}</div> : null}
    </div>
  );
}
