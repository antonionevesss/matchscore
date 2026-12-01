import { KeyRound } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { Language } from "../lib/types";

interface LoginPageProps {
  language: Language;
  t: (key: string) => string;
  onChangeLanguage: (language: Language) => void;
  onLogin: (pin: string) => Promise<void>;
}

export function LoginPage({ language, t, onChangeLanguage, onLogin }: LoginPageProps) {
  const [pin, setPin] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting || !pin.trim()) return;
    setSubmitting(true);
    try {
      await onLogin(pin.trim());
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-[82dvh] max-w-md flex-col justify-center px-4">
      <div className="mb-3 flex justify-end">
        <label className="inline-flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs text-[var(--dim)]">
          <span>{t("language.label")}</span>
          <select
            id="language-select"
            aria-label={t("language.label")}
            value={language}
            onChange={(e) => onChangeLanguage(e.target.value as Language)}
            className="bg-transparent font-semibold text-white outline-none"
          >
            <option value="en" className="bg-[#171717]">
              {t("language.en")}
            </option>
            <option value="pt-PT" className="bg-[#171717]">
              {t("language.ptPT")}
            </option>
          </select>
        </label>
      </div>

      <form onSubmit={handleSubmit} className="editorial-card p-7 text-center">
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-xl border border-[var(--accent)]/40 bg-[var(--surface-2)] font-display text-2xl text-[var(--accent)]">
          MC
        </div>
        <h2 className="font-display text-3xl text-white">Matchday Control</h2>
        <p className="mt-1.5 text-sm text-[var(--dim)]">{t("login.prompt")}</p>

        <div className="mt-5">
          <input
            id="login-pin"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            placeholder="••••••"
            maxLength={6}
            autoFocus
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 py-3.5 text-center text-2xl font-bold tracking-[0.45em] text-white outline-none transition focus:border-[var(--accent)]"
          />
        </div>

        <button
          id="login-btn"
          type="submit"
          disabled={submitting || !pin.trim()}
          className="mt-4 inline-flex min-h-13 w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-5 text-sm font-bold text-[var(--accent-contrast)] transition hover:bg-[var(--accent-deep)] disabled:opacity-50"
        >
          <KeyRound className="h-4 w-4" />
          <span>{t("login.button")}</span>
        </button>
      </form>
    </div>
  );
}
