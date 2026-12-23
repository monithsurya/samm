"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { LogOut, Moon } from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";
import { PageHeader } from "@/components/nexus/shared";
import { useAuth } from "@/components/auth/auth-provider";

export function SettingsPage() {
  const router = useRouter();
  const { user, expiresAt, logout } = useAuth();
  const [signingOut, setSigningOut] = useState(false);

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
    <main className={styles.pageContent}>
      <PageHeader
        eyebrow="WORKSPACE / PREFERENCES"
        title="Settings"
        description="Manage your account session and workspace appearance."
      />
      <div className={styles.settingsStack}>
        <section className={styles.settingsSection} id="account">
          <h2>Account</h2>
          <p>Authenticated session details for your Y account.</p>
          <div className={styles.settingRow}>
            <span className={styles.settingRowText}>
              <strong>{user?.name || "Google account"}</strong>
              <small>{user?.email || "Not available"}</small>
            </span>
            <span className={styles.settingsValue}>
              {user?.provider ? `Signed in with ${user.provider.charAt(0).toUpperCase()}${user.provider.slice(1)}` : "Active"}
            </span>
          </div>
          {expiresAt && (
            <div className={styles.settingRow}>
              <span className={styles.settingRowText}>
                <strong>Session expires</strong>
                <small>HTTP-only secure session managed by Y.</small>
              </span>
              <span className={styles.settingsValue}>
                {new Date(expiresAt).toLocaleDateString(undefined, {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                })}
              </span>
            </div>
          )}
          <div className={styles.settingRow}>
            <span className={styles.settingRowText}>
              <strong>Sign out</strong>
              <small>Invalidate your active session on this device.</small>
            </span>
            <button
              type="button"
              className={styles.buttonQuiet}
              onClick={() => void handleSignOut()}
              disabled={signingOut}
            >
              <LogOut size={14} aria-hidden="true" />
              <span>{signingOut ? "Signing out…" : "Sign out"}</span>
            </button>
          </div>
        </section>

        <section className={styles.settingsSection} id="appearance">
          <h2>Appearance</h2>
          <p>Choose a comfortable reading style for your workspace.</p>
          <div className={styles.settingRow}>
            <span className={styles.settingRowText}>
              <strong>Theme</strong>
              <small>Dark appearance</small>
            </span>
            <span className={styles.settingsValue}>
              <Moon size={14} /> Black and white
            </span>
          </div>
        </section>
      </div>
    </main>
  );
}
