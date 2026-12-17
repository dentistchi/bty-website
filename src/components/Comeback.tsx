"use client";

import { useEffect, useState, useCallback } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  getLastVisit,
  setLastVisit,
  shouldShowComeback,
} from "@/lib/utils";
import { getStoredToken } from "@/lib/auth-client";
import { cn } from "@/lib/utils";
import { useAuth } from "@/contexts/AuthContext";
import { getMessages } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n";
import { BTY_SHELL_DESTINATION_EVENT } from "@/domain/teams/btyDestination";
import { parseAnnouncementFromSearch } from "@/domain/teams/announcementTarget";
import { parseSavedCaptureFromSearch } from "@/domain/push/savedPushTarget";

async function recordBounceBack() {
  const token = getStoredToken();
  if (!token) return;
  try {
    await fetch("/api/journey/bounce-back", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      credentials: "include",
    });
  } catch {
    // ignore
  }
}

function localeFromPath(pathname: string): Locale {
  const seg = pathname.split("/").filter(Boolean)[0];
  return seg === "ko" ? "ko" : "en";
}

/**
 * Comeback (3+ days away) — docs/JOURNEY_COMEBACK_UX_SPEC.md
 * POST /api/journey/bounce-back only on "Resume Journey", not on dismiss.
 */
/**
 * Params that mean "the user asked for a SPECIFIC place" (Slice 3.2L-R11.4E-R1).
 *
 * Captured from the URL during the first render, because the app shell consumes and strips
 * these in an effect — by the time Comeback's own effect runs they can already be gone.
 */
const EXPLICIT_TARGET_PARAMS = [
  "assignment",
  "entry",
  "draft",
  "event",
  "followup",
  "review",
  "fieldAction",
  "fieldActionAssignment",
  "fieldActionContract",
  "actionReview",
] as const;

/**
 * Params that carry a POSTPONED destination. A gate in front of the app — consent, onboarding —
 * redirects to itself and folds the original URL in here, so the target survives the trip but
 * stops being a top-level param. Measured live on staging: an entry to the draft review became
 * `/en/legal/accept?return=%2Fen%2Fapp%3F…draft%3D…`, and the prompt opened over the gate.
 */
const DEFERRED_TARGET_PARAMS = ["return", "next"] as const;

function hasExplicitTarget(search: string, depth = 0): boolean {
  try {
    const sp = new URLSearchParams(search);
    if (parseAnnouncementFromSearch(search) || parseSavedCaptureFromSearch(search)) return true;
    if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sp.get("notification") ?? "")) return true;
    if (EXPLICIT_TARGET_PARAMS.some((k) => (sp.get(k) ?? "").trim().length > 0)) return true;
    if (["my-learning", "reflections"].includes(sp.get("view") ?? "")) return true;
    if (depth > 0) return false;
    return DEFERRED_TARGET_PARAMS.some((k) => {
      const deferred = (sp.get(k) ?? "").trim();
      const q = deferred.indexOf("?");
      return q >= 0 && hasExplicitTarget(deferred.slice(q + 1), depth + 1);
    });
  } catch {
    return false;
  }
}

export function Comeback() {
  const pathname = usePathname() ?? "";
  /**
   * AN EXPLICIT LINK OUTRANKS AN IMPLICIT RESUME PROMPT (Slice 3.2L-R11.4E-R1).
   *
   * This modal is rendered by the locale layout on every page, covers the screen, and its
   * primary action now opens the current Today. It previously opened the last unlocked
   * train day, which sent returning app users into the legacy training screen. Even with
   * the corrected Today destination, opening a specific deep link must not hand the screen
   * to a prompt that leads somewhere else.
   *
   * Resume is still right when someone simply returns to the app. It is not right when they
   * followed a link to a particular place, so the prompt stands down for that visit only.
   * Read in a lazy initializer so it beats the shell's param cleanup, which is an effect.
   */
  const [arrivedWithTarget, setArrivedWithTarget] = useState(() =>
    typeof window === "undefined" ? false : hasExplicitTarget(window.location.search),
  );
  const router = useRouter();
  const { user, loading } = useAuth();
  const [show, setShow] = useState(false);
  const [mounted, setMounted] = useState(false);

  const locale = localeFromPath(pathname);
  const t = getMessages(locale).uxPhase1Stub;

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    const followDestination = () => {
      if (!hasExplicitTarget(window.location.search)) return;
      setArrivedWithTarget(true);
      setShow(false);
    };
    // The mounted shell consumes its query synchronously in a regular listener.
    window.addEventListener(BTY_SHELL_DESTINATION_EVENT, followDestination, true);
    return () => window.removeEventListener(BTY_SHELL_DESTINATION_EVENT, followDestination, true);
  }, []);

  useEffect(() => {
    if (!mounted || typeof window === "undefined") return;
    if (loading) return;
    if (!user) return;
    if (pathname.includes("/login") || pathname.includes("/auth/")) return;
    if (arrivedWithTarget) return;

    const last = getLastVisit();
    const now = Date.now();

    if (last === null) {
      setLastVisit(now);
      return;
    }

    if (shouldShowComeback()) {
      setShow(true);
    }
    setLastVisit(now);
  }, [mounted, loading, user, pathname, arrivedWithTarget]);

  const dismiss = useCallback(() => {
    setShow(false);
  }, []);

  const onResumeJourney = useCallback(async () => {
    await recordBounceBack();
    dismiss();
    // Return to the current product, independent of legacy 28-day progress.
    const target = `/${locale}/app?tab=today`;
    if (pathname === `/${locale}/app` || pathname === `/${locale}/app/`) {
      // A router push changes the query but does not re-select an already mounted
      // shell's tab. Use the shell's existing destination interpreter instead.
      window.history.replaceState(window.history.state, "", target);
      window.dispatchEvent(new Event(BTY_SHELL_DESTINATION_EVENT));
      return;
    }
    router.push(target);
  }, [dismiss, router, locale, pathname]);

  const onNotNow = useCallback(() => {
    dismiss();
  }, [dismiss]);

  if (!show) return null;

  return (
    <div
      role="dialog"
      aria-labelledby="comeback-title"
      aria-modal="true"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-bty-text/25 p-4 backdrop-blur-sm"
      onClick={onNotNow}
    >
      <div
        className={cn(
          "w-full max-w-md rounded-2xl border border-bty-border bg-bty-surface p-6 shadow-lg sm:p-8",
          "animate-fadeIn"
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="comeback-title" className="text-lg font-semibold text-bty-text">
          {t.comebackTitle}
        </h2>
        <p className="mt-3 text-sm leading-relaxed text-bty-secondary">{t.comebackBody}</p>
        <button
          type="button"
          onClick={onResumeJourney}
          className={cn(
            "mt-6 w-full rounded-xl py-3 text-sm font-medium text-white transition-colors",
            "bg-bty-steel hover:bg-bty-navy focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bty-steel focus-visible:ring-offset-2"
          )}
        >
          {t.comebackResumeJourneyCta}
        </button>
        <button
          type="button"
          onClick={onNotNow}
          className="mt-3 w-full rounded-xl border border-bty-border bg-transparent py-2.5 text-sm text-bty-secondary transition-colors hover:bg-bty-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bty-steel focus-visible:ring-offset-2"
        >
          {t.comebackNotNowCta}
        </button>
      </div>
    </div>
  );
}
