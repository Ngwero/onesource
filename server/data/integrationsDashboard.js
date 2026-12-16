/**
 * One Source — Technology Dashboard: Integrations (Banks & Utilities).
 * Weekly status lives here. Runtime helpers enrich env-gated rows.
 *
 * Status values: completed | in_progress | at_risk | not_started
 */

import {
  getMailTransportLabel,
  isMailConfigured,
  isSupabaseConfigured,
  useSupabaseStorage,
} from "../lib/env.js";
import { getFeatureFlagsSync } from "../lib/featureFlags.js";
import { pushProvidersConfigured } from "../lib/pushService.js";

const STATUS = {
  completed: "completed",
  in_progress: "in_progress",
  at_risk: "at_risk",
  not_started: "not_started",
};

/** Editable week meta — bump when you refresh this dashboard. */
const WEEK_META = {
  /** ISO date (YYYY-MM-DD) of the Friday this report covers; null = auto (this week's Friday). */
  weekEndingOverride: null,
  /** Count of integrations newly marked live in this reporting week. */
  addedThisWeek: 0,
  /** Highlight under the title — override or leave null for auto summary. */
  summaryOverride: null,
};

function fridayOfWeek(d = new Date()) {
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = date.getUTCDay(); // 0 Sun … 5 Fri
  const delta = day <= 5 ? 5 - day : -1; // next Friday if Sat/Sun past? keep same-week Fri (back if Sat/Sun)
  const adj = day === 6 ? -1 : day === 0 ? -2 : delta;
  date.setUTCDate(date.getUTCDate() + adj);
  return date;
}

function formatDayMonth(isoOrDate) {
  const d = typeof isoOrDate === "string" ? new Date(`${isoOrDate}T12:00:00Z`) : isoOrDate;
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

function formatWeekEnding(isoOrDate) {
  const d = typeof isoOrDate === "string" ? new Date(`${isoOrDate}T12:00:00Z`) : isoOrDate;
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

function withinNextDays(iso, days = 14) {
  if (!iso) return false;
  const target = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(target.getTime())) return false;
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const end = new Date(start.getTime() + days * 86400000);
  end.setHours(23, 59, 59, 999);
  return target >= start && target <= end;
}

/**
 * Static catalogue of integrations. Status may be overridden by buildIntegrationsDashboard().
 * Major = banks/payment + critical utilities. Other = secondary product/platform hooks.
 */
export const MAJOR_INTEGRATIONS_BASE = [
  {
    id: "supabase",
    company: "Supabase",
    touchPoint: "Auth · Postgres · Storage",
    owner: "Platform",
    status: STATUS.completed,
    strategicValue: "Core — identity, catalogue, orders",
    weeklyProgress: "Service role + Storage in production paths",
    dependency: "SUPABASE_URL / SERVICE_ROLE_KEY",
    nextStep: "Keep SQL migrations applied (wishlists, support, returns)",
    timeline: "Live",
    goLiveAt: null,
  },
  {
    id: "railway",
    company: "Railway",
    touchPoint: "API host · health · public domain",
    owner: "Platform",
    status: STATUS.completed,
    strategicValue: "Production runtime for Express + admin",
    weeklyProgress: "Health endpoints and RAILWAY_PUBLIC_DOMAIN wiring",
    dependency: "Railway project / domain DNS",
    nextStep: "Monitor deploy health; mail via HTTPS (Brevo) on Hobby",
    timeline: "Live",
    goLiveAt: null,
  },
  {
    id: "email",
    company: "Email (Brevo / Resend / SMTP)",
    touchPoint: "OTP · order status · password reset",
    owner: "Platform",
    status: STATUS.completed,
    strategicValue: "Transactional trust & recovery",
    weeklyProgress: "Nodemailer + HTTPS API transports",
    dependency: "BREVO_API_KEY (preferred) or RESEND / SMTP_*",
    nextStep: "Confirm production FROM domain (one-sourcebrand.com)",
    timeline: "Live",
    goLiveAt: null,
  },
  {
    id: "push",
    company: "Push (FCM / APNs / Web Push)",
    touchPoint: "Device tokens · order alerts",
    owner: "Mobile / Platform",
    status: STATUS.in_progress,
    strategicValue: "Retention & delivery notifications",
    weeklyProgress: "Register + inbox hooks; send() still stub-logs",
    dependency: "FCM_SERVER_KEY / APNS_* / VAPID_* + FEATURE_PUSH",
    nextStep: "Wire provider SDKs once keys are in env",
    timeline: "Q4 — send path",
    goLiveAt: "2026-12-05",
  },
  {
    id: "mtn-momo",
    company: "MTN MoMo",
    touchPoint: "Mobile money checkout",
    owner: "Payments",
    status: STATUS.not_started,
    strategicValue: "Primary Uganda wallet rail",
    weeklyProgress: "Checkout can open Pesapal (MTN MoMo on their page)",
    dependency: "PESAPAL_CONSUMER_KEY + PESAPAL_CONSUMER_SECRET + pesapal.sql",
    nextStep: "Add Pesapal sandbox keys",
    timeline: "Blocked — Pesapal keys",
    goLiveAt: null,
    blockedReason: "Pesapal consumer key and secret are not set",
  },
  {
    id: "airtel-money",
    company: "Airtel Money",
    touchPoint: "Mobile money checkout",
    owner: "Payments",
    status: STATUS.not_started,
    strategicValue: "Second wallet rail for coverage",
    weeklyProgress: "Checkout can open Pesapal (Airtel Money on their page)",
    dependency: "PESAPAL_CONSUMER_KEY + PESAPAL_CONSUMER_SECRET + pesapal.sql",
    nextStep: "Add Pesapal sandbox keys",
    timeline: "Blocked — Pesapal keys",
    goLiveAt: null,
    blockedReason: "Pesapal consumer key and secret are not set",
  },
  {
    id: "card-gateway",
    company: "Pesapal cards",
    touchPoint: "Card checkout (Visa/Mastercard)",
    owner: "Payments",
    status: STATUS.not_started,
    strategicValue: "Cards + diaspora payers",
    weeklyProgress: "Pesapal hosted page is wired; waiting on API keys",
    dependency: "PESAPAL_CONSUMER_KEY + PESAPAL_CONSUMER_SECRET + pesapal.sql",
    nextStep: "Add Pesapal sandbox keys and run server/supabase/pesapal.sql",
    timeline: "Blocked — Pesapal keys",
    goLiveAt: null,
    blockedReason: "Pesapal consumer key and secret are not set",
  },
];

export const OTHER_INTEGRATIONS_BASE = [
  {
    id: "geo",
    name: "Geo / IP country",
    owner: "Platform",
    status: STATUS.completed,
    weeklyProgress: "Edge headers + country.is fallback",
    dependency: "Outbound HTTPS (optional)",
    nextStep: "None — monitor cache hit rate",
    timeline: "Live",
    goLiveAt: null,
  },
  {
    id: "image-transforms",
    name: "Image transforms / CDN",
    owner: "Platform",
    status: STATUS.completed,
    weeklyProgress: "Sharp /api/img + Supabase Storage render",
    dependency: "USE_SUPABASE_STORAGE / sharp",
    nextStep: "Prefer Storage CDN URLs over Railway proxy",
    timeline: "Live",
    goLiveAt: null,
  },
  {
    id: "feature-flags",
    name: "Feature flags",
    owner: "Platform",
    status: STATUS.completed,
    weeklyProgress: "Env + JSON + optional remote URL / region",
    dependency: "FEATURE_* / FEATURE_FLAGS_JSON",
    nextStep: "Tighten production defaults (opt-in)",
    timeline: "Live",
    goLiveAt: null,
  },
  {
    id: "sentry",
    name: "Sentry (error tracking)",
    owner: "Platform",
    status: STATUS.in_progress,
    weeklyProgress: "Web client wired (@sentry/react); Node SDK not installed",
    dependency: "VITE_SENTRY_DSN / FEATURE_SENTRY; SENTRY_DSN reserved",
    nextStep: "Enable DSN in prod; add @sentry/node on API",
    timeline: "Client ready · server TBD",
    goLiveAt: "2026-11-21",
  },
  {
    id: "reviews-qa",
    name: "Reviews & product Q&A",
    owner: "Catalogue",
    status: STATUS.completed,
    weeklyProgress: "product_reviews + product_questions services",
    dependency: "Supabase SQL applied",
    nextStep: "Optional admin moderation surface",
    timeline: "Live",
    goLiveAt: null,
  },
  {
    id: "wishlists",
    name: "Wishlists & sharing",
    owner: "Storefront",
    status: STATUS.completed,
    weeklyProgress: "API + Lists / shared pages behind flags",
    dependency: "FEATURE_WISHLISTS (+ SHARE) + wishlists.sql",
    nextStep: "Confirm flags on for production regions",
    timeline: "Live (flagged)",
    goLiveAt: null,
  },
  {
    id: "timed-deals",
    name: "Timed deals",
    owner: "Growth",
    status: STATUS.completed,
    weeklyProgress: "deals API + admin create endpoint",
    dependency: "FEATURE_TIMED_DEALS + deals table",
    nextStep: "Full deals admin UI if ops need it",
    timeline: "Live (flagged)",
    goLiveAt: null,
  },
  {
    id: "returns",
    name: "Returns (status only)",
    owner: "Ops",
    status: STATUS.completed,
    weeklyProgress: "Return requests; no payment refunds",
    dependency: "FEATURE_RETURNS + returns SQL",
    nextStep: "Refund path after payment rails live",
    timeline: "Live (flagged)",
    goLiveAt: null,
  },
  {
    id: "support-chat",
    name: "Support chat",
    owner: "CX",
    status: STATUS.completed,
    weeklyProgress: "Threads + admin list in Sales → Support",
    dependency: "FEATURE_SUPPORT_CHAT + support-chat.sql",
    nextStep: "Staffing / SLA playbook",
    timeline: "Live (flagged)",
    goLiveAt: null,
  },
  {
    id: "subscriptions-cron",
    name: "Subscriptions cron",
    owner: "Retention",
    status: STATUS.completed,
    weeklyProgress: "Reorder reminders via INTERNAL_CRON_SECRET",
    dependency: "FEATURE_SUBSCRIPTIONS + cron secret",
    nextStep: "Auto-charge only after payment rails",
    timeline: "Live (reminders)",
    goLiveAt: null,
  },
  {
    id: "marketplace",
    name: "Sellers / marketplace",
    owner: "Marketplace",
    status: STATUS.in_progress,
    weeklyProgress: "Seller profiles API; suppliers admin mature",
    dependency: "FEATURE_MARKETPLACE + sellers SQL",
    nextStep: "Commission / ratings beyond placeholders",
    timeline: "In progress",
    goLiveAt: "2026-12-12",
  },
  {
    id: "membership",
    name: "One Source Plus (membership)",
    owner: "Growth",
    status: STATUS.completed,
    weeklyProgress: "Enrol + free-delivery threshold hooks",
    dependency: "FEATURE_MEMBERSHIP + profiles-plus.sql",
    nextStep: "Paid membership billing after payments",
    timeline: "Live (flagged)",
    goLiveAt: null,
  },
];

function enrichMajor(row, runtime) {
  const next = { ...row };
  if (row.id === "supabase") {
    if (!runtime.supabaseConfigured) {
      next.status = STATUS.at_risk;
      next.weeklyProgress = "SUPABASE_* missing — API falls back to local seed";
      next.nextStep = "Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY";
      next.timeline = "Blocked — env";
    } else {
      next.status = STATUS.completed;
      next.weeklyProgress = runtime.supabaseStorage
        ? "Auth/DB live · Storage uploads enabled"
        : "Auth/DB live · Storage flag off (local uploads)";
    }
  }
  if (row.id === "email") {
    if (!runtime.mailConfigured) {
      next.status = STATUS.at_risk;
      next.weeklyProgress = "No mail transport configured";
      next.nextStep = "Set BREVO_API_KEY (or Resend / SMTP_*)";
      next.timeline = "Blocked — env";
      next.dependency = "BREVO_API_KEY / RESEND_API_KEY / SMTP_*";
    } else {
      next.status = STATUS.completed;
      next.weeklyProgress = `Transport: ${runtime.mailLabel}`;
    }
  }
  if (row.id === "push") {
    const { apns, fcm, webPush } = runtime.pushProviders;
    const any = apns || fcm || webPush;
    next.status = STATUS.in_progress;
    next.weeklyProgress = any
      ? `Keys present (FCM ${fcm ? "✓" : "—"} · APNs ${apns ? "✓" : "—"} · VAPID ${webPush ? "✓" : "—"}) — send still stubbed`
      : "Token registration ready; provider keys absent — send stub-logs only";
    if (!runtime.flags.pushNotifications) {
      next.dependency = `${row.dependency} (flag off)`;
    }
  }
  if (row.id === "mtn-momo" || row.id === "airtel-money" || row.id === "card-gateway") {
    const pesapalOn = Boolean(
      process.env.PESAPAL_CONSUMER_KEY?.trim() && process.env.PESAPAL_CONSUMER_SECRET?.trim()
    );
    const mode = process.env.PESAPAL_ENV?.trim().toLowerCase() === "live" ? "live" : "sandbox";
    if (pesapalOn) {
      next.status = STATUS.in_progress;
      next.blockedReason = undefined;
      next.weeklyProgress = `Pesapal ${mode} keys set — hosted checkout (card, MTN MoMo, Airtel Money)`;
      next.nextStep = "Run server/supabase/pesapal.sql, then pay a test order";
      next.timeline = mode === "live" ? "Live keys" : "Sandbox";
    } else {
      next.status = STATUS.not_started;
    }
  }
  return next;
}

function enrichOther(row, runtime) {
  const next = { ...row };
  if (row.id === "sentry") {
    const client = Boolean(process.env.VITE_SENTRY_DSN?.trim()) || runtime.flags.sentry;
    const server = Boolean(process.env.SENTRY_DSN?.trim());
    if (server && client) {
      next.status = STATUS.completed;
      next.weeklyProgress = "Client + server DSN configured";
      next.timeline = "Live";
    } else if (client || server) {
      next.status = STATUS.in_progress;
      next.weeklyProgress = client
        ? "Web DSN/flag on; Node Sentry not wired"
        : "SENTRY_DSN set but Node SDK not installed; web client optional";
    } else {
      next.status = STATUS.in_progress;
      next.weeklyProgress = "Client package present; DSN not set in this env";
    }
  }
  if (row.id === "wishlists" && !runtime.flags.wishlists) {
    next.weeklyProgress = `${row.weeklyProgress} (FEATURE_WISHLISTS off here)`;
  }
  if (row.id === "timed-deals" && !runtime.flags.timedDeals) {
    next.weeklyProgress = `${row.weeklyProgress} (FEATURE_TIMED_DEALS off here)`;
  }
  if (row.id === "returns" && !runtime.flags.returns) {
    next.weeklyProgress = `${row.weeklyProgress} (FEATURE_RETURNS off here)`;
  }
  if (row.id === "support-chat" && !runtime.flags.supportChat) {
    next.weeklyProgress = `${row.weeklyProgress} (FEATURE_SUPPORT_CHAT off here)`;
  }
  if (row.id === "subscriptions-cron" && !runtime.flags.subscriptions) {
    next.weeklyProgress = `${row.weeklyProgress} (FEATURE_SUBSCRIPTIONS off here)`;
  }
  if (row.id === "marketplace") {
    if (!runtime.flags.marketplace) {
      next.weeklyProgress = `${row.weeklyProgress} (FEATURE_MARKETPLACE off here)`;
    }
  }
  if (row.id === "membership" && !runtime.flags.membership) {
    next.weeklyProgress = `${row.weeklyProgress} (FEATURE_MEMBERSHIP off here)`;
  }
  if (row.id === "image-transforms") {
    next.weeklyProgress = runtime.supabaseStorage
      ? "Supabase Storage render + Sharp /api/img fallback"
      : "Sharp /api/img active (Storage uploads off)";
  }
  return next;
}

function buildScorecard(major, other) {
  const all = [...major, ...other];
  const count = (s) => all.filter((r) => r.status === s).length;
  const goLiveNext2Weeks = all.filter((r) => withinNextDays(r.goLiveAt, 14)).length;
  const live = count(STATUS.completed);
  const atRisk = count(STATUS.at_risk);
  const notStarted = count(STATUS.not_started);
  return {
    total: all.length,
    completed: live,
    inProgress: count(STATUS.in_progress),
    /** KPI “At risk / blocked” includes not-started payment rails. */
    atRisk: atRisk + notStarted,
    atRiskOnly: atRisk,
    notStarted,
    goLiveNext2Weeks,
    integrationsLive: { live, total: all.length },
  };
}

function composeSummarySentence(scorecard, major, other) {
  if (WEEK_META.summaryOverride) return WEEK_META.summaryOverride;
  const soon = [...major, ...other]
    .filter((r) => r.goLiveAt && withinNextDays(r.goLiveAt, 21))
    .sort((a, b) => String(a.goLiveAt).localeCompare(String(b.goLiveAt)));
  const blockedPayments = major.filter(
    (r) =>
      ["mtn-momo", "airtel-money", "card-gateway"].includes(r.id) &&
      r.status === STATUS.not_started
  ).length;
  const paymentNote = blockedPayments
    ? `${blockedPayments} payment rails waiting on Pesapal keys.`
    : "Pesapal checkout is wired for cards, MTN MoMo, and Airtel Money.";
  if (soon.length) {
    const first = soon[0];
    const label = first.company || first.name;
    return `${soon.length} integration${soon.length === 1 ? "" : "s"} targeting go-live by ${formatDayMonth(first.goLiveAt)} (${label}); ${paymentNote}`;
  }
  if (scorecard.atRisk > 0) {
    return `${scorecard.atRisk} integration${scorecard.atRisk === 1 ? "" : "s"} at risk (env/config); ${paymentNote}`;
  }
  return `${scorecard.completed} of ${scorecard.total} integrations live; ${paymentNote}`;
}

/**
 * @returns {object} Full Technology Dashboard payload for GET /api/admin/integrations
 */
export function buildIntegrationsDashboard() {
  const flags = getFeatureFlagsSync();
  const runtime = {
    supabaseConfigured: isSupabaseConfigured(),
    supabaseStorage: useSupabaseStorage(),
    mailConfigured: isMailConfigured(),
    mailLabel: getMailTransportLabel(),
    pushProviders: pushProvidersConfigured(),
    flags,
    cronSecret: Boolean(process.env.INTERNAL_CRON_SECRET?.trim()),
  };

  const major = MAJOR_INTEGRATIONS_BASE.map((r) => enrichMajor(r, runtime));
  const other = OTHER_INTEGRATIONS_BASE.map((r) => enrichOther(r, runtime));
  const scorecard = buildScorecard(major, other);

  const weekEndingDate = WEEK_META.weekEndingOverride
    ? new Date(`${WEEK_META.weekEndingOverride}T12:00:00Z`)
    : fridayOfWeek(new Date());
  const weekEndingIso = weekEndingDate.toISOString().slice(0, 10);

  return {
    ok: true,
    brand: "One Source",
    title: "Integrations: Banks & Utilities",
    subtitle:
      "Banks, utilities, messaging and commerce — status, dependencies and go-live timelines",
    tag: "TECHNOLOGY DASHBOARD",
    weekEnding: weekEndingIso,
    weekEndingLabel: formatWeekEnding(weekEndingDate),
    addedThisWeek: WEEK_META.addedThisWeek,
    summary: composeSummarySentence(scorecard, major, other),
    scorecard,
    statusKey: [
      { id: STATUS.completed, label: "Completed" },
      { id: STATUS.in_progress, label: "In progress" },
      { id: STATUS.at_risk, label: "At risk" },
      { id: STATUS.not_started, label: "Not started" },
    ],
    majorIntegrations: major,
    otherIntegrations: other,
    runtime: {
      supabaseConfigured: runtime.supabaseConfigured,
      supabaseStorage: runtime.supabaseStorage,
      mailConfigured: runtime.mailConfigured,
      mailLabel: runtime.mailLabel,
      pushProviders: runtime.pushProviders,
      featureFlags: flags,
      cronSecretConfigured: runtime.cronSecret,
    },
    footer: "One Source · Weekly Performance · Internal",
    updatedAt: new Date().toISOString(),
  };
}

// Silence unused helper leftover from draft (keep friday helpers exported for tests)
export { formatDayMonth, fridayOfWeek, STATUS };
