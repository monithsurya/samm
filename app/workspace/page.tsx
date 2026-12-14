"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { AsciiButterflies } from "@/components/ui/pixel/ascii-butterflies";

export default function WorkspacePage() {
  const [contentVisible, setContentVisible] = useState(false);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setContentVisible(true);
      return;
    }

    const revealTimer = window.setTimeout(() => setContentVisible(true), 1100);
    return () => window.clearTimeout(revealTimer);
  }, []);

  return (
    <main className="mnema-connect-shell">
      <AsciiButterflies
        aria-hidden="true"
        className="mnema-butterflies-background"
        count={7}
        variant="mono"
      />
      <div className="mnema-connect-shade" aria-hidden="true" />

      <section
        className={`mnema-connect-panel ${contentVisible ? "is-visible" : ""}`}
        aria-labelledby="mnema-connect-title"
        inert={!contentVisible}
      >
        <a className="mnema-back-button" href="/" aria-label="Back to Y">←</a>

        <div className="mnema-connect-content">
          <div className="mnema-logo-pair" aria-label="Y connects to Mnema">
            <span className="mnema-logo-chip y-logo-chip">
              <Image src="/y-logo.svg" alt="Y" width={38} height={29} priority />
            </span>
            <span className="mnema-logo-chip mnema-logo-chip-mark">
              <img src="https://mnema.theboringpeople.in/logo-light.svg" alt="Mnema" />
            </span>
          </div>

          <h1 id="mnema-connect-title">Mnema</h1>
          <p>Connect your Mnema account to Y.</p>

          <a
            className="mnema-connect-button"
            href="/workspace/connected"
          >
            Connect to Mnema
          </a>
        </div>
      </section>
    </main>
  );
}
