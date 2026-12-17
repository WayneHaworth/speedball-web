import { Pit, STEP, type Tuning } from './sim.ts';
import {
  active,
  command,
  GuestFeed,
  Inbox,
  type Buttons,
  type Message,
  type Packet,
  type Side,
  snapshot,
} from './sync.ts';

export type Role = 'solo' | 'local' | 'host' | 'guest';
export class Match {
  pit: Pit;
  private bank = 0;
  private epoch = 0;
  private tick = 0;
  private sent = 0;
  private inbox = new Inbox();
  private feed?: GuestFeed;
  private started = false;
  private accepted = false;

  constructor(
    readonly role: Role,
    public side: Side,
    private tune: Tuning,
    private doubles: boolean,
    private send: (m: Message) => void = () => {},
  ) {
    this.pit = this.newPit();
  }
  private newPit() {
    return this.role === 'solo'
      ? new Pit(this.tune, this.doubles)
      : new Pit({ ...this.tune, bot: 1 }, true, this.side);
  }
  reset() {
    if (this.role === 'guest') return;
    this.pit = this.newPit();
    this.bank = this.tick = this.sent = 0;
    this.inbox = new Inbox();
    this.started = this.accepted = false;
    this.epoch++;
    if (this.role === 'host') this.send({ type: 'start', side: this.side, epoch: this.epoch });
  }
  receive(m: Message) {
    if (
      this.role === 'guest' &&
      m.type === 'start' &&
      (m.side === 1 || m.side === 2) &&
      Number.isSafeInteger(m.epoch) &&
      m.epoch > this.epoch
    ) {
      this.side = m.side;
      this.epoch = m.epoch;
      this.feed = new GuestFeed(this.side, this.epoch);
      this.pit = this.feed.pit;
      this.bank = this.tick = this.sent = 0;
      this.send({ type: 'ready', epoch: this.epoch });
      return;
    }
    if (m.epoch !== this.epoch) return;
    if (this.role === 'host') {
      if (m.type === 'ready') this.accepted = true;
      if (m.type === 'input' && this.accepted) this.inbox.accept(m);
    } else if (this.feed) {
      if (m.type === 'state') this.feed.receive(m);
      if (m.type === 'events' && Array.isArray(m.events)) this.pit.events.push(...m.events.slice(0, 64));
    }
  }
  advance(dt: number, read: (i: number) => Buttons) {
    const pit = this.pit;
    const before = pit.time;
    if ((this.role === 'guest' && !this.feed?.ready) || (this.role === 'host' && !this.accepted)) return 0;
    if (this.role === 'host' || this.role === 'local') Object.assign(pit.tune, this.tune, { bot: 1 });
    this.bank += dt;
    let packet: Packet | undefined;
    while (this.bank >= STEP) {
      this.tick++;
      this.bank -= STEP;
      const first = read(0);
      if (this.feed) {
        packet = this.feed.step(first);
      } else {
        const second = this.role === 'local' ? read(1) : this.inbox.consume();
        if (active(first) || active(second)) this.started = true;
        if (this.started)
          pit.tick(command(pit, 0, first), pit.guestId < 0 ? undefined : command(pit, this.side, second));
      }
    }
    if (this.role === 'host' && pit.events.length)
      this.send({ type: 'events', epoch: this.epoch, events: pit.events.slice() });
    if (this.tick - this.sent >= 2) {
      this.sent = this.tick;
      if (this.role === 'host') this.send(snapshot(pit, this.epoch, this.tick, this.inbox.ack));
      if (packet) this.send(packet);
    }
    return this.feed ? (pit.freeze ? 0 : dt) : pit.time - before;
  }
  render(dt: number, draw: (pit: Pit) => void) {
    if (this.feed) this.feed.render(dt, draw);
    else draw(this.pit);
    this.pit.events.length = 0;
  }
}
