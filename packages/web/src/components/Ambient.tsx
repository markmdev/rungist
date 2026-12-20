import { useCallback } from 'react';

const VERTEX = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
const FRAGMENT = `precision mediump float;
uniform vec2 r;uniform float t;uniform vec3 base,sun,sky;
float beams(vec2 d,float lean,float phase){
  float a=atan(d.y,d.x),s=0.;
  for(int i=0;i<4;i++){float k=float(i);float c=lean+.19*k+.05*sin(t*.11+k*1.7+phase);s+=(.45+.55*sin(k*2.1+t*.06+phase))/(1.+70.*(a-c)*(a-c));}
  return s;
}
float grain(vec2 q){return fract(sin(dot(q,vec2(12.9898,78.233)))*43758.5453);}
void main(){
  vec2 u=gl_FragCoord.xy/r;float asp=r.x/r.y;vec2 q=vec2((u.x*2.-1.)*asp,u.y*2.-1.);
  vec2 w=q-vec2(-asp-.12,1.18),c=q-vec2(asp+.14,-1.2);
  float warm=exp(-length(w)*1.55)*(.5+.7*beams(w,-.62,0.));
  float cool=exp(-length(c)*1.5)*(.5+.7*beams(c,2.42,2.4));
  vec3 col=mix(base,sun,min(warm*.46,.5));
  col=mix(col,sky,min(cool*.34,.4));
  col+=(grain(gl_FragCoord.xy+fract(t)*61.)-.5)/220.;
  gl_FragColor=vec4(col,1.);
}`;

function light(canvas: HTMLCanvasElement): (() => void) | undefined {
  const gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'low-power' });
  if (!gl) return;
  const program = gl.createProgram();
  for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(kind);
    if (!shader) return;
    gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const at = gl.getAttribLocation(program, 'p');
  gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
  const size = gl.getUniformLocation(program, 'r'), time = gl.getUniformLocation(program, 't'), tokens = getComputedStyle(document.documentElement);
  for (const [name, token] of [['base', '--bg'], ['sun', '--glow-warm'], ['sky', '--glow-cool']] as const) {
    const hex = Number.parseInt(tokens.getPropertyValue(token).trim().slice(1), 16);
    gl.uniform3f(gl.getUniformLocation(program, name), (hex >> 16) / 255, (hex >> 8 & 255) / 255, (hex & 255) / 255);
  }
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let frame = 0;
  const draw = (now: number) => {
    gl.uniform1f(time, still.matches ? 0 : now / 1000);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    frame = still.matches || document.hidden ? 0 : requestAnimationFrame(draw);
  };
  const wake = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(draw); };
  // WHY: the field is soft light, so half resolution is indistinguishable and keeps the fill cost low on phones.
  const fit = new ResizeObserver(() => {
    canvas.width = Math.max(2, Math.round(canvas.clientWidth / 2)); canvas.height = Math.max(2, Math.round(canvas.clientHeight / 2));
    gl.viewport(0, 0, canvas.width, canvas.height); gl.uniform2f(size, canvas.width, canvas.height);
    wake();
  });
  fit.observe(canvas);
  document.addEventListener('visibilitychange', wake);
  still.addEventListener('change', wake);
  return () => { cancelAnimationFrame(frame); fit.disconnect(); document.removeEventListener('visibilitychange', wake); still.removeEventListener('change', wake); };
}

export function Ambient() {
  const mount = useCallback((canvas: HTMLCanvasElement | null) => canvas ? light(canvas) : undefined, []);
  return <div className="amb" aria-hidden="true"><canvas ref={mount} /></div>;
}
