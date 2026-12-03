import type {
  ClientDevice,
  ClientPlatform,
} from "@openfront/shared/WireSchemas";
import { Platform } from "./Platform";

export function clientPlatform(): ClientPlatform {
  return "web";
}

// OS-based, not width- or pointer-based: a narrow desktop window or a touch
// laptop is still a desktop, and the question the metric answers is which
// kind of hardware the player is on.
export function clientDevice(): ClientDevice {
  return Platform.isIOS || Platform.isAndroid ? "mobile" : "desktop";
}
