"use client";

import Image from "next/image";
import { useEffect, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { motion } from "motion/react";
import { useAuth } from "@/components/auth/auth-provider";

export function AuthGuard({ children }: { children: ReactNode }) {
  const { user, loading, error } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (!loading && !user && !error) {
      const returnTo = encodeURIComponent(pathname || "/workspace");
      router.replace(`/signin?returnTo=${returnTo}`);
    }
  }, [loading, user, error, pathname, router]);

  if (loading || (!user && !error)) {
    return (
      <main className="auth-gate" aria-busy="true" aria-live="polite">
        <motion.div
          className="auth-gate-inner"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
        >
          <Image src="/y-logo.svg" alt="Y" width={34} height={26} priority className="auth-gate-logo" />
          <span className="auth-gate-spinner" aria-hidden="true" />
          <span className="sr-only">Verifying session…</span>
        </motion.div>
      </main>
    );
  }

  if (error && !user) {
    return (
      <main className="auth-gate" role="alert">
        <motion.div
          className="auth-gate-inner auth-gate-error"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
        >
          <Image src="/y-logo.svg" alt="Y" width={34} height={26} priority />
          <p>{error}</p>
          <a className="auth-gate-link" href="/signin">Return to sign in</a>
        </motion.div>
      </main>
    );
  }

  return <>{children}</>;
}
