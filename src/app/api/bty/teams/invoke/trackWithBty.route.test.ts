import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * Track with BTY — the second message action (Slice A1).
 *
 * The claims: Save to BTY is untouched, the two commands are told apart by `commandId`, opening the
 * dialog writes nothing, and every identity input is server-derived. A client-supplied owner,
 * user id, tenant or email must be incapable of reaching the write.
 */

const rememberTenantRoute = vi.fn();
vi.mock("@/lib/bty/teams/tenantRoute.server", () => ({ rememberTenantRoute }));
const verifyBotFrameworkToken = vi.fn();
const resolveBtyUserFromMicrosoftIdentity = vi.fn();
const ensureActionCapture = vi.fn();
const rpc = vi.fn();
const isActiveFoundryHost = vi.fn();
const graphConfigFromEnv = vi.fn();
const getGraphAppToken = vi.fn();
const probeRecipientEligibility = vi.fn();

vi.mock("@/lib/bty/teams/botTokenVerifier.server", () => ({ verifyBotFrameworkToken }));
vi.mock("@/lib/bty/identity-link/microsoftIdentityLink.server", () => ({ resolveBtyUserFromMicrosoftIdentity }));
vi.mock("@/lib/bty/action-capture/ensureActionCapture.server", () => ({ ensureActionCapture }));
vi.mock("@/lib/bty/microsoft/graphDirectory.server", () => ({
  graphConfigFromEnv, getGraphAppToken, probeRecipientEligibility,
}));
vi.mock("@/lib/supabase-admin", () => ({ getSupabaseAdmin: () => ({ rpc }) }));
vi.mock("@/lib/bty/foundry/events/foundryHostService", () => ({
  isActiveFoundryHost: (...a: unknown[]) => isActiveFoundryHost(...a),
}));

const TID = "11111111-1111-1111-1111-111111111111";

/*
  ★ THE TENANT BOUNDARY IS NOW PART OF THE CONTRACT (2026-09-04).

  Save and Track share one floor — `isCollaborationParticipant` — which requires the activity's
  tenant to be BTY's own. The Entra app is multi-tenant, so without this a foreign-tenant person who
  completed Microsoft sign-in would be a participant. These fixtures therefore have to say which
  tenant BTY is, exactly as production does through `TEAMS_BOT_TENANT_ID`.
*/
beforeEach(() => {
  vi.stubEnv("TEAMS_BOT_TENANT_ID", TID);
});
afterEach(() => {
  vi.unstubAllEnvs();
});
const OID = "22222222-2222-2222-2222-222222222222";
const HOST = "81f08aa1-0000-0000-0000-000000000000";
const A = "33333333-3333-3333-3333-333333333333";
const B = "44444444-4444-4444-4444-444444444444";

function activity(over: Record<string, unknown> = {}, value: Record<string, unknown> = {}) {
  return {
    serviceUrl: "https://smba.trafficmanager.net/emea/",
    name: "composeExtension/submitAction",
    channelData: { tenant: { id: TID } },
    from: { id: "29:addr", aadObjectId: OID },
    conversation: { id: "19:chan@thread.tacv2" },
    value: {
      commandId: "trackWithBty",
      messagePayload: { id: "m1", body: { content: "PRIVATE CHANNEL BODY" }, linkToMessage: "https://teams.microsoft.com/l/message/x/m1" },
      ...value,
    },
    ...over,
  };
}

function req(body: unknown) {
  return new NextRequest("https://arena.btydaily.com/api/bty/teams/invoke", {
    method: "POST",
    headers: { authorization: "Bearer x", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function POST(r: NextRequest) {
  const mod = await import("@/app/api/bty/teams/invoke/route");
  return mod.POST(r);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  verifyBotFrameworkToken.mockResolvedValue({ ok: true, payload: {} });
  resolveBtyUserFromMicrosoftIdentity.mockResolvedValue({ status: "RESOLVED", userId: HOST });
  ensureActionCapture.mockResolvedValue({ ok: true, created: true, capture: { id: "cap-1" } });
  rpc.mockResolvedValue({ data: [{ announcement_id: "ann-1", resolved_count: 2, already_existed: false }], error: null });
  isActiveFoundryHost.mockResolvedValue(true);
  graphConfigFromEnv.mockReturnValue({ tenantId: TID, clientId: "fixture", clientSecret: "fixture" });
  getGraphAppToken.mockResolvedValue("fixture-token");
  probeRecipientEligibility.mockResolvedValue({ ok: true, eligible: true, displayName: null });
});

describe("the dialog", () => {
  it("fetchTask returns the People Picker card scoped to the CURRENT conversation", async () => {
    const res = await POST(req(activity({ name: "composeExtension/fetchTask" })));
    const body = await res.json();
    const card = body.task.value.card.content;
    const picker = card.body.find((b: { id?: string }) => b.id === "recipients");
    expect(picker["choices.data"]).toEqual({
      type: "Data.Query",
      dataset: "graph.microsoft.com/users?scope=currentContext",
    });
    expect(picker.isMultiSelect).toBe(true);
  });

  it("opening the dialog WRITES NOTHING", async () => {
    await POST(req(activity({ name: "composeExtension/fetchTask" })));
    expect(ensureActionCapture).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("the track submit", () => {
  it("an already-open old form keeps the old privacy boundary without source sharing", async () => {
    await POST(req(activity({}, { data: {
      trackingMode: "response", hostFraming: "Please review", recipients: A,
    } })));
    expect(rpc).toHaveBeenCalledWith("bty_track_announcement_v1", expect.anything());
    expect(rpc.mock.calls[0]![1]).not.toHaveProperty("p_shared_source_text");
  });

  it("shares the selected message body, never a form-injected snapshot", async () => {
    const selected = "The actual announcement. ".repeat(30);
    await POST(req(activity({}, {
      messagePayload: { id: "m1", body: { content: `<p>${selected}</p>` } },
      data: { sharedContentDisclosureVersion: 1, trackingMode: "response", hostFraming: "What should we do?", recipients: A, sharedSourceText: "injected" },
    })));
    expect(rpc).toHaveBeenCalledWith("bty_track_announcement_v3", expect.objectContaining({
      p_shared_source_text: selected.trim(),
      p_preverified_unlinked_oids: [],
    }));
    const stored = rpc.mock.calls[0]![1];
    expect(stored.p_source.preview_text.length).toBeLessThanOrEqual(280);
    expect(stored.p_shared_source_text.length).toBeGreaterThan(280);
    expect(stored.p_shared_source_text).not.toContain("injected");
  });

  it("refuses oversized announcement content before creating or notifying anyone", async () => {
    const res = await POST(req(activity({}, {
      messagePayload: { id: "m1", body: { content: "x".repeat(16001) } },
      data: { sharedContentDisclosureVersion: 1, trackingMode: "response", hostFraming: "Please review", recipients: A },
    })));
    expect(JSON.stringify(await res.json())).toContain("Nothing was tracked");
    expect(rpc).not.toHaveBeenCalled();
    expect(ensureActionCapture).not.toHaveBeenCalled();
  });

  it.each(["en", "ko"] as const)("self-only keeps the setup editable with visible %s validation", async locale => {
    rpc.mockResolvedValue({ data: null, error: { message: "zero_recipients" } });
    const res = await POST(req(activity({ locale }, { data: {
      trackingMode: "response", hostFraming: "Please respond", recipients: OID,
    } })));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.task.type).toBe("continue");
    const card = body.task.value.card.content;
    expect(card.body).toContainEqual(expect.objectContaining({
      type: "TextBlock", text: locale === "ko" ? "Track할 다른 사람을 선택하세요." : "Choose someone else to track.",
    }));
    expect(card.body).toContainEqual(expect.objectContaining({ id: "hostFraming", value: "Please respond" }));
    expect(card.body).toContainEqual(expect.objectContaining({ id: "trackingMode", value: "response" }));
    const picker = card.body.find((x: {id?: string}) => x.id === "recipients");
    expect(picker["choices.data"].dataset).toContain("scope=currentContext");
    expect(picker.value ?? "").toBe("");
    expect(card.actions).toContainEqual(expect.objectContaining({type: "Action.Submit"}));
    expect(JSON.stringify(body)).not.toMatch(/Tracking started|공지 추적을 시작했습니다/);
    expect(ensureActionCapture).not.toHaveBeenCalled();
    expect(rememberTenantRoute).not.toHaveBeenCalled();
  });

  it("ensures the capture and creates the run from SERVER-derived identity", async () => {
    const res = await POST(
      req(activity({}, { data: { trackingMode: "acknowledgment", hostFraming: "Please confirm", recipients: `${A},${B}` } })),
    );
    expect(res.status).toBe(200);
    expect(ensureActionCapture).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith(
      "bty_track_announcement_v1",
      expect.objectContaining({
        p_owner_user_id: HOST,
        p_actor_oid: OID,
        p_host_framing: "Please confirm",
        p_source: expect.objectContaining({ tenant_id: TID, message_id: "m1" }),
        p_recipient_oids: [A, B],
      }),
    );
    expect(JSON.stringify(await res.json())).toContain("2 people");
  });

  it("IGNORES every identity field a client tries to supply", async () => {
    await POST(
      req(
        activity(
          { user_id: "attacker", owner_user_id: "attacker" },
          {
            data: {
              trackingMode: "acknowledgment",
              hostFraming: "x",
              recipients: A,
              user_id: "attacker",
              ownerUserId: "attacker",
              email: "attacker@evil.test",
              organizationId: "org",
              tenantId: "99999999-9999-9999-9999-999999999999",
            },
          },
        ),
      ),
    );
    const args = rpc.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(args.p_owner_user_id).toBe(HOST);
    expect(args.p_source).toEqual(expect.objectContaining({tenant_id:TID}));
    const dump = JSON.stringify(args);
    expect(dump).not.toContain("attacker");
    expect(dump).not.toContain("evil.test");
    expect(dump).not.toContain("99999999");
  });

  it("de-duplicates the picked set before it becomes a denominator", async () => {
    await POST(req(activity({}, { data: { trackingMode: "acknowledgment", hostFraming: "x", recipients: `${A},${A.toUpperCase()},${B}` } })));
    expect((rpc.mock.calls[0]?.[1] as { p_recipient_oids: string[] }).p_recipient_oids).toEqual([A, B]);
  });

  it("refuses empty framing, and writes nothing", async () => {
    const res = await POST(req(activity({}, { data: { trackingMode: "acknowledgment", hostFraming: "   ", recipients: A } })));
    expect(rpc).not.toHaveBeenCalled();
    expect(ensureActionCapture).not.toHaveBeenCalled();
    expect(JSON.stringify(await res.json())).toContain("what they should know");
  });

  it("refuses zero usable recipients, and writes nothing", async () => {
    const res = await POST(req(activity({}, { data: { trackingMode: "acknowledgment", hostFraming: "x", recipients: "not-a-guid" } })));
    expect(rpc).not.toHaveBeenCalled();
    const text = JSON.stringify(await res.json());
    expect(text).toContain("Choose their work Teams accounts and try again.");
    // Organization membership is no longer a recipient requirement; the copy must not claim it is.
    expect(text).not.toContain("same organization");
  });

  it("a repeat Track returns the SAME run rather than splitting the audience", async () => {
    rpc.mockResolvedValue({
      data: [{ announcement_id: "ann-1", resolved_count: 2, already_existed: true }],
      error: null,
    });
    const res = await POST(req(activity({}, { data: { trackingMode: "acknowledgment", hostFraming: "x", recipients: `${A},${B}` } })));
    expect(res.status).toBe(200);
    expect(JSON.stringify(await res.json())).toContain("2 people");
  });

  it("never creates an Action Contract, Arena run, XP or Foundry row", async () => {
    await POST(req(activity({}, { data: { trackingMode: "acknowledgment", hostFraming: "x", recipients: A } })));
    const called = rpc.mock.calls.map((c) => String(c[0]));
    expect(called).toEqual(["bty_track_announcement_v1"]);
    for (const forbidden of ["contract", "arena", "xp", "foundry", "activation", "verification"]) {
      expect(called.some((n) => n.toLowerCase().includes(forbidden)), `must not call ${forbidden}`).toBe(false);
    }
  });
});

describe("Save to BTY is untouched", () => {
  it("still captures, and never reaches the track path", async () => {
    const res = await POST(
      req(activity({ name: "composeExtension/fetchTask" }, { commandId: "saveToBty" })),
    );
    expect(ensureActionCapture).toHaveBeenCalledTimes(1);
    expect(rpc).not.toHaveBeenCalled();
    expect(JSON.stringify(await res.json())).toContain("\u2713 Saved");
  });

  it("an activity with NO commandId still behaves as Save — the historical wire", async () => {
    const a = activity({ name: "composeExtension/fetchTask" });
    delete (a.value as Record<string, unknown>).commandId;
    await POST(req(a));
    expect(ensureActionCapture).toHaveBeenCalledTimes(1);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("auth ordering is unchanged", () => {
  it("an unverified token reaches nothing, track included", async () => {
    verifyBotFrameworkToken.mockResolvedValue({ ok: false, reason: "invalid_token" });
    const res = await POST(req(activity({}, { data: { trackingMode: "acknowledgment", hostFraming: "x", recipients: A } })));
    expect(res.status).toBe(401);
    expect(resolveBtyUserFromMicrosoftIdentity).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("an unresolvable Host never tracks and never creates a user", async () => {
    resolveBtyUserFromMicrosoftIdentity.mockResolvedValue({ status: "NOT_LINKED" });
    await POST(req(activity({}, { data: { trackingMode: "acknowledgment", hostFraming: "x", recipients: A } })));
    expect(rpc).not.toHaveBeenCalled();
    expect(ensureActionCapture).not.toHaveBeenCalled();
  });
});

describe("★ Track is a COLLABORATION action", () => {
  /*
    ★ THIS BLOCK WAS "Track is a HOST action" AND IS DELIBERATELY REVERSED (2026-09-04).

    Teams decides who SEES a message action and gives an app no per-user way to hide one, so an
    ordinary employee finds "Track with BTY" in the menu either way. The old contract answered them
    with "Tracking isn't available on your BTY account." — and a real DSO employee met that sentence
    during a demonstration. Measured: 3 of 15 Microsoft-linked people held admin or a Host grant.

    The server is still the only place a boundary can live. It is just a different boundary: a
    resolved Microsoft identity inside BTY's own tenant, applied above the command switch so Save
    and Track cannot drift apart.
  */

  it("an ordinary participant opening the dialog GETS the People Picker", async () => {
    isActiveFoundryHost.mockResolvedValue(false);
    const res = await POST(req(activity({ name: "composeExtension/fetchTask" })));
    const dump = JSON.stringify(await res.json());
    expect(dump).not.toContain("Tracking isn't available");
    expect(dump).toContain("Data.Query");
    expect(dump).toContain("currentContext");
  });

  it("an ordinary participant opening the dialog still WRITES NOTHING", async () => {
    isActiveFoundryHost.mockResolvedValue(false);
    await POST(req(activity({ name: "composeExtension/fetchTask" })));
    expect(rpc).not.toHaveBeenCalled();
    expect(ensureActionCapture).not.toHaveBeenCalled();
  });

  it("★ an ordinary participant's SUBMIT creates the tracked announcement", async () => {
    isActiveFoundryHost.mockResolvedValue(false);
    const res = await POST(req(activity({}, { data: { trackingMode: "acknowledgment", hostFraming: "Please confirm", recipients: A } })));
    expect(rpc).toHaveBeenCalledWith("bty_track_announcement_v1", expect.anything());
    expect(ensureActionCapture).not.toHaveBeenCalled();
    expect(JSON.stringify(await res.json())).not.toContain("Tracking isn't available");
  });

  it("★ the boundary is the SERVER-resolved identity, never a client-supplied one", async () => {
    /*
      The client may claim a user id, a host flag, anything. None of it is read: the identity comes
      from the resolver, and the tenant from the activity the Bot Framework token authenticated.
    */
    await POST(
      req(activity({ user_id: "attacker" }, { data: { trackingMode: "acknowledgment", hostFraming: "x", recipients: A, userId: "attacker", isHost: true } })),
    );
    const trackCall = rpc.mock.calls.find((c) => c[0] === "bty_track_announcement_v1");
    expect(trackCall?.[1].p_owner_user_id).toBe(HOST);
    expect(JSON.stringify(rpc.mock.calls)).not.toContain("attacker");
  });

  it("★ a FOREIGN-TENANT identity is refused, and writes nothing", async () => {
    const foreign = { ...activity({}, { data: { trackingMode: "acknowledgment", hostFraming: "x", recipients: A } }) } as Record<string, unknown>;
    foreign.channelData = { tenant: { id: "99999999-9999-9999-9999-999999999999" } };
    await POST(req(foreign));
    expect(rpc).not.toHaveBeenCalled();
    expect(ensureActionCapture).not.toHaveBeenCalled();
  });

  it("a Host tracks exactly as anyone else does — no special case", async () => {
    isActiveFoundryHost.mockResolvedValue(true);
    const res = await POST(req(activity({}, { data: { trackingMode: "acknowledgment", hostFraming: "x", recipients: `${A},${B}` } })));
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("bty_track_announcement_v1", expect.anything());
    expect(JSON.stringify(await res.json())).toContain("2 people");
  });

  it("★ Save to BTY needs no grant either", async () => {
    /*
      Save was ALWAYS an ordinary-employee action and stays one. What changed is that Track joined
      it, so both now sit above the command switch under one rule.
    */
    isActiveFoundryHost.mockResolvedValue(false);
    const res = await POST(req(activity({ name: "composeExtension/fetchTask" }, { commandId: "saveToBty" })));
    expect(ensureActionCapture).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(await res.json())).toContain("\u2713 Saved");
  });

  it("an unauthenticated caller never even reaches the Host gate", async () => {
    verifyBotFrameworkToken.mockResolvedValue({ ok: false, reason: "invalid_token" });
    await POST(req(activity({}, { data: { trackingMode: "acknowledgment", hostFraming: "x", recipients: A } })));
    expect(isActiveFoundryHost).not.toHaveBeenCalled();
  });
});

describe("★ Track terminal confirmation — explicit pixel height (device-gated)", () => {
  it("★ 170px, small width, and the destination guidance survives", async () => {
    const { trackConfirmationCard, TRACK_CONFIRM_HEIGHT } = await import("@/lib/bty/teams/trackDialogCard");
    const v = trackConfirmationCard(3) as {
      height: number; width: string; title?: unknown;
      card: { content: { body: { text: string }[] } };
    };
    expect(TRACK_CONFIRM_HEIGHT).toBe(170);
    expect(v.height).toBe(170);
    expect(v.width).toBe("small");
    expect(v.title, "no redundant BTY header").toBeUndefined();
    expect(v.card.content.body[0].text).toBe("✓ Tracking started");
    // Navigation, not decoration: a real Track succeeded once and the Host could not find it.
    expect(v.card.content.body[1].text).toBe("3 people · See it in Today → Track announcement.");
  });

  it("★ THE SETUP DIALOG IS UNTOUCHED — it holds a picker and an input", async () => {
    const { trackDialogCard } = await import("@/lib/bty/teams/trackDialogCard");
    const v = trackDialogCard() as { height: string; width: string };
    expect(v.height).toBe("medium");
    expect(v.width).toBe("medium");
  });
});


describe("announcement tracking V1 mobile-visible feedback", () => {
  it.each(["en", "ko"])("%s self-only database refusal stays a task.continue card", async locale => {
    rpc.mockResolvedValue({ data: null, error: { message: "zero_recipients", code: "P0001" } });
    const res = await POST(req(activity({ locale }, { data: { trackingMode: "acknowledgment", hostFraming: "Notice", recipients: OID } })));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.task.type).toBe("continue");
    expect(body.task.value.card.contentType).toBe("application/vnd.microsoft.card.adaptive");
    expect(JSON.stringify(body)).toContain(locale === "ko" ? "Track할 다른 사람을 선택하세요." : "Choose someone else to track.");
  });
  it("zero selection is visible and never creates a capture or announcement", async () => {
    const body = await (await POST(req(activity({locale:"ko"}, { data: { trackingMode:"response",hostFraming:"Notice",recipients:"" } })))).json();
    expect(body.task.type).toBe("continue");expect(JSON.stringify(body)).toContain("추적할 다른 사람을 한 명 이상 선택하세요.");
    expect(ensureActionCapture).not.toHaveBeenCalled();expect(rpc).not.toHaveBeenCalled();
  });
  it.each(["acknowledgment","response"])("passes %s to the atomic RPC and keeps success visible",async trackingMode=> {
    const body=await (await POST(req(activity({}, {data:{trackingMode,hostFraming:"Notice",recipients:A}})))).json();
    expect(rpc).toHaveBeenCalledWith("bty_track_announcement_v1",expect.objectContaining({p_tracking_mode:trackingMode}));
    expect(body.task.type).toBe("continue");expect(body.task.value.card).toBeTruthy();
    expect(ensureActionCapture).not.toHaveBeenCalled();
  });
  it("no mode is a visible refusal, never an implicit legacy mode",async()=> {
    const body=await (await POST(req(activity({}, {data:{hostFraming:"Notice",recipients:A}})))).json();
    expect(body.task.type).toBe("continue");expect(JSON.stringify(body)).toContain("Choose acknowledgment");expect(rpc).not.toHaveBeenCalled();
  });
});

describe("no routing writes before Track validation",()=> {
 it.each(["en","ko"])("%s SENDER failure is reported as the sender, never as the selected people",async locale=> {
  rpc.mockResolvedValue({data:null,error:{message:"invalid_actor",code:"42501"}});
  const body=await (await POST(req(activity({locale,serviceUrl:"https://smba.trafficmanager.net/amer/"},{data:{trackingMode:"response",hostFraming:"Notice",recipients:A}})))).json();
  expect(body.task.type).toBe("continue");
  const text=JSON.stringify(body);
  expect(text).toContain(locale==="ko"?"BTY 계정을 확인할 수 없습니다.":"Your BTY account could not be verified.");
  expect(text).not.toMatch(/selected people|선택한 사람/);
  expect(text).not.toContain(A);
  expect(rememberTenantRoute).not.toHaveBeenCalled();expect(ensureActionCapture).not.toHaveBeenCalled();
 });
 it.each(["en","ko"])("%s audience authorization refusal is visible, private and writes no route",async locale=> {
  rpc.mockResolvedValue({data:null,error:{message:"invalid_recipients",code:"42501"}});
  const body=await (await POST(req(activity({locale,serviceUrl:"https://smba.trafficmanager.net/amer/"},{data:{trackingMode:"response",hostFraming:"Notice",recipients:A}})))).json();
  expect(body.task.type).toBe("continue");
  expect(JSON.stringify(body)).toContain(locale==="ko"?"선택한 사람을 확인할 수 없습니다. 회사 Teams 계정으로 다시 선택하세요.":"We couldn’t verify everyone selected. Choose their work Teams accounts and try again.");
  expect(JSON.stringify(body)).not.toMatch(/same organization|같은 조직/);
  expect(JSON.stringify(body)).not.toContain(A);
  expect(body.task.value.card.content.body).toContainEqual(expect.objectContaining({ id: "hostFraming", value: "Notice" }));
  expect(body.task.value.card.content.actions).toContainEqual(expect.objectContaining({ type: "Action.Submit" }));
  expect(getGraphAppToken).not.toHaveBeenCalled();
  expect(rememberTenantRoute).not.toHaveBeenCalled();expect(ensureActionCapture).not.toHaveBeenCalled();
 });
 it.each([{}, {data:{trackingMode:"invalid",hostFraming:"Notice",recipients:A}}, {data:{trackingMode:"response",hostFraming:"Notice",recipients:""}}])("parser refusal never records routing",async value=> {
  await POST(req(activity({serviceUrl:"https://smba.trafficmanager.net/amer/"},value)));
  expect(rememberTenantRoute).not.toHaveBeenCalled();expect(rpc).not.toHaveBeenCalled();expect(ensureActionCapture).not.toHaveBeenCalled();
 });
});

describe("Track before the recipient's first BTY sign-in", () => {
  const submit = (locale: "en" | "ko" = "en") => POST(req(activity({ locale }, { data: {
    trackingMode: "response", hostFraming: "Please review", recipients: `${A},${B},${B}`,
    p_preverified_unlinked_oids: [A],
  } })));

  beforeEach(() => {
    resolveBtyUserFromMicrosoftIdentity.mockImplementation(async (_db, _tenant, oid) =>
      oid === B ? { status: "NOT_LINKED" } : { status: "RESOLVED", userId: HOST });
    rpc.mockResolvedValueOnce({ data: null, error: { message: "invalid_recipients" } });
  });

  it("only forwards positive same-tenant Graph proof for the unlinked selected colleague", async () => {
    const body = await (await submit()).json();
    expect(JSON.stringify(body)).toContain("Tracking started");
    expect(probeRecipientEligibility).toHaveBeenCalledOnce();
    expect(probeRecipientEligibility).toHaveBeenCalledWith("fixture-token", B, expect.any(AbortSignal));
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      "bty_track_announcement_v1", "bty_track_announcement_v2",
    ]);
    expect(rpc).toHaveBeenLastCalledWith("bty_track_announcement_v2", expect.objectContaining({
      p_recipient_oids: [A, B], p_preverified_unlinked_oids: [B],
    }));
  });

  it.each(["disabled", "not_member"] as const)("does not persist an invite for a %s colleague", async reason => {
    probeRecipientEligibility.mockResolvedValue({ ok: true, eligible: false, reason });
    const body = await (await submit()).json();
    expect(JSON.stringify(body)).toContain("Choose their work Teams accounts");
    expect(rpc).toHaveBeenCalledOnce();
  });

  it("keeps the form editable when Graph is temporarily unavailable", async () => {
    probeRecipientEligibility.mockResolvedValue({ ok: false, reason: "network" });
    const body = await (await submit()).json();
    expect(JSON.stringify(body)).toContain("Please try again shortly");
    expect(JSON.stringify(body)).toContain("Your selections have been kept.");
    expect(body.task.value.card.content.body).toContainEqual(expect.objectContaining({ id: "hostFraming", value: "Please review" }));
    expect(body.task.value.card.content.body).toContainEqual(expect.objectContaining({ id: "trackingMode", value: "response" }));
    expect(body.task.value.card.content.body).toContainEqual(expect.objectContaining({ id: "recipients", value: `${A},${B}` }));
    expect(rpc).toHaveBeenCalledOnce();
  });

  it("rechecks a restored audience on retry using the same source and session actor", async () => {
    probeRecipientEligibility.mockResolvedValueOnce({ ok: false, reason: "network" });
    const first = await (await submit()).json();
    const fields = first.task.value.card.content.body as Array<{ id?: string; value?: string }>;
    const retryData = Object.fromEntries(fields.filter(field => field.id).map(field => [field.id!, field.value]));
    const firstRequest = rpc.mock.calls[0]![1];
    expect(rpc).toHaveBeenCalledOnce();

    rpc.mockResolvedValueOnce({ data: null, error: { message: "invalid_recipients" } });
    const retried = await (await POST(req(activity({}, { data: retryData })))).json();

    expect(JSON.stringify(retried)).toContain("Tracking started");
    expect(probeRecipientEligibility).toHaveBeenCalledTimes(2);
    expect(resolveBtyUserFromMicrosoftIdentity.mock.calls.filter(([, , oid]) => oid === B)).toHaveLength(2);
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      "bty_track_announcement_v1", "bty_track_announcement_v1", "bty_track_announcement_v2",
    ]);
    expect(rpc.mock.calls[1]![1]).toEqual(firstRequest);
    expect(rpc.mock.calls[2]![1]).toEqual({ ...firstRequest, p_preverified_unlinked_oids: [B] });
  });

  it("returns an editable retry when the recipient lookup misses the invoke budget", async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    resolveBtyUserFromMicrosoftIdentity.mockImplementation(async (_db, _tenant, oid) => {
      if (oid !== B) return { status: "RESOLVED", userId: HOST };
      deadline.abort();
      return new Promise(() => {});
    });
    try {
      const body = await (await submit()).json();
      expect(JSON.stringify(body)).toContain("Please try again shortly");
      expect(getGraphAppToken).not.toHaveBeenCalled();
      expect(rpc).toHaveBeenCalledOnce();
    } finally {
      timeout.mockRestore();
    }
  });

  describe.each(["en", "ko"] as const)("%s Microsoft connection guidance", locale => {
    const failures = [
      { stage: "config", tokenCalls: 0, probeCalls: 0, configure: () => graphConfigFromEnv.mockReturnValue(null) },
      { stage: "tenant_mismatch", tokenCalls: 0, probeCalls: 0,
        configure: () => graphConfigFromEnv.mockReturnValue({ tenantId: A, clientId: "fixture", clientSecret: "fixture" }) },
      { stage: "token", tokenCalls: 1, probeCalls: 0, configure: () => getGraphAppToken.mockResolvedValue(null) },
      { stage: "permission", tokenCalls: 1, probeCalls: 1,
        configure: () => probeRecipientEligibility.mockResolvedValue({ ok: false, reason: "http_error", status: 403 }) },
    ];

    it.each(failures)("keeps selected recipients and reports $stage without a blind retry", async ({ stage, tokenCalls, probeCalls, configure }) => {
      configure();
      const body = await (await submit(locale)).json();
      const fields = body.task.value.card.content.body;
      const message = fields.find((field: { type: string }) => field.type === "TextBlock").text;
      expect(message).toBe(locale === "ko"
        ? "Microsoft에 연결해 계정을 확인하지 못했습니다. BTY 관리자에게 Microsoft 연결 상태를 확인해 달라고 요청하세요. 선택한 사람과 입력한 내용은 유지했습니다."
        : "BTY couldn’t connect to Microsoft to check these accounts. Ask your BTY administrator to check the Microsoft connection. Your selections have been kept.");
      expect(fields).toContainEqual(expect.objectContaining({ id: "recipients", value: `${A},${B}` }));
      expect(fields).toContainEqual(expect.objectContaining({ id: "hostFraming", value: "Please review" }));
      expect(fields).toContainEqual(expect.objectContaining({ id: "trackingMode", value: "response" }));
      expect(rpc).toHaveBeenCalledOnce();
      expect(rpc).toHaveBeenCalledWith("bty_track_announcement_v1", expect.anything());
      expect(getGraphAppToken).toHaveBeenCalledTimes(tokenCalls);
      expect(probeRecipientEligibility).toHaveBeenCalledTimes(probeCalls);
      expect(ensureActionCapture).not.toHaveBeenCalled();
      expect(rememberTenantRoute).not.toHaveBeenCalled();
      expect(console.error).toHaveBeenCalledWith("[track-announcement] recipient check unavailable", { stage });
      const logs = JSON.stringify(vi.mocked(console.error).mock.calls);
      for (const privateValue of [HOST, TID, A, B, "fixture-token", "Please review", "PRIVATE CHANNEL BODY"]) {
        expect(logs).not.toContain(privateValue);
      }
    });
  });
});
