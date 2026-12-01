import { Component, type ErrorInfo, type ReactNode } from "react";
import { translate } from "../lib/i18n";
import type { Language } from "../lib/types";

interface ErrorBoundaryProps {
  language: Language;
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[ui] render error:", error, info);
  }

  render() {
    if (this.state.hasError) {
      const { language } = this.props;
      return (
        <div className="mx-auto mt-16 max-w-md px-4">
          <div className="editorial-card p-6 text-center">
            <h2 className="font-display text-2xl text-[var(--accent)]">
              {translate(language, "error.boundaryTitle")}
            </h2>
            <p className="mt-2 text-sm text-[var(--dim)]">
              {translate(language, "error.boundaryBody")}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-5 inline-flex min-h-11 items-center justify-center rounded-full bg-[var(--accent)] px-6 text-sm font-bold text-[var(--accent-contrast)] transition hover:bg-[var(--accent-deep)]"
            >
              {translate(language, "error.reload")}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
