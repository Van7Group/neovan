// An answer this soon after the question appeared was meant for the one before it.
export const SETTLE = 400;

interface Waiting<Q, R> { question: Q; owner?: string; resolve: (allow: boolean, reply?: R) => void }

// Questions of all chats wait in one line, and only the first is on the screen.
export class AskQueue<Q, R> {
  private waiting: Waiting<Q, R>[] = [];
  private shownAt = 0;
  private show: (question: Q | null) => void;
  private now: () => number;
  constructor(show: (question: Q | null) => void, now = Date.now) { this.show = show; this.now = now; }
  get head() { return this.waiting[0]; }
  private next() {
    this.shownAt = this.now();
    this.show(this.head?.question ?? null);
  }
  ask(question: Q, resolve: Waiting<Q, R>["resolve"], owner?: string) {
    this.waiting.push({ question, resolve, owner });
    if (this.waiting.length === 1) this.next();
  }
  // What the user pressed. False when it came too early to be about this question.
  answer(allow: boolean, reply?: R) {
    if (!this.head || this.now() - this.shownAt < SETTLE) return false;
    this.waiting.shift()!.resolve(allow, reply);
    this.next();
    return true;
  }
  // Denies all questions of one chat. Without a chat, the one on the screen.
  dismiss(owner?: string) {
    const head = this.head;
    const mine = this.waiting.filter(q => owner ? q.owner === owner : q === head);
    this.waiting = this.waiting.filter(q => !mine.includes(q));
    for (const q of mine) q.resolve(false);
    if (this.head !== head) this.next();
  }
}
