"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import {
  FileClock,
  FileText,
  GitCompareArrows,
  LayoutDashboard,
  LogOut,
  Menu,
  Network,
  Plus,
  Settings2,
  Waypoints,
  X,
} from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";
import { useAuth } from "@/components/auth/auth-provider";

const overviewHref = "/workspace/connected";
const workspaceItems = [
  { label: "Overview", slug: "overview", href: overviewHref, icon: LayoutDashboard },
  { label: "New Impact Analysis", slug: "analysis", href: `${overviewHref}/analysis`, icon: Plus },
  { label: "Dependency Map", slug: "dependency-map", href: `${overviewHref}/dependency-map`, icon: Network },
  { label: "Impact Reports", slug: "reports", href: `${overviewHref}/reports`, icon: FileText },
  { label: "Scenario Lab", slug: "scenarios", href: `${overviewHref}/scenarios`, icon: GitCompareArrows },
  { label: "Analysis History", slug: "history", href: `${overviewHref}/history`, icon: FileClock },
];
const manageItems = [
  { label: "Connections", slug: "connections", href: `${overviewHref}/connections`, icon: Waypoints },
  { label: "Settings", slug: "settings", href: `${overviewHref}/settings`, icon: Settings2 },
];
const allItems = [...workspaceItems, ...manageItems];

function activeSlug(pathname: string) {
  if (pathname === overviewHref || pathname === `${overviewHref}/`) return "overview";
  const section = pathname.split("/").filter(Boolean).at(-1) ?? "overview";
  return allItems.some((item) => item.slug === section) ? section : "overview";
}

export function NexusShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, logout } = useAuth();
  const active = activeSlug(pathname);
  const currentItem = allItems.find((item) => item.slug === active) ?? workspaceItems[0];
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const closeNavigation = () => setMobileNavigationOpen(false);

  const displayName = user?.name?.trim() || user?.email || "Y workspace";
  const displayEmail = user?.email || "Signed in";
  const avatarInitial = (user?.name?.trim()?.[0] || user?.email?.[0] || "Y").toUpperCase();

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await logout();
      router.replace("/signin");
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <div className={styles.appShell}>
      {mobileNavigationOpen && <button className={styles.mobileScrim} aria-label="Close navigation" onClick={closeNavigation} />}

      <aside className={`${styles.sidebar} ${mobileNavigationOpen ? styles.sidebarOpen : ""}`} aria-label="Workspace navigation">
        <Link className={styles.brand} href="/" aria-label="Mnema Nexus home" onClick={closeNavigation}>
          <span className={styles.brandMark}><Image src="/y-logo.svg" alt="" width={23} height={19} /></span>
          <span className={styles.brandText}><strong>Mnema Nexus</strong><small>CHANGE INTELLIGENCE</small></span>
        </Link>

        <div className={styles.workspacePicker} aria-label="Current workspace">
          <span className={styles.workspaceGlyph}>Y</span>
          <span className={styles.workspaceIdentity}><strong>Y workspace</strong><small>Workspace</small></span>
        </div>

        <nav className={styles.navigation} aria-label="Main navigation">
          <p className={styles.navLabel}>WORKSPACE</p>
          <div className={styles.navGroup}>
            {workspaceItems.map(({ label, slug, href, icon: Icon }) => (
              <Link className={`${styles.navItem} ${active === slug ? styles.navItemActive : ""}`} href={href} key={slug} aria-current={active === slug ? "page" : undefined} onClick={closeNavigation}>
                <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
                <span>{label}</span>
              </Link>
            ))}
          </div>

          <p className={`${styles.navLabel} ${styles.navLabelSecondary}`}>MANAGE</p>
          <div className={styles.navGroup}>
            {manageItems.map(({ label, slug, href, icon: Icon }) => (
              <Link className={`${styles.navItem} ${active === slug ? styles.navItemActive : ""}`} href={href} key={slug} aria-current={active === slug ? "page" : undefined} onClick={closeNavigation}>
                <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
                <span>{label}</span>
              </Link>
            ))}
          </div>
        </nav>

        <div className={styles.sidebarBottom}>
          <Link className={styles.connectionMini} href={`${overviewHref}/connections`} onClick={closeNavigation}>
            <span className={styles.connectionMiniIcon}><Waypoints size={13} aria-hidden="true" /></span>
            <span><strong>Mnema connection</strong><small>Not connected</small></span>
            <span className={styles.connectionMiniDot} />
          </Link>
          <Link className={styles.profileButton} href={`${overviewHref}/settings#account`} onClick={closeNavigation}>
            <span className={styles.avatar}>
              {user?.avatarUrl ? (
                <img src={user.avatarUrl} alt="" referrerPolicy="no-referrer" className={styles.avatarImage} />
              ) : (
                avatarInitial
              )}
            </span>
            <span className={styles.profileText}><strong>{displayName}</strong><small>{displayEmail}</small></span>
            <Settings2 size={14} className={styles.profileHelp} aria-hidden="true" />
          </Link>
          <button
            type="button"
            className={styles.signOutButton}
            onClick={() => void handleSignOut()}
            disabled={signingOut}
          >
            <LogOut size={14} aria-hidden="true" />
            <span>{signingOut ? "Signing out…" : "Sign out"}</span>
          </button>
        </div>
      </aside>

      <div className={styles.mainColumn}>
        <header className={styles.topbar}>
          <div className={styles.topbarLeading}>
            <button className={styles.mobileMenuButton} aria-label={mobileNavigationOpen ? "Close navigation" : "Open navigation"} onClick={() => setMobileNavigationOpen((open) => !open)}>
              {mobileNavigationOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
            </button>
            <div className={styles.breadcrumbs}>
              <Link href={overviewHref}>Nexus</Link><span className={styles.breadcrumbSlash}>/</span><strong>{currentItem.label}</strong>
            </div>
          </div>
          <div className={styles.topbarActions}>
            <Link className={styles.topbarProfile} href={`${overviewHref}/settings#account`} aria-label="Account settings">
              {user?.avatarUrl ? (
                <img src={user.avatarUrl} alt="" referrerPolicy="no-referrer" className={styles.avatarImage} />
              ) : (
                avatarInitial
              )}
            </Link>
          </div>
        </header>
        <div className={styles.routeContent}>{children}</div>
      </div>
    </div>
  );
}
