// Source unique de version : lue depuis v2/web/package.json (modifiée par scripts/bump-version.sh).
import pkg from '../package.json';

export const LOOM_VERSION = pkg.version;
export default LOOM_VERSION;
