import "./index.css";
import "./theme";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { loadPlugins } from "./plugins";
import { start } from "./store";

start();
loadPlugins();
createRoot(document.getElementById("root") as HTMLElement).render(<App />);
