/** The pinned studio header; see ./notes.md */
import Link from "next/link";

export interface StudioHeaderProps {
  /** `${siteName} — studio`. */
  title: string;
  /** Shown as "Signed in as …" only when non-null (the owner view). */
  ownerWebId: string | null;
  /** Owner or not-owner: whoever has a session to end. */
  canSignOut: boolean;
  onSignOut: () => void;
}

export default function StudioHeader({
  title,
  ownerWebId,
  canSignOut,
  onSignOut,
}: StudioHeaderProps) {
  return (
    <header className="sticky top-0 z-10 border-b border-hairline bg-bg">
      <div className="mx-auto flex max-w-2xl items-center justify-between gap-4 px-4 py-3 sm:px-8">
        <div className="min-w-0">
          <h1 className="text-2xl">{title}</h1>
          {ownerWebId !== null && (
            <p className="truncate text-muted-foreground">{`Signed in as ${ownerWebId}.`}</p>
          )}
        </div>
        {canSignOut && (
          <div className="flex shrink-0 items-center gap-2">
            <Link
              href="/studio"
              className="shrink-0 cursor-pointer whitespace-nowrap border border-hairline bg-surface px-4 py-2 hover:bg-hairline"
            >
              {"Trips"}
            </Link>
            <Link
              href="/studio/settings"
              className="shrink-0 cursor-pointer whitespace-nowrap border border-hairline bg-surface px-4 py-2 hover:bg-hairline"
            >
              {"Privacy"}
            </Link>
            <button
              type="button"
              onClick={onSignOut}
              className="shrink-0 cursor-pointer whitespace-nowrap border border-hairline bg-surface px-4 py-2 hover:bg-hairline"
            >
              {"Sign out"}
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
