export { activeFaceTemplate, faceTemplateStatus, isDeployable, purgeFaceTemplates, purgeIdentifiers, setFaceState } from './service';
export type { FaceTemplateStatus } from './service';
export * as routes from './routes';
export type { Actor, Deps, IdentityPort, MediaPort, Result, SettingsPort, SystemActorPort, Tx } from './types';

// Production bindings of the media and system-actor ports (rule 11 item 3). C02 is the only writer of media_item and
// system_actor (C01 0007) and exports both reads. The tests bind their own; nothing here returns a made-up answer.
import { isStored, mediaFitsPerson, systemActor } from '../platform';
import type { MediaPort, SystemActorPort } from './types';
export const media: MediaPort = { isStored, mediaFitsPerson };
export const actors: SystemActorPort = { systemActor };
