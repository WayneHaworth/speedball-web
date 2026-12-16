// A tap can start and finish between two 60 Hz simulation ticks.
export class ActionButtons {
  private passDown = false;
  private shotDown = false;
  private switchDown = false;

  read(keys: Set<string>, taps: Set<string>, pad: Gamepad | undefined, slot: 'solo' | 'p1' | 'p2') {
    const down = (i: number) => Boolean(pad?.buttons[i]?.pressed);
    const trigger = (i: number) => down(i) || (pad?.buttons[i]?.value ?? 0) > 0.22;
    const p2 = slot === 'p2';
    const passKey = (set: Set<string>) => p2
      ? set.has('Enter') || set.has('Numpad0') || set.has('ControlRight')
      : set.has('Space');
    const shootKey = (set: Set<string>) => p2
      ? set.has('Comma') || set.has('Numpad1')
      : set.has('KeyF');
    const switchKey = (set: Set<string>) => p2
      ? set.has('Slash') || set.has('Backslash')
      : set.has('KeyE');

    const primaryHeld = passKey(keys) || down(0);
    const shootHeld = shootKey(keys) || down(1);
    const switchHeld = switchKey(keys) || down(2) || down(4);
    const buttons = {
      primaryHeld,
      primaryJustPressed: passKey(taps) || (primaryHeld && !this.passDown),
      shootHeld,
      shootJustPressed: shootKey(taps) || (shootHeld && !this.shotDown),
      switchJustPressed: switchKey(taps) || (switchHeld && !this.switchDown),
      sprintHeld: down(5) || (!p2 && keys.has('ShiftLeft')) || (slot !== 'p1' && keys.has('ShiftRight')),
      volleyModHeld: trigger(6) || (p2 ? keys.has('Period') || keys.has('NumpadDecimal') : keys.has('KeyQ')),
    };
    this.passDown = primaryHeld;
    this.shotDown = shootHeld;
    this.switchDown = switchHeld;
    return buttons;
  }
}
