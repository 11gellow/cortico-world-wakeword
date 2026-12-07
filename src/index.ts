/**
 * Package entry: the default export is the `WorldDefinition`, which is what the loader reads for a
 * package whose `cortico.kind` is `world`.
 *
 * The config section is off by default; a bot that lists this World in `declares`, or a deployment
 * that writes `worlds.wakeword.enabled`, turns it on.
 */
import { WAKEWORD } from './definition.ts';

export default WAKEWORD;

export { WAKEWORD };
export type { WakewordConfigSection } from './config.ts';
export type { RecentWake } from './world.ts';
