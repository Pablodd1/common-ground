// Production smoke suite for Unitec Familia (and white-label deployments).
//
// Usage: BASE_URL=https://… SMOKE_EMAIL=… SMOKE_PASSWORD=… node scripts/smoke.mjs
// Exercises every critical path end-to-end against a live deployment and
// cleans up after itself (deletes the post/file/ticket/assistant history and
// smoke notifications it creates, and leaves the smoke fixture disabled at
// rest so real staff never see it in the directory). Exit code 0 only when
// everything passed.
const BASE = (process.env.BASE_URL ?? "").replace(/\/+$/, "");
const EMAIL = process.env.SMOKE_EMAIL ?? "";
const PASSWORD = process.env.SMOKE_PASSWORD ?? "";
const OFFBOARD_EMAIL = process.env.SMOKE_OFFBOARD_EMAIL ?? `smoke-offboarding@unitecusadesign.com`;
const OFFBOARD_PASSWORD = process.env.SMOKE_OFFBOARD_PASSWORD ?? "SmokeOffboard-2026!x";

if (!BASE || !EMAIL || !PASSWORD) {
  console.error("BASE_URL, SMOKE_EMAIL and SMOKE_PASSWORD are required.");
  process.exit(2);
}

let passed = 0;
let failed = 0;
const failures = [];

function ok(name, condition, detail = "") {
  if (condition) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    failures.push(`${name}${detail ? ` — ${detail}` : ""}`);
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function cookieHeader(jar) {
  return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
}

function absorbSetCookie(jar, res) {
  for (const raw of res.headers.getSetCookie?.() ?? []) {
    const [pair] = raw.split(";");
    const eq = pair.indexOf("=");
    if (eq > 0) jar[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
}

async function trpc(path, { method = "GET", input, jar } = {}) {
  const url = method === "GET" && input
    ? `${BASE}/api/trpc/${path}?input=${encodeURIComponent(JSON.stringify({ json: input }))}`
    : `${BASE}/api/trpc/${path}`;
  const res = await fetch(url, {
    method,
    headers: {
      ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
      ...(jar ? { Cookie: cookieHeader(jar) } : {}),
    },
    ...(method === "POST" ? { body: JSON.stringify({ json: input ?? null }) } : {}),
  });
  absorbSetCookie(jar ?? {}, res);
  const body = await res.json().catch(() => null);
  const data = body?.result?.data?.json;
  const error = body?.error?.json;
  return { status: res.status, data, error };
}

console.log(`\nSmoke contra ${BASE}\n`);

// ---------- 1. Static surface ----------
console.log("[1] Superficie estática");
{
  const res = await fetch(`${BASE}/`);
  const html = await res.text();
  const csp = res.headers.get("content-security-policy") ?? "";
  ok("GET / responde 200", res.status === 200);
  ok("título presente", /<title>[^<]+<\/title>/i.test(html));
  ok("CSP presente", csp.includes("default-src 'self'"), csp.slice(0, 60));
  ok("noindex", (res.headers.get("x-robots-tag") ?? "").includes("noindex"));
  const frameOptions = res.headers.get("x-frame-options") ?? "";
  ok("anti-clickjacking", frameOptions.toUpperCase().includes("DENY") || csp.includes("frame-ancestors 'none'"), `x-frame-options: ${frameOptions || "(ninguno)"}`);
  const robots = await fetch(`${BASE}/robots.txt`);
  const body = await robots.text();
  ok("robots.txt bloquea indexación", robots.status === 200 && /disallow:\s*\//i.test(body));
}

// ---------- 2. Public API ----------
console.log("[2] API pública");
let publicCfg = null;
{
  const { data } = await trpc("ping");
  ok("ping", data?.ok === true);
  const { data: cfg } = await trpc("auth.publicConfig");
  publicCfg = cfg ?? null;
  ok("allow-list de dominios pública", Array.isArray(cfg?.allowedDomains) && cfg.allowedDomains.length > 0);
  ok("marca blanca expuesta", typeof cfg?.appName === "string" && cfg.appName.length > 0 && typeof cfg?.companyName === "string" && cfg.companyName.length > 0);
}

// ---------- 3. Login + profile ----------
console.log("[3] Autenticación");
const jar = {};
let me = null;
{
  const { status, data, error } = await trpc("auth.login", { method: "POST", input: { email: EMAIL, password: PASSWORD }, jar });
  ok("login", status === 200 && !!data?.user, error?.message ?? `HTTP ${status}`);
  ok("cookie de sesión emitida", !!jar.unitec_session);
  me = data?.user ?? null;
  const { data: meData, error: meError } = await trpc("auth.me", { jar });
  ok("auth.me", meData?.id === me?.id, meError?.message);
  ok("cuenta activa", !meData?.disabledAt);
}

// ---------- 4. Feed + post lifecycle ----------
console.log("[4] Publicaciones");
{
  const { data: feed, error: feedError } = await trpc("community.feed", { jar });
  ok("feed carga", Array.isArray(feed), feedError?.message ?? `tipo ${typeof feed}`);

  const sentinel = `[smoke ${new Date().toISOString()}] verificación automática`;
  const { data: created, error } = await trpc("community.createPost", {
    method: "POST",
    input: { body: sentinel, topic: "Motivation" },
    jar,
  });
  ok("crear publicación", !!created?.id, error?.message);

  const { data: liked } = await trpc("community.toggleLike", { method: "POST", input: { postId: created.id }, jar });
  ok("me gusta", liked?.liked === true);

  const { error: commentError } = await trpc("community.addComment", {
    method: "POST",
    input: { postId: created.id, body: "comentario del smoke" },
    jar,
  });
  ok("comentar", !commentError, commentError?.message);

  const { data: after } = await trpc("community.feed", { jar });
  const mine = (after ?? []).find((p) => p.id === created.id);
  ok("la publicación aparece en el feed", !!mine);
  ok("me gusta y comentario visibles", mine?.liked === true && mine?.likeCount === 1 && mine?.comments?.length === 1);

  const { error: delError } = await trpc("community.deletePost", { method: "POST", input: { postId: created.id }, jar });
  ok("eliminar publicación propia", !delError, delError?.message);
  const { data: afterDel } = await trpc("community.feed", { jar });
  ok("la publicación desapareció", !(afterDel ?? []).some((p) => p.id === created.id));
}

// ---------- 5. Assistant ----------
console.log("[5] Asistente de empresa");
{
  const question = publicCfg?.hasPublicManual
    ? "¿Qué tipo de productos ofrece UNITEC para interiores?"
    : "¿Qué políticas internas están publicadas?";
  const { data, error } = await trpc("assistant.ask", {
    method: "POST",
    input: { question },
    jar,
  });
  ok("respuesta del asistente", (data?.answer ?? "").length > 40, error?.message ?? "respuesta vacía");
  const { error: clearError } = await trpc("assistant.clear", { method: "POST", jar });
  ok("limpieza del historial del asistente", !clearError, clearError?.message);
}

// ---------- 6. Media round-trip ----------
console.log("[6] Fotos y audios");
{
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  const res = await fetch(`${BASE}/api/media`, {
    method: "POST",
    headers: {
      "content-type": "application/octet-stream",
      "x-media-type": "image/png",
      "x-media-name": encodeURIComponent("smoke.png"),
      "x-media-size": String(png.length),
      Cookie: cookieHeader(jar),
    },
    body: png,
  });
  const body = await res.json().catch(() => null);
  ok("subida vía /api/media", res.status === 200 && !!body?.key, `HTTP ${res.status} ${body?.error ?? ""}`);

  if (body?.key) {
    const { data: media } = await trpc("community.mediaUrl", { input: { key: body.key }, jar });
    ok("URL firmada emitida", !!media?.url);
    const file = await fetch(media.url);
    ok("lectura del objeto", file.status === 200 && (await file.arrayBuffer()).byteLength === png.length);

    const { error: delError } = await trpc("community.deleteFile", { method: "POST", input: { key: body.key }, jar });
    ok("eliminación de archivo propio", !delError, delError?.message);
    const { error: goneError } = await trpc("community.mediaUrl", { input: { key: body.key }, jar });
    ok("el archivo ya no se resuelve", !!goneError);
  }
}

// ---------- 7. Unauthenticated access ----------
console.log("[7] Acceso sin sesión");
{
  const { error } = await trpc("community.feed", {});
  ok("feed exige sesión", !!error);
  const res = await fetch(`${BASE}/api/media`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream", "x-media-type": "image/png" },
    body: "x",
  });
  ok("subida exige sesión", res.status === 401);
}

// ---------- 8. Admin: offboarding round-trip ----------
console.log("[8] Administración (bajas y altas)");
let fixtureId = null;
{
  const { data: users, error } = await trpc("admin.listUsers", { jar });
  ok("listado de usuarios (admin)", Array.isArray(users) && users.some((u) => u.id === me?.id), error?.message);

  // Fixed fixture account: created on first run, re-used afterwards. Because
  // smoke leaves it disabled at rest (invisible in People), re-enable and
  // approve it here before exercising offboarding/approval/mentions.
  let existingFixture = (users ?? []).find((u) => u.email?.toLowerCase() === OFFBOARD_EMAIL.toLowerCase());
  if (!existingFixture) {
    const signUp = await trpc("auth.signUp", {
      method: "POST",
      input: { name: "Smoke Offboarding", email: OFFBOARD_EMAIL, password: OFFBOARD_PASSWORD },
      jar: {},
    });
    const okSignUp = !signUp.error || /ya existe/i.test(signUp.error.message ?? "");
    ok("cuenta de prueba lista", okSignUp, signUp.error?.message);
    const { data: refreshed } = await trpc("admin.listUsers", { jar });
    existingFixture = (refreshed ?? []).find((u) => u.email?.toLowerCase() === OFFBOARD_EMAIL.toLowerCase());
  } else {
    ok("cuenta de prueba lista", true);
  }

  fixtureId = existingFixture?.id ?? null;
  if (fixtureId) {
    if (existingFixture.disabledAt) {
      await trpc("admin.setUserDisabled", { method: "POST", input: { userId: fixtureId, disabled: false }, jar });
    }
    if (!existingFixture.approvedAt) {
      await trpc("admin.setUserApproved", { method: "POST", input: { userId: fixtureId, approved: true }, jar });
    }

    const { error: disableError } = await trpc("admin.setUserDisabled", {
      method: "POST",
      input: { userId: fixtureId, disabled: true },
      jar,
    });
    ok("admin desactiva la cuenta", !disableError, disableError?.message);

    const blocked = await trpc("auth.login", { method: "POST", input: { email: OFFBOARD_EMAIL, password: OFFBOARD_PASSWORD }, jar: {} });
    ok("login bloqueado para cuenta desactivada", !!blocked.error && /desactivada/i.test(blocked.error.message ?? ""), blocked.error?.message);

    const { data: people } = await trpc("community.people", { jar });
    ok("la cuenta desaparece del directorio", !(people ?? []).some((p) => p.id === fixtureId));

    const { error: enableError } = await trpc("admin.setUserDisabled", {
      method: "POST",
      input: { userId: fixtureId, disabled: false },
      jar,
    });
    ok("admin reactiva la cuenta", !enableError, enableError?.message);
    const back = await trpc("auth.login", { method: "POST", input: { email: OFFBOARD_EMAIL, password: OFFBOARD_PASSWORD }, jar: {} });
    ok("login funciona tras reactivar", !!back.data?.user, back.error?.message);
  }
}

// ---------- 8b. Aprobación de cuentas (SIGNUP_MODE=approval) ----------
console.log("[8b] Aprobación de cuentas");
{
  const { data: cfg } = await trpc("auth.publicConfig");
  ok("modo de registro expuesto", cfg?.signupMode === "approval" || cfg?.signupMode === "open", `modo: ${cfg?.signupMode}`);

  if (cfg?.signupMode === "approval" && fixtureId) {
    const { error: revokeError } = await trpc("admin.setUserApproved", {
      method: "POST",
      input: { userId: fixtureId, approved: false },
      jar,
    });
    ok("admin revoca la aprobación", !revokeError, revokeError?.message);

    const blocked = await trpc("auth.login", { method: "POST", input: { email: OFFBOARD_EMAIL, password: OFFBOARD_PASSWORD }, jar: {} });
    ok("login bloqueado para cuenta pendiente", !!blocked.error && /revisión/i.test(blocked.error.message ?? ""), blocked.error?.message);

    const { data: people } = await trpc("community.people", { jar });
    ok("la cuenta pendiente no está en el directorio", !(people ?? []).some((p) => p.id === fixtureId));

    const { data: adminList } = await trpc("admin.listUsers", { jar });
    ok("la cuenta pendiente es visible para el admin", (adminList ?? []).some((u) => u.id === fixtureId && !u.approvedAt));

    const { error: approveError, data: approved } = await trpc("admin.setUserApproved", {
      method: "POST",
      input: { userId: fixtureId, approved: true },
      jar,
    });
    ok("admin aprueba la cuenta", !!approved?.approvedAt, approveError?.message);

    const back = await trpc("auth.login", { method: "POST", input: { email: OFFBOARD_EMAIL, password: OFFBOARD_PASSWORD }, jar: {} });
    ok("login funciona tras aprobación", !!back.data?.user, back.error?.message);
  } else {
    // In open mode the round-trip is a no-op by design; keep the suite honest
    // about what it did and did not exercise.
    ok("modo abierto: sin puerta de aprobación que probar", true, "SIGNUP_MODE != approval");
  }
}

// ---------- 9. Menciones @usuario ----------
// Uses the offboarding fixture as mention target. Must run BEFORE the rate
// limiting section, which burns that account's login budget on purpose.
console.log("[9] Menciones @usuario");
{
  const fixtureJar2 = {};
  const fixtureLogin = await trpc("auth.login", { method: "POST", input: { email: OFFBOARD_EMAIL, password: OFFBOARD_PASSWORD }, jar: fixtureJar2 });
  if (fixtureLogin.data?.user?.id) {
    const { data: fixtureMe } = await trpc("community.me", { jar: fixtureJar2 });
    ok("handle @usuario asignado", typeof fixtureMe?.handle === "string" && fixtureMe.handle.length >= 2, `handle: ${fixtureMe?.handle}`);

    const mentionPost = await trpc("community.createPost", {
      method: "POST",
      input: { body: `Verificación de menciones para @${fixtureMe.handle} desde el smoke`, topic: "Motivation" },
      jar,
    });
    ok("publicación con mención creada", !!mentionPost.data?.id, mentionPost.error?.message);

    await new Promise((resolve) => setTimeout(resolve, 800));
    const { data: notes } = await trpc("notifications.list", { jar: fixtureJar2 });
    const sawMention = (notes?.items ?? []).some((n) => n.kind === "mention" && /te mencionó/i.test(n.title));
    ok("la persona mencionada recibió el aviso", sawMention);

    if (mentionPost.data?.id) {
      await trpc("community.deletePost", { method: "POST", input: { postId: mentionPost.data.id }, jar });
    }
    await trpc("notifications.clearMine", { method: "POST", jar: fixtureJar2 });

    const { data: settings } = await trpc("notifications.settings", { jar: fixtureJar2 });
    ok("ajustes de avisos legibles", typeof settings?.notifyByEmail === "boolean");
    if (settings?.telegramConfigured) {
      const { error: linkError } = await trpc("notifications.telegramLink", { method: "POST", jar: fixtureJar2 });
      ok("enlace de Telegram se genera", !linkError, linkError?.message);
    } else {
      const { error: linkError } = await trpc("notifications.telegramLink", { method: "POST", jar: fixtureJar2 });
      ok("Telegram sin configurar se reporta con claridad", !!linkError && /configurado/i.test(linkError.message ?? ""), linkError?.message ?? "(sin error)");
    }
  } else {
    ok("fixture disponible para menciones", false, "la cuenta de prueba no pudo iniciar sesión (¿límite de intentos?) — reordenar secciones si esto falla");
  }
}

// ---------- 10. Tickets de soporte ----------
console.log("[10] Tickets de soporte");
{
  const { data: ticket, error } = await trpc("tickets.create", {
    method: "POST",
    input: { body: "/ticket Prueba automática: verificación del flujo de soporte" },
    jar,
  });
  ok("ticket creado con /ticket", !!ticket?.id, error?.message);

  if (ticket?.id) {
    const { data: adminList } = await trpc("tickets.list", { jar });
    const found = (adminList ?? []).find((t) => t.id === ticket.id);
    ok("el admin ve el ticket en su bandeja", !!found);

    const { data: notes } = await trpc("notifications.list", { jar });
    const sawTicketNote = (notes?.items ?? []).some((n) => n.kind === "ticket" && n.ticketId === ticket.id);
    ok("el admin recibió aviso del ticket", sawTicketNote);

    const { error: resolveError, data: resolved } = await trpc("tickets.resolve", {
      method: "POST",
      input: { ticketId: ticket.id },
      jar,
    });
    ok("ticket resuelto por el admin", resolved?.status === "resolved", resolveError?.message);

    const { error: purgeError } = await trpc("tickets.purge", {
      method: "POST",
      input: { ticketId: ticket.id },
      jar,
    });
    ok("limpieza del ticket de prueba", !purgeError, purgeError?.message);
    await trpc("notifications.clearMine", { method: "POST", jar });
  }
}

// ---------- 11. Límite de intentos ----------
console.log("[11] Límite de intentos");
{
  let sawLimit = false;
  let lastMessage = "";
  for (let i = 0; i < 12; i++) {
    const { error } = await trpc("auth.login", {
      method: "POST",
      input: { email: OFFBOARD_EMAIL, password: "wrong-password-XXX" },
      jar: {},
    });
    lastMessage = error?.message ?? "";
    if (/demasiados intentos/i.test(lastMessage)) {
      sawLimit = true;
      break;
    }
  }
  ok("login repetido queda limitado", sawLimit, `último mensaje: ${lastMessage || "(sin error)"}`);

  // Leave the smoke fixture disabled at rest so real employees never see it
  // in the People directory or @mention autocomplete between runs.
  if (fixtureId) {
    const { error: hideError } = await trpc("admin.setUserDisabled", {
      method: "POST",
      input: { userId: fixtureId, disabled: true },
      jar,
    });
    ok("cuenta de prueba oculta al terminar", !hideError, hideError?.message);
  }
}

// ---------- 12. Cierre de sesión ----------
console.log("[12] Cierre de sesión");
{
  const { error } = await trpc("auth.logout", { method: "POST", jar });
  ok("logout", !error, error?.message);
  const { error: meError } = await trpc("auth.me", { jar });
  ok("la sesión terminó", !!meError);
}

console.log(`\n${passed} pasaron, ${failed} fallaron${failed ? ":\n  - " + failures.join("\n  - ") : ""}\n`);
process.exit(failed ? 1 : 0);
