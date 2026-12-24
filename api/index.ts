let appPromise: Promise<any> | null = null;

async function getApp() {
  if (!appPromise) {
    appPromise = import("../src/server.js").then((m) => m.default || m.app);
  }
  return appPromise;
}

export default async function handler(req: any, res: any) {
  try {
    const app = await getApp();
    return app(req, res);
  } catch (err: any) {
    const msg = err instanceof Error ? err.message : "Server initialization failed";
    console.error("[Vercel Boot Error]", msg);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          error: "Function initialization failed",
          hint: "Deploy with render.yaml / Dockerfile on Render or Railway for native Node 24 + persistent SQLite + SSE.",
          runtime: process.version,
        })
      );
    }
  }
}
