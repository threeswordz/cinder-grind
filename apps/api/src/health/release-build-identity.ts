export type ReleaseBuildIdentity = Readonly<{ commit: string; tree: string }>;

// Ordinary development/test builds deliberately have no prepared release ID.
// The approved inactive-checkout preparation stamps this compiled module once.
export const RELEASE_BUILD_IDENTITY: ReleaseBuildIdentity | null = null;
