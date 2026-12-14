import { defaultAppRoot, resolveComputerSlotPaths } from '@ateam/shared/app-data-layout';

export interface ComputerProfileBinding {
  host_id: string;
}

export function defaultAteamStateRoot(): string {
  // #task:1603 — env-AWARE since the v2 cutover: connect profile roots
  // follow ATEAM_DATA_DIR like every other default (contract §8). An
  // explicit --data-root always wins over this default.
  return defaultAppRoot();
}

// #task:1608 — thin bindings over the shared slot resolver; the path SHAPE
// (computers/<safeComputerDirId(host_id)>) has exactly one authority.

export function computerProfileDir(
  binding: ComputerProfileBinding,
  ateamStateRoot = defaultAteamStateRoot(),
): string {
  return resolveComputerSlotPaths(ateamStateRoot, binding.host_id).root;
}

export function computerProxyConfigPath(
  binding: ComputerProfileBinding,
  ateamStateRoot = defaultAteamStateRoot(),
): string {
  return resolveComputerSlotPaths(ateamStateRoot, binding.host_id).proxyConfig;
}

export function defaultConnectDataRoot(
  hostId: string,
  ateamStateRoot = defaultAteamStateRoot(),
): string {
  return computerProfileDir({ host_id: hostId }, ateamStateRoot);
}
