import { YangonKit, YangonKitOptions, YangonKitRuntime } from "./Classes";

export * from "./Constants";
export * from "./Classes";
export type * from "./types";

export function yangonKit(options?: YangonKitOptions): [YangonKitRuntime, YangonKit] {
    return [new YangonKitRuntime(), new YangonKit(options ?? {})];
}
