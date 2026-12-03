/**
 * SalvoCardPass — the small count card that rides each nuke salvo.
 *
 * NukeSalvoTracker gives one card per salvo each tick (leader id, count,
 * previous count, change time). Every frame this pass:
 *  - places each card above its leader, lerped lastPos → pos like UnitPass
 *    smooths the missile itself;
 *  - draws a rounded box (border colored by launcher relation) at a constant
 *    screen size;
 *  - returns the count text for WorldTextPass. While the count changes, the
 *    old number fades out and the new one fades in over `fadeMs`.
 */

import type { SalvoCard } from "../../frame/NukeSalvos";
import type { UnitState } from "../../types";
import { DynamicInstanceBuffer } from "../DynamicBuffer";
import type { RenderSettings } from "../RenderSettings";
import { createProgram } from "../utils/GlUtils";
import type { SalvoLabel } from "./WorldTextPass";

import fragSrc from "../shaders/salvo-card/salvo-card.frag.glsl?raw";
import vertSrc from "../shaders/salvo-card/salvo-card.vert.glsl?raw";

// Per-instance: cx, cy, halfW, halfH, alpha, relation, pxToWorld
const FLOATS_PER_INSTANCE = 7;

/** Half width of the count text in font ems, from WorldTextPass. */
export type MeasureText = (text: string) => number;

export class SalvoCardPass {
  private readonly gl: WebGL2RenderingContext;
  private readonly settings: RenderSettings;
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly quadBuf: WebGLBuffer;
  private readonly instanceBuf: DynamicInstanceBuffer;
  private readonly uCamera: WebGLUniformLocation;
  private readonly uColorSelf: WebGLUniformLocation;
  private readonly uColorAlly: WebGLUniformLocation;
  private readonly uColorEnemy: WebGLUniformLocation;
  private readonly uStyle: WebGLUniformLocation;

  private cards: readonly SalvoCard[] = [];
  private units: ReadonlyMap<number, UnitState> = new Map();
  private lastTickMs = 0;
  private instanceCount = 0;
  private readonly labels: SalvoLabel[] = [];

  constructor(
    gl: WebGL2RenderingContext,
    settings: RenderSettings,
    private readonly mapW: number,
    private readonly msPerTick: number,
  ) {
    this.gl = gl;
    this.settings = settings;
    this.program = createProgram(gl, vertSrc, fragSrc, "SalvoCardPass");
    this.uCamera = gl.getUniformLocation(this.program, "uCamera")!;
    this.uColorSelf = gl.getUniformLocation(this.program, "uColorSelf")!;
    this.uColorAlly = gl.getUniformLocation(this.program, "uColorAlly")!;
    this.uColorEnemy = gl.getUniformLocation(this.program, "uColorEnemy")!;
    this.uStyle = gl.getUniformLocation(this.program, "uStyle")!;

    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    this.quadBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const glBuf = gl.createBuffer()!;
    this.instanceBuf = new DynamicInstanceBuffer(
      gl,
      glBuf,
      16,
      FLOATS_PER_INSTANCE,
    );
    const stride = FLOATS_PER_INSTANCE * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, glBuf);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, stride, 16);
    gl.vertexAttribDivisor(2, 1);
    gl.bindVertexArray(null);
  }

  /** Per tick: the cards and the unit states their leaders live in. */
  update(
    cards: readonly SalvoCard[],
    units: ReadonlyMap<number, UnitState>,
  ): void {
    this.cards = cards;
    this.units = units;
    this.lastTickMs = performance.now();
  }

  /**
   * Per frame: lay out the cards for `zoom` (device px per world unit) and
   * return the count labels for WorldTextPass. Empty when nothing shows.
   */
  prepare(
    zoom: number,
    dpr: number,
    measure: MeasureText,
    now: number,
  ): SalvoLabel[] {
    const labels = this.labels;
    labels.length = 0;
    this.instanceCount = 0;
    if (this.cards.length === 0) return labels;
    // WorldTextPass hides all text below this zoom; hide the boxes with it.
    if (zoom < this.settings.bonusPopup.cullZoom) return labels;

    const s = this.settings.salvoCard;
    const pxToWorld = dpr / Math.max(zoom, 0.0001);
    const textScale = s.textScale * pxToWorld;
    const t = Math.min(1, (now - this.lastTickMs) / this.msPerTick);

    this.instanceBuf.ensureCapacity(this.cards.length);
    const buf = this.instanceBuf.float32;
    let count = 0;
    for (const card of this.cards) {
      const leader = this.units.get(card.leaderId);
      if (leader === undefined || leader.waitTicks > 0) continue;
      const x1 = leader.pos % this.mapW;
      const y1 = (leader.pos - x1) / this.mapW;
      const x0 = leader.lastPos % this.mapW;
      const y0 = (leader.lastPos - x0) / this.mapW;
      const x = x0 + (x1 - x0) * t;
      const y = y0 + (y1 - y0) * t + s.offsetY * pxToWorld;

      const text = String(card.count);
      const fade =
        s.fadeMs > 0 ? Math.min(1, (now - card.changedAtMs) / s.fadeMs) : 1;
      const fading = fade < 1 && card.prevCount !== card.count;
      const prevText = String(card.prevCount);
      // The box fits the wider of the two numbers while they cross-fade.
      const halfEm = Math.max(measure(text), fading ? measure(prevText) : 0);
      const halfW = halfEm * textScale + s.padX * pxToWorld;
      const halfH = textScale * 0.5 + s.padY * pxToWorld;

      const off = count * FLOATS_PER_INSTANCE;
      buf[off + 0] = x;
      buf[off + 1] = y;
      buf[off + 2] = halfW;
      buf[off + 3] = halfH;
      buf[off + 4] = 1;
      buf[off + 5] = card.relation;
      buf[off + 6] = pxToWorld;
      count++;

      labels.push({ x, y, text, alpha: fading ? fade : 1 });
      if (fading) labels.push({ x, y, text: prevText, alpha: 1 - fade });
    }
    this.instanceCount = count;
    if (count > 0) {
      const gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuf.buffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, buf, 0, count * FLOATS_PER_INSTANCE);
    }
    return labels;
  }

  draw(cameraMatrix: Float32Array): void {
    if (this.instanceCount === 0) return;
    const gl = this.gl;
    const s = this.settings.salvoCard;
    const t = this.settings.nukeTelegraph;
    gl.useProgram(this.program);
    gl.uniformMatrix3fv(this.uCamera, false, cameraMatrix);
    gl.uniform3f(this.uColorSelf, t.selfColorR, t.selfColorG, t.selfColorB);
    gl.uniform3f(this.uColorAlly, t.allyColorR, t.allyColorG, t.allyColorB);
    gl.uniform3f(this.uColorEnemy, t.colorR, t.colorG, t.colorB);
    gl.uniform4f(this.uStyle, s.cornerRadius, s.borderWidth, s.fillAlpha, 0);
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.instanceCount);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.program);
    this.instanceBuf.dispose();
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.quadBuf);
  }
}
