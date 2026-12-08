// A tiny app to try qabot against: `bun examples/demo-app/server.ts` (port 4321).
// Login with demo@example.com / secret, then manage a todo list.

const sessions = new Map<string, string[]>();

const page = (title: string, body: string) =>
  new Response(
    `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head>
<body style="font-family:sans-serif;max-width:40rem;margin:2rem auto">
<nav><a href="/">Home</a> · <a href="/todos">Todos</a> · <a href="/login">Log in</a></nav>
<main>${body}</main></body></html>`,
    { headers: { "Content-Type": "text/html" } },
  );

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

const sessionOf = (req: Request) => {
  const id = req.headers.get("cookie")?.match(/sid=(\w+)/)?.[1];
  return id && sessions.has(id) ? id : null;
};

const todosPage = (id: string) => {
  const todos = sessions.get(id)!;
  return page(
    "Todos",
    `<h1>My todos</h1>
<form method="post" action="/todos"><label>New todo <input name="title" required></label> <button>Add</button></form>
${todos.length === 0 ? "<p>Nothing to do yet.</p>" : ""}
<ul>${todos
      .map(
        (t, i) =>
          `<li>${esc(t)} <form method="post" action="/todos/${i}/delete" style="display:inline"><button aria-label="Delete ${esc(t)}">✕</button></form></li>`,
      )
      .join("")}</ul>
<form method="post" action="/logout"><button>Log out</button></form>`,
  );
};

const loginPage = (error = "") =>
  page(
    "Log in",
    `<h1>Log in</h1>${error ? `<p role="alert">${error}</p>` : ""}
<form method="post" action="/login">
<p><label>Email <input name="email" type="email" required></label></p>
<p><label>Password <input name="password" type="password" required></label></p>
<button>Sign in</button></form>`,
  );

Bun.serve({
  port: Number(process.env.PORT) || 4321,
  async fetch(req) {
    const url = new URL(req.url);
    const sid = sessionOf(req);
    const redirect = (to: string, cookie?: string) =>
      new Response(null, { status: 303, headers: { Location: to, ...(cookie ? { "Set-Cookie": cookie } : {}) } });

    if (url.pathname === "/") return page("Home", "<h1>Welcome to Demo Todos</h1><p>Log in to manage your list.</p>");
    if (url.pathname === "/login" && req.method === "GET") return loginPage();
    if (url.pathname === "/login" && req.method === "POST") {
      const f = await req.formData();
      if (f.get("email") !== "demo@example.com" || f.get("password") !== "secret") {
        return loginPage("Invalid email or password");
      }
      const id = crypto.randomUUID().replace(/-/g, "");
      sessions.set(id, []);
      return redirect("/todos", `sid=${id}; Path=/; HttpOnly`);
    }
    if (url.pathname === "/logout") {
      if (sid) sessions.delete(sid);
      return redirect("/", "sid=; Path=/; Max-Age=0");
    }
    if (!sid) return redirect("/login");
    if (url.pathname === "/todos" && req.method === "GET") return todosPage(sid);
    if (url.pathname === "/todos" && req.method === "POST") {
      const title = String((await req.formData()).get("title") ?? "").trim();
      if (title) sessions.get(sid)!.push(title);
      return redirect("/todos");
    }
    const del = url.pathname.match(/^\/todos\/(\d+)\/delete$/);
    if (del && req.method === "POST") {
      sessions.get(sid)!.splice(Number(del[1]), 1);
      return redirect("/todos");
    }
    return page("Not found", "<h1>Not found</h1>");
  },
});
