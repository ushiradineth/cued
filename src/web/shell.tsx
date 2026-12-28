/** @jsxImportSource hono/jsx */
import { raw } from "hono/html";
import type { Child } from "hono/jsx";

const pages = [
  { name: "Queue", href: "/" },
  { name: "Calendar", href: "/calendar" },
  { name: "Templates", href: "/templates" },
  { name: "Formats", href: "/formats" },
  { name: "System", href: "/system" },
] as const;

export type AppPage = (typeof pages)[number]["name"] | "Clip";

const icons = {
  mark: "M6 2H3v4m7-4h3v4M3 10v4h3m7-4v4h-3M7 6l3 2-3 2z",
  back: "M13 8H3m4-4L3 8l4 4",
  previous: "m10 4-4 4 4 4",
  next: "m6 4 4 4-4 4",
  search: "M10.5 6.5a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM10 10l3.5 3.5",
  upload: "M8 11V2m-3 3 3-3 3 3m-8 5v4h10v-4",
} as const;

export function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      class="icon"
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.35"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}

export function AppShell({
  page,
  signedOut = false,
  status,
  children,
}: {
  page?: AppPage | undefined;
  signedOut?: boolean;
  status?: Child | undefined;
  children: Child;
}) {
  const title = signedOut ? "Sign in" : (page ?? "Request failed");
  return (
    <>
      {raw("<!doctype html>")}
      <html
        lang="en"
        class={`${title.toLowerCase().replaceAll(" ", "-")}-page`}
      >
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta name="color-scheme" content="light dark" />
          <title>{page === "Queue" ? "cued" : `${title} · cued`}</title>
          <link rel="stylesheet" href="/static/app.css" />
          {!signedOut && (
            <>
              <meta
                name="htmx-config"
                content={
                  '{"allowEval":false,"allowScriptTags":false,"includeIndicatorStyles":false}'
                }
              />
              <script src="/static/htmx.js" defer></script>
              <script src="/static/sha256.js" defer></script>
              <script src="/static/app.js" defer></script>
            </>
          )}
        </head>
        <body>
          <a class="skip-link" href="#main">
            Skip to content
          </a>
          <header class="site-header">
            <div class="app-bar app-rail">
              <a class="wordmark" href="/" aria-label="cued home">
                <Icon name="mark" /> cued
              </a>
              {!signedOut && (
                <nav class="app-nav" aria-label="Main">
                  {pages.map(({ name, href }) => (
                    <a
                      key={href}
                      href={href}
                      aria-current={
                        page === name
                          ? "page"
                          : page === "Clip" && name === "Queue"
                            ? "location"
                            : undefined
                      }
                    >
                      {name}
                    </a>
                  ))}
                </nav>
              )}
              {signedOut ? (
                <nav
                  class="app-status public-links"
                  aria-label="Project information"
                >
                  <a href="/terms">Terms</a>
                  <a href="/privacy">Privacy</a>
                </nav>
              ) : (
                status && <div class="app-status">{status}</div>
              )}
            </div>
          </header>
          {children}
        </body>
      </html>
    </>
  );
}

export function PageHeading({
  title,
  meta,
  children,
}: {
  title: Child;
  meta?: Child | undefined;
  children?: Child | undefined;
}) {
  return (
    <header class="page-heading">
      <div class="heading-copy">
        <h1>{title}</h1>
        {meta && <div class="heading-meta muted">{meta}</div>}
      </div>
      {children && <div class="heading-actions toolbar">{children}</div>}
    </header>
  );
}
