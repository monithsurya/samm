import { Moon } from "lucide-react";
import styles from "@/app/workspace/connected/dashboard.module.css";
import { PageHeader } from "@/components/nexus/shared";

export function SettingsPage() {
  return <main className={styles.pageContent}>
    <PageHeader eyebrow="WORKSPACE / PREFERENCES" title="Settings" description="Manage the appearance of your Y workspace." />
    <div className={styles.settingsStack}>
      <section className={styles.settingsSection} id="appearance">
        <h2>Appearance</h2>
        <p>Choose a comfortable reading style for your workspace.</p>
        <div className={styles.settingRow}>
          <span className={styles.settingRowText}><strong>Theme</strong><small>Dark appearance</small></span>
          <span className={styles.settingsValue}><Moon size={14} /> Black and white</span>
        </div>
      </section>
    </div>
  </main>;
}
