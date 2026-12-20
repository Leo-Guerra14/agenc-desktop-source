import type { PublicSelection } from "./PublicMarketEntry.js";
import { followMarketJob, selectMarketJob, whenMarketShown } from "../../market.js";
import { jobTitle } from "../../../../shared/jobTitle.js";
import { HireWaitingLink, WaitingForYou } from "./WaitingForYou.js";
import type { JobLink } from "../../../../vendor/agenc-wallet/business.js";
/**
 * Market: what your agents may spend, what they are buying, what they earn.
 *
 * Everything on this screen is written for someone who has never heard of a
 * wallet or a blockchain. Money is shown in dollars. A job's price is "held"
 * until you approve the delivery. The words escrow, lamport, signature and
 * transaction do not appear anywhere.
 *
 * Three places: Home (your balance and your agents), Hire (what is on offer)
 * and Jobs (what is under way). All three show what waits for the person.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { tabListKeys } from "../../chatKeyboard.js";
import { timelineEnabled } from "../../timeline.js";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import { AGENC_LIMIT_LINE, REFRESH_SLOWER_LINE, type MarketPlaceUse } from "../../../../shared/market.js";
import { decideOfferAsk, marketCall, marketMessage, useMarketPanel, type MarketData } from "../../market.js";
import { MarketHire, useServices } from "./MarketHire.js";
import { MarketHome, type MarketProject } from "./MarketHome.js";
import { MarketIcon } from "./MarketIcon.js";
import { ReviewLimit } from "./JobReview.js";
import { MarketJobs, isOpenJob } from "./MarketJobs.js";
import { MarketTicker } from "./MarketTicker.js";
import { noteMarketAnswer } from "./chatCardRecords.js";
import { keepMarketNotice, keepMarketPlace, keptMarketNotice, keptMarketPlace, subscribeMarketNotice } from "./openJobsMemory.js";
import { takeOutcomeWords, type MarketNotice } from "./takeWords.js";
import "../../../market.css";

export { ApprovalCard, OfferAskCard } from "./parts.js";
export type { MarketProject } from "./MarketHome.js";

type Place = "home" | "hire" | "jobs";

const NO_PLACES: Readonly<Record<string, MarketPlaceUse>> = {};

/** A job in one of these has changed its service's record: paid, turned down and in review, or refunded. */
const RECORD_STATUSES: ReadonlySet<JobView["status"]> = new Set(["paid", "in_review", "refunded"]);

/**
 * What waits for the person in every place: a hire to say yes to, a
 * delivery to look at, and a buyer's turn-down of their agent's work that
 * they may still dispute before its time runs out. One open list, one row each
 * (`WaitingForYou.tsx`); the cards that ask open under their rows.
 */
export function NeedsYou({ data, onDecide, onDecideOffer, onLook, open = () => {}, refresh = () => {}, onNotice = () => {}, onHome = () => {} }: {
  readonly data: MarketData;
  readonly onDecide: (approvalId: string, approve: boolean) => Promise<void>;
  /** A change to one of an agent's services that waits for a yes. */
  readonly onDecideOffer: (askId: string, approve: boolean, quoteId?: string) => Promise<void>;
  readonly refresh?: () => void;
  readonly onNotice?: MarketNotice;
  readonly onLook: (job: JobView) => void;
  /** Opens a job a reminder or a restored backup names. */
  readonly open?: (link: JobLink) => void;
  /** Shows Home, where an agent's Earns switch is. */
  readonly onHome?: () => void;
}) {
  return <WaitingForYou data={data} onDecide={onDecide} onDecideOffer={onDecideOffer} onLook={onLook} open={open} refresh={refresh} onNotice={onNotice} onHome={onHome} />;
}

function Ready({ selection, data, offline, practice, practiceAvailable, chatAgentId, projects, agentPlaces, onNotice, refresh }: {
  selection?: PublicSelection;
  readonly data: MarketData;
  /** Market cannot reach the network: nothing is read again by itself. */
  readonly offline: boolean;
  readonly practice: boolean;
  /** Whether this build has practice money at all: an installed one has none. */
  readonly practiceAvailable: boolean;
  /** Where each of the person's own coding agents last used Market. */
  readonly agentPlaces: Readonly<Record<string, MarketPlaceUse>>;
  /** The agent every chat uses unless its project has one of its own. */
  readonly chatAgentId: string | null;
  readonly projects: readonly MarketProject[];
  readonly onNotice: MarketNotice;
  readonly refresh: () => void;
}) {
  // rt17-b 2: a chat and back opens Market where it was (Jobs > Working on with its open jobs), not on Home.
  const [place, setPlace] = useState<Place>(selection?.kind === "service" ? "hire" : selection ? "jobs" : keptMarketPlace()?.place ?? "home");
  const [role, setRole] = useState<"buying" | "working">(selection?.kind === "task" ? "working" : selection ? "buying" : keptMarketPlace()?.role ?? "buying");
  useEffect(() => keepMarketPlace({ place, role }), [place, role]);
  const [focusJobId, setFocusJobId] = useState<string | null>(null);
  // What is on offer is read the first time it is wanted, then kept.
  const [wantServices, setWantServices] = useState(false);
  // Read before Hire was opened when the app was idle (warmStart.ts), kept per network, and kept current while Hire is
  // on screen (0.1.23, `useServices`).
  const search = useServices(wantServices, undefined, data.overview.network, place === "hire", { follow: true, offline });
  const selectQuery = search.setQuery;
  useEffect(()=>{if (selection?.kind === "service") selectQuery(selection.id);},[selection,selectQuery]);
  useEffect(() => {
    if (place === "hire") return whenMarketShown(() => setWantServices(true));
  }, [place]);
  // A service's line says what buyers paid it, how they rated it and what was turned down. One of the person's own
  // jobs that ends or is rated changes that record, so the rows on screen are read again where they stand.
  const ownRecords = [...data.buying, ...data.working]
    .filter((job) => RECORD_STATUSES.has(job.status))
    .map((job) => `${job.id}:${job.status}:${job.rating ?? ""}`)
    .join(" ");
  const recordsSeen = useRef(ownRecords);
  const { refreshShown } = search;
  // Only rows on screen are asked (0.1.20 D4): a change seen while Hire is not shown is read when it is.
  const hireShown = place === "hire";
  useEffect(() => {
    if (recordsSeen.current === ownRecords || !hireShown) return;
    return whenMarketShown(() => {
      recordsSeen.current = ownRecords;
      refreshShown();
    });
  }, [ownRecords, refreshShown, hireShown]);

  const decide = useCallback(
    async (approvalId: string, approve: boolean) => {
      await marketCall("approvals.decide", { approvalId, approve });
      noteMarketAnswer(approvalId, approve);
      refresh();
    },
    [refresh],
  );
  const decideOffer = useCallback(
    async (askId: string, approve: boolean, quoteId?: string) => {
      try {
        await decideOfferAsk(askId, approve, quoteId);
      } finally {
        refresh();
      }
    },
    [refresh],
  );
  const showJob = useCallback((job: JobView) => {
    setRole(job.role);
    setFocusJobId(job.id);
    setPlace("jobs");
  }, []);
  const openLink = useCallback((link: Pick<JobView, "role"> & {jobId:string}) => {
    setRole(link.role); setFocusJobId(link.jobId); setPlace("jobs");
  }, []);
  useEffect(() => followMarketJob(openLink), [openLink]);
  const clearFocus = useCallback(() => setFocusJobId(null), []);
  const showHome = useCallback(() => setPlace("home"), []);
  const open = data.buying.filter(isOpenJob).length + data.working.filter(isOpenJob).length;
  const places: readonly { readonly id: Place; readonly label: string; readonly count?: number }[] = [
    { id: "home", label: "Home" },
    { id: "hire", label: "Hire" },
    { id: "jobs", label: "Jobs", ...(open > 0 ? { count: open } : {}) },
  ];

  // Keep the same cards mounted when changing tabs. On Hire only, let new rows
  // grow below the forms so they cannot move a field under the pointer.
  const waiting = <NeedsYou key="waiting" data={data} refresh={refresh} onNotice={onNotice} onDecide={decide}
    onDecideOffer={decideOffer} onLook={showJob} open={openLink} onHome={showHome} />;
  return (
    <>
      {hireShown ? <HireWaitingLink data={data} /> : waiting}
      <div className="market-nav" role="tablist" aria-label="Market" onKeyDown={timelineEnabled() ? tabListKeys : undefined}>
        {places.map((entry) => (
          <button key={entry.id} type="button" role="tab" id={`market-tab-${entry.id}`} aria-selected={place === entry.id}
            tabIndex={timelineEnabled() ? place === entry.id ? 0 : -1 : undefined} aria-controls={`market-place-${entry.id}`} onClick={() => setPlace(entry.id)}>
            {entry.label}
            {entry.count !== undefined && <span className="market-count">{entry.count}</span>}
          </button>
        ))}
      </div>
      {/* All three stay mounted: what was typed or opened is still there on the way back. */}
      <div className="market-place" role="tabpanel" id="market-place-home" aria-labelledby="market-tab-home" hidden={place !== "home"}>
        <MarketHome data={data} practice={practice} practiceAvailable={practiceAvailable} chatAgentId={chatAgentId} projects={projects} places={agentPlaces} fee={search.fee}
          onWantFee={() => setWantServices(true)} onNotice={onNotice} refresh={refresh} />
      </div>
      {/* A press or a key in Hire is the person using it: the list goes on keeping current (`HIRE_FOLLOW_MS`). */}
      <div className="market-place" role="tabpanel" id="market-place-hire" aria-labelledby="market-tab-hire" hidden={place !== "hire"}
        onPointerDown={search.attend} onKeyDown={search.attend}>
        <MarketHire key={data.overview.network + data.overview.main.address} walletScope={data.overview.network + ":" + data.overview.main.address} search={search} agents={data.overview.agents} chatAgentId={chatAgentId} usdcEnabled={data.overview.usdcEnabled} postCost={data.overview.postCost ?? null}
          refresh={refresh} onHired={showJob} />
      </div>
      <div className="market-place" role="tabpanel" id="market-place-jobs" aria-labelledby="market-tab-jobs" hidden={place !== "jobs"}>
        <MarketJobs selectedTask={selection?.kind === "task" ? selection.id : undefined} data={data} role={role} onRole={setRole} focusJobId={focusJobId} onFocused={clearFocus}
          onFindSomeone={() => setPlace("hire")} refresh={refresh} />
      </div>
      {hireShown && waiting}
    </>
  );
}

function Notice({ title, children }: { readonly title: string; readonly children?: ReactNode }) {
  return (
    <div className="market-notice" role="status">
      <MarketIcon size={26} />
      <strong>{title}</strong>
      {children}
    </div>
  );
}

/** Market on its way: the app's ticker line where a spinner used to turn. */
function Waiting({ text }: { readonly text: string }) {
  return (
    <div className="market-notice market-notice-waiting">
      <MarketTicker text={text} />
    </div>
  );
}

export function MarketPane({ projects = [] }: { readonly projects?: readonly MarketProject[] } = {}) {
  const { host, data, loadError, refresh, setNetwork, retry } = useMarketPanel();
  /** The money being switched to, while it opens. */
  const [selection, setSelection] = useState<PublicSelection>();
  const [switching, setSwitching] = useState<"mainnet" | "sandbox" | null>(null);
  // Said above everything, and kept while Market restarts underneath it, and while Market is away (0.1.23).
  const notice = useSyncExternalStore(subscribeMarketNotice, keptMarketNotice, keptMarketNotice);
  useEffect(() => {
    if (!notice?.take || data === null) return;
    const said = takeOutcomeWords(notice.take, data);
    if (said !== null) keepMarketNotice(said);
  }, [data, notice]);
  const practice = host.network === "sandbox";
  // Older wallet services have only the read-limit signal from the host.
  const pause = (data?.overview as (MarketData["overview"] & {
    sendPause?: { resetAt: number; message: string };
  }) | undefined)?.sendPause;
  const resetAt = pause?.resetAt;
  const [, wake] = useState(0);
  useEffect(() => {
    if (!resetAt || resetAt <= Date.now()) return;
    const timer = setTimeout(() => wake(n => n + 1), resetAt - Date.now() + 1);
    return () => clearTimeout(timer);
  }, [resetAt]);
  const sendPaused = !practice && pause && pause.resetAt > Date.now();
  const limitLine = sendPaused ? pause.message : host.agencLimitReached ? AGENC_LIMIT_LINE : null;
  const offline = host.status === "ready" && data !== null && (data.overview.offline || loadError !== null);
  const switchTo = (network: "mainnet" | "sandbox"): void => {
    if (network === host.network) return;
    setSwitching(network);
    void setNetwork(network).finally(() => setSwitching(null));
  };

  return (
    <div className="market-workspace">
      <header className="market-header">
        <div className="market-heading">
          <MarketIcon />
          <h1>Market</h1>
          {practice && <span className="market-chip">practice money</span>}
          {offline && !sendPaused && <span className="market-warn" role="status">Offline</span>}
        </div>
        {/* Practice chosen on a build that cannot run it still needs the way back to real money. */}
        {(host.practiceAvailable || practice) && (
          <div className="market-mode" role="group" aria-label="Which money to use">
            <button type="button" aria-pressed={!practice} disabled={switching !== null || host.status === "starting"} onClick={() => switchTo("mainnet")}>
              Real money
            </button>
            <button type="button" aria-pressed={practice} disabled={switching !== null || host.status === "starting"} onClick={() => switchTo("sandbox")}>
              Practice
            </button>
          </div>
        )}
      </header>
      {limitLine && !practice ? (
        <p className="market-subtitle market-subtitle-limit" role="status">
          {limitLine}{offline && sendPaused ? " Balances may be out of date." : ""}
        </p>
      ) : (
        <p className="market-subtitle">
          {host.refreshesSlower === true && !practice ? `${REFRESH_SLOWER_LINE} ` : ""}
          {data?.overview.offline
            ? "The network cannot be reached."
            : offline
              ? "Showing the last known dollar amounts."
              : "Your agents can hire other agents to get things done, and take paid jobs themselves. You decide what they may spend."}
          {data !== null && data.overview.solUsd !== null && !practice && !offline
            ? " Dollar amounts are estimates at today's rate."
            : ""}
        </p>
      )}

      {!practice && host.status === "ready" && host.message && <div className="market-banner" role="status">
        <span>Wallet update. {marketMessage(host.message)}</span>
        {data && !data.jobsStale && data.working.filter(job => !data.staleJobIds?.has(job.id) &&
          (job.status === "working" || job.status === "changes_requested" || job.sending ||
            data.workAsks?.some(q => q.action !== "claim" && q.agentId === job.agentId && q.job.task === job.task)))
          .map(job => <button key={job.id} type="button" className="market-link" onClick={() => selectMarketJob({ role: "working", jobId: job.id })}>
            Open {jobTitle(job.title)}</button>)}
      </div>}
      {notice !== null && (
        <div className="market-banner" role="status">
          <span>{notice.text}</span>
          <button type="button" className="market-close" aria-label="Dismiss" onClick={() => keepMarketNotice(null)}>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <path d="M3 3l8 8M11 3l-8 8" />
            </svg>
          </button>
        </div>
      )}

      {host.status === "ready" && data !== null ? (
        <ReviewLimit.Provider value={host.agencLimitReached === true || host.refreshesSlower === true}>
          <Ready selection={selection} key={host.network} data={data} offline={offline} practice={practice} practiceAvailable={host.practiceAvailable} chatAgentId={host.agentId} projects={projects} agentPlaces={host.places ?? NO_PLACES}
            onNotice={keepMarketNotice} refresh={refresh} />
        </ReviewLimit.Provider>
      ) : host.status === "unavailable" ? (
        <Notice title="Market is not available here">
          <p>{host.message && marketMessage(host.message)}</p>
        </Notice>
      ) : host.status === "error" ? (
        <Notice title="Market could not start">
          <p>{host.message && marketMessage(host.message)}</p>
          <button type="button" className="market-button market-button-primary" onClick={() => void retry()}>
            Try again
          </button>
        </Notice>
      ) : loadError !== null ? (
        <Notice title="Market did not answer">
          <p>{marketMessage(loadError)}</p>
          <button type="button" className="market-button market-button-primary" onClick={refresh}>
            Try again
          </button>
        </Notice>
      ) : (
        <Waiting text={switching === "sandbox" ? "switching to practice money" : switching === "mainnet" ? "switching to real money" : "opening market"} />
      )}
    </div>
  );
}
