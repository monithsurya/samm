"use client";

import { useState, type FormEvent } from "react";
import Image from "next/image";
import { AsciiJellyfish } from "@/components/ui/pixel/ascii-jellyfish";

export default function SignInPage() {
  const [feedback, setFeedback] = useState("");

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const username = String(formData.get("username") ?? "").trim();

    setFeedback(`Signed in as ${username}.`);
  }

  function showSocialDemo(provider: string) {
    setFeedback(`${provider} sign-in is simulated in this demo.`);
  }

  return (
    <main className="auth-shell">
      <AsciiJellyfish
        aria-hidden="true"
        className="auth-jellyfish-background"
        count={4}
        variant="mono"
      />

      <header className="auth-header">
        <a href="/" className="auth-brand" aria-label="Y home">
          <Image src="/y-logo.svg" alt="" aria-hidden width={38} height={29} priority />
        </a>
      </header>

      <section className="auth-main" aria-labelledby="auth-title">
        <div className="auth-content">
          <h1 id="auth-title">Welcome to Y</h1>

          <div className="auth-social-actions">
            <button type="button" className="auth-social-button" onClick={() => showSocialDemo("Google")}>
              <svg aria-hidden="true" viewBox="0 0 48 48" className="google-mark">
                <path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11a9.4 9.4 0 0 1-4.1 6.2v5.1h6.6c3.9-3.6 6.1-8.8 6.1-15Z" />
                <path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.8l-6.6-5.1c-1.8 1.2-4.1 2-6.9 2-5.3 0-9.8-3.6-11.4-8.4H5.8v5.2A20 20 0 0 0 24 44Z" />
                <path fill="#FBBC05" d="M12.6 27.7a12 12 0 0 1 0-7.4v-5.2H5.8a20 20 0 0 0 0 17.8l6.8-5.2Z" />
                <path fill="#EA4335" d="M24 11.9c3 0 5.7 1 7.8 3.1l5.8-5.8C34.1 5.8 29.5 4 24 4A20 20 0 0 0 5.8 15.1l6.8 5.2c1.6-4.8 6.1-8.4 11.4-8.4Z" />
              </svg>
              Continue with Google
            </button>
            <button type="button" className="auth-social-button" onClick={() => showSocialDemo("Apple")}>
              <svg aria-hidden="true" viewBox="0 0 24 24" className="apple-mark" fill="currentColor">
                <path d="M16.6 12.8c0-2.1 1.7-3.1 1.8-3.2-1-1.5-2.6-1.7-3.2-1.7-1.3-.1-2.5.8-3.2.8-.7 0-1.7-.8-2.8-.8-1.4 0-2.8.8-3.6 2.1-1.5 2.5-.4 6.1 1 8.1.7 1 1.5 2.1 2.6 2.1 1 0 1.4-.7 2.7-.7 1.3 0 1.6.7 2.7.7 1.1 0 1.8-1 2.5-2 .8-1.1 1.1-2.2 1.1-2.2s-2.2-.8-2.2-3.2ZM14.5 6.5c.6-.8 1-1.8.9-2.9-.9.1-2 .6-2.7 1.4-.6.7-1.1 1.8-1 2.8 1 .1 2.1-.5 2.8-1.3Z" />
              </svg>
              Continue with Apple
            </button>
          </div>

          <div className="auth-divider"><span>OR</span></div>

          <form className="auth-form" onSubmit={handleSubmit}>
            <div className="auth-field">
              <label className="sr-only" htmlFor="username">Email or username</label>
              <input
                id="username"
                name="username"
                type="text"
                autoComplete="username"
                placeholder="Email or username"
                required
              />
            </div>
            <div className="auth-field">
              <label className="sr-only" htmlFor="password">Password</label>
              <input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                placeholder="Password"
                required
              />
            </div>
            <button className="auth-submit" type="submit">Sign in</button>
          </form>

          <p className={`auth-feedback ${feedback ? "is-visible" : ""}`} role="status" aria-live="polite">{feedback}</p>
        </div>
        <div className="auth-symbol" aria-hidden="true">
          <Image src="/y-logo.svg" alt="" fill sizes="(max-width: 700px) 70vw, 38vw" priority />
        </div>
      </section>
    </main>
  );
}
