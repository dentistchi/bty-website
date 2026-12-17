/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AnnouncementEvidenceCard } from "./AnnouncementEvidenceCard";
import NeedsYourResponse from "./NeedsYourResponse";
import AnnouncementTrackingSummary from "./AnnouncementTrackingSummary";
import { TRACKING_COPY, summariseTracking, type TrackingEvidence } from "@/domain/announcement/trackingEvidence";
vi.mock("@/lib/supabase", () => ({ supabase: null }));
afterEach(()=> {cleanup();vi.unstubAllGlobals();});
const evidence:TrackingEvidence={trackingMode:"acknowledgment",openedAt:null,acknowledgedAt:null,responseSubmittedAt:null};
const item={...evidence,announcementId:"fixture",hostFraming:"Notice",sourceUrl:"https://teams.microsoft.com/l/message/fixture"};
describe("announcement V1 screens",()=> {
 it("opens the exact detail from a Today card and waits for explicit acknowledgment", async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetch);
  const onOpen = vi.fn();
  const onBack = vi.fn();
  const onChanged = vi.fn(async () => {});
  const props = { item: { ...item, sharedSourceText: "Friday checklist" }, locale: "en" as const,
    featured: true, onOpen, onBack, onChanged };

  const { rerender } = render(<AnnouncementEvidenceCard {...props} />);
  expect(screen.queryByText("Friday checklist")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "View request" }));
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();

  rerender(<AnnouncementEvidenceCard {...props} focusKey="fixture:1" />);
  expect(screen.getByText("Friday checklist")).toBeTruthy();
  expect(document.activeElement?.getAttribute("data-announcement")).toBe("fixture");
  await waitFor(() => expect((screen.getByRole("button", { name: "I acknowledge" }) as HTMLButtonElement).disabled).toBe(false));
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)))).toEqual([{ action: "open" }]);
  fireEvent.click(screen.getByRole("button", { name: "I acknowledge" }));
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2));
  expect(fetch.mock.calls.map(([url, init]) => [url, JSON.parse(String(init.body))])).toEqual([
    ["/api/bty/announcements/fixture/evidence", { action: "open" }],
    ["/api/bty/announcements/fixture/evidence", { action: "acknowledge" }],
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Back to Today" }));
  expect(onBack).toHaveBeenCalledTimes(1);
 });

 it("keeps a focused reply draft visible after a failed write", async () => {
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
   const { action } = JSON.parse(String(init.body));
   return Response.json({ ok: action === "open" }, { status: action === "open" ? 200 : 503 });
  });
  vi.stubGlobal("fetch", fetch);
  const refresh = vi.fn(async () => {});
  render(<AnnouncementEvidenceCard item={{ ...item, trackingMode: "response" }} locale="en"
   onChanged={refresh} focusKey="fixture:1" onBack={() => {}} />);

  const answer = screen.getByRole("textbox", { name: "Your response" }) as HTMLTextAreaElement;
  fireEvent.change(answer, { target: { value: "The Friday checklist is ready" } });
  const send = screen.getByRole("button", { name: "Submit response" }) as HTMLButtonElement;
  await waitFor(() => expect(send.disabled).toBe(false));
  fireEvent.click(send);
  await screen.findByRole("alert");
  expect(answer.value).toBe("The Friday checklist is ready");
  expect(screen.queryByText("Response submitted")).toBeNull();
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)))).toEqual([
   { action: "open" }, { action: "respond", text: "The Friday checklist is ready" },
  ]);
 });

 it.each(["en","ko"] as const)("%s: opening is separate from acknowledging, with a real Teams source link",async locale=> {
  const t=TRACKING_COPY[locale];const fetch=vi.fn(async(_url: unknown, _init?: RequestInit)=>new Response('{"ok":true}'));vi.stubGlobal("fetch",fetch);
  const changed=vi.fn(async()=>{});
  render(<AnnouncementEvidenceCard item={item} locale={locale} onChanged={changed}/>);
  expect(fetch).not.toHaveBeenCalled();
  expect(screen.queryByText("Notice")).toBeNull();
  fireEvent.click(screen.getByText(t.open));await screen.findByText("Notice");
  expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).toEqual({action:"open"});
  expect(screen.getByText(t.source).getAttribute("href")).toBe(item.sourceUrl);
  fireEvent.click(screen.getByText(t.acknowledge));
  await waitFor(()=>expect(changed).toHaveBeenCalledTimes(2));
  expect(JSON.parse(fetch.mock.calls[1][1]!.body as string)).toEqual({action:"acknowledge"});
 });
 it.each(["en","ko"] as const)("%s: response cannot be replaced by acknowledgment or empty submission",async locale=> {
  const t=TRACKING_COPY[locale];const fetch=vi.fn(async(_url: unknown, _init?: RequestInit)=>new Response('{"ok":true}'));vi.stubGlobal("fetch",fetch);
  render(<AnnouncementEvidenceCard item={{...item,trackingMode:"response"}} locale={locale} onChanged={async()=>{}}/>);
  fireEvent.click(screen.getByText(t.open));await screen.findByText(t.answer);
  expect(screen.queryByText(t.acknowledge)).toBeNull();
  expect((screen.getByText(t.submit) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText(t.answer),{target:{value:"My answer"}});
  fireEvent.click(screen.getByText(t.submit));
  await waitFor(()=>expect(fetch).toHaveBeenCalledTimes(2));
  expect(JSON.parse(fetch.mock.calls[1][1]!.body as string)).toEqual({action:"respond",text:"My answer"});
 });
 it("failure stays visible and does not claim recorded evidence",async()=> {
  vi.stubGlobal("fetch",vi.fn(async(_url: unknown, _init?: RequestInit)=>new Response('{}',{status:409})));
  const changed=vi.fn(async()=>{});render(<AnnouncementEvidenceCard item={item} locale="ko" onChanged={changed}/>);
  fireEvent.click(screen.getByText(TRACKING_COPY.ko.open));await screen.findByRole("alert");expect(changed).not.toHaveBeenCalled();
 });
 it("shows the shared original message, sender and note as plain text before acknowledgment", async () => {
  const fetch=vi.fn(async()=>new Response('{"ok":true}'));vi.stubGlobal("fetch",fetch);
  const sharedSourceText="First line\nSecond line <b>original text</b>";
  const {container}=render(<AnnouncementEvidenceCard item={{...item,hostDisplay:"Alex",sharedSourceText}} locale="en" onChanged={async()=>{}}/>);
  fireEvent.click(screen.getByText(TRACKING_COPY.en.open));
  await screen.findByTestId("announcement-shared-source");
  expect(screen.getByTestId("announcement-shared-source").textContent).toBe(sharedSourceText);
  expect(screen.getByText(/From · Alex/)).toBeTruthy();
  expect(screen.getByText("Notice")).toBeTruthy();
  expect(container.querySelector("b")).toBeNull();
  expect(screen.queryByTestId("track-reply-input")).toBeNull();
 });
 it("can read an existing host clarification on an acknowledgment without offering a written response", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, role: "RECIPIENT", messages: [{
   id: "clarification", authorRole: "HOST", authorDisplay: "Alex", body: "An existing clarification", createdAt: "2026-12-15T10:00:00Z",
  }] }))));
  render(<AnnouncementEvidenceCard item={{...item,recipientId:"own-recipient",openedAt:"2026-12-15T10:00:00Z",messageCount:1}}
   locale="en" onChanged={async()=>{}} focusKey="ack-existing"/>);
  expect(await screen.findByText("An existing clarification")).toBeTruthy();
  expect(screen.getByText(TRACKING_COPY.en.acknowledge)).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
 });
 it.each(["closed","host unavailable"])("keeps a %s request readable and prevents new evidence",async lifecycle=> {
  const fetch=vi.fn(async()=>new Response('{"ok":true}'));vi.stubGlobal("fetch",fetch);
  render(<AnnouncementEvidenceCard item={{...item,trackingMode:"response",sharedSourceText:"Original message",
    ...(lifecycle==="closed"?{status:"closed" as const}:{hostAvailable:false})}} locale="en" onChanged={async()=>{}}/>);
  fireEvent.click(screen.getByText(TRACKING_COPY.en.open));
  expect(await screen.findByText("Original message")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("This request is read-only.");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByText(TRACKING_COPY.en.submit)).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
 });
 it("reads the first canonical response and sends later replies only to that person's private thread",async()=> {
  const fetch=vi.fn(async(_url:unknown,_init?:RequestInit)=>new Response(JSON.stringify({ok:true,role:"RECIPIENT",messages:[]})));
  vi.stubGlobal("fetch",fetch);
  const changed=vi.fn(async()=>{});
  const own={...item,recipientId:"own-recipient",trackingMode:"response" as const,openedAt:"2026-12-15T10:00:00Z",
    responseText:"My first answer",responseSubmittedAt:"2026-12-15T10:01:00Z",hostDisplay:"Alex"};
  render(<AnnouncementEvidenceCard item={own} locale="en" onChanged={changed} focusKey="own"/>);
  expect(await screen.findByText("My first answer")).toBeTruthy();
  const reply=await screen.findByTestId("track-reply-input");
  expect(screen.getAllByRole("textbox")).toHaveLength(1);
  expect(screen.queryByText(TRACKING_COPY.en.submit)).toBeNull();
  fireEvent.change(reply,{target:{value:"Follow-up detail"}});
  fireEvent.click(screen.getByTestId("track-reply-send"));
  await waitFor(()=>expect(fetch.mock.calls.filter(([,init])=>init?.method==="POST")).toHaveLength(1));
  const [url,init]=fetch.mock.calls.find(([,options])=>options?.method==="POST")!;
  expect(url).toBe("/api/bty/announcements/recipients/own-recipient/thread");
  expect(JSON.parse(init!.body as string)).toEqual({body:"Follow-up detail",clientMessageId:expect.any(String)});
  expect(fetch.mock.calls.some(([url])=>String(url).includes("/evidence"))).toBe(false);
 });
 it("refreshes the canonical first response before enabling followups and removing a settled Today card",async()=> {
  let submitted=false;
  let removed=false;
  const fetch=vi.fn(async(url:unknown,init?:RequestInit)=> {
   if(String(url).includes("/announcements/mine")) return new Response(JSON.stringify({ok:true,items:removed?[]:[{
    ...item,recipientId:"own-recipient",trackingMode:"response",hostDisplay:"Alex",sharedSourceText:"Full shared message",
    response:null,respondedAt:null,hostAvailable:true,status:"active",unreadCount:0,messageCount:0,
    responseSubmittedAt:submitted?"2026-12-15T10:01:00Z":null,responseText:submitted?"My answer":null,
   }]}));
   if(String(url).includes("/evidence")&&JSON.parse(init?.body as string).action==="respond") submitted=true;
   if(String(url)==="/api/me/today/dismiss") removed=true;
   return new Response(JSON.stringify({ok:true,role:"RECIPIENT",messages:[]}));
  });vi.stubGlobal("fetch",fetch);
  render(<NeedsYourResponse locale="en"/>);
  fireEvent.click(await screen.findByText(TRACKING_COPY.en.open));
  const firstAnswer=await screen.findByLabelText(TRACKING_COPY.en.answer);
  expect(screen.queryByTestId("track-reply-input")).toBeNull();
  expect(screen.queryByText("Remove from Today")).toBeNull();
  fireEvent.change(firstAnswer,{target:{value:"My answer"}});
  fireEvent.click(screen.getByText(TRACKING_COPY.en.submit));
  expect(await screen.findByText("My answer")).toBeTruthy();
  await screen.findByTestId("track-reply-input");
  expect(screen.queryByLabelText(TRACKING_COPY.en.answer)).toBeNull();
  expect(fetch.mock.calls.filter(([url,init])=>String(url).includes("/thread")&&init?.method==="POST")).toHaveLength(0);
  fireEvent.click(await screen.findByText("Remove from Today"));
  await waitFor(()=>expect(screen.queryByTestId("announcement-evidence")).toBeNull());
  const dismissal=fetch.mock.calls.find(([url])=>url==="/api/me/today/dismiss")!;
  expect(JSON.parse(dismissal[1]!.body as string)).toEqual({itemKind:"track_recipient",itemId:"own-recipient"});
 });
 it.each(["en","ko"] as const)("%s: host denominator includes unbound recipients and honest evidence states",locale=> {
  const audience=Array.from({length:10},(_,i)=>({...evidence,recipientId:String(i),display:null,responseText:null}));
  audience[0].openedAt="now";audience[1].acknowledgedAt="now";
  render(<AnnouncementTrackingSummary counts={summariseTracking(10,audience)} audience={audience} locale={locale}/>);
  expect(screen.getAllByRole("listitem")).toHaveLength(10);
  expect(screen.getByTestId("tracking-progress").textContent).toBe(locale === "ko" ? "10명 중 1명 확인 완료" : "1 of 10 confirmed");
  expect(screen.getAllByText(TRACKING_COPY[locale].noEvidence)).toHaveLength(8);
  expect(document.body.textContent).not.toMatch(/unread|읽지 않음/i);
 });
 it.each(["en", "ko"] as const)("%s: awaiting sign-in is distinct from a confirmed Teams notice", locale => {
  const audience = [
   { ...evidence, recipientId: "waiting", display: null, responseText: null, signInStatus: "waiting" as const },
   { ...evidence, recipientId: "sent", display: null, responseText: null, signInStatus: "notified" as const },
  ];
  render(<AnnouncementTrackingSummary counts={summariseTracking(2, audience)} audience={audience} locale={locale}/>);
  fireEvent.click(screen.getByText(locale === "ko" ? "사람별 보기" : "View people"));
  expect(screen.getByText(TRACKING_COPY[locale].awaitingSignIn)).toBeTruthy();
  expect(screen.getByText(TRACKING_COPY[locale].notifiedAwaitingSignIn)).toBeTruthy();
  expect(screen.queryByText(TRACKING_COPY[locale].noEvidence)).toBeNull();
 });
});
