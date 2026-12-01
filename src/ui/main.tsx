import "./index.css";
import "./theme";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { start } from "./store";

start();
createRoot(document.getElementById("root") as HTMLElement).render(<App />);
