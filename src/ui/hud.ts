import type { RingDisplay } from '../render/playerIndicator.ts';
import { bindWearControls } from './wearControls.ts';
import type { WearKey } from '../render/courtWear.ts';
import type { RoomStatus } from '../net/roomClient.ts';
import { GROUNDING_DEFAULTS, STEEL_DEFAULTS } from '../render/arenaDefaults.ts';
import type { ArenaTheme, GoalStyle } from '../render/arenaScene.ts';
import type { AnimKey } from '../render/characterRig.ts';
import { FLOOR_STYLES, type FloorStyle } from '../render/deckFloor.ts';
import type { PlayerArchetype, PlayerRole } from '../sim/constants.ts';
import type { SimSnapshot } from '../sim/types.ts';

export type LocalPlayersMode = 'solo' | 'versus' | 'coop';

export type GroundingOptionKey = 'keyShadow' | 'bootContact' | 'charAo' | 'floorAo' | 'footDust';

export interface HudCallbacks {
  onModeSelected: (isMatch: boolean) => void;
  onLocalPlayersChange: (mode: LocalPlayersMode) => void;
  onArenaThemeSelected: (theme: ArenaTheme) => void;
  onFloorStyleSelected: (style: FloorStyle) => void;
  onInertia: (enabled: boolean) => void;
  onPlantedFootwork: (enabled: boolean) => void;
  onRingDisplay: (display: RingDisplay, slim: boolean) => void;
  onGroundingToggle: (key: GroundingOptionKey, enabled: boolean) => void;
  onGoalStyleSelected: (style: GoalStyle) => void;
  onDropBall: () => void;
  onPreviewAnim: (anim: AnimKey) => void;
  onFpsCapToggle: () => void;
  onWearChange: (key: WearKey, value: number) => void;
  onLightingChange: (
    key:
      | 'ambient' | 'key' | 'flood' | 'ballSpot' | 'ballCone' | 'bevel' | 'rough' | 'reflection' | 'shadowBoost'
      | 'tintVar'
      | 'bloomStrength' | 'bloomRadius' | 'bloomThreshold' | 'rimStrength' | 'rimPower',
    val: number,
  ) => void;
  onBloomToggle: (enabled: boolean) => void;
  onRimColorChange: (hexOrTeam: string | 'team') => void;
  onBallSpotColor: (hex: string | 'team') => void;
  onFloodTrackToggle: (enabled: boolean) => void;
  onTuningChange: (
    key:
      | 'chipKick' | 'chipLift' | 'chipCeiling' | 'aftertouchWindow' | 'curveStrength'
      | 'chargeMoveScale' | 'aimTurnRate' | 'deadzone' | 'camLookAhead' | 'volleySpeedBoost' | 'volleySmartAuto',
    val: number,
  ) => void;
  onJoinRoom: (code: string) => void;
  onLeaveRoom: () => void;
  onSwitchTeam: (team: 0 | 1) => void;
}

export class GameHUD {
  private root: HTMLElement;
  private uiVisible = true;
  private scoreBlueEl!: HTMLElement;
  private scoreRedEl!: HTMLElement;
  private clockMainEl!: HTMLElement;
  private clockSubEl!: HTMLElement;
  private bannerEl!: HTMLElement;
  private bannerTimer = 0;
  private activeBadgeEl!: HTMLElement;
  private controlsBarEl!: HTMLElement;
  private local2pRow!: HTMLElement;
  private btnFreeRoam!: HTMLButtonElement;
  private btnStartMatch!: HTMLButtonElement;
  private freeRoamTools!: HTMLElement;
  private rightPanel!: HTMLElement;
  private backendPill!: HTMLElement;
  private fpsPill!: HTMLElement;
  private roomInput!: HTMLInputElement;
  private roomStatusEl!: HTMLElement;
  private btnJoinRoom!: HTMLButtonElement;
  private btnCopyLink!: HTMLButtonElement;
  private teamRow!: HTMLElement;
  private btnTeamBlue!: HTMLButtonElement;
  private btnTeamRed!: HTMLButtonElement;
  private loadingEl!: HTMLElement;
  private loadingSubEl!: HTMLElement;
  private toggleBtn!: HTMLButtonElement;
  private floodTrackOn = true;

  constructor(container: HTMLElement, cb: HudCallbacks) {
    this.root = container;
    this.buildDOM(cb);

    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      if (!e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.code === 'KeyG') this.root.querySelector<HTMLButtonElement>('#footwork-switch')!.click();
        if (e.code === 'KeyI') this.root.querySelector<HTMLButtonElement>('#inertia-switch')!.click();
      }
      if (e.code === 'KeyH' || e.code === 'Tab') {
        e.preventDefault();
        this.toggleUI();
      }
    });
  }

  private buildDOM(cb: HudCallbacks): void {
    this.root.innerHTML = `
      <div class="loading-overlay" id="loading-overlay">
        <div class="loading-title">SPEEDBALL 2 : BRUTAL DELUXE</div>
        <div class="loading-sub" id="loading-sub">Initializing WebGPU renderer...</div>
      </div>

      <div class="hud-panel scoreboard hud-hideable">
        <div class="team-blue">BRUTAL DELUXE</div>
        <div class="score-num" id="score-blue">0</div>
        <div class="clock-box">
          <div class="clock-main" id="clock-main">FREE ROAM</div>
          <div class="clock-sub" id="clock-sub">INSPECT MODE</div>
        </div>
        <div class="score-num" id="score-red">0</div>
        <div class="team-red">REVOLVER</div>
      </div>

      <div class="hud-panel left-panel hud-hideable">
        <div class="section-title">
          <span>MODE</span>
          <span class="pill-row">
            <span class="backend-pill fps-pill" id="fps-pill" title="Frame cap: 120">-- fps</span>
            <span class="backend-pill" id="backend-pill">WebGPU</span>
          </span>
        </div>
        <div class="btn-row">
          <button class="hud-btn active" id="btn-free-roam">Free Roam</button>
          <button class="hud-btn" id="btn-start-match">Start Match</button>
        </div>
        <div class="btn-grid" id="local-2p-row" title="Play 2 players on the same PC (Split Keyboard or Controllers)">
          <button class="hud-btn active" data-local-p="solo">1P Solo</button>
          <button class="hud-btn" data-local-p="versus">2P Versus</button>
          <button class="hud-btn" data-local-p="coop">2P Co-op</button>
        </div>
        <button type="button" id="footwork-switch" class="slider-head motion-switch" role="switch"
                aria-checked="true" aria-label="Planted footwork" aria-keyshortcuts="G"
                title="G toggles stride timing and foot planting for both teams">
          <span>Footwork [G]</span><span id="footwork-mode">Planted</span>
        </button>
        <button type="button" id="inertia-switch" class="slider-head motion-switch" role="switch"
                aria-checked="true" aria-label="Movement inertia" aria-keyshortcuts="I"
                title="I toggles body lean and weight shifts. Planted footwork also enables knee compression.">
          <span>Inertia [I]</span><span>On</span>
        </button>

        <details class="hud-acc" open>
          <summary>ARENA &amp; FLOOR</summary>
          <div class="hud-acc-body">
            <div class="btn-grid" id="arena-theme-row">
              <button class="hud-btn active" data-arena="harbor">Pro Arena</button>
              <button class="hud-btn" data-arena="rink">Glass Rink</button>
              <button class="hud-btn" data-arena="open">Open Pitch</button>
            </div>
            <div class="btn-grid" id="goal-style-row" style="display:none;">
              <button class="hud-btn" data-goal="hex">Hex Gate</button>
              <button class="hud-btn" data-goal="cage">Steel Cage</button>
              <button class="hud-btn active" data-goal="gate">Blast Gate</button>
            </div>
            <div class="btn-row" id="floor-style-row">
              ${FLOOR_STYLES.map(
                (s) =>
                  `<button class="hud-btn${s.id === 'neo' ? ' active' : ''}" data-floor="${s.id}">${s.label}</button>`,
              ).join('')}
            </div>
          </div>
        </details>

        <div id="free-roam-tools" style="display:flex;flex-direction:column;gap:6px;">
          <details class="hud-acc">
            <summary>PREVIEW &amp; BALL</summary>
            <div class="hud-acc-body">
              <div class="btn-grid">
                <button class="hud-btn" data-anim="idle">Idle</button>
                <button class="hud-btn" data-anim="run">Run</button>
                <button class="hud-btn" data-anim="throw">Throw</button>
                <button class="hud-btn" data-anim="dive">Dive</button>
                <button class="hud-btn" data-anim="knockdown">Fall</button>
                <button class="hud-btn" data-anim="hit">Hit</button>
              </div>
              <button class="hud-btn" id="btn-drop-ball">Drop Ball Here</button>
            </div>
          </details>
        </div>

        <details class="hud-acc">
          <summary>GAMEPLAY DIALS</summary>
          <div class="hud-acc-body">
            <div class="slider-row">
              <div class="slider-head"><span>Chip Kick (instant)</span><span id="val-chip-kick">25.0</span></div>
              <input type="range" id="sl-chip-kick" min="0" max="40" step="0.5" value="25" />
            </div>
            <div class="slider-row">
              <div class="slider-head"><span>Chip Lift</span><span id="val-chip-lift">0</span></div>
              <input type="range" id="sl-chip-lift" min="0" max="140" step="2" value="0" />
            </div>
            <div class="slider-row">
              <div class="slider-head"><span>Chip Height Cap</span><span id="val-chip-cap">4.5m</span></div>
              <input type="range" id="sl-chip-cap" min="1.5" max="9" step="0.1" value="4.5" />
            </div>
            <div class="slider-row">
              <div class="slider-head"><span>Aftertouch Window</span><span id="val-at-window">1.00x</span></div>
              <input type="range" id="sl-at-window" min="0.3" max="2.5" step="0.05" value="1.00" />
            </div>
            <div class="slider-row">
              <div class="slider-head"><span>Curve Strength</span><span id="val-curve">0.70x</span></div>
              <input type="range" id="sl-curve" min="0" max="3" step="0.05" value="0.70" />
            </div>
            <div class="slider-row">
              <div class="slider-head"><span>Charge Move Speed</span><span id="val-charge-move">0.50x</span></div>
              <input type="range" id="sl-charge-move" min="0.1" max="1" step="0.05" value="0.50" />
            </div>
            <div class="slider-row">
              <div class="slider-head"><span>Aim Turn Speed</span><span id="val-aim-turn">30</span></div>
              <input type="range" id="sl-aim-turn" min="3" max="40" step="1" value="30" />
            </div>
            <div class="slider-row">
              <div class="slider-head"><span>Stick Dead Zone</span><span id="val-deadzone">0.18</span></div>
              <input type="range" id="sl-deadzone" min="0.04" max="0.45" step="0.01" value="0.18" />
            </div>
            <div class="slider-row">
              <div class="slider-head"><span>Cam Look-Ahead</span><span id="val-cam-lead">1.00x</span></div>
              <input type="range" id="sl-cam-lead" min="0" max="2.0" step="0.05" value="1.00" />
            </div>
            <div class="slider-row">
              <div class="slider-head"><span>Volley Power Boost</span><span id="val-volley-boost">1.22x</span></div>
              <input type="range" id="sl-volley-boost" min="1.0" max="1.6" step="0.02" value="1.22" />
            </div>
            <button class="hud-btn" id="btn-volley-smart" title="Hold LT/Q with Pass for a one-touch pass or Shoot for a volley. Smart mode also detects incoming balls.">Volley: LT/Q Override Only</button>
          </div>
        </details>

        <details class="hud-acc">
          <summary>PLAY ONLINE</summary>
          <div class="hud-acc-body">
            <div class="btn-row">
              <input class="hud-input" id="room-input" placeholder="ROOM CODE" value="BRUTAL" maxlength="16" />
              <button class="hud-btn" id="btn-join-room" style="flex:0 0 auto;padding:5px 11px;">Join</button>
            </div>
            <div class="btn-row" id="team-row" style="display:none;">
              <button class="hud-btn active" id="btn-team-blue">Blue Team</button>
              <button class="hud-btn" id="btn-team-red">Red Team</button>
              <button class="hud-btn" id="btn-copy-link">Copy Link</button>
            </div>
            <div class="room-status" id="room-status">Offline solo mode (bots active)</div>
          </div>
        </details>
      </div>

      <div class="hud-panel right-panel hud-hideable" id="right-panel">
        <details class="hud-acc" open style="border-top:none;padding-top:0;">
          <summary>GROUNDING &amp; AO (1-5)</summary>
          <div class="hud-acc-body">
            <div class="btn-row">
              <button class="hud-btn" id="ground-original" title="Restore the original rings, shadow boost and rim strength">Original</button>
              <button class="hud-btn" id="ground-default" title="Restore deeper shadows, slim rings for all players and a softer rim">Default</button>
            </div>
            <div class="slider-row">
              <div class="slider-head"><span>Cast shadow boost</span><span id="val-shadow-boost"></span></div>
              <input type="range" aria-label="Cast shadow boost" id="sl-shadow-boost" min="0" max="0.6" step="0.01" value="${GROUNDING_DEFAULTS.shadowBoost}" />
            </div>
            <div class="slider-head">Player rings</div>
            <div class="btn-grid">
              <button class="hud-btn active" data-rings="all" aria-pressed="true">All</button>
              <button class="hud-btn" data-rings="active" aria-pressed="false" title="Only show rings for local players">Active</button>
              <button class="hud-btn" data-rings="off" aria-pressed="false">Off</button>
            </div>
            <div class="btn-row" id="grounding-toggles" style="flex-wrap:wrap;gap:4px;">
              <button class="hud-btn active" data-ground-opt="keyShadow" style="flex:1 1 46%;font-size:10.5px;padding:4px 5px;" title="1. Single 2048px directional pitch shadow on keyLight">1. Key Shadow</button>
              <button class="hud-btn active" data-ground-opt="bootContact" style="flex:1 1 46%;font-size:10.5px;padding:4px 5px;" title="2. Bone-tracked per-boot contact ovals, torso pool & ball shadow">2. Boot Contact</button>
              <button class="hud-btn active" data-ground-opt="charAo" style="flex:1 1 46%;font-size:10.5px;padding:4px 5px;" title="3. Zero-cost boot-sole & armor-underside shader AO">3. Char Ground AO</button>
              <button class="hud-btn active" data-ground-opt="floorAo" style="flex:1 1 46%;font-size:10.5px;padding:4px 5px;" title="4. Zero-cost analytic floor AO under walls, domes, players & ball">4. Floor Contact AO</button>
              <button class="hud-btn active" data-ground-opt="footDust" style="flex:1 1 46%;font-size:10.5px;padding:4px 5px;" title="5. Subtle sprint foot-plant & dive-slide scuff dust">5. Footstep Dust</button>
              <button class="hud-btn" id="btn-ground-all" style="flex:1 1 46%;font-size:10.5px;padding:4px 5px;" title="Toggle all 5 grounding effects off or on at once for A/B comparison">All OFF</button>
            </div>
          </div>
        </details>

        <details class="hud-acc" open>
          <summary>BLOOM &amp; RIM LIGHT</summary>
          <div class="hud-acc-body">
            <button class="hud-btn active" id="btn-bloom-toggle">HDR Bloom: ON</button>
            <div class="slider-row">
              <div class="slider-head"><span>Bloom Strength</span><span id="val-bloom-str">0.55</span></div>
              <input type="range" id="sl-bloom-str" min="0" max="1.8" step="0.02" value="0.55" />
            </div>
            <div class="slider-row">
              <div class="slider-head"><span>Bloom Radius</span><span id="val-bloom-rad">0.45</span></div>
              <input type="range" id="sl-bloom-rad" min="0" max="1.0" step="0.02" value="0.45" />
            </div>
            <div class="slider-row">
              <div class="slider-head"><span>Bloom Threshold</span><span id="val-bloom-thr">0.15</span></div>
              <input type="range" id="sl-bloom-thr" min="0.00" max="1.50" step="0.05" value="0.15" />
            </div>
            <div class="slider-row">
              <div class="slider-head"><span>Char Rim Strength</span><span id="val-rim-str"></span></div>
              <input type="range" id="sl-rim-str" min="0" max="2.5" step="0.05" value="${GROUNDING_DEFAULTS.rimStrength}" />
            </div>
            <div class="slider-row">
              <div class="slider-head"><span>Char Rim Tightness</span><span id="val-rim-pow">2.8</span></div>
              <input type="range" id="sl-rim-pow" min="1.2" max="6.0" step="0.1" value="2.8" />
            </div>
            <div class="color-row">
              <input type="color" id="rim-color-picker" value="#a8d4ff" title="Custom Character Rim Light Tint" />
              <button class="swatch-btn" data-rim-col="#a8d4ff" style="background:#a8d4ff;" title="Ice Cyan"></button>
              <button class="swatch-btn" data-rim-col="#ffffff" style="background:#ffffff;" title="Pure White"></button>
              <button class="swatch-btn" data-rim-col="#ffd494" style="background:#ffd494;" title="Warm Stadium"></button>
              <button class="swatch-btn" data-rim-col="#52e8ff" style="background:#52e8ff;" title="Electric Cyan"></button>
              <button class="hud-btn active" id="btn-rim-team" style="padding:3px 6px;font-size:11px;">Team Tint</button>
            </div>
          </div>
        </details>

        <details class="hud-acc">
          <summary>LIGHTING STUDIO</summary>
          <div class="hud-acc-body">
            <div class="slider-row">
              <div class="slider-head"><span>Ambient Fill</span><span id="val-ambient">0.90</span></div>
              <input type="range" id="sl-ambient" min="0" max="2" step="0.05" value="0.90" />
            </div>
            <div class="slider-row">
              <div class="slider-head"><span>Key Light</span><span id="val-key">1.80</span></div>
              <input type="range" id="sl-key" min="0" max="3" step="0.05" value="1.80" />
            </div>
            <div class="slider-row">
              <div class="slider-head"><span>Pitch Floods</span><span id="val-flood">520</span></div>
              <input type="range" id="sl-flood" min="0" max="1200" step="10" value="520" />
            </div>
          </div>
        </details>

        <details class="hud-acc">
          <summary>BALL SPOTLIGHT</summary>
          <div class="hud-acc-body">
            <div class="slider-row">
              <div class="slider-head"><span>Ball Beam Power</span><span id="val-ball-spot">380</span></div>
              <input type="range" id="sl-ball-spot" min="0" max="2200" step="20" value="380" />
            </div>
            <div class="slider-row">
              <div class="slider-head"><span>Ball Beam Cone</span><span id="val-ball-cone">20°</span></div>
              <input type="range" id="sl-ball-cone" min="8" max="36" step="1" value="20" />
            </div>
            <div class="color-row">
              <input type="color" id="ball-spot-color" value="#fff1dc" title="Custom Ball Spotlight Tint" />
              <button class="swatch-btn active" data-spot-col="#fff1dc" style="background:#fff1dc;" title="Stadium White"></button>
              <button class="swatch-btn" data-spot-col="#ff7a1a" style="background:#ff7a1a;" title="Amber Orange"></button>
              <button class="swatch-btn" data-spot-col="#42c8ff" style="background:#42c8ff;" title="Ice Cyan"></button>
              <button class="swatch-btn" data-spot-col="#ffb838" style="background:#ffb838;" title="Solar Gold"></button>
              <button class="swatch-btn" data-spot-col="#ff4050" style="background:#ff4050;" title="Crimson"></button>
              <button class="swatch-btn" data-spot-col="#b466ff" style="background:#b466ff;" title="Plasma Violet"></button>
              <button class="hud-btn" id="btn-spot-team" style="padding:3px 6px;font-size:11px;">Team</button>
            </div>
            <button class="hud-btn active" id="btn-flood-track">Track Ball: ON</button>
          </div>
        </details>

        <details class="hud-acc">
          <summary>FLOOR MATERIAL</summary>
          <div class="hud-acc-body">
            <div class="slider-row">
              <div class="slider-head"><span>Floor Roughness</span><span id="val-rough"></span></div>
              <input type="range" id="sl-rough" min="0.20" max="2.20" step="0.05" value="${STEEL_DEFAULTS.roughScale}" />
            </div>
            <div class="slider-row">
              <div class="slider-head"><span>Reflection strength</span><span id="val-reflection"></span></div>
              <input type="range" aria-label="Reflection strength" id="sl-reflection" min="0" max="1" step="0.01" value="${STEEL_DEFAULTS.reflection}" />
            </div>
            <div class="slider-row">
              <div class="slider-head"><span>Surface Grain</span><span id="val-bevel"></span></div>
              <input type="range" id="sl-bevel" min="0" max="3.0" step="0.05" value="${STEEL_DEFAULTS.bevel}" />
            </div>
            <div class="slider-row">
              <div class="slider-head"><span>Tone Variation</span><span id="val-tint-var">0.60</span></div>
              <input type="range" id="sl-tint-var" min="0" max="1" step="0.05" value="0.60" />
            </div>
          </div>
        </details>
        <details class="hud-acc">
          <summary>COURT WEAR</summary>
          <div class="hud-acc-body" id="wear-controls"></div>
        </details>
      </div>

      <div class="banner" id="banner"></div>

      <div class="control-guide hud-hideable">
        <div class="hud-panel active-badge" id="active-badge"></div>
        <div class="hud-panel controls-bar" id="controls-bar"></div>
      </div>

      <button class="hud-btn toggle-ui-btn" id="btn-toggle-ui">Hide UI [H]</button>
    `;

    this.loadingEl = this.root.querySelector('#loading-overlay')!;
    this.loadingSubEl = this.root.querySelector('#loading-sub')!;
    this.scoreBlueEl = this.root.querySelector('#score-blue')!;
    this.scoreRedEl = this.root.querySelector('#score-red')!;
    this.clockMainEl = this.root.querySelector('#clock-main')!;
    this.clockSubEl = this.root.querySelector('#clock-sub')!;
    this.bannerEl = this.root.querySelector('#banner')!;
    this.activeBadgeEl = this.root.querySelector('#active-badge')!;
    this.controlsBarEl = this.root.querySelector('#controls-bar')!;
    this.local2pRow = this.root.querySelector('#local-2p-row')!;
    this.setLocalPlayersMode('solo');
    this.btnFreeRoam = this.root.querySelector('#btn-free-roam')!;
    this.btnStartMatch = this.root.querySelector('#btn-start-match')!;
    this.freeRoamTools = this.root.querySelector('#free-roam-tools')!;
    this.rightPanel = this.root.querySelector('#right-panel')!;
    this.backendPill = this.root.querySelector('#backend-pill')!;
    this.fpsPill = this.root.querySelector('#fps-pill')!;
    this.fpsPill.addEventListener('click', () => cb.onFpsCapToggle());
    this.roomInput = this.root.querySelector('#room-input')!;
    this.roomStatusEl = this.root.querySelector('#room-status')!;
    this.btnJoinRoom = this.root.querySelector('#btn-join-room')!;
    this.btnCopyLink = this.root.querySelector('#btn-copy-link')!;
    this.teamRow = this.root.querySelector('#team-row')!;
    this.btnTeamBlue = this.root.querySelector('#btn-team-blue')!;
    this.btnTeamRed = this.root.querySelector('#btn-team-red')!;
    this.toggleBtn = this.root.querySelector('#btn-toggle-ui')!;

    // Prefill room code from ?room= URL param
    const urlRoom = new URLSearchParams(window.location.search).get('room');
    if (urlRoom) this.roomInput.value = urlRoom.toUpperCase();

    this.btnFreeRoam.addEventListener('click', () => cb.onModeSelected(false));
    this.btnStartMatch.addEventListener('click', () => cb.onModeSelected(true));

    this.local2pRow.querySelectorAll<HTMLButtonElement>('button[data-local-p]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.localP as LocalPlayersMode;
        cb.onLocalPlayersChange(mode);
      });
    });

    const goalStyleRow = this.root.querySelector<HTMLElement>('#goal-style-row')!;
    const arenaBtns = this.root.querySelectorAll<HTMLButtonElement>('[data-arena]');
    arenaBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const theme = btn.dataset.arena as ArenaTheme;
        arenaBtns.forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        goalStyleRow.style.display = theme === 'open' ? 'grid' : 'none';
        cb.onArenaThemeSelected(theme);
      });
    });

    const floorBtns = this.root.querySelectorAll<HTMLButtonElement>('[data-floor]');
    floorBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        floorBtns.forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        cb.onFloorStyleSelected(btn.dataset.floor as FloorStyle);
      });
    });

    const goalBtns = this.root.querySelectorAll<HTMLButtonElement>('[data-goal]');
    goalBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        goalBtns.forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        cb.onGoalStyleSelected(btn.dataset.goal as GoalStyle);
      });
    });

    this.root.querySelector('#btn-drop-ball')!.addEventListener('click', () => cb.onDropBall());

    this.root.querySelectorAll<HTMLButtonElement>('[data-anim]').forEach((btn) => {
      btn.addEventListener('click', () => cb.onPreviewAnim(btn.dataset.anim as AnimKey));
    });

    const bindSlider = (id: string, valId: string, fmt: (v: number) => string, fn: (v: number) => void) => {
      const sl = this.root.querySelector<HTMLInputElement>(id)!;
      const vl = this.root.querySelector<HTMLElement>(valId)!;
      vl.textContent = fmt(sl.valueAsNumber);
      sl.addEventListener('input', () => {
        const v = Number(sl.value);
        vl.textContent = fmt(v);
        fn(v);
      });
    };

    bindSlider('#sl-chip-kick', '#val-chip-kick', (v) => v.toFixed(1), (v) => cb.onTuningChange('chipKick', v));
    bindSlider('#sl-chip-lift', '#val-chip-lift', (v) => `${Math.round(v)}`, (v) => cb.onTuningChange('chipLift', v));
    bindSlider('#sl-chip-cap', '#val-chip-cap', (v) => `${v.toFixed(1)}m`, (v) => cb.onTuningChange('chipCeiling', v));
    bindSlider('#sl-at-window', '#val-at-window', (v) => `${v.toFixed(2)}x`, (v) => cb.onTuningChange('aftertouchWindow', v));
    bindSlider('#sl-curve', '#val-curve', (v) => `${v.toFixed(2)}x`, (v) => cb.onTuningChange('curveStrength', v));
    bindSlider('#sl-charge-move', '#val-charge-move', (v) => `${v.toFixed(2)}x`, (v) => cb.onTuningChange('chargeMoveScale', v));
    bindSlider('#sl-aim-turn', '#val-aim-turn', (v) => `${Math.round(v)}`, (v) => cb.onTuningChange('aimTurnRate', v));
    bindSlider('#sl-deadzone', '#val-deadzone', (v) => v.toFixed(2), (v) => cb.onTuningChange('deadzone', v));
    bindSlider('#sl-cam-lead', '#val-cam-lead', (v) => `${v.toFixed(2)}x`, (v) => cb.onTuningChange('camLookAhead', v));
    bindSlider('#sl-volley-boost', '#val-volley-boost', (v) => `${v.toFixed(2)}x`, (v) => cb.onTuningChange('volleySpeedBoost', v));

    let volleySmart = false;
    const btnVolleySmart = this.root.querySelector<HTMLButtonElement>('#btn-volley-smart')!;
    btnVolleySmart.addEventListener('click', () => {
      volleySmart = !volleySmart;
      btnVolleySmart.textContent = volleySmart ? 'Volley: Smart + LT/Q' : 'Volley: LT/Q Override Only';
      btnVolleySmart.classList.toggle('active', volleySmart);
      cb.onTuningChange('volleySmartAuto', volleySmart ? 1 : 0);
    });

    bindSlider('#sl-ambient', '#val-ambient', (v) => v.toFixed(2), (v) => cb.onLightingChange('ambient', v));
    bindSlider('#sl-key', '#val-key', (v) => v.toFixed(2), (v) => cb.onLightingChange('key', v));
    bindSlider('#sl-flood', '#val-flood', (v) => `${Math.round(v)}`, (v) => cb.onLightingChange('flood', v));
    bindSlider('#sl-ball-spot', '#val-ball-spot', (v) => `${Math.round(v)}`, (v) => cb.onLightingChange('ballSpot', v));
    bindSlider('#sl-ball-cone', '#val-ball-cone', (v) => `${Math.round(v)}°`, (v) => cb.onLightingChange('ballCone', v));

    const colorPicker = this.root.querySelector<HTMLInputElement>('#ball-spot-color')!;
    const swatches = this.root.querySelectorAll<HTMLButtonElement>('[data-spot-col]');
    const btnSpotTeam = this.root.querySelector<HTMLButtonElement>('#btn-spot-team')!;

    const clearSpotActive = () => {
      swatches.forEach((s) => s.classList.remove('active'));
      btnSpotTeam.classList.remove('active');
    };

    colorPicker.addEventListener('input', () => {
      clearSpotActive();
      cb.onBallSpotColor(colorPicker.value);
    });
    swatches.forEach((sw) => {
      sw.addEventListener('click', () => {
        const hex = sw.dataset.spotCol || '#42c8ff';
        colorPicker.value = hex;
        clearSpotActive();
        sw.classList.add('active');
        cb.onBallSpotColor(hex);
      });
    });
    btnSpotTeam.addEventListener('click', () => {
      clearSpotActive();
      btnSpotTeam.classList.add('active');
      cb.onBallSpotColor('team');
    });
    bindSlider('#sl-bevel', '#val-bevel', (v) => `${v.toFixed(2)}x`, (v) => cb.onLightingChange('bevel', v));
    bindSlider('#sl-reflection', '#val-reflection', (v) => Math.round(v * 100) + '%', (v) => cb.onLightingChange('reflection', v));
    bindSlider('#sl-rough', '#val-rough', (v) => `${v.toFixed(2)}x`, (v) => cb.onLightingChange('rough', v));
    bindSlider('#sl-tint-var', '#val-tint-var', (v) => v.toFixed(2), (v) => cb.onLightingChange('tintVar', v));
    bindWearControls(this.root.querySelector<HTMLElement>('#wear-controls')!, cb.onWearChange);

    // HDR Bloom & Character Rim Light controls
    let bloomOn = true;
    const btnBloom = this.root.querySelector<HTMLButtonElement>('#btn-bloom-toggle')!;
    btnBloom.addEventListener('click', () => {
      bloomOn = !bloomOn;
      btnBloom.textContent = `HDR Bloom: ${bloomOn ? 'ON' : 'OFF'}`;
      btnBloom.classList.toggle('active', bloomOn);
      cb.onBloomToggle(bloomOn);
    });
    bindSlider('#sl-bloom-str', '#val-bloom-str', (v) => v.toFixed(2), (v) => cb.onLightingChange('bloomStrength', v));
    bindSlider('#sl-bloom-rad', '#val-bloom-rad', (v) => v.toFixed(2), (v) => cb.onLightingChange('bloomRadius', v));
    bindSlider('#sl-bloom-thr', '#val-bloom-thr', (v) => v.toFixed(2), (v) => cb.onLightingChange('bloomThreshold', v));
    bindSlider('#sl-rim-str', '#val-rim-str', (v) => v.toFixed(2), (v) => cb.onLightingChange('rimStrength', v));
    bindSlider('#sl-rim-pow', '#val-rim-pow', (v) => v.toFixed(1), (v) => cb.onLightingChange('rimPower', v));

    const rimPicker = this.root.querySelector<HTMLInputElement>('#rim-color-picker')!;
    const rimSwatches = this.root.querySelectorAll<HTMLButtonElement>('[data-rim-col]');
    const btnRimTeam = this.root.querySelector<HTMLButtonElement>('#btn-rim-team')!;
    const clearRimActive = () => {
      rimSwatches.forEach((s) => s.classList.remove('active'));
      btnRimTeam.classList.remove('active');
    };
    rimPicker.addEventListener('input', () => {
      clearRimActive();
      cb.onRimColorChange(rimPicker.value);
    });
    rimSwatches.forEach((sw) => {
      sw.addEventListener('click', () => {
        const hex = sw.dataset.rimCol || '#a8d4ff';
        rimPicker.value = hex;
        clearRimActive();
        sw.classList.add('active');
        cb.onRimColorChange(hex);
      });
    });
    btnRimTeam.addEventListener('click', () => {
      clearRimActive();
      btnRimTeam.classList.add('active');
      cb.onRimColorChange('team');
    });

    const btnFlood = this.root.querySelector<HTMLButtonElement>('#btn-flood-track')!;
    btnFlood.addEventListener('click', () => {
      this.floodTrackOn = !this.floodTrackOn;
      btnFlood.textContent = `Track Ball: ${this.floodTrackOn ? 'ON' : 'OFF'}`;
      btnFlood.classList.toggle('active', this.floodTrackOn);
      cb.onFloodTrackToggle(this.floodTrackOn);
    });

    this.btnJoinRoom.addEventListener('click', () => {
      if (this.btnJoinRoom.dataset.connected === '1') {
        cb.onLeaveRoom();
      } else {
        cb.onJoinRoom(this.roomInput.value.trim() || 'BRUTAL');
      }
    });

    this.btnTeamBlue.addEventListener('click', () => cb.onSwitchTeam(0));
    this.btnTeamRed.addEventListener('click', () => cb.onSwitchTeam(1));

    this.btnCopyLink.addEventListener('click', async () => {
      const code = this.roomInput.value.trim().toUpperCase() || 'BRUTAL';
      const url = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(code)}`;
      if (this.btnJoinRoom.dataset.connected !== '1') {
        cb.onJoinRoom(code);
      }
      try {
        await navigator.clipboard.writeText(url);
        this.showBanner('INVITE LINK COPIED!', '#62f2ba', 1.2);
      } catch {
        this.showBanner(`ROOM: ${code}`, '#62f2ba', 1.5);
      }
    });

    this.toggleBtn.addEventListener('click', () => this.toggleUI());

    bindSlider('#sl-shadow-boost', '#val-shadow-boost', (v) => Math.round(v * 100) + '%',
      (v) => cb.onLightingChange('shadowBoost', v));
    const bindMotion = (selector: string, on: string, off: string, change: (enabled: boolean) => void) => {
      const button = this.root.querySelector<HTMLButtonElement>(selector)!;
      const label = button.lastElementChild!;
      button.addEventListener('click', () => {
        const enabled = button.getAttribute('aria-checked') !== 'true';
        button.setAttribute('aria-checked', String(enabled));
        label.textContent = enabled ? on : off;
        change(enabled);
      });
    };
    bindMotion('#footwork-switch', 'Planted', 'Original', cb.onPlantedFootwork);
    bindMotion('#inertia-switch', 'On', 'Off', cb.onInertia);

    const rings = this.root.querySelectorAll<HTMLButtonElement>('[data-rings]');
    let slimRings = true;
    const chooseRings = (display: RingDisplay) => {
      for (const button of rings) {
        const selected = button.dataset.rings === display;
        button.setAttribute('aria-pressed', String(selected));
        button.classList.toggle('active', selected);
      }
      cb.onRingDisplay(display, slimRings);
    };
    for (const button of rings) {
      button.addEventListener('click', () => chooseRings(button.dataset.rings as RingDisplay));
    }
    const applyLook = (useDefaults: boolean) => {
      const setSlider = (selector: string, value: number) => {
        const input = this.root.querySelector<HTMLInputElement>(selector)!;
        input.valueAsNumber = value;
        input.dispatchEvent(new Event('input'));
      };
      setSlider('#sl-shadow-boost', useDefaults ? GROUNDING_DEFAULTS.shadowBoost : 0);
      setSlider('#sl-rim-str', useDefaults ? GROUNDING_DEFAULTS.rimStrength : 0.75);
      slimRings = useDefaults;
      chooseRings('all');
    };
    this.root.querySelector('#ground-original')!.addEventListener('click', () => applyLook(false));
    this.root.querySelector('#ground-default')!.addEventListener('click', () => applyLook(true));

    // Independent switches for isolating each grounding effect.
    const groundBtns = Array.from(
      this.root.querySelectorAll<HTMLButtonElement>('#grounding-toggles button[data-ground-opt]'),
    );
    const btnGroundAll = this.root.querySelector<HTMLButtonElement>('#btn-ground-all')!;
    const syncGroundAllLabel = () => {
      const anyOn = groundBtns.some((b) => b.classList.contains('active'));
      btnGroundAll.textContent = anyOn ? 'All OFF' : 'All ON';
    };
    groundBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.groundOpt as GroundingOptionKey;
        const next = !btn.classList.contains('active');
        btn.classList.toggle('active', next);
        cb.onGroundingToggle(key, next);
        syncGroundAllLabel();
      });
    });
    btnGroundAll.addEventListener('click', () => {
      const anyOn = groundBtns.some((b) => b.classList.contains('active'));
      const next = !anyOn;
      groundBtns.forEach((btn) => {
        btn.classList.toggle('active', next);
        cb.onGroundingToggle(btn.dataset.groundOpt as GroundingOptionKey, next);
      });
      syncGroundAllLabel();
    });
  }

  setLoading(msg: string | null): void {
    if (msg === null) {
      this.loadingEl.style.opacity = '0';
      setTimeout(() => {
        this.loadingEl.style.display = 'none';
      }, 360);
    } else {
      this.loadingSubEl.textContent = msg;
    }
  }

  /** Live frame readout. cap = 0 means uncapped. */
  setFps(fps: number, ms: number, cap: number): void {
    this.fpsPill.textContent = `${Math.round(fps)} fps · ${ms.toFixed(1)}ms${cap > 0 ? ` · ${cap} cap` : ''}`;
    this.fpsPill.classList.toggle('uncapped', cap === 0);
    this.fpsPill.title = cap > 0 ? `Frame cap: ${cap}` : 'Frame cap: off';
  }

  setBackendName(name: string): void {
    this.backendPill.textContent = name;
  }

  setLocalPlayersMode(mode: LocalPlayersMode, padCount = 0): void {
    this.local2pRow.querySelectorAll<HTMLButtonElement>('button[data-local-p]').forEach((b) => {
      b.classList.toggle('active', b.dataset.localP === mode);
    });
    const solo = mode === 'solo';
    const keyboard = ['WASD', 'Space', 'F', solo ? 'Shift' : 'L Shift', 'Q', 'E'];
    const pad = ['Stick', 'A', 'B', 'RB', 'LT', 'LB / X'];
    const p2 = ['Arrows', 'Enter', ',', 'R Shift', '.', '/'];
    const first = !solo && padCount >= 2 ? pad : keyboard;
    const second = padCount > 0 ? pad : p2;
    const labels = ['Move', 'Pass / Dive', 'Shoot', 'Sprint', 'Volley', 'Switch'];
    const row = (label: string, buttons: string[]) =>
      '<b>' + label + '</b>' + buttons.map((key) => '<span>' + key + '</span>').join('');
    this.controlsBarEl.innerHTML =
      row('', labels) + row(solo ? 'Keys' : 'P1', first) +
      (solo ? (padCount ? row('Pad', pad) : '') : row('P2', second));
    this.controlsBarEl.title =
      'Hold to aim, release to pass or shoot. Hold Volley with Pass or Shoot for a one-touch play. ' +
      'The player ring shows stamina. Amber means low and pulsing red means winded. H hides the UI. R resets.';
  }

  setRoomStatus(st: RoomStatus): void {
    this.local2pRow.style.display = st.connected && st.role === 'guest' ? 'none' : 'grid';
    if (st.connecting) {
      this.btnJoinRoom.textContent = 'Cancel';
      this.btnJoinRoom.dataset.connected = '1';
      this.roomStatusEl.textContent = `Connecting P2P room ${st.roomCode}...`;
      this.roomStatusEl.className = 'room-status';
      this.roomStatusEl.style.color = '';
      this.teamRow.style.display = 'none';
      return;
    }
    if (st.connected) {
      this.btnJoinRoom.textContent = 'Leave';
      this.btnJoinRoom.dataset.connected = '1';
      this.roomInput.value = st.roomCode;
      const roleLabel = st.role === 'host' ? 'Hosting' : 'Joined';
      const netTag =
        st.role === 'host'
          ? '60Hz UDP'
          : st.pingMs !== undefined
            ? `${st.pingMs}ms ${st.udpReady ? 'UDP' : 'TCP'}`
            : st.udpReady
              ? 'UDP'
              : 'P2P';
      this.roomStatusEl.textContent = `${roleLabel} ${st.roomCode} (${netTag}) • ${st.playerCount} player(s)`;
      this.roomStatusEl.className = 'room-status online';
      if (st.role === 'guest' && st.pingMs !== undefined) {
        this.roomStatusEl.style.color =
          st.pingMs < 60 ? '#6cf7b8' : st.pingMs < 120 ? '#ffd15c' : '#ff7b7b';
      } else {
        this.roomStatusEl.style.color = '';
      }
      this.teamRow.style.display = 'flex';
      this.btnTeamBlue.classList.toggle('active', st.team === 0);
      this.btnTeamRed.classList.toggle('red-active', st.team === 1);

      const url = new URL(window.location.href);
      url.searchParams.set('room', st.roomCode);
      window.history.replaceState({}, '', url.toString());
    } else {
      this.btnJoinRoom.textContent = 'Join';
      this.btnJoinRoom.dataset.connected = '0';
      this.teamRow.style.display = 'none';
      this.roomStatusEl.style.color = '';
      if (st.error) {
        this.roomStatusEl.textContent = st.error;
        this.roomStatusEl.className = 'room-status error';
      } else {
        this.roomStatusEl.textContent = 'Offline solo mode (bots active)';
        this.roomStatusEl.className = 'room-status';
      }
    }
  }

  toggleUI(): void {
    this.uiVisible = !this.uiVisible;
    this.root.classList.toggle('hud-hidden', !this.uiVisible);
    this.toggleBtn.textContent = this.uiVisible ? 'Hide UI [H]' : 'UI [H]';
    this.toggleBtn.style.opacity = this.uiVisible ? '0.94' : '0.35';
  }

  setActivePlayer(role: PlayerRole, arch: PlayerArchetype): void {
    const prettyRole = role.replace('_', ' ').toUpperCase();
    if (arch === 'brawler') {
      this.activeBadgeEl.textContent = `${prettyRole}  •  HEAVY BRAWLER   |   Crushing Tackle  •  Slow Wide Shot`;
      this.activeBadgeEl.style.color = '#ffd15c';
      this.activeBadgeEl.style.borderColor = 'rgba(242, 184, 66, 0.85)';
    } else {
      this.activeBadgeEl.textContent = `${prettyRole}  •  AGILE STRIKER   |   Fast Sprint  •  Sniper Curve & Bank-Shot`;
      this.activeBadgeEl.style.color = '#5ceaff';
      this.activeBadgeEl.style.borderColor = 'rgba(66, 219, 255, 0.85)';
    }
  }

  showBanner(text: string, color = '#ffe040', duration = 1.4): void {
    this.bannerEl.textContent = text;
    this.bannerEl.style.color = color;
    this.bannerEl.style.opacity = '1';
    this.bannerTimer = duration;
  }

  update(dt: number, snap: SimSnapshot): void {
    const isMatch = snap.mode === 'match';
    this.btnFreeRoam.classList.toggle('active', !isMatch);
    this.btnStartMatch.classList.toggle('active', isMatch);
    this.freeRoamTools.style.display = isMatch ? 'none' : 'flex';
    this.rightPanel.style.display = isMatch ? 'none' : 'flex';

    this.scoreBlueEl.textContent = String(snap.scoreBlue);
    this.scoreRedEl.textContent = String(snap.scoreRed);

    if (!isMatch) {
      this.clockMainEl.textContent = 'FREE ROAM';
      this.clockMainEl.style.color = '#59e0ff';
      this.clockSubEl.textContent = 'INSPECT MODE';
      this.clockSubEl.style.color = '#9bb4d4';
    } else {
      const secs = Math.max(0, Math.ceil(snap.timeLeft));
      const mm = String(Math.floor(secs / 60)).padStart(2, '0');
      const ss = String(secs % 60).padStart(2, '0');
      this.clockMainEl.textContent = `${mm}:${ss}`;
      this.clockMainEl.style.color = '#ffd940';
      if (snap.multiplierTeam === 0 && snap.multiplierTimer > 0) {
        this.clockSubEl.textContent = `BLUE x2 (${Math.ceil(snap.multiplierTimer)}s)`;
        this.clockSubEl.style.color = '#52c7ff';
      } else if (snap.multiplierTeam === 1 && snap.multiplierTimer > 0) {
        this.clockSubEl.textContent = `RED x2 (${Math.ceil(snap.multiplierTimer)}s)`;
        this.clockSubEl.style.color = '#ff5959';
      } else {
        this.clockSubEl.textContent = 'SPEEDBALL 2';
        this.clockSubEl.style.color = '#8ea6c8';
      }
    }

    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) {
        this.bannerEl.style.opacity = '0';
      }
    }
  }
}
