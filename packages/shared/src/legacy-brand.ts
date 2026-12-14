/**
 * Compatibility identifiers for data written by earlier Ateam releases.
 *
 * Every new artifact uses the Ateam spelling. The constants below exist only
 * so an existing installation keeps working after the rename: message bodies
 * already stored with the old link scheme, data roots created before the
 * rename, and the daemon recipe an older server still returns.
 */

/** Link schemes earlier releases wrote into message bodies. */
export const LEGACY_REFERENCE_PREFIXES = ['silverhand://', 'maestro://'] as const;

/** Data-root environment variables set by older launchers. */
export const LEGACY_APP_ROOT_ENV_VARS = ['DONE_DATA_DIR', 'SILVERHAND_DIR'] as const;

/** Data roots that may already hold user data. */
export const LEGACY_APP_ROOT_DIRS = ['.done', '.maestro'] as const;

/** Database filename used before the rename. */
export const LEGACY_DATABASE_FILENAME = 'silverhand.db';

/** Bundled daemon recipe shipped by older servers. */
export const LEGACY_BUNDLED_DAEMON_RECIPES = ['file:./maestro-daemon.tgz'] as const;

/** npm spec published before the rename. The package still exists, so an
 *  older server's recipe keeps resolving instead of failing at connect time. */
export const LEGACY_DAEMON_NPM_SPEC = '@silverhand-ai/daemon@latest';

/** Every link scheme a stored message may carry. */
export const REFERENCE_PREFIXES = ['ateam://', ...LEGACY_REFERENCE_PREFIXES] as const;
