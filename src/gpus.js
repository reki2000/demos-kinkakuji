// Browsers do not list GPUs. Asking for each kind of adapter in turn reveals the ones they will hand out.
import { cleanName } from './labels.js';

export const REQUESTS = {
  high: { powerPreference: 'high-performance' },
  low: { powerPreference: 'low-power' },
  software: { forceFallbackAdapter: true }
};

function rendererName(gl) {
  const extension = gl.getExtension('WEBGL_debug_renderer_info');
  const name = cleanName(String(gl.getParameter(extension ? extension.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? ''));
  return /^(WebKit|Mozilla|Generic)/.test(name) ? '' : name;
}
const known = {};
function webglName(powerPreference) {
  return known[powerPreference] ??= (() => {
    try {
      const gl = document.createElement('canvas').getContext('webgl2', { powerPreference }); if (!gl) return '';
      const name = rendererName(gl); gl.getExtension('WEBGL_lose_context')?.loseContext(); return name;
    } catch { return ''; /* The name is only informative. */ }
  })();
}

// WebGPU usually reveals only the vendor and architecture, while WebGL names the product.
// Trust that name only if it belongs to the same vendor.
const ALIAS = { amd: /amd|radeon/i, nvidia: /nvidia|geforce|quadro/i, qualcomm: /qualcomm|adreno/i, arm: /mali|arm|immortalis/i, 'img-tec': /powervr|imagination/i };
function adapterName(info, choice) {
  if (info?.description) return cleanName(info.description);
  const vendor = info?.vendor ?? '', plain = [vendor, info?.architecture].filter(Boolean).join(' ').toUpperCase();
  if (choice === 'software') return plain;
  const product = webglName(REQUESTS[choice].powerPreference);
  return product && (!vendor || (ALIAS[vendor] ?? new RegExp(vendor, 'i')).test(product)) ? product : plain;
}
const identity = info => ['vendor', 'architecture', 'device', 'description', 'isFallbackAdapter'].map(key => info?.[key] ?? '').join('|');

export function currentGPU(renderer, choice) {
  const { backend } = renderer;
  if (!backend.isWebGPUBackend) return { choice: 'webgl', key: 'webgl', api: 'WEBGL 2', name: rendererName(backend.gl) };
  const info = backend.device.adapterInfo, kind = REQUESTS[choice] ? choice : 'high';
  return { choice: kind, key: identity(info), api: 'WEBGPU', name: adapterName(info, kind), software: info?.isFallbackAdapter === true };
}

// Everything this page could run on, the current one included, without duplicates.
export async function findGPUs(current) {
  const found = [];
  const adapters = await Promise.all(Object.entries(REQUESTS).map(async ([choice, request]) => [choice, await navigator.gpu?.requestAdapter(request).catch(() => null)]));
  for (const [choice, adapter] of adapters) {
    if (!adapter) continue;
    const info = adapter.info, key = identity(info), software = info?.isFallbackAdapter === true;
    // Some browsers ignore the request for a software adapter.
    if (choice === 'software' && !software || found.some(g => g.key === key)) continue;
    found.push(key === current.key ? current : { choice, key, api: 'WEBGPU', name: adapterName(info, choice), architecture: info?.architecture, software });
  }
  if (current.key === 'webgl') found.push(current);
  else {
    if (!found.includes(current)) found.unshift(current);
    if (document.createElement('canvas').getContext('webgl2')) found.push({ choice: 'webgl', key: 'webgl', api: 'WEBGL 2', name: webglName('default') });
  }
  // Two GPUs of one vendor can end up with the same product name.
  for (const g of found) if (g.architecture && found.some(o => o !== g && o.api === g.api && o.name === g.name)) g.name += ` (${g.architecture})`;
  return found;
}
