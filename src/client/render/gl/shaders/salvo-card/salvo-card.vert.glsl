#version 300 es
precision highp float;

// Unit quad [0,1]
layout(location = 0) in vec2 aPos;
// Per-instance: center x, center y (world), half width, half height (world)
layout(location = 1) in vec4 aRect;
// Per-instance: alpha, relation (0 = self, 1 = ally, 2 = enemy), pxToWorld
layout(location = 2) in vec3 aStyle;

uniform mat3 uCamera;

out vec2 vLocal;          // offset from the card center, world units
flat out vec2 vHalf;      // half size, world units
flat out float vAlpha;
flat out float vRelation;
flat out float vPxToWorld;

void main() {
  vec2 local = (aPos * 2.0 - 1.0) * aRect.zw;
  // +0.5: tile centers, matching the world-text glyph placement.
  vec2 world = aRect.xy + vec2(0.5) + local;
  vec3 clip = uCamera * vec3(world, 1.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);
  vLocal = local;
  vHalf = aRect.zw;
  vAlpha = aStyle.x;
  vRelation = aStyle.y;
  vPxToWorld = aStyle.z;
}
