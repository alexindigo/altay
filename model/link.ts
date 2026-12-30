// Section 8 of the Home-Facade API: hello, changes, push and the full exchange as separate
// messages. Requests can arrive late, twice, out of order or never. A response
// only counts for the request that Home is still waiting for, as in HTTP.

import type { Cut, Mutation, Revision } from './choose.ts';
import {
  type AllPage,
  type Cleared,
  type MergePage,
  type Node,
  type OtherEntry,
  type Page,
  type Refused,
  type Role,
  rolledBack,
  type Run,
  type State,
} from './node.ts';

export type Request =
  | { kind: 'hello'; state: State }
  | {
    kind: 'changes';
    after: Cut;
    wait: number;
    rejected: readonly Refused[];
  }
  | { kind: 'push'; after: Cut; page: Page; answers: number }
  | { kind: 'all'; cursor: string | null }
  | { kind: 'merge'; page: MergePage }
  | { kind: 'resume'; home: Cut; facade: Cut; runs: readonly Run[] };

export type Response =
  | { kind: 'hello'; state: State; filled: boolean; session: number }
  | { kind: 'hello_needed' }
  | { kind: 'changes'; page: Page; ask: number }
  | { kind: 'push'; processed: Cut }
  | { kind: 'wrong_cut'; processed: Cut }
  | { kind: 'full_needed' }
  | { kind: 'all'; page: AllPage }
  | { kind: 'merge' }
  | { kind: 'resume' };

export type Envelope =
  | { to: 'facade'; id: number; session: number; body: Request }
  | { to: 'home'; id: number; body: Response };

type Phase =
  | 'off'
  | 'hello'
  | 'normal'
  | 'all'
  | 'merge'
  | 'resume'
  | 'stopped';

/** A read waits until a node has caught up with its peer (11.3). */
export interface Need {
  readonly role: Role;
  done: boolean;
  asked: number; // Home: a `changes` call; Facade: `ask`; 0: not yet asked
  since: number; // clock of the node when it asked
  readonly forCleanUp: boolean; // 7.4 row 4
}

export class Link {
  queue: Envelope[] = [];
  phase: Phase = 'off';
  up = false;
  fullExchanges = 0;
  private lastId = 0;
  private main = 0; // hello, all, merge or resume
  private pull = 0;
  private push = 0;
  private pushAnswers = 0; // `answers` of the push under way
  private askSeen = 0; // Home: highest `ask` received
  private askDone = 0; // Home: highest `ask` answered up to `head`
  private ask = 0; // Facade: counter of the session
  private askSent = 0; // Facade: highest `ask` sent
  private lastSession = 0;
  private session = 0; // Facade: 0 is none
  private using = 0; // Home: the session it uses
  private peerHas: Cut = null; // the Facade's `processed`
  private mine: State | null = null; // both sides of the last `hello`
  private theirs: State | null = null;
  private rollback: State | null = null; // 10.1 has to be decided
  private homeBack = false; // Home was rolled back, seen at this `hello`
  /** The next `hello` starts a full exchange, also if none is needed. */
  forceFull = false;
  /** False marks that the Facade adds to `all`, unless Home was rolled back. */
  forge: () => readonly Cleared[] = () => [];
  private h: Cut = null; // position of `merged`
  private pages: AllPage[] = []; // of `all`, put aside
  private mergeAside: MergePage[] = []; // Facade: until `resume`
  private toSend: Revision[] = []; // for `merge`
  /** 10.1: what Home cannot open; the admin has to agree. */
  unopened: ReadonlyMap<string, readonly Revision[]> = new Map();
  private refused: readonly Refused[] = []; // in the open `changes` call
  private sent: string[] = []; // revisions in `merge`
  private needs: Need[] = [];
  /** With visits: Home has been there and has left. The session is kept. */
  private isAway = false;
  /** With visits: there can be more to take. */
  private pullDue = false;
  private polls: { id: number; after: Cut; until: number }[] = [];

  constructor(
    public home: Node,
    public facade: Node,
    readonly now: () => number,
    readonly pageSize: number,
    readonly mutation: Mutation,
    readonly note: (text: string) => void,
    /**
     * Home checks in from time to time (amendment 34), with one call after the other: `changes` until nothing is left, then
     * `push`. In between it is away. Otherwise it always has a call open.
     */
    readonly visits = false,
  ) {}

  // --- Connection ----------------------------------------------------------

  /** P1: Home starts every connection. */
  connect(): void {
    if (!this.up || this.phase !== 'off' || !this.home.s.paired) return;
    this.phase = 'hello';
    this.mine = this.home.state();
    this.main = this.send({ kind: 'hello', state: this.mine });
  }

  /** The connection is gone; Home starts again at `hello`. */
  abandon(): void {
    if (this.phase !== 'stopped') this.phase = 'off';
    this.main = this.pull = this.push = 0;
    this.isAway = false;
    this.askSeen = this.askDone = this.pushAnswers = 0;
    this.polls = [];
    for (const n of this.needs) if (n.role === 'home') n.asked = 0;
  }

  /** A restart of the Facade ends the session. */
  endSession(): void {
    this.session = this.ask = this.askSent = 0;
    this.mergeAside = [];
    this.needs = this.needs.filter((n) => n.role === 'home');
  }

  /** A new Facade has a new link key: nothing old can reach it. */
  replaceFacade(facade: Node): void {
    this.facade = facade;
    this.queue = [];
    this.phase = 'off';
    this.abandon();
    this.endSession();
    this.needs = [];
  }

  /** With visits: Home goes there now. */
  visit(): void {
    if (!this.isAway) return;
    this.isAway = false;
    this.pullDue = true;
  }

  /** Nothing is under way except an open long poll. With visits: Home has left. */
  quiet(): boolean {
    if (this.visits) {
      return this.queue.length === 0 && this.isAway &&
        this.home.s.head === this.peerHas;
    }
    return this.queue.length === 0 && this.phase === 'normal' &&
      this.polls.some((p) => p.id === this.pull) && this.push === 0 &&
      !this.pushDue() && !this.pollDue();
  }

  stuck(): boolean {
    return this.queue.length === 0 && this.phase !== 'off' &&
      this.phase !== 'stopped' && !this.quiet();
  }

  private pushDue(): boolean {
    return this.home.s.head !== this.peerHas || this.askSeen > this.askDone;
  }

  private pollDue(): boolean {
    return this.polls.some((p) => this.due(p));
  }

  private due(p: { after: Cut; until: number }): boolean {
    return p.after !== this.facade.s.head || this.now() >= p.until ||
      this.ask > this.askSent;
  }

  private send(body: Request): number {
    const session = this.using;
    this.queue.push({ to: 'facade', id: ++this.lastId, session, body });
    return this.lastId;
  }

  private reply(id: number, body: Response): void {
    this.queue.push({ to: 'home', id, body });
  }

  // --- 11.3: catching up ---------------------------------------------------

  /** A read arrived at a node that is behind. */
  catchUp(role: Role, forCleanUp = false): Need {
    const need: Need = { role, done: false, asked: 0, since: 0, forCleanUp };
    this.needs.push(need);
    this.raise(need);
    return need;
  }

  drop(need: Need): void {
    this.needs = this.needs.filter((n) => n !== need);
  }

  private raise(need: Need): void {
    if (need.asked > 0) return;
    need.since = (need.role === 'home' ? this.home : this.facade).clock();
    if (need.role === 'facade') {
      if (this.session > 0) need.asked = ++this.ask;
      return;
    }
    if (this.phase !== 'normal') return;
    if (this.visits) return this.visit(); // Its next `changes` answers it.
    const open = this.polls.some((p) => p.id === this.pull);
    if (this.mutation === 15 && !open) {
      need.asked = this.pull; // the reply may be on the way already
      return;
    }
    this.sendPull(0);
    need.asked = this.pull;
  }

  /** A page of the peer reached its `head`. */
  private arrived(role: Role, reached: number): void {
    for (const n of this.needs) {
      if (n.role !== role || n.asked === 0) continue;
      if (n.asked <= reached || this.mutation === 15) n.done = true;
      if (n.done) (role === 'home' ? this.home : this.facade).caughtUp(n.since);
    }
    this.needs = this.needs.filter((n) => !n.done);
  }

  // --- Time and growth -----------------------------------------------------

  /** Called after every step: Home pushes at once, polls are answered. */
  react(): void {
    if (!this.up) return;
    this.connect();
    for (const node of [this.home, this.facade]) {
      const asks = this.needs.some((n) => n.forCleanUp && n.role === node.role);
      if (node.wantsCatchUp && !asks) this.catchUp(node.role, true);
    }
    for (const n of [...this.needs]) this.raise(n);
    if (this.phase === 'normal') {
      if (this.visits) this.goOn();
      else if (this.push === 0 && this.pushDue()) this.sendPush();
    }
    const due = this.polls.filter((p) => this.due(p));
    if (due.length === 0) return;
    this.polls = this.polls.filter((p) => !due.includes(p));
    for (const p of due) this.answerChanges(p.id, p.after);
  }

  /** The next call of a visit, when the one before has its answer. */
  private goOn(): void {
    if (this.isAway && this.home.s.head !== this.peerHas) this.visit();
    if (this.isAway || this.pull > 0 || this.push > 0) return;
    if (
      this.pullDue ||
      this.needs.some((n) => n.role === 'home' && n.asked === 0)
    ) {
      this.sendPull(0);
      for (const n of this.needs) {
        if (n.role === 'home' && n.asked === 0) n.asked = this.pull;
      }
    } else if (this.pushDue()) this.sendPush();
    else this.isAway = true;
  }

  private sendPush(): void {
    const page = this.home.outgoing(this.peerHas, this.pageSize);
    if (page === 'full_needed') {
      this.startAgain();
      return;
    }
    const answers = this.pushAnswers = this.askSeen;
    this.push = this.send({
      kind: 'push',
      after: this.peerHas,
      page,
      answers,
    });
  }

  private sendPull(wait: number): void {
    const after = this.home.s.processed;
    this.refused = this.mutation === 33 ? [] : [...this.home.s.refused];
    const rejected = this.refused;
    this.pull = this.send({ kind: 'changes', after, wait, rejected });
  }

  /** 8.4: an error that needs a full exchange starts again at `hello`. */
  private startAgain(): void {
    this.abandon();
    this.connect();
  }

  private normal(): void {
    this.phase = 'normal';
    this.pullDue = true;
    if (!this.visits) this.sendPull(30_000);
  }

  // --- Delivery ------------------------------------------------------------

  take(index: number): Envelope | undefined {
    return this.queue.splice(index % Math.max(1, this.queue.length), 1)[0];
  }

  deliver(envelope: Envelope): void {
    if (envelope.to === 'facade') {
      this.atFacade(envelope.id, envelope.session, envelope.body);
    } else this.atHome(envelope.id, envelope.body);
  }

  private answerChanges(id: number, after: Cut): void {
    const page = this.facade.outgoing(after, this.pageSize);
    if (page === 'full_needed') {
      this.reply(id, { kind: 'full_needed' });
      return;
    }
    const { ask } = this;
    this.askSent = ask;
    this.reply(id, { kind: 'changes', page, ask });
  }

  private atFacade(id: number, session: number, m: Request): void {
    const node = this.facade;
    const s = node.s;
    if (
      m.kind !== 'hello' && session !== this.session && this.mutation !== 19
    ) {
      this.reply(id, { kind: 'hello_needed' });
      return;
    }
    switch (m.kind) {
      case 'hello': {
        const before = node.state();
        if (rolledBack(before, m.state)) node.noticeRollback(m.state);
        // `peerRuns` is what was stored before this call.
        const state = { ...node.state(), peerRuns: before.peerRuns };
        node.receiveTable(m.state.runs);
        this.session = ++this.lastSession;
        this.mergeAside = []; // thrown away at the next `hello`
        this.ask = this.askSent = 0;
        this.polls = [];
        for (const n of this.needs) if (n.role === 'facade') n.asked = 0;
        const { filled } = s;
        this.reply(id, {
          kind: 'hello',
          state,
          filled,
          session: this.session,
        });
        break;
      }
      case 'changes': {
        node.confirmWith(m.after, m.rejected);
        const poll = { id, after: m.after, until: this.now() + m.wait };
        if (this.due(poll)) this.answerChanges(id, m.after);
        else this.polls.push(poll);
        break;
      }
      case 'push':
        if (m.after !== s.processed) {
          this.reply(id, { kind: 'wrong_cut', processed: s.processed });
          break;
        }
        node.apply(m.page);
        if (m.page.through === m.page.head) {
          this.arrived('facade', m.answers);
        }
        this.reply(id, { kind: 'push', processed: s.processed });
        break;
      case 'all':
        this.reply(id, {
          kind: 'all',
          page: node.all(m.cursor, this.pageSize),
        });
        break;
      case 'merge':
        if (this.mutation === 37) node.mergePages([m.page]);
        else this.mergeAside.push(m.page);
        this.reply(id, { kind: 'merge' });
        break;
      case 'resume':
        if (!node.hasResumed(m.home)) {
          node.mergePages(this.mergeAside);
          node.resume(m.home, m.runs);
        }
        this.mergeAside = [];
        this.reply(id, { kind: 'resume' });
        break;
    }
  }

  private atHome(id: number, m: Response): void {
    const node = this.home;
    if (m.kind === 'hello_needed') {
      if ([this.pull, this.push, this.main].includes(id)) this.startAgain();
      return;
    }
    if (id === this.pull) {
      this.pull = 0;
      if (m.kind === 'full_needed') {
        this.startAgain();
      } else if (m.kind === 'changes') {
        node.reported(this.refused);
        node.apply(m.page);
        this.askSeen = Math.max(this.askSeen, m.ask);
        const done = m.page.through === m.page.head;
        if (done) this.arrived('home', id);
        // Asking again confirms what came.
        this.pullDue = !done || m.page.entries.length > 0;
        if (this.pull === 0 && !this.visits) this.sendPull(done ? 30_000 : 0);
      }
    } else if (id === this.push) {
      this.push = 0;
      if (m.kind === 'wrong_cut') {
        this.peerHas = m.processed;
        this.sendPush();
      } else if (m.kind === 'push') {
        this.peerHas = m.processed;
        node.confirm(m.processed);
        if (m.processed === node.s.head) this.askDone = this.pushAnswers;
      }
    } else if (id === this.main) {
      this.main = 0;
      this.answered(m);
    }
  }

  private answered(m: Response): void {
    const node = this.home;
    if (m.kind === 'hello') {
      const theirs = this.theirs = m.state;
      if (node.answerWasLost(theirs)) {
        node.resumed(theirs.runs);
        this.note('    the answer to `resume` was lost, exchange is complete');
      }
      const mine = { ...this.mine!, processed: node.s.processed };
      this.using = m.session;
      this.peerHas = theirs.processed;
      const homeBack = rolledBack(mine, theirs);
      const full = !m.filled || homeBack || rolledBack(theirs, mine) ||
        this.forceFull;
      this.homeBack = homeBack;
      this.forceFull = false;
      this.rollback = homeBack && !node.decisionStands(theirs) ? theirs : null;
      if (homeBack) node.noticeRollback(theirs);
      node.receiveTable(theirs.runs);
      if (this.mutation === 12 && full && m.filled) this.sendPush();
      if (!full) {
        this.normal();
        return;
      }
      this.note(`full exchange${homeBack ? ', Home was rolled back' : ''}`);
      this.fullExchanges++;
      this.phase = 'all';
      this.h = node.s.head; // only mutation 18 uses this one
      this.pages = [];
      this.main = this.send({ kind: 'all', cursor: null });
    } else if (m.kind === 'all') {
      this.pages.push(m.page);
      if (this.mutation === 31) node.importPages([m.page], this.homeBack);
      if (m.page.next !== null) {
        this.main = this.send({ kind: 'all', cursor: m.page.next });
        return;
      }
      this.unopened = node.unopened(this.pages);
      if (this.unopened.size > 0) {
        this.phase = 'stopped'; // 10.1: until the admin agrees
        this.note(`Home cannot open ${[...this.unopened.keys()].join(', ')}`);
        return;
      }
      if (!this.homeBack) {
        const [first, ...rest] = this.pages;
        const cleared = [...first.cleared, ...this.forge()];
        this.pages = [{ ...first, cleared }, ...rest];
      }
      const merged = node.finishImport(
        this.pages,
        this.rollback,
        this.theirs!.head,
        this.homeBack,
      );
      if (this.mutation !== 18) this.h = merged;
      this.pages = [];
      this.phase = 'merge';
      this.toSend = node.heldNow();
      this.sent = [];
      this.sendMerge(node.mergeEntries(), node.quarantined());
    } else if (m.kind === 'merge') {
      if (this.mutation === 36) { // "every revision it holds", read late
        this.toSend = node.heldNow().filter((r) => !this.sent.includes(r.rev));
      }
      if (this.toSend.length > 0) this.sendMerge([], []);
      else this.sendResume();
    } else if (m.kind === 'resume') {
      node.resumed(this.theirs!.runs);
      this.peerHas = this.h;
      this.normal();
    }
  }

  private sendMerge(
    entries: readonly OtherEntry[],
    refused: readonly Refused[],
  ): void {
    const revisions = this.toSend.slice(0, this.pageSize);
    this.toSend = this.toSend.slice(this.pageSize);
    this.sent.push(...revisions.map((r) => r.rev));
    const rejected = this.mutation === 33 ? [] : refused;
    const page = { home: this.h, entries, rejected, revisions };
    this.main = this.send({ kind: 'merge', page });
  }

  private sendResume(): void {
    this.phase = 'resume';
    this.main = this.send({
      kind: 'resume',
      home: this.h,
      facade: this.theirs!.head,
      runs: [...this.home.s.runs],
    });
  }
}

export function describe(e: Envelope): string {
  const m = e.body;
  const revs = (page: { revisions: readonly { rev: string }[] }) =>
    `[${page.revisions.map((r) => r.rev).join(' ')}]`;
  const entries = (page: Page) =>
    `[${
      page.entries.map((x) =>
        x.type === 'revision' ? x.at : `${x.type}@${x.at}`
      )
        .join(' ')
    }] through ${page.through} head ${page.head}`;
  const name = `${e.to === 'facade' ? 'request' : 'response'} ${m.kind}`;
  if (m.kind === 'push' && 'page' in m) {
    return `${name} after ${m.after} ${entries(m.page)} answers ${m.answers}`;
  }
  if (m.kind === 'changes' && 'page' in m) {
    return `${name} ${entries(m.page)} ask ${m.ask}`;
  }
  if (m.kind === 'changes') {
    const no = m.rejected.map((r) => r.rev).join(' ');
    return `${name} after ${m.after} wait ${m.wait}` +
      (no ? ` rejected [${no}]` : '');
  }
  if (m.kind === 'all' && 'page' in m) {
    return `${name} ${revs(m.page)} next ${m.page.next}`;
  }
  if (m.kind === 'merge' && 'page' in m) return `${name} ${revs(m.page)}`;
  if (m.kind === 'hello') {
    const s = m.state;
    return `${name} head ${s.head} processed ${s.processed} ` +
      `confirmed ${s.confirmed}`;
  }
  if ('processed' in m) return `${name} processed ${m.processed}`;
  if ('home' in m) return `${name} home ${m.home} facade ${m.facade}`;
  return name;
}
