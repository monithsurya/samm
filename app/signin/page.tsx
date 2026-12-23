"use client";

import { Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import Image from "next/image";
import { useRouter, useSearchParams } from "next/navigation";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { AsciiJellyfish } from "@/components/ui/pixel/ascii-jellyfish";
import {
  buildGoogleSignInUrl,
  fetchAuthStatus,
  fetchCurrentSession,
  getAuthErrorMessage,
  sanitizeReturnTo,
} from "@/lib/auth";

const EASE = [0.22, 1, 0.36, 1] as const;

function SignInContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const returnTo = sanitizeReturnTo(searchParams.get("returnTo"), "/workspace");
  const errorParam = searchParams.get("error");

  const [isCheckingSession, setIsCheckingSession] = useState(true);
  const [isRedirecting, setIsRedirecting] = useState(false);
  const [googleConfigured, setGoogleConfigured] = useState<boolean | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(() =>
    getAuthErrorMessage(errorParam),
  );
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const signInInFlightRef = useRef(false);

  useEffect(() => {
    setErrorMessage(getAuthErrorMessage(errorParam));
  }, [errorParam]);

  useEffect(() => {
    const controller = new AbortController();

    async function hydrateAuthState() {
      try {
        const [session, status] = await Promise.all([
          fetchCurrentSession(controller.signal).catch(() => null),
          fetchAuthStatus(controller.signal),
        ]);

        if (controller.signal.aborted) return;

        if (session) {
          router.replace(returnTo);
          return;
        }

        if (status) {
          setGoogleConfigured(status.googleConfigured);
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsCheckingSession(false);
        }
      }
    }

    void hydrateAuthState();

    // Reset redirecting state if the user navigates back via bfcache.
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        signInInFlightRef.current = false;
        setIsRedirecting(false);
      }
    };
    window.addEventListener("pageshow", handlePageShow);

    return () => {
      controller.abort();
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [returnTo, router]);

  function handleGoogleSignIn() {
    if (signInInFlightRef.current || isRedirecting) return;

    setNoticeMessage(null);

    if (googleConfigured === false) {
      setErrorMessage(getAuthErrorMessage("oauth_not_configured"));
      return;
    }

    signInInFlightRef.current = true;
    setErrorMessage(null);
    setIsRedirecting(true);

    try {
      window.location.assign(buildGoogleSignInUrl(returnTo));
    } catch {
      signInInFlightRef.current = false;
      setIsRedirecting(false);
      setErrorMessage("Unable to start Google sign-in. Please check your connection and try again.");
    }
  }

  function handleAppleUnavailable() {
    setErrorMessage(null);
    setNoticeMessage("Apple sign-in is not enabled yet. Please continue with Google.");
  }

  function handlePasswordSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setNoticeMessage("Email and password sign-in is not enabled yet. Please continue with Google.");
  }

  return (
    <MotionConfig reducedMotion="user">
      <motion.main
        className="auth-shell"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.48, ease: EASE }}
      >
        <AsciiJellyfish
          aria-hidden="true"
          className="auth-jellyfish-background"
          count={4}
          variant="mono"
        />

        <motion.header
          className="auth-header"
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.52, ease: EASE }}
        >
          <a href="/" className="auth-brand" aria-label="Y home">
            <Image src="/y-logo.svg" alt="" aria-hidden width={38} height={29} priority />
          </a>
        </motion.header>

        <section className="auth-main" aria-labelledby="auth-title">
          <motion.div
            className="auth-content"
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.62, delay: 0.06, ease: EASE }}
          >
            <h1 id="auth-title">Welcome!</h1>

            <AnimatePresence initial={false} mode="wait">
              {errorMessage && (
                <motion.div
                  key="auth-error"
                  className="auth-feedback auth-feedback-error"
                  role="alert"
                  initial={{ opacity: 0, y: -6, scale: 0.99 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -4, scale: 0.99 }}
                  transition={{ duration: 0.24, ease: EASE }}
                >
                  <span className="auth-feedback-dot" aria-hidden="true" />
                  <p>{errorMessage}</p>
                </motion.div>
              )}
              {!errorMessage && noticeMessage && (
                <motion.div
                  key="auth-notice"
                  className="auth-feedback auth-feedback-notice"
                  role="status"
                  initial={{ opacity: 0, y: -6, scale: 0.99 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -4, scale: 0.99 }}
                  transition={{ duration: 0.24, ease: EASE }}
                >
                  <span className="auth-feedback-dot" aria-hidden="true" />
                  <p>{noticeMessage}</p>
                </motion.div>
              )}
            </AnimatePresence>

            <motion.div
              className="auth-social-actions"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.56, delay: 0.14, ease: EASE }}
            >
              <motion.button
                type="button"
                className="auth-social-button"
                onClick={handleGoogleSignIn}
                disabled={isRedirecting}
                aria-busy={isRedirecting || isCheckingSession}
                whileTap={{ scale: 0.985 }}
                transition={{ duration: 0.16, ease: EASE }}
              >
                {isRedirecting ? (
                  <>
                    <span className="auth-spinner" aria-hidden="true" />
                    <span>Redirecting to Google…</span>
                  </>
                ) : (
                  <>
                    <svg aria-hidden="true" viewBox="0 0 48 48" className="google-mark">
                      <path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11a9.4 9.4 0 0 1-4.1 6.2v5.1h6.6c3.9-3.6 6.1-8.8 6.1-15Z" />
                      <path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.8l-6.6-5.1c-1.8 1.2-4.1 2-6.9 2-5.3 0-9.8-3.6-11.4-8.4H5.8v5.2A20 20 0 0 0 24 44Z" />
                      <path fill="#FBBC05" d="M12.6 27.7a12 12 0 0 1 0-7.4v-5.2H5.8a20 20 0 0 0 0 17.8l6.8-5.2Z" />
                      <path fill="#EA4335" d="M24 11.9c3 0 5.7 1 7.8 3.1l5.8-5.8C34.1 5.8 29.5 4 24 4A20 20 0 0 0 5.8 15.1l6.8 5.2c1.6-4.8 6.1-8.4 11.4-8.4Z" />
                    </svg>
                    <span>Continue with Google</span>
                  </>
                )}
              </motion.button>

              <motion.button
                type="button"
                className="auth-social-button"
                onClick={handleAppleUnavailable}
                disabled={isRedirecting}
                whileTap={{ scale: 0.985 }}
                transition={{ duration: 0.16, ease: EASE }}
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" className="apple-mark" fill="currentColor">
                  <path d="M16.6 12.8c0-2.1 1.7-3.1 1.8-3.2-1-1.5-2.6-1.7-3.2-1.7-1.3-.1-2.5.8-3.2.8-.7 0-1.7-.8-2.8-.8-1.4 0-2.8.8-3.6 2.1-1.5 2.5-.4 6.1 1 8.1.7 1 1.5 2.1 2.6 2.1 1 0 1.4-.7 2.7-.7 1.3 0 1.6.7 2.7.7 1.1 0 1.8-1 2.5-2 .8-1.1 1.1-2.2 1.1-2.2s-2.2-.8-2.2-3.2ZM14.5 6.5c.6-.8 1-1.8.9-2.9-.9.1-2 .6-2.7 1.4-.6.7-1.1 1.8-1 2.8 1 .1 2.1-.5 2.8-1.3Z" />
                </svg>
                <span>Continue with Apple</span>
              </motion.button>
            </motion.div>

            <motion.div
              className="auth-divider"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.5, delay: 0.22, ease: EASE }}
            >
              <span>OR</span>
            </motion.div>

            <motion.form
              className="auth-form"
              onSubmit={handlePasswordSubmit}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.56, delay: 0.26, ease: EASE }}
            >
              <div className="auth-field">
                <label className="sr-only" htmlFor="username">Email or username</label>
                <input
                  id="username"
                  name="username"
                  type="text"
                  autoComplete="username"
                  placeholder="Email or username"
                  disabled={isRedirecting}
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
                  disabled={isRedirecting}
                  required
                />
              </div>
              <motion.button
                className="auth-submit"
                type="submit"
                disabled={isRedirecting}
                whileTap={{ scale: 0.985 }}
                transition={{ duration: 0.16, ease: EASE }}
              >
                Sign in
              </motion.button>
            </motion.form>
          </motion.div>

          <motion.div
            className="auth-symbol"
            aria-hidden="true"
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 0.11, scale: 1 }}
            transition={{ duration: 0.9, delay: 0.1, ease: EASE }}
          >
            <Image src="/y-logo.svg" alt="" fill sizes="(max-width: 700px) 70vw, 38vw" priority />
          </motion.div>
        </section>
      </motion.main>
    </MotionConfig>
  );
}

export default function SignInPage() {
  return (
    <Suspense
      fallback={
        <main className="auth-gate" aria-busy="true">
          <div className="auth-gate-inner">
            <Image src="/y-logo.svg" alt="Y" width={34} height={26} priority className="auth-gate-logo" />
            <span className="auth-gate-spinner" aria-hidden="true" />
          </div>
        </main>
      }
    >
      <SignInContent />
    </Suspense>
  );
}
