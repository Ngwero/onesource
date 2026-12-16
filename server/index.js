import express from "express";
import { createAuthorization, ADMIN_COOKIE, requestToken } from "./lib/apiAuthorization.js";
import cors from "cors";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { env, isSupabaseConfigured, getMailTransportLabel, isMailConfigured, useSupabaseStorage } from "./lib/env.js";
import productsRouter from "./routes/products.js";
import categoriesRouter from "./routes/categories.js";
import uploadRouter from "./routes/upload.js";
import heroRouter from "./routes/hero.js";
import kitchenRouter from "./routes/kitchen.js";
import ordersRouter from "./routes/orders.js";
import adminRouter from "./routes/admin.js";
import suppliersRouter from "./routes/suppliers.js";
import packagingRouter from "./routes/packaging.js";
import authRouter from "./routes/auth.js";
import imgRouter from "./routes/img.js";
import notificationsRouter from "./routes/notifications.js";
import appVersionRouter from "./routes/appVersion.js";
import geoRouter from "./routes/geo.js";
import featuresRouter from "./routes/features.js";
import flagsRouter from "./routes/flags.js";
import wishlistsRouter from "./routes/wishlists.js";
import dealsRouter from "./routes/deals.js";
import membershipRouter from "./routes/membership.js";
import cartRouter from "./routes/cart.js";
import cartUpsellRouter from "./routes/cartUpsell.js";
import returnsRouter from "./routes/returns.js";
import supportRouter from "./routes/support.js";
import pushRouter from "./routes/push.js";
import subscriptionsRouter from "./routes/subscriptions.js";
import internalRouter from "./routes/internal.js";
import sellersRouter from "./routes/sellers.js";
import paymentsRouter from "./routes/payments.js";
import medconnectRouter from "./routes/medconnect.js";
import { requestIdMiddleware } from "./lib/requestLog.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = env.port;

/** Bare domain → www, so carts/logins (stored per origin) stay on one site. */
app.use((req, res, next) => {
  const host = String(req.headers["x-forwarded-host"] || req.get("host") || "")
    .split(",")[0]
    .trim()
    .toLowerCase();
  if (host === "onesourco.com") {
    return res.redirect(301, `https://www.onesourco.com${req.originalUrl}`);
  }
  next();
});

app.use(cors({ origin: true }));
app.use(express.json({ limit: "2mb" }));
app.use(requestIdMiddleware);

app.use((req, res, next) => {
  if (req.path.startsWith("/api/upload") || req.path.startsWith("/uploads/")) {
    res.on("finish", () => {
      console.log(
        `[http] ${new Date().toISOString()} ${req.method} ${req.path} → ${res.statusCode}`
      );
    });
  }
  next();
});

/** Railway deploy healthcheck: process is up and serving. No DB call, so a slow or
 * busy Supabase can't fail the deploy and leave the old version live. */
app.get("/api/health/live", (_req, res) => {
  res.set("Cache-Control", "no-store").json({ ok: true, shop: serveShop });
});

app.get("/api/health", (_req, res) => {
  // This endpoint is used by mobile clients as a connectivity check. A full
  // COUNT(*) made healthy devices look offline whenever Supabase was busy.
  res.set("Cache-Control", "no-store").json({
    ok: true,
    database: isSupabaseConfigured() ? "supabase" : "local-seed",
  });
});

const authorization = createAuthorization();
app.use("/api", authorization.guard);
app.get("/api/admin/session", (_req, res) => res.json({ ok: true }));
app.post("/api/admin/session", (req, res) => {
  const { token } = requestToken(req);
  const secure = req.secure || req.get("x-forwarded-proto") === "https";
  res.cookie(ADMIN_COOKIE, token, { httpOnly: true, secure, sameSite: "strict", path: "/", maxAge: 60 * 60 * 1000 });
  res.json({ ok: true });
});
app.delete("/api/admin/session", (_req, res) => {
  res.clearCookie(ADMIN_COOKIE, { path: "/", httpOnly: true, sameSite: "strict" });
  res.json({ ok: true });
});
app.use("/api/products", productsRouter);
app.use("/api/categories", categoriesRouter);
app.use("/api/upload", uploadRouter);
app.use("/api/hero", heroRouter);
app.use("/api/kitchen", kitchenRouter);
app.use("/api/orders", ordersRouter);
app.use("/api/auth", authRouter);
app.use("/api/admin", adminRouter);
app.use("/api/suppliers", suppliersRouter);
app.use("/api/packaging", packagingRouter);
app.use("/api/notifications", notificationsRouter);
app.use("/api/img", imgRouter);
app.use("/api/app-version", appVersionRouter);
app.use("/api/geo", geoRouter);
app.use("/api/features", featuresRouter);
app.use("/api/flags", flagsRouter);
app.use("/api/wishlists", wishlistsRouter);
app.use("/api/deals", dealsRouter);
app.use("/api/membership", membershipRouter);
app.use("/api/cart", cartRouter);
app.use("/api/cart/upsell", cartUpsellRouter);
app.use("/api/returns", returnsRouter);
app.use("/api/support", supportRouter);
app.use("/api/push", pushRouter);
app.use("/api/subscriptions", subscriptionsRouter);
app.use("/api/internal", internalRouter);
app.use("/api/sellers", sellersRouter);
app.use("/api/payments", paymentsRouter);
app.use("/api/medconnect", medconnectRouter);

const uploadsDir = path.join(__dirname, "uploads");
const storageBucket = process.env.SUPABASE_STORAGE_BUCKET?.trim() || "images";

app.get(/^\/uploads\/(.+)$/, async (req, res) => {
  const rel = req.params[0];
  const localPath = path.join(uploadsDir, rel);

  if (fs.existsSync(localPath)) {
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    return res.sendFile(localPath);
  }

  if (isSupabaseConfigured()) {
    const base = env.supabaseUrl.replace(/\/$/, "");
    const url = `${base}/storage/v1/object/public/${storageBucket}/${rel}`;
    return res.redirect(302, url);
  }

  res.status(404).end();
});

const adminDir = path.join(__dirname, "public");
const adminHtml = path.join(adminDir, "admin.html");

app.get(["/admin", "/admin/", "/admin/integrations", "/admin/integrations/"], (_req, res) => {
  res.sendFile(adminHtml);
});
app.use("/admin", express.static(adminDir));

const shopDist = path.join(__dirname, "..", "dist");
const shopIndex = path.join(shopDist, "index.html");
const serveShop = fs.existsSync(shopIndex);

function requestOrigin(req) {
  const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "https")
    .split(",")[0]
    .trim();
  const host = String(req.headers["x-forwarded-host"] || req.get("host") || "")
    .split(",")[0]
    .trim();
  if (!host) return "";
  return `${proto}://${host}`;
}

/** Bump when share preview copy/image changes so WhatsApp re-scrapes. */
const OG_SHARE_VERSION = "20260725d";

function ogMetaForPath(pathname) {
  const path = String(pathname || "/").split("?")[0];
  if (path === "/kitchen" || path.startsWith("/kitchen/")) {
    return {
      title: "One Source Kitchen Ware — Everything on One Place",
      description:
        "Cookware, cabinets, and kitchen essentials — shop One Source, everything on one place.",
    };
  }
  if (path === "/cosmetics" || path.startsWith("/cosmetics/")) {
    return {
      title: "One Source Cosmetics — Skincare & Sun Care",
      description:
        "Clabane skincare, sunscreen, serums and body care — delivered with your One Source order.",
    };
  }
  return {
    title: "One Source — Everything on One Place",
    description:
      "Shop fresh foods, kitchen ware, and everyday essentials — all in one place.",
  };
}

function sendShopIndex(req, res) {
  const origin = requestOrigin(req) || "https://www.onesourco.com";
  const pathname = req.path || "/";
  const { title, description } = ogMetaForPath(pathname);
  const pageUrl = `${origin}${pathname === "/" ? "/" : pathname}`;
  // Version query forces scrapers (WhatsApp) to drop the old cached preview image.
  const imageUrl = `${origin}/brand/og-share.png?v=${OG_SHARE_VERSION}`;

  fs.promises
    .readFile(shopIndex, "utf8")
    .then((html) => {
      const out = html
        .replaceAll("__OG_TITLE__", title)
        .replaceAll("__OG_DESCRIPTION__", description)
        .replaceAll("__OG_URL__", pageUrl)
        .replaceAll("__OG_IMAGE__", imageUrl)
        .replaceAll("__OG_ORIGIN__", origin)
        .replace(
          /<title>[^<]*<\/title>/,
          `<title>${title.replace(/</g, "")}</title>`
        );
      res.type("html").set("Cache-Control", "no-cache").send(out);
    })
    .catch(() => {
      res.sendFile(shopIndex);
    });
}

if (serveShop) {
  // Hashed build files: cache forever, and 404 when missing (never fall through to
  // index.html — browsers would run HTML as JS and stay on the loader after a deploy).
  app.use(
    "/assets",
    express.static(path.join(shopDist, "assets"), {
      immutable: true,
      maxAge: "1y",
    }),
    (_req, res) => res.status(404).end()
  );
  app.use(
    express.static(shopDist, {
      index: false,
      setHeaders(res, filePath) {
        if (filePath.endsWith(".html")) {
          res.setHeader("Cache-Control", "no-cache");
        }
      },
    })
  );
}

app.get("/", (req, res) => {
  if (serveShop) {
    sendShopIndex(req, res);
    return;
  }
  res.redirect("/admin");
});

if (serveShop) {
  app.get("*", (req, res, next) => {
    if (
      req.path.startsWith("/api") ||
      req.path.startsWith("/admin") ||
      req.path.startsWith("/uploads")
    ) {
      return next();
    }
    sendShopIndex(req, res);
  });
}

app.listen(PORT, () => {
  console.log(`Stock API running at http://localhost:${PORT}`);
  if (serveShop) {
    console.log(`Shop: served from dist/ (same origin, /api)`);
  }
  console.log(`Admin panel: http://localhost:${PORT}/admin`);
  console.log(
    isSupabaseConfigured()
      ? useSupabaseStorage()
        ? "Uploads: Supabase Storage (live URLs — shop + Railway)"
        : "Uploads: local disk (USE_SUPABASE_STORAGE=false)"
      : "Warning: Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in server/.env (npm run check:env)"
  );
  console.log(
    isMailConfigured()
      ? `Mail: ${getMailTransportLabel()}`
      : "Warning: email not configured — set BREVO_API_KEY (Railway) or SMTP_* (see server/.env.example)"
  );
});
