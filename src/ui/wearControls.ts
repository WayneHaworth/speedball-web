import { WEAR_DEFAULTS, type WearKey } from '../render/courtWear.ts';

const sliders: [WearKey, string, number, number, number][] = [
  ['opacity', 'Overall opacity', 0, 1, 0.01],
  ['boots', 'Boot scuffs', 0, 1, 0.01],
  ['slides', 'Slide streaks', 0, 1, 0.01],
  ['paint', 'Paint chips', 0, 1, 0.01],
  ['polish', 'Traffic polish', 0, 1, 0.01],
  ['boards', 'Board impacts · Harbor', 0, 1, 0.01],
  ['density', 'Mark density', 0, 2, 0.05],
  ['size', 'Mark size', 0.5, 1.6, 0.05],
  ['seed', 'Layout seed', 1, 100, 1],
];

export function bindWearControls(root: HTMLElement, change: (key: WearKey, value: number) => void) {
  root.innerHTML = `
    <div class="btn-row">
      <button class="hud-btn active" data-toggle aria-pressed="true">Wear on</button>
      <button class="hud-btn" data-shuffle>Shuffle</button>
      <button class="hud-btn" data-reset>Reset</button>
    </div>
    ${sliders.map(([key, label, min, max, step]) => `
      <label class="slider-row">
        <span class="slider-head"><span>${label}</span><span></span></span>
        <input type="range" aria-label="${label}" data-wear="${key}" min="${min}" max="${max}" step="${step}" />
      </label>
    `).join('')}`;

  const toggle = root.querySelector<HTMLButtonElement>('[data-toggle]')!;
  const inputs = root.querySelectorAll<HTMLInputElement>('input');
  let enabled = true;
  function update(input: HTMLInputElement) {
    const key = input.dataset.wear as WearKey;
    const value = input.valueAsNumber;
    input.parentElement!.querySelector('.slider-head span:last-child')!.textContent =
      key === 'seed' ? String(value) : Math.round(value * 100) + '%';
    change(key, enabled || key !== 'opacity' ? value : 0);
  }
  function setEnabled(on: boolean) {
    enabled = on;
    toggle.classList.toggle('active', on);
    toggle.setAttribute('aria-pressed', String(on));
    toggle.textContent = on ? 'Wear on' : 'Wear off';
    for (const input of inputs) input.disabled = !on;
    root.querySelector<HTMLButtonElement>('[data-shuffle]')!.disabled = !on;
    update(root.querySelector<HTMLInputElement>('[data-wear="opacity"]')!);
  }
  function reset() {
    for (const input of inputs) {
      input.valueAsNumber = WEAR_DEFAULTS[input.dataset.wear as WearKey];
      update(input);
    }
    setEnabled(true);
  }
  for (const input of inputs) input.addEventListener('input', () => update(input));
  toggle.addEventListener('click', () => setEnabled(!enabled));
  root.querySelector('[data-shuffle]')!.addEventListener('click', () => {
    const seed = root.querySelector<HTMLInputElement>('[data-wear="seed"]')!;
    seed.valueAsNumber = (seed.valueAsNumber + Math.floor(Math.random() * 99)) % 100 + 1;
    update(seed);
  });
  root.querySelector('[data-reset]')!.addEventListener('click', reset);
  reset();
}
