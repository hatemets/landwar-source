#version 300 es
precision highp float;

in vec2 vLocal;
flat in vec2 vHalf;
flat in float vAlpha;
flat in float vRelation;
flat in float vPxToWorld;

uniform vec3 uColorSelf;
uniform vec3 uColorAlly;
uniform vec3 uColorEnemy;
// (cornerRadius px, borderWidth px, fillAlpha, unused)
uniform vec4 uStyle;

out vec4 fragColor;

// Signed distance to a rounded box centered at the origin.
float roundedBox(vec2 p, vec2 halfSize, float r) {
  vec2 q = abs(p) - halfSize + vec2(r);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

void main() {
  // Work in screen pixels so corners and borders stay crisp at any zoom.
  vec2 p = vLocal / vPxToWorld;
  vec2 halfPx = vHalf / vPxToWorld;
  float radius = min(uStyle.x, min(halfPx.x, halfPx.y));
  float d = roundedBox(p, halfPx, radius);

  float inside = 1.0 - smoothstep(-0.5, 0.5, d);
  if (inside <= 0.0) discard;
  float border = smoothstep(-uStyle.y - 0.5, -uStyle.y + 0.5, d);

  vec3 edge = vRelation < 0.5 ? uColorSelf
            : vRelation < 1.5 ? uColorAlly
            : uColorEnemy;
  vec3 color = mix(vec3(0.06, 0.07, 0.09), edge, border);
  float alpha = mix(uStyle.z, 1.0, border) * inside * vAlpha;
  fragColor = vec4(color, alpha);
}
