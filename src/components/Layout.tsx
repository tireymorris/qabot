import type { Child } from "hono/jsx";

type LayoutProps = {
  title: string;
  children: Child;
};

function Layout({ title, children }: LayoutProps) {
  return (
    <html lang="en" class="h-full bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="htmx-config" content='{"defaultSwapStyle":"innerHTML","scrollIntoViewOnBoost":false}' />
        <title>{title}</title>
        <link
          rel="icon"
          href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>🎭</text></svg>"
        />
        <link rel="stylesheet" href="/styles/app.css" />
        <script src="/vendor/htmx.min.js"></script>
        <script src="/vendor/sse.min.js"></script>
      </head>
      <body class="h-full font-sans antialiased" hx-ext="sse">
        {children}
      </body>
    </html>
  );
}

export default Layout;
