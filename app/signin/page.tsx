"use client";

import { useState, type FormEvent } from "react";
import { AsciiJellyfish } from "@/components/ui/pixel/ascii-jellyfish";

type SignInMode = "signin" | "signup";

export default function SignInPage() {
  const [mode, setMode] = useState<SignInMode>("signin");
  const [feedback, setFeedback] = useState("");

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const username = String(formData.get("username") ?? "").trim();

    setFeedback(
      `${mode === "signin" ? "Demo sign-in" : "Demo account creation"} complete for ${username}.`,
    );
  }

  function showSocialDemo(provider: string) {
    setFeedback(`${provider} sign-in is simulated in this demo.`);
  }

  function changeMode(nextMode: SignInMode) {
    setMode(nextMode);
    setFeedback("");
  }

  return (
    <main className="auth-shell">
      <AsciiJellyfish
        aria-hidden="true"
        className="auth-jellyfish-background"
        count={4}
        variant="color"
      />
      <div className="auth-vignette" aria-hidden="true" />

      <div className="auth-frame">
        <header className="auth-header">
          <a href="/" className="auth-brand" aria-label="Y home">
            <span className="auth-brand-mark" aria-hidden="true">Y</span>
            <span>Y</span>
          </a>
          <a className="auth-back-link" href="/">Back to site <span aria-hidden="true">↗</span></a>
        </header>

        <section className="auth-main" aria-labelledby="auth-title">
          <div className="auth-card">
            <div className="auth-heading">
              <span className="auth-eyebrow"><span /> Y WORKSPACE</span>
              <h1 id="auth-title">{mode === "signin" ? "Welcome to Y" : "Create your account"}</h1>
              <p>Sign in to continue to your workspace.</p>
            </div>

            <form className="auth-form" onSubmit={handleSubmit}>
              <div className="auth-field">
                <label htmlFor="username">Email address or username</label>
                <input
                  id="username"
                  name="username"
                  type="text"
                  autoComplete="username"
                  placeholder="you@company.com"
                  required
                />
              </div>

              <div className="auth-field">
                <div className="auth-field-heading">
                  <label htmlFor="password">Password</label>
                  {mode === "signin" && (
                    <button
                      className="auth-text-button"
                      type="button"
                      onClick={() => setFeedback("Password reset is not connected in this demo.")}
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <input
                  id="password"
                  name="password"
                  type="password"
                  autoComplete={mode === "signin" ? "current-password" : "new-password"}
                  placeholder="Enter your password"
                  required
                />
              </div>

              <button className="auth-submit" type="submit">
                {mode === "signin" ? "Sign in" : "Create account"}
                <span aria-hidden="true">→</span>
              </button>
            </form>

            <div className="auth-divider"><span>OR CONTINUE WITH</span></div>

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
              <button type="button" className="auth-social-button" onClick={() => showSocialDemo("GitHub")}>
                <svg aria-hidden="true" viewBox="0 0 24 24" className="github-mark" fill="currentColor">
                  <path d="M12 .9a11.1 11.1 0 0 0-3.5 21.6c.6.1.8-.3.8-.6v-2.1c-3.2.7-3.9-1.4-3.9-1.4-.5-1.3-1.3-1.6-1.3-1.6-1.1-.8.1-.8.1-.8 1.2.1 1.8 1.2 1.8 1.2 1.1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.7-1.6-2.6-.3-5.3-1.3-5.3-5.8 0-1.3.5-2.3 1.2-3.1-.1-.3-.5-1.5.1-3.1 0 0 1-.3 3.2 1.2a11 11 0 0 1 5.8 0c2.2-1.5 3.2-1.2 3.2-1.2.6 1.6.2 2.8.1 3.1.8.8 1.2 1.8 1.2 3.1 0 4.5-2.7 5.5-5.3 5.8.4.3.8 1 .8 2v3.3c0 .3.2.7.8.6A11.1 11.1 0 0 0 12 .9Z" />
                </svg>
                Continue with GitHub
              </button>
            </div>

            <p className="auth-demo-note">Demo only — any username and password will work. Nothing is sent or saved.</p>
            <p className={`auth-feedback ${feedback ? "is-visible" : ""}`} role="status" aria-live="polite">{feedback}</p>

            <p className="auth-account-switch">
              {mode === "signin" ? "New to Y?" : "Already have an account?"}{" "}
              <button
                className="auth-text-button"
                type="button"
                onClick={() => changeMode(mode === "signin" ? "signup" : "signin")}
              >
                {mode === "signin" ? "Create an account" : "Sign in"}
              </button>
            </p>
          </div>
        </section>

        <footer className="auth-footer">
          <span>Y / CHANGE INTELLIGENCE</span>
          <a href="https://pixelui.dev/backgrounds/ascii-jellyfish" target="_blank" rel="noreferrer">Animated background by Pixel UI ↗</a>
        </footer>
      </div>
    </main>
  );
}
