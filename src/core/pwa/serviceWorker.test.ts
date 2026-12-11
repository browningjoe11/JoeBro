import { precacheUrls, serviceWorkerSource, swRoute } from "./serviceWorker";

const ORIGIN = "https://joebro-8dc.pages.dev";

describe("service worker (L2c)", () => {
  it("serves page loads from the saved app, its own files from the saved copy, and leaves data calls alone", () => {
    expect(swRoute("GET", `${ORIGIN}/onsite?date=2026-12-11`, "navigate", ORIGIN)).toBe("shell");
    expect(swRoute("GET", `${ORIGIN}/assets/index-abc123.js`, "no-cors", ORIGIN)).toBe("static");
    expect(swRoute("GET", `${ORIGIN}/sw.js`, "same-origin", ORIGIN)).toBe("pass");
    expect(swRoute("GET", "https://fonts.gstatic.com/s/barlow/v1/x.woff2", "cors", ORIGIN)).toBe("font");
    expect(swRoute("GET", "https://nczrjscihxnssuvrshgy.supabase.co/rest/v1/tickets", "cors", ORIGIN)).toBe("pass");
    expect(swRoute("GET", "https://tile.openstreetmap.org/1/1/1.png", "no-cors", ORIGIN)).toBe("pass");
    expect(swRoute("POST", `${ORIGIN}/assets/x.js`, "cors", ORIGIN)).toBe("pass");
  });

  it("saves the app page, every built file but source maps, and the icons", () => {
    const urls = precacheUrls(["index.html", "assets/index-a1.js", "assets/index-a1.js.map", "assets/index-b2.css", "sw.js"]);
    expect(urls).toContain("/");
    expect(urls).toContain("/assets/index-a1.js");
    expect(urls).toContain("/assets/index-b2.css");
    expect(urls).toContain("/manifest.webmanifest");
    expect(urls).toContain("/icons/icon-192.png");
    expect(urls).not.toContain("/assets/index-a1.js.map");
    expect(urls).not.toContain("/index.html");
    expect(urls).not.toContain("/sw.js");
  });

  it("writes a worker that runs on its own and gets a new cache name for each build", async () => {
    const a = serviceWorkerSource(precacheUrls(["assets/index-a1.js"]));
    const b = serviceWorkerSource(precacheUrls(["assets/index-z9.js"]));
    expect(a).not.toBe(b);

    // Run the generated text against a pretend worker and phone cache.
    const listeners: Record<string, (e: unknown) => void> = {};
    const added: string[][] = [];
    const store = new Map<string, Response>([["/", new Response("<html>app</html>")], ["/assets/index-a1.js", new Response("app code")]]);
    const cache = {
      addAll: async (urls: string[]) => void added.push(urls),
      match: async (req: string | Request) => store.get(typeof req === "string" ? req : new URL(req.url).pathname),
      put: async () => undefined,
    };
    const fakeCaches = { open: async () => cache, keys: async () => ["joebros-app-old", "joebros-fonts"], delete: vi.fn(async () => true) };
    const self = { location: { origin: ORIGIN }, clients: { claim: vi.fn() }, skipWaiting: vi.fn(), addEventListener: (t: string, f: (e: unknown) => void) => (listeners[t] = f) };
    new Function("self", "caches", "fetch", a)(self, fakeCaches, () => Promise.reject(new TypeError("offline")));

    let waited: Promise<unknown> = Promise.resolve();
    listeners.install({ waitUntil: (p: Promise<unknown>) => (waited = p) });
    await waited;
    expect(added[0]).toContain("/assets/index-a1.js");

    listeners.activate({ waitUntil: (p: Promise<unknown>) => (waited = p) });
    await waited;
    expect(fakeCaches.delete).toHaveBeenCalledWith("joebros-app-old");
    expect(fakeCaches.delete).not.toHaveBeenCalledWith("joebros-fonts");

    // With no signal, the app's files still come from the saved copy...
    const respond = (url: string, mode = "same-origin") => {
      let answer: Promise<Response> | undefined;
      const request = { method: "GET", url, mode };
      listeners.fetch({ request, respondWith: (p: Promise<Response>) => (answer = p) });
      return answer;
    };
    expect(await (await respond(`${ORIGIN}/assets/index-a1.js`))!.text()).toBe("app code");
    // ...and every page load gets the saved app page, whatever the address.
    expect(await (await respond(`${ORIGIN}/onsite?date=2026-12-11`, "navigate"))!.text()).toBe("<html>app</html>");
    // Data calls aren't touched.
    expect(respond("https://nczrjscihxnssuvrshgy.supabase.co/rest/v1/tickets", "cors")).toBeUndefined();

    listeners.message({ data: "skip-waiting" });
    expect(self.skipWaiting).toHaveBeenCalled();
  });
});
