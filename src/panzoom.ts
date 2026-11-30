// Pan and zoom for an SVG layer: drag to pan, wheel or pinch to zoom.
// A press that does not turn into a drag is reported as a tap in world coordinates.

interface Point {
  x: number;
  y: number;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const MIN_SCALE = 0.25;
const MAX_SCALE = 4;
const MAX_FIT_SCALE = 1.25;
const TAP_SLOP = 8;

/** Where the board sits on screen, used to keep it steady when the layout changes. */
interface Frame {
  left: number;
  top: number;
  width: number;
  height: number;
  windowWidth: number;
  windowHeight: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

export class PanZoom {
  private readonly svg: SVGSVGElement;
  private readonly layer: SVGGElement;
  private readonly onTap: (worldX: number, worldY: number) => void;
  private x = 0;
  private y = 0;
  private scale = 1;
  private frame: Frame = { left: 0, top: 0, width: 0, height: 0, windowWidth: 0, windowHeight: 0 };
  private readonly pointers = new Map<number, Point>();
  private tap: (Point & { id: number }) | null = null;
  private gestureStartScale = 1;

  constructor(
    svg: SVGSVGElement,
    layer: SVGGElement,
    onTap: (worldX: number, worldY: number) => void,
  ) {
    this.svg = svg;
    this.layer = layer;
    this.onTap = onTap;

    svg.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    svg.addEventListener('pointermove', (e) => this.onPointerMove(e));
    svg.addEventListener('pointerup', (e) => this.onPointerEnd(e));
    svg.addEventListener('pointercancel', (e) => this.onPointerEnd(e));
    svg.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });

    // Safari reports trackpad pinches through its own gesture events.
    svg.addEventListener('gesturestart', (e) => {
      e.preventDefault();
      this.gestureStartScale = this.scale;
    });
    svg.addEventListener('gesturechange', (e) => {
      e.preventDefault();
      if (this.pointers.size > 0) return;
      const gesture = e as MouseEvent & { scale: number };
      this.zoomAt((this.gestureStartScale * gesture.scale) / this.scale, this.localPoint(gesture));
    });

    // Pieces stay put on screen when the panels around the board change size,
    // and stay centred when the window itself is resized.
    new ResizeObserver(() => {
      const next = this.measure();
      if (next.width === 0) return;
      const previous = this.frame;
      if (previous.width > 0) {
        // Sideways the board stays centred in its own area, also when a panel opens beside it.
        this.x += (next.width - previous.width) / 2;
        this.y += previous.top - next.top + (next.windowHeight - previous.windowHeight) / 2;
        this.apply();
      }
      this.frame = next;
    }).observe(svg);
  }

  /** Zooms by `factor` around the centre of the board. */
  zoomBy(factor: number): void {
    const rect = this.svg.getBoundingClientRect();
    this.zoomAt(factor, { x: rect.width / 2, y: rect.height / 2 });
  }

  /** Centres `bounds` (world coordinates) and zooms so that all of it is visible. */
  fit(bounds: Bounds): void {
    const rect = this.measure();
    if (rect.width === 0 || rect.height === 0) return;
    this.frame = rect;
    const boundsWidth = Math.max(1, bounds.maxX - bounds.minX);
    const boundsHeight = Math.max(1, bounds.maxY - bounds.minY);
    this.scale = clamp(
      Math.min(rect.width / boundsWidth, rect.height / boundsHeight),
      MIN_SCALE,
      MAX_FIT_SCALE,
    );
    this.x = rect.width / 2 - (this.scale * (bounds.minX + bounds.maxX)) / 2;
    this.y = rect.height / 2 - (this.scale * (bounds.minY + bounds.maxY)) / 2;
    this.apply();
  }

  private measure(): Frame {
    const rect = this.svg.getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      windowWidth: window.innerWidth,
      windowHeight: window.innerHeight,
    };
  }

  private apply(): void {
    this.layer.setAttribute('transform', `translate(${this.x} ${this.y}) scale(${this.scale})`);
  }

  private localPoint(e: MouseEvent): Point {
    const rect = this.svg.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private zoomAt(factor: number, point: Point): void {
    const scale = clamp(this.scale * factor, MIN_SCALE, MAX_SCALE);
    const ratio = scale / this.scale;
    this.x = point.x - (point.x - this.x) * ratio;
    this.y = point.y - (point.y - this.y) * ratio;
    this.scale = scale;
    this.apply();
  }

  private onPointerDown(e: PointerEvent): void {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    this.svg.setPointerCapture(e.pointerId);
    const point = this.localPoint(e);
    this.pointers.set(e.pointerId, point);
    this.tap = this.pointers.size === 1 ? { ...point, id: e.pointerId } : null;
  }

  private onPointerMove(e: PointerEvent): void {
    const previous = this.pointers.get(e.pointerId);
    if (!previous) return;
    const current = this.localPoint(e);

    if (this.pointers.size === 1) {
      if (this.tap) {
        if (distance(current, this.tap) <= TAP_SLOP) return;
        this.tap = null;
        this.svg.classList.add('panning');
      }
      this.x += current.x - previous.x;
      this.y += current.y - previous.y;
      this.apply();
    } else if (this.pointers.size === 2) {
      const other = [...this.pointers].find(([id]) => id !== e.pointerId)![1];
      const previousSpan = distance(previous, other);
      if (previousSpan > 0) {
        this.zoomAt(distance(current, other) / previousSpan, {
          x: (previous.x + other.x) / 2,
          y: (previous.y + other.y) / 2,
        });
      }
      this.x += (current.x - previous.x) / 2;
      this.y += (current.y - previous.y) / 2;
      this.apply();
    }
    this.pointers.set(e.pointerId, current);
  }

  private onPointerEnd(e: PointerEvent): void {
    if (!this.pointers.delete(e.pointerId)) return;
    if (this.pointers.size === 0) this.svg.classList.remove('panning');
    const tap = this.tap;
    this.tap = null;
    if (tap && tap.id === e.pointerId && e.type === 'pointerup') {
      this.onTap((tap.x - this.x) / this.scale, (tap.y - this.y) / this.scale);
    }
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    let delta = e.deltaY;
    if (e.deltaMode === WheelEvent.DOM_DELTA_LINE) delta *= 16;
    else if (e.deltaMode === WheelEvent.DOM_DELTA_PAGE) delta *= 400;
    // Trackpad pinches arrive as ctrl+wheel events with small deltas.
    this.zoomAt(Math.exp(-delta * (e.ctrlKey ? 0.01 : 0.002)), this.localPoint(e));
  }
}
