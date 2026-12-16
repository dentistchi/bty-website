"use client";

import { resetPushClientForLogout } from "@/lib/native/pushNotifications";
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { clearAllDeviceDrafts } from "@/lib/bty/foundry/device-draft-store";

/**
 * A Sign out link that also ends this device's unfinished learner drafts (Slice R4-R5C4A-R2).
 *
 * Two sign-out affordances reach `/bty/logout` as ordinary links. Middleware forwards them to
 * the central server logout, which revokes the device binding before expiring the session.
 * This component also clears private unfinished drafts and stops the local notification SDK;
 * neither client cleanup replaces server authorization or changes ordinary link behaviour.
 *
 * IT IS STILL A LINK, AND THAT IS THE POINT.
 * ------------------------------------------
 * `preventDefault` is never called and navigation is never re-implemented. The handler does one
 * synchronous thing and returns, and the browser then follows the href exactly as it always did:
 * same destination, same middleware, same accessibility, same keyboard behaviour, and modified
 * clicks (cmd/ctrl/shift/middle) keep opening a new tab or window as before.
 *
 * WHY EVERY CLICK PURGES, INCLUDING A MODIFIED ONE. There is no navigation to intercept, so
 * there is nothing to branch on. A cmd-click opens the logout route in a new tab, which clears
 * the session cookies for the whole browser — the person signed out either way, and localStorage
 * is shared across tabs of one origin. Purging on every click is therefore both simpler and more
 * truthful than guessing which clicks "really" meant it.
 *
 * The purge is best-effort by construction (see `device-draft-store`), so a browser that refuses
 * storage still signs out normally. Nothing here can block or delay a logout.
 */
export default function PrivacyAwareLogoutLink({
  href,
  className,
  style,
  children,
}: {
  href: string;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      className={className}
      style={style}
      data-testid="privacy-aware-logout"
      onClick={() => {
        // The server logout route revokes delivery; SDK cleanup does not intercept this link.
        void resetPushClientForLogout();
        clearAllDeviceDrafts();
      }}
    >
      {children}
    </Link>
  );
}
