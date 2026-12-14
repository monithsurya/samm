"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import {
  ChevronDown,
  FileClock,
  FileText,
  GitCompareArrows,
  LayoutDashboard,
  Menu,
  Network,
  Plus,
  Settings2,
  Waypoints,
} from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";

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
const demoSettingsKey = "mnema-nexus-demo-settings";
type ShellSettings = { workspaceName?: string; profileName?: string };

function activeSlug(pathname: string) {
  if (pathname === overviewHref || pathname === `${overviewHref}/`) return "overview";
  const section = pathname.split("/").filter(Boolean).at(-1) ?? "overview";
  return allItems.some((item) => item.slug === section) ? section : "overview";
}

export function NexusShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const active = activeSlug(pathname);
  const currentItem = allItems.find((item) => item.slug === active) ?? workspaceItems[0];
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [workspaceName, setWorkspaceName] = useState("Nexus workspace");
  const [profileName, setProfileName] = useState("Preview session");

  useEffect(() => {
    const applySettings = (value: ShellSettings) => {
      if (value.workspaceName) setWorkspaceName(value.workspaceName);
      if (value.profileName) setProfileName(value.profileName);
    };
    try {
      const stored = window.localStorage.getItem(demoSettingsKey);
      if (stored) applySettings(JSON.parse(stored) as ShellSettings);
    } catch {
      // Keep the explicit demo defaults if local storage is unavailable.
    }
    const handleUpdate = (event: Event) => applySettings((event as CustomEvent<ShellSettings>).detail ?? {});
    window.addEventListener("nexus-demo-settings-updated", handleUpdate);
    return () => window.removeEventListener("nexus-demo-settings-updated", handleUpdate);
  }, []);

  const closeMenus = () => {
    setWorkspaceMenuOpen(false);
    setProfileMenuOpen(false);
    setMobileNavigationOpen(false);
  };

  return (
    <div className={styles.appShell}>
      {mobileNavigationOpen && (
        <button className={styles.mobileScrim} aria-label="Close navigation" onClick={() => setMobileNavigationOpen(false)} />
      )}

      <aside className={`${styles.sidebar} ${mobileNavigationOpen ? styles.sidebarOpen : ""}`} aria-label="Workspace navigation">
        <Link className={styles.brand} href="/" aria-label="Mnema Nexus home" onClick={closeMenus}>
          <span className={styles.brandMark}><Image src="/y-logo.svg" alt="" width={23} height={19} /></span>
          <span className={styles.brandText}><strong>Mnema Nexus</strong><small>CHANGE INTELLIGENCE</small></span>
        </Link>

        <div className={styles.workspacePickerWrap}>
          <button className={styles.workspacePicker} aria-expanded={workspaceMenuOpen} onClick={() => { setWorkspaceMenuOpen(!workspaceMenuOpen); setProfileMenuOpen(false); }}>
            <span className={styles.workspaceGlyph}>N</span>
            <span className={styles.workspaceIdentity}><strong>{workspaceName}</strong><small>Demo environment</small></span>
            <ChevronDown size={14} aria-hidden="true" />
          </button>
          {workspaceMenuOpen && (
            <div className={styles.sidebarMenu}>
              <span className={styles.menuEyebrow}>ACTIVE WORKSPACE</span>
              <strong>{workspaceName}</strong>
              <small>Illustrative organization · Northstar Systems</small>
              <Link href={`${overviewHref}/settings#general`} onClick={closeMenus}>Workspace settings <Settings2 size={14} aria-hidden="true" /></Link>
            </div>
          )}
        </div>

        <nav className={styles.navigation} aria-label="Main navigation">
          <p className={styles.navLabel}>WORKSPACE</p>
          <div className={styles.navGroup}>
            {workspaceItems.map(({ label, slug, href, icon: Icon }) => (
              <Link
                className={`${styles.navItem} ${active === slug ? styles.navItemActive : ""}`}
                href={href}
                key={slug}
                aria-current={active === slug ? "page" : undefined}
                onClick={closeMenus}
              >
                <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
                <span>{label}</span>
              </Link>
            ))}
          </div>

          <p className={`${styles.navLabel} ${styles.navLabelSecondary}`}>MANAGE</p>
          <div className={styles.navGroup}>
            {manageItems.map(({ label, slug, href, icon: Icon }) => (
              <Link className={`${styles.navItem} ${active === slug ? styles.navItemActive : ""}`} href={href} key={slug} aria-current={active === slug ? "page" : undefined} onClick={closeMenus}>
                <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
                <span>{label}</span>
              </Link>
            ))}
          </div>
        </nav>

        <div className={styles.sidebarBottom}>
          <Link className={styles.connectionMini} href={`${overviewHref}/connections`} onClick={closeMenus}>
            <span className={styles.connectionMiniIcon}><Waypoints size={13} aria-hidden="true" /></span>
            <span><strong>Mnema connection</strong><small>Preview · not connected</small></span>
            <span className={styles.connectionMiniDot} />
          </Link>

          <div className={styles.profileWrap}>
            <Link className={styles.profileButton} href={`${overviewHref}/settings#profile`} onClick={closeMenus}>
              <span className={styles.avatar}>Y</span>
              <span className={styles.profileText}><strong>{profileName}</strong><small>Workspace member · demo</small></span>
              <ChevronDown size={14} className={styles.profileHelp} aria-hidden="true" />
            </Link>
          </div>
        </div>
      </aside>

      <div className={styles.mainColumn}>
        <header className={styles.topbar}>
          <div className={styles.topbarLeading}>
            <button className={styles.mobileMenuButton} aria-label="Open navigation" onClick={() => setMobileNavigationOpen(true)}>
              <Menu size={18} aria-hidden="true" />
            </button>
            <div className={styles.breadcrumbs}>
              <Link href={overviewHref}>Nexus</Link><span className={styles.breadcrumbSlash}>/</span><strong>{currentItem.label}</strong>
            </div>
          </div>
          <div className={styles.topbarActions}>
            <span className={styles.connectionBadge}><span /> DEMO ENVIRONMENT</span>
            <button className={styles.topbarProfile} aria-label="Open demo profile menu" aria-expanded={profileMenuOpen} onClick={() => { setProfileMenuOpen(!profileMenuOpen); setWorkspaceMenuOpen(false); }}>
              <span>Y</span><ChevronDown size={13} aria-hidden="true" />
            </button>
            {profileMenuOpen && (
              <div className={styles.headerProfileMenu}>
                <span className={styles.menuEyebrow}>DEMO PROFILE</span>
                <strong>{profileName}</strong>
                <small>No real account is signed in.</small>
                <Link href={`${overviewHref}/settings#profile`} onClick={closeMenus}>Profile settings <Settings2 size={14} aria-hidden="true" /></Link>
              </div>
            )}
          </div>
        </header>

        <div className={styles.routeContent}>{children}</div>
      </div>
    </div>
  );
}
