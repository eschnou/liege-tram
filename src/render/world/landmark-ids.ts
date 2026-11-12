/**
 * Buildings that are hand-modelled by the `landmarks` part and must therefore be skipped by the generic
 * `buildings` part. OWNED BY THE ORCHESTRATOR / the landmarks author. Match on BuildingData.landmarkId or id.
 */
export const HAND_MODELLED_LANDMARK_IDS: ReadonlySet<string> = new Set<string>([]);
export const HAND_MODELLED_BUILDING_IDS: ReadonlySet<string> = new Set<string>([]);
