import type { ReactNode } from 'react';

/**
 * Google's "G" in its own four colours, as its sign-in branding asks; it never takes the app's
 * tokens.
 */
export function GoogleMark({ size = 20 }: { size?: number }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 48 48"
      width={size}
      height={size}
      className="shrink-0"
      focusable="false"
    >
      <path
        fill="#ea4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285f4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#fbbc05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34a853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

/**
 * A link that starts a Google flow, drawn as Google's button for a dark page: a near-black fill, a
 * grey edge and light text beside the "G". It is a plain link, since the server answers with a
 * redirect to Google.
 */
export function GoogleLink({
  href,
  children,
  onClick,
}: {
  href: string;
  children: ReactNode;
  /** Runs before the browser leaves for Google. */
  onClick?: () => void;
}) {
  return (
    <a
      href={href}
      onClick={onClick}
      className="inline-flex min-h-11 w-full items-center justify-center gap-2.5 rounded-control border border-[#8e918f] bg-[#131314] px-3 font-medium text-[#e3e3e3] no-underline outline-brass-hi hover:bg-[#1f1f20] focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      <GoogleMark />
      <span>{children}</span>
    </a>
  );
}
