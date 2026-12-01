import { Activity, Gamepad2, Settings } from "lucide-react";
import type { PageId } from "../lib/types";

interface BottomNavProps {
  page: PageId;
  t: (key: string) => string;
  onSelectPage: (page: PageId) => void;
}

const ITEMS: Array<{ id: PageId; labelKey: string; Icon: typeof Gamepad2 }> = [
  { id: "game", labelKey: "nav.game", Icon: Gamepad2 },
  { id: "status", labelKey: "nav.status", Icon: Activity },
  { id: "settings", labelKey: "nav.settings", Icon: Settings },
];

export function BottomNav({ page, t, onSelectPage }: BottomNavProps) {
  return (
    <nav
      aria-label={t("nav.label")}
      className="frosted-bar fixed right-0 bottom-0 left-0 z-30 border-t pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <div className="grid grid-cols-3 gap-1 px-2 py-1.5">
        {ITEMS.map(({ id, labelKey, Icon }) => {
          const active = page === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelectPage(id)}
              aria-current={active ? "page" : undefined}
              className={`flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-semibold transition ${
                active
                  ? "bg-[var(--accent)]/15 text-[var(--accent)]"
                  : "text-[var(--dim)] hover:text-white"
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{t(labelKey)}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
