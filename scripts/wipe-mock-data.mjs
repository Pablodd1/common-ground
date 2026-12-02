// Repeatable production cleanup script: erases all mock/demo people, sample
// posts, test posts from the demo account, and accumulated smoke debris.
//
// Usage:
//   npm run wipe:mock                      # dry-run (shows what would be erased)
//   npm run wipe:mock -- --execute         # erase mock/test data (keeps demo login for smoke)
//   npm run wipe:mock -- --execute --remove-demo-admin
//                                          # also deletes demo@unitecusadesign.com from DB + Supabase Auth
import fs from "fs";
import path from "path";
import postgres from "postgres";

const args = new Set(process.argv.slice(2));
const execute = args.has("--execute");
const removeDemoAdmin = args.has("--remove-demo-admin");

// Load local .env if DATABASE_URL isn't already supplied via shell environment.
if (!process.env.DATABASE_URL) {
  const envPath = path.resolve(process.cwd(), ".env");
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (match && !process.env[match[1]]) {
        process.env[match[1]] = match[2].replace(/^["']|["']$/g, "");
      }
    }
  }
}

const databaseUrl = process.env.DATABASE_URL;
const supabaseUrl = (process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL ?? "").replace(/\/+$/, "");
const supabaseSecret = process.env.SUPABASE_SECRET_KEY ?? "";
const demoAdminEmail = (process.env.DEMO_ADMIN_EMAIL ?? "demo@unitecusadesign.com").toLowerCase();
const smokeFixtureEmail = (process.env.SMOKE_OFFBOARD_EMAIL ?? "smoke-offboarding@unitecusadesign.com").toLowerCase();

if (!databaseUrl) {
  console.error("DATABASE_URL is required (set it in env or .env).");
  process.exit(2);
}

const sql = postgres(databaseUrl, { ssl: "require", prepare: false });

try {
  const demoUsers = await sql`
    SELECT id, email, name, "authId"
    FROM users
    WHERE "isDemo" = true
    ORDER BY id
  `;
  const demoAdmin = await sql`
    SELECT id, email, name, "authId"
    FROM users
    WHERE lower(email) = ${demoAdminEmail}
    LIMIT 1
  `;
  const smokeFixture = await sql`
    SELECT id, email, name, "disabledAt"
    FROM users
    WHERE lower(email) = ${smokeFixtureEmail}
    LIMIT 1
  `;

  const demoAdminId = demoAdmin[0]?.id ?? null;
  const smokeFixtureId = smokeFixture[0]?.id ?? null;
  const serviceAccountIds = [demoAdminId, smokeFixtureId].filter((v) => v !== null);

  const demoUserPosts = demoUsers.length
    ? await sql`SELECT id, left(body, 60) AS snippet FROM posts WHERE "authorId" = ANY(${demoUsers.map((u) => u.id)}) ORDER BY id`
    : [];
  const demoAdminPosts = demoAdminId !== null
    ? await sql`SELECT id, left(body, 60) AS snippet FROM posts WHERE "authorId" = ${demoAdminId} ORDER BY id`
    : [];
  const smokePosts = await sql`SELECT id, left(body, 60) AS snippet FROM posts WHERE body LIKE '[smoke %' ORDER BY id`;

  const [{ c: serviceAssistantCount }] = serviceAccountIds.length
    ? await sql`SELECT count(*)::int AS c FROM "assistantMessages" WHERE "userId" = ANY(${serviceAccountIds})`
    : [{ c: 0 }];
  const [{ c: serviceNotificationCount }] = serviceAccountIds.length
    ? await sql`SELECT count(*)::int AS c FROM notifications WHERE "userId" = ANY(${serviceAccountIds})`
    : [{ c: 0 }];

  console.log(`\nMode: ${execute ? "EXECUTE (writing changes)" : "DRY-RUN (pass --execute to apply)"}`);
  console.log(`- Fake demo users (isDemo=true): ${demoUsers.length} (${demoUsers.map((u) => u.name).join(", ") || "none"})`);
  console.log(`- Posts by fake demo users: ${demoUserPosts.length}`);
  console.log(`- Test posts by ${demoAdminEmail}: ${demoAdminPosts.length}`);
  console.log(`- Leftover [smoke ...] posts: ${smokePosts.length}`);
  console.log(`- Accumulated assistantMessages on demo/smoke accounts: ${serviceAssistantCount}`);
  console.log(`- Accumulated notifications on demo/smoke accounts: ${serviceNotificationCount}`);
  console.log(`- Smoke fixture (${smokeFixtureEmail}): ${smokeFixture[0] ? (smokeFixture[0].disabledAt ? "already disabled/hidden" : "will disable/hide from People") : "not present"}`);
  if (removeDemoAdmin) {
    console.log(`- Demo admin (${demoAdminEmail}): WILL BE DELETED from Postgres + Supabase Auth`);
  } else {
    console.log(`- Demo admin (${demoAdminEmail}): kept (pass --remove-demo-admin once your owner account is live & smoke is updated)`);
  }

  if (!execute) {
    console.log("\nDry-run complete. Re-run with --execute to apply.\n");
    process.exit(0);
  }

  await sql.begin(async (tx) => {
    if (demoUsers.length) {
      await tx`DELETE FROM users WHERE "isDemo" = true`;
    }
    if (demoAdminId !== null) {
      await tx`DELETE FROM posts WHERE "authorId" = ${demoAdminId}`;
    }
    await tx`DELETE FROM posts WHERE body LIKE '[smoke %'`;
    if (serviceAccountIds.length) {
      await tx`DELETE FROM "assistantMessages" WHERE "userId" = ANY(${serviceAccountIds})`;
      await tx`DELETE FROM notifications WHERE "userId" = ANY(${serviceAccountIds})`;
    }
    if (smokeFixtureId !== null) {
      await tx`UPDATE users SET "disabledAt" = coalesce("disabledAt", now()) WHERE id = ${smokeFixtureId}`;
    }
    if (removeDemoAdmin && demoAdminId !== null) {
      await tx`DELETE FROM users WHERE id = ${demoAdminId}`;
    }
  });

  if (removeDemoAdmin && demoAdmin[0]?.authId && supabaseUrl && supabaseSecret) {
    const resp = await fetch(`${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(demoAdmin[0].authId)}`, {
      method: "DELETE",
      headers: { apikey: supabaseSecret, Authorization: `Bearer ${supabaseSecret}` },
    });
    if (!resp.ok && resp.status !== 404) {
      console.warn(`Warning: Supabase Auth delete for ${demoAdminEmail} returned HTTP ${resp.status}`);
    } else {
      console.log(`Deleted ${demoAdminEmail} from Supabase Auth.`);
    }
  }

  const remainingUsers = await sql`
    SELECT id, email, name, role, "isDemo", "disabledAt" IS NOT NULL AS disabled
    FROM users ORDER BY id
  `;
  const [{ c: remainingPosts }] = await sql`SELECT count(*)::int AS c FROM posts`;
  const [{ c: remainingNotes }] = await sql`SELECT count(*)::int AS c FROM notifications`;
  const [{ c: remainingAi }] = await sql`SELECT count(*)::int AS c FROM "assistantMessages"`;

  console.log("\nWipe complete. Remaining state:");
  console.log(`- Users (${remainingUsers.length}):`, remainingUsers.map((u) => `${u.email} [${u.role}${u.disabled ? ", hidden/disabled" : ""}]`).join(", ") || "none");
  console.log(`- Posts: ${remainingPosts}`);
  console.log(`- Notifications: ${remainingNotes}`);
  console.log(`- Assistant messages: ${remainingAi}\n`);
} finally {
  await sql.end();
}
