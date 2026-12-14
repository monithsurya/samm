"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Check, ExternalLink, LockKeyhole, Save } from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";
import { DemoBanner, PageHeader, StatusBadge } from "@/components/nexus/shared";

const storageKey = "mnema-nexus-demo-settings";
type DemoSettings = {
  workspaceName: string;
  profileName: string;
  timezone: string;
  contrast: "standard" | "high";
  analysisNotifications: boolean;
  connectionNotifications: boolean;
};
const defaults: DemoSettings = {
  workspaceName: "Nexus workspace",
  profileName: "Preview session",
  timezone: "UTC",
  contrast: "standard",
  analysisNotifications: false,
  connectionNotifications: false,
};

export function SettingsPage() {
  const [settings, setSettings] = useState<DemoSettings>(defaults);
  const [saveMessage, setSaveMessage] = useState("");

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw) setSettings({ ...defaults, ...JSON.parse(raw) as Partial<DemoSettings> });
    } catch {
      setSettings(defaults);
    }
  }, []);

  const save = () => {
    window.localStorage.setItem(storageKey, JSON.stringify(settings));
    window.dispatchEvent(new CustomEvent("nexus-demo-settings-updated", { detail: settings }));
    setSaveMessage("Saved to this browser only. No server settings changed.");
  };
  const update = <K extends keyof DemoSettings>(key: K, value: DemoSettings[K]) => {
    setSettings((current) => ({ ...current, [key]: value }));
    setSaveMessage("");
  };

  return <main className={styles.pageContent} data-contrast={settings.contrast}>
    <PageHeader eyebrow="WORKSPACE / PREFERENCES" title="Settings" description="Manage this browser’s local preview preferences. Nothing here is saved to a Mnema Nexus account or backend." />
    <DemoBanner />
    <nav className={styles.settingsNav} aria-label="Settings sections" style={{ marginTop: ".75rem" }}>
      {["general", "profile", "preferences", "appearance", "notifications", "security", "about"].map((section) => <a key={section} href={`#${section}`}>{section[0].toUpperCase() + section.slice(1)}</a>)}
    </nav>

    <div className={styles.settingsStack}>
      <section className={styles.settingsSection} id="general">
        <h2>General workspace settings</h2><p>Workspace identity used in this local demo.</p>
        <div className={styles.settingRow}><span className={styles.settingRowText}><strong>Workspace name</strong><small>Stored in this browser only.</small></span><input aria-label="Workspace name" value={settings.workspaceName} maxLength={80} onChange={(event) => update("workspaceName", event.target.value)} /></div>
        <div className={styles.settingRow}><span className={styles.settingRowText}><strong>Organization</strong><small>Fictional demo organization.</small></span><span className={styles.settingsValue}>Northstar Systems · sample</span></div>
        <div className={styles.settingsSaveRow}><span className={styles.settingsSaveNote} aria-live="polite">{saveMessage}</span><button className={styles.buttonQuiet} onClick={save}><Save size={13} /> Save workspace preferences</button></div>
      </section>

      <section className={styles.settingsSection} id="profile">
        <h2>User profile</h2><p>This prototype does not authenticate a real user or retain credentials.</p>
        <div className={styles.settingRow}><span className={styles.settingRowText}><strong>Display name</strong><small>A local label for the preview session.</small></span><input aria-label="Preview display name" value={settings.profileName} maxLength={80} onChange={(event) => update("profileName", event.target.value)} /></div>
        <div className={styles.settingRow}><span className={styles.settingRowText}><strong>Account state</strong><small>No real identity provider is connected.</small></span><StatusBadge tone="preview">Preview session</StatusBadge></div>
        <div className={styles.settingsSaveRow}><span className={styles.settingsSaveNote} aria-live="polite">{saveMessage}</span><button className={styles.buttonQuiet} onClick={save}><Save size={13} /> Save profile label</button></div>
      </section>

      <section className={styles.settingsSection} id="preferences">
        <h2>Workspace preferences</h2><p>Display preferences affect only this browser’s demo experience.</p>
        <div className={styles.settingRow}><span className={styles.settingRowText}><strong>Preferred time zone</strong><small>Local display preference. Sample report dates remain illustrative.</small></span><select aria-label="Preferred time zone" value={settings.timezone} onChange={(event) => update("timezone", event.target.value)}><option>UTC</option><option>Asia/Kolkata</option><option>America/Los_Angeles</option><option>Europe/London</option></select></div>
        <div className={styles.settingsSaveRow}><span className={styles.settingsSaveNote} aria-live="polite">{saveMessage}</span><button className={styles.buttonQuiet} onClick={save}><Save size={13} /> Save preferences</button></div>
      </section>

      <section className={styles.settingsSection} id="appearance">
        <h2>Appearance</h2><p>The interface follows the Mnema Nexus dark visual system.</p>
        <div className={styles.settingRow}><span className={styles.settingRowText}><strong>Theme</strong><small>Color themes are not switchable in this preview.</small></span><span className={styles.settingsValue}>Pitch black · dark</span></div>
        <div className={styles.settingRow}><span className={styles.settingRowText}><strong>Text contrast</strong><small>High contrast brightens muted labels within this settings page.</small></span><select aria-label="Text contrast" value={settings.contrast} onChange={(event) => update("contrast", event.target.value as DemoSettings["contrast"])}><option value="standard">Standard</option><option value="high">High contrast</option></select></div>
        <div className={styles.settingsSaveRow}><span className={styles.settingsSaveNote} aria-live="polite">{saveMessage}</span><button className={styles.buttonQuiet} onClick={save}><Save size={13} /> Save appearance</button></div>
      </section>

      <section className={styles.settingsSection} id="notifications">
        <h2>Notifications</h2><p>These local preferences do not send email or create real notifications.</p>
        <label className={styles.settingRow}><span className={styles.settingRowText}><strong>Analysis result ready</strong><small>Local preference for the demo flow.</small></span><span className={styles.settingToggle}><input type="checkbox" checked={settings.analysisNotifications} onChange={(event) => update("analysisNotifications", event.target.checked)} /> {settings.analysisNotifications ? "On" : "Off"}</span></label>
        <label className={styles.settingRow}><span className={styles.settingRowText}><strong>Connection status changes</strong><small>No connection monitor is active.</small></span><span className={styles.settingToggle}><input type="checkbox" checked={settings.connectionNotifications} onChange={(event) => update("connectionNotifications", event.target.checked)} /> {settings.connectionNotifications ? "On" : "Off"}</span></label>
        <div className={styles.settingsSaveRow}><span className={styles.settingsSaveNote} aria-live="polite">{saveMessage}</span><button className={styles.buttonQuiet} onClick={save}><Save size={13} /> Save notification preferences</button></div>
      </section>

      <section className={styles.settingsSection} id="security">
        <h2>Security and access</h2><p>Security controls require a real identity provider and backend, neither of which is connected in this prototype.</p>
        <div className={styles.settingRow}><span className={styles.settingRowText}><strong>Authentication</strong><small>Sign-in is a frontend-only preview.</small></span><StatusBadge tone="preview">Not configured</StatusBadge></div>
        <div className={styles.settingRow}><span className={styles.settingRowText}><strong>External data access</strong><small>No external services are queried.</small></span><span className={styles.settingsValue}><LockKeyhole size={13} /> None</span></div>
        <div className={styles.settingRow}><span className={styles.settingRowText}><strong>Secrets and tokens</strong><small>No credentials are requested or stored.</small></span><StatusBadge>None stored</StatusBadge></div>
      </section>

      <section className={styles.settingsSection} id="about">
        <h2>About Mnema Nexus</h2><p>An organizational change intelligence product concept for exploring dependencies and possible consequences before a change.</p>
        <div className={styles.settingRow}><span className={styles.settingRowText}><strong>Experience</strong><small>Frontend-only demo. No analysis engine or live context integration.</small></span><span className={styles.settingsValue}>Mnema Nexus · Preview</span></div>
        <div className={styles.settingRow}><span className={styles.settingRowText}><strong>Explore the product concept</strong><small>Return to the public Y landing page.</small></span><Link className={styles.inlineLink} href="/">Open landing page <ExternalLink size={13} /></Link></div>
        <div className={styles.settingsSaveRow}><span className={styles.settingsSaveNote}>{saveMessage}</span><button className={styles.buttonQuiet} onClick={save}><Check size={13} /> Save all local preferences</button></div>
      </section>
    </div>
  </main>;
}
