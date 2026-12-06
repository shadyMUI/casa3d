/** GLSL ES 3.0: path tracing progressivo, G-buffer per il denoise, compositing. */

export const VERTEX_SHADER = /* glsl */ `#version 300 es
in vec2 aPos;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`

/**
 * Scena e intersezione, condivise da accumulo e G-buffer.
 *
 * BVH "threaded" in preordine (vedi pack.ts): se il raggio colpisce il box si passa
 * al nodo successivo, altrimenti si salta al primo nodo dopo il sottoalbero. L'indice
 * cresce sempre, quindi il ciclo termina in al più uNodeCount passi, senza stack.
 * uUseBvh = 0 attraversa tutti i triangoli: è il riferimento con cui la BVH è stata
 * verificata pixel per pixel (window.__photoLinear in sviluppo).
 */
const SCENE_GLSL = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D tGeo;     // 3 texel per triangolo: p0+rough, p1+metal, p2
uniform sampler2D tAlbedo;  // 1 texel per triangolo
uniform sampler2D tNodes;   // 2 texel per nodo BVH
uniform vec2 uRes;
uniform vec3 uCamPos;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uCamFwd;
uniform float uTanHalf;
uniform int uTriCount;
uniform int uNodeCount;
uniform int uUseBvh;

const float PI = 3.14159265359;
const int TW = 1024;
const float FAR = 1e6;

vec4 at(int index, sampler2D tex) {
  return texelFetch(tex, ivec2(index % TW, index / TW), 0);
}

vec3 cameraRay(vec2 pixel) {
  vec2 ndc = (pixel / uRes) * 2.0 - 1.0;
  float aspect = uRes.x / uRes.y;
  return normalize(uCamFwd + uCamRight * (ndc.x * uTanHalf * aspect) + uCamUp * (ndc.y * uTanHalf));
}

/** Möller–Trumbore: distanza del colpo, oppure -1 */
float hitTriangle(int tri, vec3 ro, vec3 rd) {
  vec3 p0 = at(3 * tri, tGeo).xyz;
  vec3 e1 = at(3 * tri + 1, tGeo).xyz - p0;
  vec3 e2 = at(3 * tri + 2, tGeo).xyz - p0;
  vec3 pv = cross(rd, e2);
  float det = dot(e1, pv);
  if (abs(det) < 1e-12) return -1.0;
  float inv = 1.0 / det;
  vec3 tv = ro - p0;
  float u = dot(tv, pv) * inv;
  if (u < 0.0 || u > 1.0) return -1.0;
  vec3 qv = cross(tv, e1);
  float v = dot(rd, qv) * inv;
  if (v < 0.0 || u + v > 1.0) return -1.0;
  float t = dot(e2, qv) * inv;
  return t > 1e-4 ? t : -1.0;
}

/**
 * Colpo più vicino entro tMax; con anyHit si ferma al primo (raggi d'ombra:
 * basta sapere se qualcosa c'è, non cosa).
 */
bool traceScene(vec3 ro, vec3 rd, float tMax, bool anyHit, out float tHit, out int triHit) {
  float best = tMax;
  int bestTri = -1;

  if (uUseBvh == 1) {
    // componenti nulle della direzione: un inverso enorme ma finito, mai Inf*0 = NaN
    vec3 safe = vec3(
      abs(rd.x) > 1e-9 ? rd.x : (rd.x < 0.0 ? -1e-9 : 1e-9),
      abs(rd.y) > 1e-9 ? rd.y : (rd.y < 0.0 ? -1e-9 : 1e-9),
      abs(rd.z) > 1e-9 ? rd.z : (rd.z < 0.0 ? -1e-9 : 1e-9));
    vec3 inv = 1.0 / safe;
    int node = 0;
    for (int guard = 0; guard < 1048576; guard++) {
      if (node >= uNodeCount) break;
      vec4 a = at(2 * node, tNodes);
      vec4 b = at(2 * node + 1, tNodes);
      int packed = int(b.w + 0.5);
      int skip = packed >> 4;
      int count = packed & 15;
      vec3 t0 = (a.xyz - ro) * inv;
      vec3 t1 = (b.xyz - ro) * inv;
      vec3 tn3 = min(t0, t1);
      vec3 tf3 = max(t0, t1);
      float tn = max(max(tn3.x, tn3.y), max(tn3.z, 0.0));
      float tf = min(min(tf3.x, tf3.y), min(tf3.z, best));
      if (tn > tf) {
        node = skip;
        continue;
      }
      if (count == 0) {
        node += 1;
        continue;
      }
      int first = int(a.w + 0.5);
      for (int k = 0; k < 15; k++) {
        if (k >= count) break;
        float t = hitTriangle(first + k, ro, rd);
        if (t > 0.0 && t < best) {
          best = t;
          bestTri = first + k;
          if (anyHit) break;
        }
      }
      if (anyHit && bestTri >= 0) break;
      node = skip;
    }
  } else {
    for (int tri = 0; tri < 1048576; tri++) {
      if (tri >= uTriCount) break;
      float t = hitTriangle(tri, ro, rd);
      if (t > 0.0 && t < best) {
        best = t;
        bestTri = tri;
        if (anyHit) break;
      }
    }
  }

  if (bestTri < 0) return false;
  tHit = best;
  triHit = bestTri;
  return true;
}

vec3 faceNormal(int tri, vec3 rd) {
  vec3 p0 = at(3 * tri, tGeo).xyz;
  vec3 n = normalize(cross(at(3 * tri + 1, tGeo).xyz - p0, at(3 * tri + 2, tGeo).xyz - p0));
  return dot(n, rd) > 0.0 ? -n : n;
}
`

/**
 * Accumulo progressivo: ogni passata aggiunge uSpp campioni alla media corrente.
 * Materiali: diffuso + riflesso di Fresnel per i dielettrici (marmo e gres lucidi
 * riflettono, l'intonaco ruvido no) + metallo colorato. La luce diretta (aperture,
 * luce dall'alto, sole) è campionata esplicitamente solo per la parte diffusa.
 */
export const ACCUM_FRAG = /* glsl */ `#version 300 es
${SCENE_GLSL}

out vec4 fragColor;

uniform sampler2D tLights;  // 3 texel per luce: centro+emissione, u, v
uniform sampler2D tAccum;   // media dei campioni precedenti
uniform vec3 uSunDir;
uniform int uSampleBase;
uniform int uSpp;
uniform int uBounces;
uniform int uLightCount;

uint rngState;

uint hash(uint x) {
  x ^= x >> 16;
  x *= 0x7feb352du;
  x ^= x >> 15;
  x *= 0x846ca68bu;
  x ^= x >> 16;
  return x;
}

float rnd() {
  rngState = rngState * 747796405u + 2891336453u;
  uint w = ((rngState >> ((rngState >> 28u) + 4u)) ^ rngState) * 277803737u;
  w = (w >> 22u) ^ w;
  return float(w) * (1.0 / 4294967296.0);
}

vec3 randomInSphere() {
  vec3 d = vec3(rnd(), rnd(), rnd()) * 2.0 - 1.0;
  return d * (rnd() / max(length(d), 1e-4));
}

vec3 cosineHemisphere(vec3 n) {
  vec3 up = abs(n.y) < 0.999 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 t = normalize(cross(up, n));
  vec3 b = cross(n, t);
  float u1 = rnd();
  float u2 = rnd();
  float r = sqrt(u1);
  float phi = 2.0 * PI * u2;
  return normalize(n * sqrt(max(0.0, 1.0 - u1)) + t * (r * cos(phi)) + b * (r * sin(phi)));
}

vec3 environment(vec3 d) {
  float h = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 sky = mix(vec3(0.70, 0.74, 0.80), vec3(0.32, 0.48, 0.74), smoothstep(0.45, 1.0, h));
  float sun = max(dot(d, uSunDir), 0.0);
  sky += vec3(1.0, 0.94, 0.86) * 40.0 * pow(sun, 1500.0);
  // suolo fuori casa: chiaro, così le aperture non diventano buchi neri
  vec3 ground = vec3(0.085, 0.08, 0.072);
  return mix(ground, sky, smoothstep(-0.03, 0.12, d.y)) * 0.95;
}

vec3 directLight(vec3 pos, vec3 normal, vec3 albedo) {
  if (uLightCount <= 0) return vec3(0.0);
  int light = min(int(rnd() * float(uLightCount)), uLightCount - 1);

  vec4 l0 = at(3 * light, tLights);
  vec3 u = at(3 * light + 1, tLights).xyz;
  vec3 v = at(3 * light + 2, tLights).xyz;
  vec3 candidate = l0.xyz + u * (rnd() - 0.5) + v * (rnd() - 0.5);

  vec3 delta = candidate - pos;
  float dist2 = dot(delta, delta);
  float dist = sqrt(dist2);
  if (dist < 1e-3) return vec3(0.0);
  vec3 dir = delta / dist;

  vec3 lightNormal = normalize(cross(u, v));
  float cosLight = dot(lightNormal, -dir);
  if (cosLight <= 0.0) return vec3(0.0);
  float cosSurface = dot(normal, dir);
  if (cosSurface <= 0.0) return vec3(0.0);

  float t; int tri;
  if (traceScene(pos, dir, dist - 2e-3, true, t, tri)) return vec3(0.0);

  float area = length(cross(u, v));
  float pdfArea = 1.0 / max(1e-6, area * float(uLightCount));
  vec3 contribution = albedo / PI * l0.w * cosSurface * cosLight / pdfArea / dist2;
  // firefly clamp: un campione fuori scala non deve bruciare centinaia di campioni buoni
  return min(contribution, vec3(24.0));
}

/** Sole: luce direzionale campionata in un cono stretto (penombra morbida) con ombra vera. */
vec3 sunLight(vec3 pos, vec3 normal, vec3 albedo) {
  vec3 dir = normalize(uSunDir + randomInSphere() * 0.035);
  float cosSurface = dot(normal, dir);
  if (cosSurface <= 0.0) return vec3(0.0);
  float t; int tri;
  if (traceScene(pos, dir, FAR, true, t, tri)) return vec3(0.0);
  return albedo / PI * 9.0 * cosSurface;
}

vec3 tracePath(vec3 origin, vec3 direction) {
  vec3 radiance = vec3(0.0);
  vec3 throughput = vec3(1.0);
  vec3 ro = origin;
  vec3 rd = direction;

  for (int bounce = 0; bounce < 8; bounce++) {
    if (bounce >= uBounces) break;
    float t; int tri;
    if (!traceScene(ro, rd, FAR, false, t, tri)) {
      radiance += min(throughput * environment(rd), vec3(40.0));
      break;
    }

    vec3 normal = faceNormal(tri, rd);
    vec3 albedo = at(tri, tAlbedo).rgb;
    float rough = clamp(at(3 * tri, tGeo).w, 0.02, 1.0);
    float metal = clamp(at(3 * tri + 1, tGeo).w, 0.0, 1.0);
    vec3 pos = ro + rd * t + normal * 1e-3;

    // Schlick: ai bordi radenti anche un pavimento opaco diventa un po' specchio
    float fresnel = 0.04 + 0.96 * pow(1.0 - clamp(dot(-rd, normal), 0.0, 1.0), 5.0);
    float gloss = 1.0 - rough;
    float specChance = metal + (1.0 - metal) * fresnel * gloss;
    float diffuseWeight = 1.0 - specChance;

    radiance += throughput * diffuseWeight * (directLight(pos, normal, albedo) + sunLight(pos, normal, albedo));

    if (bounce >= 2) {
      float q = clamp(max(max(throughput.r, throughput.g), throughput.b), 0.1, 1.0);
      if (rnd() > q) break;
      throughput /= q;
    }

    if (rnd() < specChance) {
      vec3 mirror = reflect(rd, normal);
      vec3 glossy = normalize(mirror + randomInSphere() * rough * rough);
      rd = dot(glossy, normal) > 0.0 ? glossy : mirror;
      // il riflesso dei dielettrici è bianco, quello dei metalli prende il colore
      throughput *= mix(vec3(1.0), albedo, metal);
    } else {
      rd = cosineHemisphere(normal);
      throughput *= albedo;
    }
    ro = pos;
  }

  return radiance;
}

void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  // seme decorrelato per pixel e per passata: niente pattern fra pixel vicini
  rngState = hash(uint(pixel.x) + hash(uint(pixel.y) + hash(uint(uSampleBase) * 0x9e3779b9u)));

  vec3 sum = vec3(0.0);
  for (int s = 0; s < 16; s++) {
    if (s >= uSpp) break;
    vec2 jitter = vec2(rnd(), rnd());
    sum += tracePath(uCamPos, cameraRay(floor(gl_FragCoord.xy) + jitter));
  }

  vec3 current = sum / float(uSpp);
  vec3 previous = texelFetch(tAccum, pixel, 0).rgb;
  vec3 result = uSampleBase == 0 ? current : mix(previous, current, float(uSpp) / float(uSampleBase + uSpp));
  fragColor = vec4(max(result, vec3(0.0)), 1.0);
}
`

/**
 * G-buffer del primo colpo (una volta sola, al centro del pixel): normale, distanza e
 * albedo. Sono le guide del denoiser: un bordo fra due superfici resta un bordo anche
 * se le due hanno la stessa luminosità.
 */
export const GBUFFER_FRAG = /* glsl */ `#version 300 es
${SCENE_GLSL}

layout(location = 0) out vec4 outNormalDepth;
layout(location = 1) out vec4 outAlbedo;

void main() {
  vec3 rd = cameraRay(gl_FragCoord.xy);
  float t; int tri;
  if (traceScene(uCamPos, rd, FAR, false, t, tri)) {
    outNormalDepth = vec4(faceNormal(tri, rd), t);
    outAlbedo = vec4(at(tri, tAlbedo).rgb, 1.0);
  } else {
    outNormalDepth = vec4(0.0, 0.0, 0.0, FAR);
    outAlbedo = vec4(1.0, 1.0, 1.0, 0.0);
  }
}
`

/**
 * Compositing con denoise guidato: si filtra l'illuminazione (colore / albedo), non
 * il colore, così le tinte dei mobili non sbordano sul muro accanto; i pesi su
 * normale, profondità e albedo tengono i bordi, quello sulla luminanza tiene le
 * ombre. La tolleranza scende con i campioni: all'inizio liscia molto, alla fine
 * quasi niente.
 */
export const DISPLAY_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

out vec4 fragColor;

uniform sampler2D tAccum;
uniform sampler2D tNormalDepth;
uniform sampler2D tAlbedo;
uniform ivec2 uSize;
uniform float uExposure;
uniform float uDenoise;
uniform float uSigma;
uniform int uStride;

float luma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  vec4 nd = texelFetch(tNormalDepth, pixel, 0);
  vec4 alb = texelFetch(tAlbedo, pixel, 0);
  vec3 albedo = max(alb.rgb, vec3(0.03));
  vec3 irradiance = texelFetch(tAccum, pixel, 0).rgb / albedo;
  float reference = luma(irradiance);

  vec3 sum = irradiance;
  float weights = 1.0;
  if (uDenoise > 0.0) {
    for (int y = -2; y <= 2; y++) {
      for (int x = -2; x <= 2; x++) {
        if (x == 0 && y == 0) continue;
        ivec2 q = pixel + ivec2(x, y) * uStride;
        if (q.x < 0 || q.y < 0 || q.x >= uSize.x || q.y >= uSize.y) continue;
        vec4 ndq = texelFetch(tNormalDepth, q, 0);
        vec4 albq = texelFetch(tAlbedo, q, 0);
        if (albq.a != alb.a) continue; // casa contro cielo: mai mescolati

        vec3 qAlbedo = max(albq.rgb, vec3(0.03));
        vec3 qIrradiance = texelFetch(tAccum, q, 0).rgb / qAlbedo;
        vec3 da = albq.rgb - alb.rgb;
        float w = exp(-float(x * x + y * y) * 0.3);
        if (alb.a > 0.5) {
          w *= pow(max(dot(nd.xyz, ndq.xyz), 0.0), 64.0);
          w *= exp(-abs(ndq.w - nd.w) / (0.02 * nd.w + 0.005));
          w *= exp(-dot(da, da) * 60.0);
        }
        w *= exp(-abs(luma(qIrradiance) - reference) / (uSigma * (reference + 0.04)));
        w *= uDenoise;
        sum += qIrradiance * w;
        weights += w;
      }
    }
  }

  vec3 color = (sum / weights) * albedo * uExposure;
  fragColor = vec4(pow(aces(color), vec3(1.0 / 2.2)), 1.0);
}
`
