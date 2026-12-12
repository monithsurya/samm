import type { AnchorHTMLAttributes } from "react";

type Props = AnchorHTMLAttributes<HTMLAnchorElement> & { variant?: "primary" | "outline" };

/** shadcn/ui-style link button. Static: no transitions. */
export function ButtonLink({ variant = "primary", className = "", ...props }: Props) {
  const v = variant === "primary" ? "bg-fg text-bg hover:bg-white" : "border border-line text-fg hover:bg-card";
  return (
    <a
      className={`inline-flex h-10 items-center justify-center rounded-md px-4 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet ${v} ${className}`}
      {...props}
    />
  );
}
