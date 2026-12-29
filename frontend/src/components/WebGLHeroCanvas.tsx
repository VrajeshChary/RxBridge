import { useEffect, useRef, useState } from "react";

export interface WebGLHeroCanvasProps {
  disabled?: boolean;
  className?: string;
}

const VERTEX_SHADER_SOURCE = `#version 300 es
in vec2 a_position;
void main() {
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

// Razor-clean architectural molecular lattice & subtle optical scan wave on pure #FFFFFF canvas
const FRAGMENT_SHADER_SOURCE = `#version 300 es
precision highp float;

uniform vec2 u_resolution;
uniform float u_time;
uniform vec2 u_mouse;
uniform float u_scroll;

out vec4 outColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  vec2 res = max(u_resolution, vec2(1.0));
  vec2 uv = gl_FragCoord.xy / res;
  float aspect = res.x / res.y;

  // Keep center-left typography airy while lattice emerges softly across the plane
  vec2 p = (gl_FragCoord.xy - 0.5 * res) / min(res.x, res.y);
  vec2 mouseOffset = (u_mouse - 0.5) * vec2(0.06, 0.04);
  p += mouseOffset + vec2(0.0, u_scroll * 0.08);

  // Primary background: pure white #FFFFFF
  vec3 col = vec3(1.0);

  // Ultra-fine Swiss orthogonal hairline grid (#E2E8F0 tint)
  float gridScale = 12.0;
  vec2 gUv = p * gridScale;
  vec2 gDist = abs(fract(gUv - 0.5) - 0.5) / fwidth(gUv);
  float minorGrid = 1.0 - min(min(gDist.x, gDist.y), 1.0);
  col = mix(col, vec3(0.886, 0.910, 0.941), minorGrid * 0.34);

  // Secondary architectural molecular lattice (hex-offset cell grid)
  float cellScale = 6.2;
  vec2 mUv = p * cellScale;
  vec2 id = floor(mUv);
  vec2 gv = fract(mUv) - 0.5;

  float minNodeDist = 10.0;
  float lineAccum = 0.0;
  float pulseAccum = 0.0;

  // Sample neighboring lattice cells for organic connections
  vec2 centerPt = vec2(0.0);
  float centerHash = hash21(id);
  centerPt = (vec2(hash21(id + 1.3), hash21(id + 7.1)) - 0.5) * 0.42;
  centerPt += 0.05 * vec2(sin(u_time * 0.42 + centerHash * 6.2831), cos(u_time * 0.35 + centerHash * 6.2831));

  // Mouse ripple influence
  vec2 mouseP = ((u_mouse * res) - 0.5 * res) / min(res.x, res.y);
  float cursorDist = length(p - mouseP);
  float ripple = exp(-cursorDist * 4.5) * (0.5 + 0.5 * sin(cursorDist * 28.0 - u_time * 3.0));

  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 offset = vec2(float(x), float(y));
      vec2 nId = id + offset;
      float nh = hash21(nId);
      vec2 nPt = offset + (vec2(hash21(nId + 1.3), hash21(nId + 7.1)) - 0.5) * 0.42;
      nPt += 0.05 * vec2(sin(u_time * 0.42 + nh * 6.2831), cos(u_time * 0.35 + nh * 6.2831));

      float d = length(gv - nPt);
      minNodeDist = min(minNodeDist, d);

      // Connect nearby molecular nodes with thin slate hairlines
      if (x != 0 || y != 0) {
        vec2 pa = gv - centerPt;
        vec2 ba = nPt - centerPt;
        float baLen = dot(ba, ba);
        if (baLen < 1.35) {
          float h = clamp(dot(pa, ba) / max(baLen, 0.0001), 0.0, 1.0);
          float segDist = length(pa - ba * h);
          float seg = smoothstep(0.018, 0.004, segDist);
          lineAccum = max(lineAccum, seg * 0.55);

          // Sparse clinical teal energy pulse traveling along edges
          float pulseGate = step(0.84, fract(nh * 3.71));
          float pulsePos = fract(u_time * 0.16 + nh);
          float pulseSpot = smoothstep(0.14, 0.0, abs(h - pulsePos));
          pulseAccum = max(pulseAccum, seg * pulseSpot * pulseGate);
        }
      }
    }
  }

  // Diagonal optical scan wave sweeping gently left-to-right
  float wavePos = fract(u_time * 0.075) * 2.4 - 0.7;
  float diag = uv.x * 0.85 + uv.y * 0.15;
  float scanBand = exp(-pow((diag - wavePos) * 7.0, 2.0));

  // Blend slate #CBD5E1 lattice connections and nodes
  vec3 slateLine = vec3(0.796, 0.835, 0.882);
  vec3 slateNode = vec3(0.720, 0.775, 0.840);
  vec3 teal = vec3(0.051, 0.580, 0.533); // #0D9488

  float nodeCircle = smoothstep(0.058, 0.032, minNodeDist);
  float nodeRing = smoothstep(0.088, 0.074, minNodeDist) - smoothstep(0.074, 0.060, minNodeDist);

  // Subtle right-weighted density so hero text on left maintains ultra-crisp contrast
  float spatialFade = smoothstep(0.02, 0.65, uv.x + 0.12 * aspect * 0.12);
  float edgeFade = smoothstep(0.0, 0.12, uv.y) * smoothstep(1.0, 0.88, uv.y);
  float mask = mix(0.28, 0.92, spatialFade) * edgeFade;

  col = mix(col, slateLine, lineAccum * 0.62 * mask);
  col = mix(col, slateNode, nodeCircle * 0.68 * mask);
  col = mix(col, teal, (pulseAccum * 0.62 + nodeRing * scanBand * 0.58 + ripple * nodeCircle * 0.75) * mask);
  col = mix(col, vec3(0.941, 0.992, 0.980), scanBand * 0.24 * mask); // very subtle #F0FDFA wash

  // Subtle soft vignette fading smoothly to pure #FFFFFF along bottom edge
  float bottomFade = smoothstep(0.0, 0.16, uv.y);
  col = mix(vec3(1.0), col, bottomFade);

  outColor = vec4(col, 1.0);
}
`;

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function StaticArchitecturalFallback() {
  return (
    <svg
      viewBox="0 0 1200 640"
      preserveAspectRatio="xMidYMid slice"
      className="h-full w-full"
      aria-hidden="true"
    >
      <defs>
        <pattern
          id="rx-swiss-static-grid"
          width="60"
          height="60"
          patternUnits="userSpaceOnUse"
        >
          <path
            d="M 60 0 L 0 0 0 60"
            fill="none"
            stroke="#E2E8F0"
            strokeWidth="1"
          />
        </pattern>
      </defs>
      <rect width="1200" height="640" fill="#FFFFFF" />
      <rect width="1200" height="640" fill="url(#rx-swiss-static-grid)" opacity="0.65" />
      {/* Sparse molecular lattice nodes on the right half */}
      <g stroke="#CBD5E1" strokeWidth="1" fill="none" opacity="0.72">
        <line x1="760" y1="120" x2="900" y2="180" />
        <line x1="900" y1="180" x2="1060" y2="110" />
        <line x1="900" y1="180" x2="960" y2="330" />
        <line x1="960" y1="330" x2="1110" y2="270" />
        <line x1="960" y1="330" x2="820" y2="410" />
        <line x1="820" y1="410" x2="720" y2="270" />
        <line x1="720" y1="270" x2="760" y2="120" />
        <line x1="820" y1="410" x2="990" y2="500" />
        <line x1="990" y1="500" x2="1130" y2="440" />
      </g>
      <g>
        <circle cx="760" cy="120" r="3.5" fill="#CBD5E1" />
        <circle cx="900" cy="180" r="4.5" fill="#0D9488" fillOpacity="0.45" />
        <circle cx="900" cy="180" r="10" fill="none" stroke="#0D9488" strokeOpacity="0.22" />
        <circle cx="1060" cy="110" r="3.5" fill="#CBD5E1" />
        <circle cx="960" cy="330" r="4" fill="#CBD5E1" />
        <circle cx="1110" cy="270" r="3.5" fill="#0D9488" fillOpacity="0.35" />
        <circle cx="820" cy="410" r="4" fill="#CBD5E1" />
        <circle cx="720" cy="270" r="3.5" fill="#CBD5E1" />
        <circle cx="990" cy="500" r="3.5" fill="#CBD5E1" />
        <circle cx="1130" cy="440" r="3.5" fill="#CBD5E1" />
      </g>
    </svg>
  );
}

export function WebGLHeroCanvas({
  disabled = false,
  className = "",
}: WebGLHeroCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() =>
    prefersReducedMotion(),
  );
  const [webglFailed, setWebglFailed] = useState<boolean>(false);
  const [isPaused, setIsPaused] = useState<boolean>(false);

  // Listen dynamically to prefers-reduced-motion changes
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(mq.matches);
    update();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", update);
      return () => mq.removeEventListener("change", update);
    }
    return undefined;
  }, []);

  const useSvgFallback = disabled || reducedMotion || webglFailed;

  useEffect(() => {
    if (useSvgFallback) return;

    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    let gl: WebGL2RenderingContext | null = null;
    try {
      gl = canvas.getContext("webgl2", {
        alpha: false,
        antialias: true,
        powerPreference: "low-power",
      });
    } catch {
      setWebglFailed(true);
      return;
    }

    if (!gl) {
      setWebglFailed(true);
      return;
    }

    const vert = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
    const frag = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);
    if (!vert || !frag) {
      if (vert) gl.deleteShader(vert);
      if (frag) gl.deleteShader(frag);
      setWebglFailed(true);
      return;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vert);
      gl.deleteShader(frag);
      setWebglFailed(true);
      return;
    }
    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      gl.deleteShader(vert);
      gl.deleteShader(frag);
      setWebglFailed(true);
      return;
    }

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    // Single fullscreen triangle covers [-1..1] cleanly
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]),
      gl.STATIC_DRAW,
    );

    const posLoc = gl.getAttribLocation(program, "a_position");
    const resLoc = gl.getUniformLocation(program, "u_resolution");
    const timeLoc = gl.getUniformLocation(program, "u_time");
    const mouseLoc = gl.getUniformLocation(program, "u_mouse");
    const scrollLoc = gl.getUniformLocation(program, "u_scroll");

    gl.useProgram(program);
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    // Performance guard 1: Cap devicePixelRatio at 2
    const resize = () => {
      if (!gl || !canvas || !container) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = container.getBoundingClientRect();
      const width = Math.max(1, Math.floor(rect.width * dpr));
      const height = Math.max(1, Math.floor(rect.height * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      gl.viewport(0, 0, width, height);
    };

    resize();

    const targetMouse = { x: 0.72, y: 0.45 };
    const currentMouse = { x: 0.72, y: 0.45 };
    let currentScroll = 0;

    const handlePointerMove = (event: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      targetMouse.x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
      targetMouse.y = Math.min(
        1,
        Math.max(0, 1 - (event.clientY - rect.top) / rect.height),
      );
    };

    const handleScroll = () => {
      const maxScroll = Math.max(1, window.innerHeight);
      currentScroll = Math.min(1, Math.max(0, window.scrollY / maxScroll));
    };

    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    window.addEventListener("scroll", handleScroll, { passive: true });

    let inView = true;
    let rafId: number | null = null;
    const startTime = performance.now();

    const renderFrame = (now: number) => {
      if (!gl || !inView) {
        rafId = null;
        return;
      }
      // Smooth lerp damping on cursor parallax
      currentMouse.x += (targetMouse.x - currentMouse.x) * 0.07;
      currentMouse.y += (targetMouse.y - currentMouse.y) * 0.07;

      const elapsed = (now - startTime) * 0.001;
      gl.useProgram(program);
      gl.uniform2f(resLoc, canvas.width, canvas.height);
      gl.uniform1f(timeLoc, elapsed);
      gl.uniform2f(mouseLoc, currentMouse.x, currentMouse.y);
      gl.uniform1f(scrollLoc, currentScroll);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      rafId = window.requestAnimationFrame(renderFrame);
    };

    const startLoop = () => {
      if (rafId === null && inView) {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    const stopLoop = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    // Performance guard 2: IntersectionObserver pauses RAF when hero is scrolled out of view
    let observer: IntersectionObserver | null = null;
    if (typeof window.IntersectionObserver === "function") {
      observer = new window.IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          const nextInView = entry ? entry.isIntersecting : true;
          inView = nextInView;
          setIsPaused(!nextInView);
          if (nextInView) {
            startLoop();
          } else {
            stopLoop();
          }
        },
        { threshold: 0.01 },
      );
      observer.observe(container);
    }

    startLoop();

    return () => {
      stopLoop();
      observer?.disconnect();
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("scroll", handleScroll);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      gl.deleteShader(vert);
      gl.deleteShader(frag);
    };
  }, [useSvgFallback]);

  return (
    <div
      ref={containerRef}
      data-testid="webgl-hero-backdrop"
      data-render-mode={useSvgFallback ? "svg-fallback" : "webgl"}
      data-webgl-paused={useSvgFallback ? "true" : String(isPaused)}
      aria-hidden="true"
      className={`no-print pointer-events-none absolute inset-0 overflow-hidden bg-canvas ${className}`}
    >
      {useSvgFallback ? (
        <StaticArchitecturalFallback />
      ) : (
        <canvas
          ref={canvasRef}
          className="block h-full w-full opacity-90"
        />
      )}
    </div>
  );
}
