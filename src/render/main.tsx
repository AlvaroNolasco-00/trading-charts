import ReactDOM from "react-dom/client";
import { RenderApp } from "./RenderApp.tsx";

/**
 * Entry point of the headless render page (render.html). No terminal, no
 * adapter, no network: the caller hands the candles in through
 * `window.__ocRender(spec)`. See src/render/types.ts and server/render-service.ts.
 */
ReactDOM.createRoot(document.getElementById("root")!).render(<RenderApp />);
