/**
 * mesh-cli CLI entrypoint — wired up at /usr/local/bin/mesh-cli in the image
 * (see Dockerfile). Each subcommand is implemented in src/scripts/usage-*.ts and
 * exports an async `main(argv)`. Reads the usage:* daily buckets directly from
 * Redis (same REDIS_URL the backend uses), so it must run inside the container:
 *
 *   docker compose exec mesh-router-backend mesh-cli            # help
 *   docker compose exec mesh-router-backend mesh-cli summary
 *   docker compose exec mesh-router-backend mesh-cli app nextcloud --days 7
 *   docker compose exec mesh-router-backend mesh-cli top --top 10 --json
 */

import { main as usageApp } from "../scripts/usage-app.js";
import { main as usageTop } from "../scripts/usage-top.js";
import { main as usageSummary } from "../scripts/usage-summary.js";
import { main as resetLink } from "../scripts/reset-link.js";
import { main as dns } from "../scripts/dns.js";
import { main as backfillOwnerUid } from "../scripts/backfill-owner-uid.js";
import { main as guard } from "../scripts/guard.js";
import { main as storeDiff } from "../scripts/store-diff.js";
import { main as backfillEmail } from "../scripts/backfill-email.js";
import { main as cleanup } from "../scripts/cleanup.js";
import { main as cutoverCheck } from "../scripts/cutover-check.js";
import { main as domains } from "../scripts/domains.js";

type Command = {
  name: string;
  description: string;
  run: (argv: string[]) => Promise<void>;
};

const COMMANDS: Command[] = [
  {
    name: "domains",
    description: "Active domains (routes within INACTIVE_DOMAIN_DAYS): online, last seen, routes, release in, dns. [--json].",
    run: domains,
  },
  {
    name: "summary",
    description: "Global headline: distinct active users + top apps. [--date YYYY-MM-DD] [--days N] [--json].",
    run: usageSummary,
  },
  {
    name: "app",
    description: "Active users for one app (DAU/WAU/MAU by default): <app> [--days N] [--date YYYY-MM-DD] [--json].",
    run: usageApp,
  },
  {
    name: "top",
    description: "Apps ranked by active users: [--date YYYY-MM-DD] [--days N] [--top N] [--json].",
    run: usageTop,
  },
  {
    name: "reset-link",
    description: "Generate a Firebase password-reset link (does not send mail): <email> [--json].",
    run: resetLink,
  },
  {
    name: "dns",
    description: "Nameserver: status|delegate|force|probe|sync <user>, allow (ip.<zone> allowlist). `mesh-cli dns` for usage.",
    run: dns,
  },
  {
    name: "backfill-owner-uid",
    description: "Write ownerUid (Firebase uid of the owner) on nsl-router docs without one; only when that Firebase user exists. Dry-run unless --apply. [--json].",
    run: backfillOwnerUid,
  },
  {
    name: "guard",
    description: "Fleet ban list: status|fleet|lift <addr>|refresh [--json].",
    run: guard,
  },
  {
    name: "store-diff",
    description: "Compare Firestore nsl-router and MongoDB from the source of truth (STORE); --repair makes the copy match. [--json]. Needs MONGO_URL.",
    run: storeDiff,
  },
  {
    name: "backfill-email",
    description: "Copy each owner's Firebase account email into its record (served by /user/email without Firebase). Dry-run unless --apply. [--json].",
    run: backfillEmail,
  },
  {
    name: "cleanup",
    description: "Release the names of owners inactive for INACTIVE_DOMAIN_DAYS. Dry-run unless --apply. [--json].",
    run: cleanup,
  },
  {
    name: "cutover-check",
    description: "Ready for STORE=mongo with Firestore as the way back? MongoDB, indexes, stores in sync, emails, reverse mirror. [--json].",
    run: cutoverCheck,
  },
];

function printHelp(): void {
  console.log("Usage: mesh-cli <command> [args...]");
  console.log("");
  console.log("App-usage (DAU) KPIs for mesh-router. Run inside the container,");
  console.log("e.g. `docker compose exec mesh-router-backend mesh-cli summary`.");
  console.log("");
  console.log("Commands:");
  const width = Math.max(...COMMANDS.map((c) => c.name.length));
  for (const c of COMMANDS) {
    console.log(`  ${c.name.padEnd(width)}  ${c.description}`);
  }
  console.log("");
  console.log("Data is a rolling ~90-day window of distinct (user, app, day) tuples.");
}

async function dispatch(argv: string[]): Promise<number> {
  const [head, ...rest] = argv;
  if (!head || head === "--help" || head === "-h" || head === "help") {
    printHelp();
    return 0;
  }
  const cmd = COMMANDS.find((c) => c.name === head);
  if (!cmd) {
    console.error(`mesh-cli: unknown command '${head}'\n`);
    printHelp();
    return 1;
  }
  await cmd.run(rest);
  // a command reports a failed check through process.exitCode
  return typeof process.exitCode === "number" ? process.exitCode : 0;
}

dispatch(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
);
