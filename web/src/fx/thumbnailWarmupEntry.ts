import { warmThumbnailWorker } from "./thumbnailStartup";

// An explicit Effects link can warm the renderer while the app bundle loads.
// The app bootstrap also handles the default route of an existing install.
if (location.hash.split("?")[0] === "#/effects") warmThumbnailWorker();
