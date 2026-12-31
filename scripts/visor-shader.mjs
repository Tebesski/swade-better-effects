import {VISOR_PRESETS as presets} from "./visor-data.mjs";

export const visorFragmentShader = `
  varying vec2 vTextureCoord;
  uniform sampler2D uSampler;
  uniform vec4 inputSize;
  uniform vec4 inputClamp;
  uniform vec4 outputFrame;
  uniform int uPreset;
  uniform float uIntensity;
  uniform float uTime;

  // Image, vignette, scanlines, wobble.
  uniform vec4 uVcrDisplay;
  // Roll period in seconds, snow opacity, tracking opacity, image blur in pixels.
  uniform vec4 uVcrPlayback;
  // Normalized tracking bias and tape age.
  uniform vec2 uVcrTape;
  uniform int uVcrTint;

  float noise(vec2 point) {
    vec3 p = fract(vec3(point.xyx) * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  vec4 sampleScene(vec2 uv) {
    return texture2D(uSampler, clamp(uv, inputClamp.xy, inputClamp.zw));
  }

  vec3 sampleRGB(vec2 uv, vec2 red, vec2 green, vec2 blue) {
    return vec3(sampleScene(uv + red).r, sampleScene(uv + green).g, sampleScene(uv + blue).b);
  }

  float luma(vec3 color) {
    return dot(color, vec3(0.2126, 0.7152, 0.0722));
  }

  vec3 phosphor(vec3 color, int tint) {
    if (tint == 0) return color;
    float gray = luma(color);
    if (tint == 1) return gray * vec3(0.36, 1.32, 0.54);
    // Cobalt-blue midtones with pale highlights.
    return gray * mix(vec3(0.0, 0.30, 0.60) * 1.8, vec3(0.65, 0.87, 1.0), smoothstep(0.35, 1.0, gray));
  }

  vec3 scanlines(vec2 pixel) {
    // Two phosphor rows per eight pixels, scrolling down over a three-pixel RGB grille.
    float row = 1.0 - step(2.0, mod(pixel.y - uTime * outputFrame.w / 22.0, 8.0));
    float column = floor(mod(pixel.x, 3.0));
    vec3 grille = 1.0 - step(vec3(0.5), abs(vec3(0.0, 1.0, 2.0) - column));
    return vec3(1.0 - 0.33 * row) - 0.07 * (1.0 - grille);
  }

  vec3 thermalPalette(float gray) {
    vec3 navy = vec3(0.125, 0.0, 0.549);
    vec3 pink = vec3(0.8, 0.0, 0.466);
    vec3 orange = vec3(1.0, 0.843, 0.0);
    float level = clamp(gray, 0.0, 1.0) * 4.0;
    if (level < 1.0) return level * navy;
    if (level < 2.0) return mix(navy, pink, level - 1.0);
    if (level < 3.0) return mix(pink, orange, level - 2.0);
    return mix(orange, vec3(1.0), level - 3.0);
  }

  vec3 retroGlitch(vec2 uv, vec2 screen, vec2 frame, float alpha) {
    float beat = floor(uTime * 8.0);
    float row = floor(screen.y * 14.0);
    float jitter = noise(vec2(row, beat)) - 0.5;
    float tear = step(0.72, noise(vec2(row, beat + 12.0)));
    vec2 drift = vec2((2.0 + 7.0 * tear) * jitter, 2.0 * jitter) * inputSize.zw;
    vec2 split = (vec2(4.0, 2.5) + vec2(16.0, 4.0) * tear) * inputSize.zw;
    vec3 color = sampleRGB(uv + drift, split, vec2(0.0), -split);

    // Displaced blocks and thin colored edges reproduce the layered RGB graphics.
    vec2 shifted = screen + drift / frame;
    float bar = tear * step(0.45, fract(shifted.y * 14.0))
      * step(noise(vec2(row, beat + 24.0)), shifted.x)
      * step(shifted.x, 0.95 - 0.15 * tear);
    vec2 edge = min(screen, 1.0 - screen) * outputFrame.zw;
    float border = 1.0 - step(3.0 + 2.0 * jitter, min(edge.x, edge.y));
    vec3 primaries = step(vec3(0.50), vec3(
      noise(vec2(row, beat + 3.0)), noise(vec2(row, beat + 6.0)), noise(vec2(row, beat + 9.0))
    ));
    vec3 bands = primaries * (0.36 * bar + 0.19 * border);
    return color + bands * max(vec3(0.0), alpha - color);
  }

  float trackingStreak(vec2 pixel, float height, float age) {
    // Independently jitter short streaks throughout the image. Tracking biases their density
    // toward either edge, with an even spread at the middle of the slider.
    vec2 spacing = vec2(112.0, 38.0);
    vec2 cell = floor(pixel / spacing);
    vec2 local = mod(pixel, spacing);
    float frame = floor(uTime * 24.0);
    vec2 seed = cell + vec2(frame, frame * 0.37);
    float row = mix(2.0, spacing.y - 2.0, noise(seed + 29.0));
    float rowDistance = abs(local.y - row);
    // Even the widest streak contributes zero outside this strip.
    if (rowDistance >= 1.55) return 0.0;
    float bias = uVcrTape.x * 2.0 - 1.0;
    float density = (0.06 + 0.67 * age) * (1.0 + 0.84 * bias * (2.0 * height - 1.0));
    if (noise(seed) > min(density, 0.94)) return 0.0;

    float length = mix(12.0, 69.0, noise(seed + 5.0)) * mix(0.55, 1.15, age);
    float start = (spacing.x - length) * noise(seed + 13.0);
    float progress = (local.x - start) / length;
    if (progress < 0.0 || progress > 1.0) return 0.0;
    if (noise(seed + 41.0) > 0.5) progress = 1.0 - progress;
    float width = mix(1.55, 0.45, progress);
    if (rowDistance >= width) return 0.0;
    float line = 1.0 - smoothstep(0.25, width, rowDistance);
    float dropout = noise(seed + vec2(floor(local.x * 0.4), 61.0));
    return line * (1.0 - progress * 0.88) * mix(0.14, 1.0, dropout);
  }

  vec3 vcrScreen(vec2 screen, vec2 frame, vec2 pixel, float alpha) {
    vec2 playback = screen;
    float roll = uVcrPlayback.x;
    if (roll > 0.0) playback.y = fract(playback.y - uTime / roll);
    if (uVcrDisplay.w > 0.0) {
      playback.y += (noise(vec2(floor(uTime * 15.0), 4.0)) - 0.5) * 3.0 / outputFrame.w;
    }

    float trackingOpacity = uVcrPlayback.z;
    float age = uVcrTape.y;
    float streak = trackingOpacity > 0.0 ? trackingStreak(pixel, screen.y, age) * trackingOpacity : 0.0;
    playback.x += (2.0 + 8.0 * age) * streak / outputFrame.z;

    vec3 color = vec3(0.0);
    if (uVcrDisplay.x > 0.0) {
      vec2 uv = playback * frame;
      float blur = uVcrPlayback.w;
      color = sampleScene(uv).rgb;
      if (blur > 0.0) {
        vec2 px = blur * inputSize.zw;
        color = color * 0.4 + 0.15 * (sampleScene(uv + vec2(px.x, 0.0)).rgb + sampleScene(uv - vec2(px.x, 0.0)).rgb
          + sampleScene(uv + vec2(0.0, px.y)).rgb + sampleScene(uv - vec2(0.0, px.y)).rgb);
      }
    }
    color += 0.85 * streak * alpha;
    if (uVcrPlayback.y > 0.0) {
      float grain = noise(floor(pixel) + floor(uTime * 30.0)) - 0.5;
      color += 0.6 * uVcrPlayback.y * grain * alpha;
    }
    color = phosphor(color, uVcrTint);
    if (uVcrDisplay.y > 0.0) color *= 1.0 - 0.8 * smoothstep(0.43, 1.36, length(screen * 2.0 - 1.0));
    if (uVcrDisplay.z > 0.0) {
      color *= 1.0 - 0.28 * (1.0 - step(1.0, mod(pixel.y, 2.0)));
      vec3 grille = 1.0 - step(vec3(0.5), abs(vec3(0.0, 1.0, 2.0) - floor(mod(pixel.x, 3.0))));
      color *= 0.94 + 0.06 * grille;
    }
    return color;
  }

  void main() {
    vec2 frame = outputFrame.zw * inputSize.zw;
    vec2 screen = vTextureCoord / frame;
    vec2 centered = screen * 2.0 - 1.0;
    vec2 pixel = vTextureCoord * inputSize.xy;
    float strength = uIntensity;
    vec2 uv = vTextureCoord;

    if (uPreset == ${presets.distortion}) {
      uv -= centered * dot(centered, centered) * frame * (0.09 * strength);
    } else if (uPreset == ${presets.glitch}) {
      float slice = floor(screen.y * 28.0);
      float burst = step(0.36, noise(vec2(floor(uTime * 5.0), 8.0)));
      float offset = (noise(vec2(slice, floor(uTime * 12.0))) - 0.5) * 0.13;
      uv.x += frame.x * offset * strength * burst * step(0.64, noise(vec2(slice, floor(uTime * 8.0))));
    } else if (uPreset == ${presets.interference}) {
      float wave = sin((screen.y * 9.0 - uTime * 2.5) * 6.283);
      uv.x += frame.x * wave * 0.004 * strength;
    }

    vec4 color = sampleScene(uv);
    if (uPreset == ${presets.nightVision} || uPreset == ${presets.nightVisionBlue}) {
      int tint = uPreset == ${presets.nightVisionBlue} ? 2 : 1;
      color.rgb = mix(color.rgb, phosphor(color.rgb, tint), min(1.0, 2.0 * strength));
      color.rgb *= mix(vec3(1.0), scanlines(pixel), min(1.0, 1.6 * strength));
      color.rgb *= 1.0 - 0.55 * strength * smoothstep(0.35, 1.35, length(centered));
      float grain = noise(floor(pixel) + floor(uTime * 28.0)) - 0.5;
      color.rgb += phosphor(vec3(0.75), tint) * grain * 0.13 * strength * color.a;
    } else if (uPreset == ${presets.glitch}) {
      vec2 split = vec2(2.0 + 6.0 * strength, 0.0) * inputSize.zw;
      vec3 shifted = vec3(sampleScene(uv + split).r, color.g, sampleScene(uv - split).b);
      color.rgb = mix(color.rgb, shifted, strength);
    } else if (uPreset == ${presets.interference}) {
      float band = smoothstep(0.42, 0.5, 0.5 - abs(fract(screen.y - uTime * 0.31) - 0.5));
      float line = 0.5 + 0.5 * cos(gl_FragCoord.y * 2.0944);
      float grain = noise(floor(gl_FragCoord.xy) + floor(uTime * 28.0)) - 0.5;
      color.rgb *= 1.0 - strength * (0.19 * line + 0.42 * band);
      color.rgb += grain * strength * (0.15 + 0.5 * band) * color.a;
    } else if (uPreset == ${presets.distortion}) {
      color.rgb *= 1.0 - 0.68 * strength * smoothstep(0.53, 1.38, length(centered));
    } else if (uPreset == ${presets.retroGlitch}) {
      color.rgb = mix(color.rgb, retroGlitch(uv, screen, frame, color.a), strength);
    } else if (uPreset == ${presets.vcr}) {
      color.rgb = mix(color.rgb, vcrScreen(screen, frame, pixel, color.a), strength);
    } else if (uPreset == ${presets.chromaticAberration}) {
      vec2 split = centered * (3.0 + 13.0 * dot(centered, centered)) * inputSize.zw * strength;
      color.rgb = vec3(sampleScene(uv + split).r, color.g, sampleScene(uv - split).b);
    } else if (uPreset == ${presets.thermal}) {
      float brightness = luma(color.rgb) / max(0.0001, color.a);
      color.rgb = mix(color.rgb, thermalPalette(brightness) * color.a, strength);
    }
    gl_FragColor = vec4(clamp(color.rgb, vec3(0.0), vec3(color.a)), color.a);
  }
`;
