// cytoscape-elk 2.4 ne fournit pas de types : extension Cytoscape (cytoscape.use).
// Rattaché à l'import par `paths` (tsconfig.app.json) : avec moduleDetection
// « force », un `declare module` ambiant n'est pas vu.
import type { Ext } from "cytoscape";

declare const elk: Ext;
export default elk;
